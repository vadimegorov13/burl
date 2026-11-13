//! When git or ssh needs a username, a password or token, a key passphrase or
//! a yes/no answer, it runs the program named by GIT_ASKPASS / SSH_ASKPASS.
//! Those point at a tiny script that runs Burl's own binary in "askpass" mode,
//! which relays the prompt over a private Unix socket to the running app, and
//! the app asks in its window. Whatever git then stores in the macOS keychain
//! (credential.helper=osxkeychain) is reused next time.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub struct Handle {
    pub env: Vec<(String, String)>,
    sock: PathBuf,
}

impl Handle {
    pub fn cleanup(&self) {
        let _ = std::fs::remove_file(&self.sock);
    }
}

fn random_hex(n: usize) -> String {
    let mut buf = vec![0u8; n];
    if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
        use std::io::Read;
        let _ = f.read_exact(&mut buf);
    }
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

/// Starts the relay. `handler(prompt, mode)` answers a prompt (None = cancel); it may block.
pub fn setup<F>(data_dir: &Path, handler: F) -> std::io::Result<Handle>
where
    F: Fn(String, String) -> Option<String> + Send + Sync + 'static,
{
    let token = random_hex(16);
    let sock = std::env::temp_dir().join(format!("burl-ap-{}-{}.sock", std::process::id(), random_hex(3)));
    let _ = std::fs::remove_file(&sock);
    let exe = std::env::current_exe()?;
    let script = data_dir.join("askpass.sh");
    std::fs::write(&script, format!("#!/bin/sh\nexec {} --askpass \"$@\"\n", crate::git::sh_quote(&exe.to_string_lossy())))?;
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))?;
    let listener = UnixListener::bind(&sock)?;
    std::fs::set_permissions(&sock, std::fs::Permissions::from_mode(0o600))?;
    let handler = Arc::new(handler);
    let expected = token.clone();
    std::thread::spawn(move || {
        for conn in listener.incoming().flatten() {
            let handler = handler.clone();
            let expected = expected.clone();
            std::thread::spawn(move || serve(conn, &expected, &*handler));
        }
    });
    let s = script.to_string_lossy().to_string();
    Ok(Handle {
        env: vec![
            ("GIT_ASKPASS".into(), s.clone()),
            ("SSH_ASKPASS".into(), s),
            ("SSH_ASKPASS_REQUIRE".into(), "force".into()),
            ("DISPLAY".into(), std::env::var("DISPLAY").unwrap_or_else(|_| ":0".into())),
            ("BURL_ASKPASS_SOCK".into(), sock.to_string_lossy().to_string()),
            ("BURL_ASKPASS_TOKEN".into(), token),
        ],
        sock,
    })
}

fn serve(mut conn: UnixStream, token: &str, handler: &(dyn Fn(String, String) -> Option<String> + Send + Sync)) {
    let mut line = String::new();
    if BufReader::new(&conn).read_line(&mut line).is_err() {
        return;
    }
    let reply = match serde_json::from_str::<Value>(&line) {
        Ok(msg) if msg["token"].as_str() == Some(token) => {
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

/// `burl --askpass <prompt>`: what git and ssh run. Prints the answer and exits 0, or exits 1.
pub fn client(args: &[String]) -> i32 {
    let prompt = args.join(" ");
    let (Ok(sock), Ok(token)) = (std::env::var("BURL_ASKPASS_SOCK"), std::env::var("BURL_ASKPASS_TOKEN")) else { return 1 };
    let mode = std::env::var("BURL_ASKPASS_MODE").unwrap_or_default();
    let Ok(mut conn) = UnixStream::connect(sock) else { return 1 };
    let msg = json!({ "token": token, "prompt": prompt, "mode": mode }).to_string() + "\n";
    if conn.write_all(msg.as_bytes()).is_err() {
        return 1;
    }
    let mut reply = String::new();
    use std::io::Read;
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
