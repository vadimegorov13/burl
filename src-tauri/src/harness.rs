//! Test harness (only in builds with `--features harness`, macOS and Linux): a Unix socket at
//! $BURL_HARNESS_SOCK takes one JSON command per line and answers one line.
//!   {"eval": "<async JS body>"}   runs it in the window, answers {ok, value | error}
//!   {"shot": "/path/out.png"}     saves a picture of the window's contents
//! scripts/drive.mjs is the client.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixListener;
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

static WAITING: Mutex<Option<HashMap<u64, Sender<Value>>>> = Mutex::new(None);
static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn result(id: u64, payload: Value) {
    if let Some(tx) = WAITING.lock().unwrap().get_or_insert_with(HashMap::new).remove(&id) {
        let _ = tx.send(payload);
    }
}

fn eval(app: &AppHandle, js: &str) -> Value {
    let Some(w) = app.get_webview_window("main") else { return json!({ "ok": false, "error": "no window" }) };
    let id = SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let (tx, rx) = channel();
    WAITING.lock().unwrap().get_or_insert_with(HashMap::new).insert(id, tx);
    let script = format!(
        "(async () => {{ const reply = (p) => window.__TAURI_INTERNALS__.invoke('harness_result', {{ id: {id}, payload: p }}); try {{ const v = await (async () => {{ {js} }})(); reply({{ ok: true, value: v === undefined ? null : v }}); }} catch (e) {{ reply({{ ok: false, error: String(e && e.stack || e) }}); }} }})();"
    );
    if let Err(e) = w.eval(&script) {
        return json!({ "ok": false, "error": e.to_string() });
    }
    rx.recv_timeout(Duration::from_secs(120)).unwrap_or(json!({ "ok": false, "error": "timeout" }))
}

#[cfg(not(target_os = "macos"))]
fn shot(_app: &AppHandle, _path: &str) -> Value {
    json!({ "ok": false, "error": "Pictures of the window are macOS-only for now." })
}

#[cfg(target_os = "macos")]
fn shot(app: &AppHandle, path: &str) -> Value {
    let Some(w) = app.get_webview_window("main") else { return json!({ "ok": false, "error": "no window" }) };
    let (tx, rx) = channel();
    let p = path.to_string();
    crate::platform::snapshot(
        &w,
        Box::new(move |r| {
            let v = match r {
                Ok(png) => match std::fs::write(&p, png) {
                    Ok(_) => json!({ "ok": true, "value": p }),
                    Err(e) => json!({ "ok": false, "error": e.to_string() }),
                },
                Err(e) => json!({ "ok": false, "error": e }),
            };
            let _ = tx.send(v);
        }),
    );
    rx.recv_timeout(Duration::from_secs(30)).unwrap_or(json!({ "ok": false, "error": "timeout" }))
}

pub fn start(app: AppHandle) {
    let Ok(path) = std::env::var("BURL_HARNESS_SOCK") else { return };
    // In front, so the web view keeps rendering (it pauses when the window is hidden behind others).
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_always_on_top(true);
        let _ = w.set_focus();
        // Test builds only: keep rendering even when macOS says the window is covered
        // (a locked screen, another Space), so pictures can still be taken.
        #[cfg(target_os = "macos")]
        let _ = w.with_webview(|wv| unsafe {
            let view = wv.inner() as *mut objc2::runtime::AnyObject;
            let sel = objc2::sel!(_setWindowOcclusionDetectionEnabled:);
            if objc2::msg_send![&*view, respondsToSelector: sel] {
                let _: () = objc2::msg_send![&*view, _setWindowOcclusionDetectionEnabled: objc2::runtime::Bool::NO];
            }
        });
    }
    let _ = std::fs::remove_file(&path);
    let Ok(listener) = UnixListener::bind(&path) else { return };
    std::thread::spawn(move || {
        for conn in listener.incoming().flatten() {
            let app = app.clone();
            std::thread::spawn(move || {
                let mut reader = BufReader::new(conn.try_clone().unwrap());
                let mut conn = conn;
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 {
                        break;
                    }
                    let cmd: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
                    let reply = if let Some(js) = cmd["eval"].as_str() {
                        eval(&app, js)
                    } else if let Some(p) = cmd["shot"].as_str() {
                        shot(&app, p)
                    } else if cmd["quit"].as_bool() == Some(true) {
                        let _ = conn.write_all(b"{\"ok\":true}\n");
                        app.exit(0);
                        break;
                    } else {
                        json!({ "ok": false, "error": "unknown command" })
                    };
                    if conn.write_all((reply.to_string() + "\n").as_bytes()).is_err() {
                        break;
                    }
                }
            });
        }
    });
}
