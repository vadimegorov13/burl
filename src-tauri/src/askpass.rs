//! When git or ssh needs a username, a password or token, a key passphrase or
//! a yes/no answer, it runs the program named by GIT_ASKPASS / SSH_ASKPASS.
//! Those point at Burl's own binary in "askpass" mode, which relays the prompt
//! to the running app, and the app asks in its window. Whatever git's
//! credential helper then stores (the macOS keychain, Git Credential Manager,
//! libsecret) is reused next time.
//!
//! - macOS and Linux: GIT_ASKPASS is a tiny script that runs `burl --askpass`,
//!   and the relay is a Unix socket only this user can open.
//! - Windows: GIT_ASKPASS is burl.exe itself (Git for Windows and OpenSSH run
//!   programs, not scripts), and the relay is a TCP socket on 127.0.0.1.
//!
//! Either way every message carries a random token that only git's environment
//! knows, and the address and token are only ever put in the environment of the
//! git commands Burl runs, never in Burl's own, so its terminals don't see them.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// The environment variables that mark a process as git's askpass helper.
pub const TOKEN_VAR: &str = "BURL_ASKPASS_TOKEN";
#[cfg(unix)]
pub const ADDR_VAR: &str = "BURL_ASKPASS_SOCK";
#[cfg(windows)]
pub const ADDR_VAR: &str = "BURL_ASKPASS_ADDR";

pub struct Handle {
    pub env: Vec<(String, String)>,
    #[cfg_attr(windows, allow(dead_code))]
    sock: PathBuf,
}

impl Handle {
    pub fn cleanup(&self) {
        #[cfg(unix)]
        let _ = std::fs::remove_file(&self.sock);
    }
}

pub fn random_hex(n: usize) -> String {
    let mut buf = vec![0u8; n];
    getrandom::fill(&mut buf).expect("the system's random number source");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

type Handler = dyn Fn(String, String) -> Option<String> + Send + Sync;

/// Starts the relay. `handler(prompt, mode)` answers a prompt (None = cancel); it may block.
pub fn setup<F>(data_dir: &Path, handler: F) -> std::io::Result<Handle>
where
    F: Fn(String, String) -> Option<String> + Send + Sync + 'static,
{
    let token = random_hex(16);
    let handler: Arc<Handler> = Arc::new(handler);
    let (program, addr, sock) = listen(data_dir, token.clone(), handler)?;
    let mut env = vec![("GIT_ASKPASS".into(), program.clone()), ("SSH_ASKPASS".into(), program), ("SSH_ASKPASS_REQUIRE".into(), "force".into())];
    #[cfg(unix)]
    env.push(("DISPLAY".into(), std::env::var("DISPLAY").unwrap_or_else(|_| ":0".into())));
    env.push((ADDR_VAR.into(), addr));
    env.push((TOKEN_VAR.into(), token));
    Ok(Handle { env, sock })
}

/// Unix: a socket file in the temporary folder that only this user can open, and a script for git to run.
#[cfg(unix)]
fn listen(data_dir: &Path, token: String, handler: Arc<Handler>) -> std::io::Result<(String, String, PathBuf)> {
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::UnixListener;
    let sock = std::env::temp_dir().join(format!("burl-ap-{}-{}.sock", std::process::id(), random_hex(3)));
    let _ = std::fs::remove_file(&sock);
    let exe = std::env::current_exe()?;
    let script = data_dir.join("askpass.sh");
    std::fs::write(&script, format!("#!/bin/sh\nexec {} --askpass \"$@\"\n", crate::git::sh_quote(&exe.to_string_lossy())))?;
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))?;
    let listener = UnixListener::bind(&sock)?;
    std::fs::set_permissions(&sock, std::fs::Permissions::from_mode(0o600))?;
    std::thread::spawn(move || {
        for conn in listener.incoming().flatten() {
            let handler = handler.clone();
            let token = token.clone();
            std::thread::spawn(move || serve(conn, &token, &*handler));
        }
    });
    Ok((script.to_string_lossy().to_string(), sock.to_string_lossy().to_string(), sock))
}

/// Windows: a TCP port on 127.0.0.1 picked by the system; burl.exe is the program git runs.
#[cfg(windows)]
fn listen(_data_dir: &Path, token: String, handler: Arc<Handler>) -> std::io::Result<(String, String, PathBuf)> {
    use std::net::TcpListener;
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let addr = listener.local_addr()?.to_string();
    let exe = std::env::current_exe()?;
    std::thread::spawn(move || {
        for conn in listener.incoming().flatten() {
            if !conn.peer_addr().map(|a| a.ip().is_loopback()).unwrap_or(false) {
                continue;
            }
            let _ = conn.set_read_timeout(Some(std::time::Duration::from_secs(10)));
            let handler = handler.clone();
            let token = token.clone();
            std::thread::spawn(move || serve(conn, &token, &*handler));
        }
    });
    Ok((exe.to_string_lossy().to_string(), addr, PathBuf::new()))
}

