//! Watches the open repository's folder (FSEvents on macOS) and tells the
//! window when something changed, so the graph and file lists stay current.
//! Bursts are folded into one refresh; a long stream still refreshes every 2 s.

use notify::{RecursiveMode, Watcher};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub struct RepoWatcher {
    current: Mutex<Option<(PathBuf, notify::RecommendedWatcher)>>,
    notify_fn: Arc<dyn Fn() + Send + Sync>,
}

fn ignored(root: &Path, p: &Path) -> bool {
    let Ok(rel) = p.strip_prefix(root) else { return false };
    let s = rel.to_string_lossy();
    s.starts_with(".git/objects") || s.starts_with(".git/logs") || s.ends_with(".lock") || s.contains("node_modules/") || s.starts_with("node_modules") || s.contains("/target/") || s.starts_with("target/")
}

impl RepoWatcher {
    pub fn new(notify_fn: Arc<dyn Fn() + Send + Sync>) -> Self {
        RepoWatcher { current: Mutex::new(None), notify_fn }
    }

    pub fn watch(&self, root: &str) {
        let root_path = PathBuf::from(root);
        if let Some((p, _)) = self.current.lock().unwrap().as_ref() {
            if *p == root_path {
                return;
            }
        }
        self.unwatch();
        let (tx, rx) = channel::<()>();
        let rp = root_path.clone();
        let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(ev) = res {
                if ev.paths.is_empty() || ev.paths.iter().any(|p| !ignored(&rp, p)) {
                    let _ = tx.send(());
                }
            }
        });
        let Ok(mut watcher) = watcher else { return };
        if watcher.watch(&root_path, RecursiveMode::Recursive).is_err() {
            return;
        }
        let notify_fn = self.notify_fn.clone();
        std::thread::spawn(move || {
            let mut first: Option<Instant> = None;
            loop {
                let wait = match first {
                    None => Duration::from_secs(3600),
                    Some(f) if f.elapsed() > Duration::from_secs(2) => Duration::ZERO,
                    Some(_) => Duration::from_millis(350),
                };
                match rx.recv_timeout(wait) {
                    Ok(()) => {
                        if first.is_none() {
                            first = Some(Instant::now());
                        }
                        if first.map(|f| f.elapsed() > Duration::from_secs(2)).unwrap_or(false) {
                            first = None;
                            notify_fn();
                        }
                    }
                    Err(RecvTimeoutError::Timeout) => {
                        if first.take().is_some() {
                            notify_fn();
                        }
                    }
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
        });
        *self.current.lock().unwrap() = Some((root_path, watcher));
    }

    pub fn unwatch(&self) {
        // Dropping the watcher closes the channel, which ends its thread.
        *self.current.lock().unwrap() = None;
    }
}
