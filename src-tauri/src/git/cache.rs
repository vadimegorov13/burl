//! What git said before, kept while it can't have changed.
//!
//! Starting git costs far more than reading its answer, so answers are kept in
//! memory, each with its own rule for when they stop being true:
//!
//! - What a full commit hash names never changes (`KEPT`): a commit's details,
//!   its diffs, files and blame. Settings can change how they're shown
//!   (diff.algorithm, .gitattributes), so they're still read again after a while.
//! - The history (`history`) is the same until a branch, tag or HEAD moves.
//! - Remote addresses (`remote_urls`) are the same until a config file changes.
//! - Where the .git folder is (`git_dir`) is the same while it's there.
//!
//! Nothing here is written to disk, and nothing about uncommitted work is kept.

use super::read::Commit;
use serde_json::Value;
use sha1::{Digest, Sha1};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};

/// The most recently used answers, up to a number of bytes.
pub struct Recent {
    map: HashMap<String, Entry>,
    bytes: usize,
    clock: u64,
    max_bytes: usize,
    max_age: Duration,
}

struct Entry {
    value: Arc<Value>,
    bytes: usize,
    at: Instant,
    used: u64,
}

impl Recent {
    pub fn new(max_bytes: usize, max_age: Duration) -> Self {
        Recent { map: HashMap::new(), bytes: 0, clock: 0, max_bytes, max_age }
    }

    pub fn get(&mut self, key: &str) -> Option<Arc<Value>> {
        self.clock += 1;
        if self.map.get(key)?.at.elapsed() > self.max_age {
            self.remove(key);
            return None;
        }
        let e = self.map.get_mut(key)?;
        e.used = self.clock;
        Some(e.value.clone())
    }

    pub fn put(&mut self, key: String, value: Arc<Value>, bytes: usize) {
        self.remove(&key);
        // one answer that would push out most of the others isn't worth keeping
        if bytes > self.max_bytes / 4 {
            return;
        }
        while self.bytes + bytes > self.max_bytes {
            let Some(oldest) = self.map.iter().min_by_key(|(_, e)| e.used).map(|(k, _)| k.clone()) else { break };
            self.remove(&oldest);
        }
        self.clock += 1;
        self.bytes += bytes;
        self.map.insert(key, Entry { value, bytes, at: Instant::now(), used: self.clock });
    }

    fn remove(&mut self, key: &str) {
        if let Some(e) = self.map.remove(key) {
            self.bytes -= e.bytes;
        }
    }
}

static KEPT: LazyLock<Mutex<Recent>> = LazyLock::new(|| Mutex::new(Recent::new(48 * 1024 * 1024, Duration::from_secs(15 * 60))));