/// Compares the whole token, so the time taken says nothing about how much of it matched.
fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn serve<S: Read + Write>(mut conn: S, token: &str, handler: &Handler) {
    let mut line = String::new();
    if BufReader::new(&mut conn).read_line(&mut line).is_err() {
        return;
    }
    let reply = match serde_json::from_str::<Value>(&line) {
        Ok(msg) if same(msg["token"].as_str().unwrap_or(""), token) => {
            let prompt = msg["prompt"].as_str().unwrap_or("").to_string();
            let mode = msg["mode"].as_str().unwrap_or("").to_string();
            match handler(prompt, mode) {
                Some(v) => json!({ "ok": true, "value": v }),
                None => json!({ "ok": false }),
            }
        }
        _ => json!({ "ok": false }),
    };
    let _ = conn.write_all(reply.to_string().as_bytes());
}

/// The prompt, when this process was started by git or ssh as Burl's askpass
/// helper; None for every other start, so a normal launch is never mistaken for it.
///
/// - Unix: the script passes `--askpass` first, and the relay's variables are set.
/// - Windows: git runs burl.exe with just the prompt, so it's the relay's
///   variables (only ever set in the environment of git commands Burl runs)
///   plus exactly one argument.
pub fn invoked_as_askpass(args: &[String]) -> Option<Vec<String>> {
    let marked = std::env::var_os(TOKEN_VAR).is_some_and(|v| !v.is_empty()) && std::env::var_os(ADDR_VAR).is_some_and(|v| !v.is_empty());
    if cfg!(unix) {
        (args.get(1).map(String::as_str) == Some("--askpass")).then(|| args[2..].to_vec())
    } else {
        (marked && args.len() == 2 && !args[1].starts_with("--")).then(|| args[1..].to_vec())
    }
}

/// What git and ssh run: prints the answer and exits 0, or exits 1.
pub fn client(args: &[String]) -> i32 {
    let prompt = args.join(" ");
    let (Ok(addr), Ok(token)) = (std::env::var(ADDR_VAR), std::env::var(TOKEN_VAR)) else { return 1 };
    let mode = std::env::var("BURL_ASKPASS_MODE").unwrap_or_default();
    #[cfg(unix)]
    let conn = std::os::unix::net::UnixStream::connect(addr);
    #[cfg(windows)]
    let conn = std::net::TcpStream::connect(addr.as_str());
    let Ok(mut conn) = conn else { return 1 };
    let msg = json!({ "token": token, "prompt": prompt, "mode": mode }).to_string() + "\n";
    if conn.write_all(msg.as_bytes()).is_err() {
        return 1;
    }
    let mut reply = String::new();
    if conn.read_to_string(&mut reply).is_err() {
        return 1;
    }
    match serde_json::from_str::<Value>(&reply) {
        Ok(r) if r["ok"].as_bool() == Some(true) => {
            println!("{}", r["value"].as_str().unwrap_or(""));
            0
        }
        _ => 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relay_answers_with_the_right_token_only() {
        let dir = std::env::temp_dir().join(format!("burl-askpass-test-{}", random_hex(4)));
        std::fs::create_dir_all(&dir).unwrap();
        let h = setup(&dir, |prompt, mode| Some(format!("{prompt}|{mode}"))).unwrap();
        let get = |k: &str| h.env.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone()).unwrap();
        let addr = get(ADDR_VAR);
        let token = get(TOKEN_VAR);
        assert_eq!(token.len(), 32);
        assert!(!get("GIT_ASKPASS").is_empty());
        let ask = |token: &str| -> Value {
            #[cfg(unix)]
            let mut c = std::os::unix::net::UnixStream::connect(&addr).unwrap();
            #[cfg(windows)]
            let mut c = std::net::TcpStream::connect(addr.as_str()).unwrap();
            c.write_all((json!({ "token": token, "prompt": "Password for 'https://x@example.com': ", "mode": "" }).to_string() + "\n").as_bytes()).unwrap();
            let mut out = String::new();
            c.read_to_string(&mut out).unwrap();
            serde_json::from_str(&out).unwrap()
        };
        assert_eq!(ask(&token), json!({ "ok": true, "value": "Password for 'https://x@example.com': |" }));
        assert_eq!(ask("0123456789abcdef0123456789abcdef"), json!({ "ok": false }));
        assert_eq!(ask(""), json!({ "ok": false }));
        h.cleanup();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn normal_launches_are_not_askpass() {
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        // No relay variables in a normal launch's environment (the test runner's).
        assert!(std::env::var_os(TOKEN_VAR).is_none());
        assert_eq!(invoked_as_askpass(&args(&["burl"])), None);
        assert_eq!(invoked_as_askpass(&args(&["burl", "Password: "])), None);
        if cfg!(unix) {
            assert_eq!(invoked_as_askpass(&args(&["burl", "--askpass", "Password: "])), Some(args(&["Password: "])));
        }
    }
}
