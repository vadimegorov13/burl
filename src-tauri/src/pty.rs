//! Built-in terminals: one pseudo-terminal per session running your login
//! shell (PowerShell on Windows) in the repository folder. Output is batched (about 60 times a
//! second) before it goes to the window, so chatty commands don't flood it.

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

type Emit = Arc<dyn Fn(&str, Value) + Send + Sync>;

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
}

pub struct Terminals {
    sessions: Arc<Mutex<HashMap<String, Session>>>,
    seq: AtomicU64,
    emit: Emit,
}

/// The shell to run, and its arguments.
#[cfg(unix)]
fn shell() -> (String, Vec<&'static str>) {
    if let Ok(s) = std::env::var("SHELL") {
        if std::path::Path::new(&s).exists() {
            return (s, vec!["-l"]);
        }
    }
    let sh = ["/bin/zsh", "/bin/bash", "/usr/bin/bash", "/bin/sh"].into_iter().find(|p| std::path::Path::new(p).exists()).unwrap_or("/bin/sh");
    (sh.into(), vec!["-l"])
}

/// PowerShell 7 when it's installed, then Windows PowerShell, then the Command Prompt.
#[cfg(windows)]
fn shell() -> (String, Vec<&'static str>) {
    for ps in ["pwsh", "powershell"] {
        if let Some(p) = crate::process::which(ps) {
            return (p.to_string_lossy().into_owned(), vec!["-NoLogo"]);
        }
    }
    (std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into()), vec![])
}

/// Bytes that form whole UTF-8 characters; a character cut in half waits for the next read.
fn take_utf8(buf: &mut Vec<u8>) -> String {
    let valid = match std::str::from_utf8(buf) {
        Ok(_) => buf.len(),
        Err(e) => match e.error_len() {
            None => e.valid_up_to(),
            Some(_) => buf.len(), // really invalid: let lossy conversion show it
        },
    };
    let rest = buf.split_off(valid);
    let text = String::from_utf8_lossy(buf).into_owned();
    *buf = rest;
    text
}

impl Terminals {
    pub fn new(emit: Emit) -> Self {
        Terminals { sessions: Arc::new(Mutex::new(HashMap::new())), seq: AtomicU64::new(0), emit }
    }

    pub fn create(&self, cwd: &str, cols: u16, rows: u16) -> Result<Value, String> {
        let id = format!("t{}", self.seq.fetch_add(1, Ordering::SeqCst) + 1);
        let (shell, args) = shell();
        let pty = native_pty_system();
        let pair = pty.openpty(PtySize { rows: rows.max(1), cols: cols.max(2), pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string())?;
        let mut cmd = CommandBuilder::new(&shell);
        cmd.args(args);
        let dir = if !cwd.is_empty() && std::path::Path::new(cwd).is_dir() { cwd.to_string() } else { dirs::home_dir().map(|h| h.to_string_lossy().to_string()).unwrap_or_else(|| "/".into()) };
        cmd.cwd(dir);
        for (k, _) in std::env::vars() {
            let drop = k.starts_with("BURL_")
                || ["GIT_ASKPASS", "SSH_ASKPASS", "SSH_ASKPASS_REQUIRE", "GIT_TERMINAL_PROMPT", "GIT_EDITOR", "GIT_SEQUENCE_EDITOR", "GIT_PAGER", "GIT_MERGE_AUTOEDIT", "__CFBundleIdentifier"].contains(&k.as_str());
            if drop {
                cmd.env_remove(&k);
            }
        }
        cmd.env("PATH", crate::git::search_path());
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "Burl");
        if std::env::var("LANG").is_err() {
            cmd.env("LANG", "en_US.UTF-8");
        }
        let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
        drop(pair.slave);
        let pid = child.process_id();
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let child = Arc::new(Mutex::new(child));
        self.sessions.lock().unwrap().insert(id.clone(), Session { master: pair.master, writer, child: child.clone() });

        let (tx, rx) = channel::<Vec<u8>>();
        std::thread::spawn(move || {
            let mut buf = [0u8; 16384];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if tx.send(buf[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                }
            }
        });
        let emit = self.emit.clone();
        let sessions = self.sessions.clone();
        let sid = id.clone();
        std::thread::spawn(move || {
            let mut pending: Vec<u8> = Vec::new();
            let mut since = Instant::now();
            loop {
                match rx.recv_timeout(Duration::from_millis(16)) {
                    Ok(chunk) => {
                        if pending.is_empty() {
                            since = Instant::now();
                        }
                        pending.extend_from_slice(&chunk);
                        if since.elapsed() < Duration::from_millis(16) && pending.len() < 256 * 1024 {
                            continue;
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
                if !pending.is_empty() {
                    let text = take_utf8(&mut pending);
                    if !text.is_empty() {
                        emit("term:data", json!({ "id": sid, "data": text }));
                    }
                }
            }
            if !pending.is_empty() {
                emit("term:data", json!({ "id": sid, "data": String::from_utf8_lossy(&pending) }));
            }
            let code = child.lock().unwrap().wait().map(|s| s.exit_code() as i64).unwrap_or(-1);
            sessions.lock().unwrap().remove(&sid);
            emit("term:exit", json!({ "id": sid, "exitCode": code }));
        });
        let name = std::path::Path::new(&shell).file_stem().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        Ok(json!({ "id": id, "shell": name, "pid": pid }))
    }

    pub fn write(&self, id: &str, data: &str) {
        if let Some(s) = self.sessions.lock().unwrap().get_mut(id) {
            let _ = s.writer.write_all(data.as_bytes());
            let _ = s.writer.flush();
        }
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) {
        if let Some(s) = self.sessions.lock().unwrap().get(id) {
            let _ = s.master.resize(PtySize { rows: rows.max(1), cols: cols.max(2), pixel_width: 0, pixel_height: 0 });
        }
    }

    /// The program running in each session (zsh, node, vim…), for tab titles.
    /// Windows has no process group to ask, so tabs keep the shell's name there.
    #[cfg(windows)]
    pub fn titles(&self, _ids: &[String]) -> Value {
        json!({})
    }

    /// The program running in each session (zsh, node, vim…), for tab titles.
    #[cfg(unix)]
    pub fn titles(&self, ids: &[String]) -> Value {
        let sessions = self.sessions.lock().unwrap();
        let mut out = serde_json::Map::new();
        for id in ids {
            if let Some(s) = sessions.get(id) {
                if let Some(pid) = s.master.process_group_leader() {
                    if let Some(name) = process_name(pid) {
                        out.insert(id.clone(), json!(name));
                    }
                }
            }
        }
        Value::Object(out)
    }

    pub fn kill(&self, id: &str) {
        let s = self.sessions.lock().unwrap().remove(id);
        if let Some(s) = s {
            let _ = s.child.lock().unwrap().kill();
        }
    }

    pub fn kill_all(&self) {
        let ids: Vec<String> = self.sessions.lock().unwrap().keys().cloned().collect();
        for id in ids {
            self.kill(&id);
        }
    }
}

#[cfg(target_os = "macos")]
fn process_name(pid: i32) -> Option<String> {
    let mut buf = vec![0u8; 256];
    let n = unsafe { libc::proc_name(pid, buf.as_mut_ptr() as *mut libc::c_void, buf.len() as u32) };
    if n <= 0 {
        return None;
    }
    buf.truncate(n as usize);
    Some(String::from_utf8_lossy(&buf).into_owned())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn process_name(pid: i32) -> Option<String> {
    std::fs::read_to_string(format!("/proc/{pid}/comm")).ok().map(|s| s.trim().to_string())
}