/// Whether `s` is a whole commit hash (SHA-1 or SHA-256), not a name that can move.
pub fn is_hash(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The kept answer to `key` in `root`, or `make`'s, kept when `keep` agrees.
pub fn kept<E>(root: &Path, key: &str, keep: impl Fn(&Value) -> bool, make: impl FnOnce() -> Result<Value, E>) -> Result<Value, E> {
    let key = format!("{}\0{key}", root.to_string_lossy());
    let hit = KEPT.lock().unwrap().get(&key);
    if let Some(v) = hit {
        return Ok((*v).clone());
    }
    let v = make()?;
    if keep(&v) {
        let bytes = key.len() + weight(&v);
        KEPT.lock().unwrap().put(key, Arc::new(v.clone()), bytes);
    }
    Ok(v)
}

/// About how much memory a value takes.
fn weight(v: &Value) -> usize {
    32 + match v {
        Value::String(s) => s.len(),
        Value::Array(a) => a.iter().map(weight).sum(),
        Value::Object(o) => o.iter().map(|(k, v)| 32 + k.len() + weight(v)).sum(),
        _ => 0,
    }
}

// ---------------------------------------------------------------- history

pub struct History {
    /// Names this exact list of commits; the interface sends it back to say it has them already.
    pub tag: String,
    pub commits: Vec<Commit>,
}

/// The last history read in each repository, newest use last.
static HISTORY: Mutex<Vec<(PathBuf, Arc<History>)>> = Mutex::new(Vec::new());
const HISTORIES: usize = 6;

/// A short name for everything the history depends on.
pub fn tag(parts: &[&str]) -> String {
    let mut h = Sha1::new();
    for p in parts {
        h.update((p.len() as u64).to_le_bytes());
        h.update(p.as_bytes());
    }
    format!("{:x}", h.finalize())
}

pub fn history<E>(root: &Path, tag: String, make: impl FnOnce() -> Result<Vec<Commit>, E>) -> Result<Arc<History>, E> {
    {
        let mut list = HISTORY.lock().unwrap();
        if let Some(i) = list.iter().position(|(r, h)| r == root && h.tag == tag) {
            let hit = list.remove(i);
            let h = hit.1.clone();
            list.push(hit);
            return Ok(h);
        }
    }
    let h = Arc::new(History { tag, commits: make()? });
    let mut list = HISTORY.lock().unwrap();
    list.retain(|(r, _)| r != root);
    if list.len() >= HISTORIES {
        list.remove(0);
    }
    list.push((root.to_path_buf(), h.clone()));
    Ok(h)
}

// ---------------------------------------------------------------- small facts about a repository

type Stamp = Vec<Option<(SystemTime, u64)>>;

/// When a file was last written, and its size: a different stamp means it may say something else.
pub fn stamp(p: &Path) -> Option<(SystemTime, u64)> {
    let m = std::fs::metadata(p).ok()?;
    Some((m.modified().ok()?, m.len()))
}

type Urls = Vec<(String, String)>;
static URLS: LazyLock<Mutex<HashMap<PathBuf, (Stamp, Instant, Urls)>>> = LazyLock::new(Default::default);
const URLS_AGE: Duration = Duration::from_secs(10 * 60);

/// Remote addresses, read again when the repository's config or yours changes (yours can
/// rewrite addresses with url.….insteadOf), or after ten minutes (config can include other files).
pub fn remote_urls(root: &Path, make: impl FnOnce() -> Option<Urls>) -> Urls {
    let own = root.join(".git").join("config");
    let Some(first) = stamp(&own) else { return make().unwrap_or_default() }; // a linked worktree or submodule: .git is a file
    let home = dirs::home_dir().unwrap_or_default();
    let now: Stamp = vec![Some(first), stamp(&home.join(".gitconfig")), stamp(&home.join(".config").join("git").join("config"))];
    if let Some((then, at, urls)) = URLS.lock().unwrap().get(root) {
        if *then == now && at.elapsed() < URLS_AGE {
            return urls.clone();
        }
    }
    let Some(urls) = make() else { return vec![] };
    URLS.lock().unwrap().insert(root.to_path_buf(), (now, Instant::now(), urls.clone()));
    urls
}

static DIRS: LazyLock<Mutex<HashMap<PathBuf, (Option<(SystemTime, u64)>, PathBuf)>>> = LazyLock::new(Default::default);

/// Where the .git folder is. For a linked worktree or submodule `.git` is a file that says
/// where, so a rewritten one is read again.
pub fn git_dir<E>(root: &Path, make: impl FnOnce() -> Result<PathBuf, E>) -> Result<PathBuf, E> {
    let link = root.join(".git");
    let now = if link.is_file() { stamp(&link) } else { None };
    if let Some((then, dir)) = DIRS.lock().unwrap().get(root) {
        if *then == now && link.exists() && dir.exists() {
            return Ok(dir.clone());
        }
    }
    let dir = make()?;
    DIRS.lock().unwrap().insert(root.to_path_buf(), (now, dir.clone()));
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn v(s: &str) -> Arc<Value> {
        Arc::new(json!(s))
    }

    #[test]
    fn keeps_the_most_recently_used_within_its_size() {
        let mut r = Recent::new(100, Duration::from_secs(60));
        for k in ["a", "b", "c", "d"] {
            r.put(k.into(), v(k), 25);
        }
        assert!(r.get("a").is_some(), "all four fit");
        r.put("e".into(), v("e"), 25);
        assert!(r.get("b").is_none(), "b was used longest ago");
        assert!(r.get("a").is_some() && r.get("c").is_some() && r.get("d").is_some() && r.get("e").is_some());
        r.put("big".into(), v("big"), 60);
        assert!(r.get("big").is_none() && r.get("a").is_some(), "one big answer doesn't push out the rest");
        r.put("a".into(), v("a2"), 10);
        assert_eq!((r.bytes, r.map.len()), (85, 4), "a replaced answer is counted once");
    }

    #[test]
    fn forgets_after_a_while() {
        let mut r = Recent::new(100, Duration::ZERO);
        r.put("a".into(), v("a"), 10);
        std::thread::sleep(Duration::from_millis(2));
        assert!(r.get("a").is_none());
        assert_eq!(r.bytes, 0);
    }

    #[test]
    fn only_whole_hashes_are_safe_to_keep() {
        assert!(is_hash(&"a1".repeat(20)) && is_hash(&"0f".repeat(32)));
        assert!(!is_hash("HEAD") && !is_hash("main") && !is_hash("a1b2c3d") && !is_hash(&format!("{}^3", "a1".repeat(20))) && !is_hash(&"g1".repeat(20)));
    }

    #[test]
    fn tags_tell_their_parts_apart() {
        assert_ne!(tag(&["ab", "c"]), tag(&["a", "bc"]));
        assert_eq!(tag(&["ab", "c"]), tag(&["ab", "c"]));
    }
}
