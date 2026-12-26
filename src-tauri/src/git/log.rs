//! What Burl has asked git to do: each action (a commit, a push, a fetch in the
//! background…) with the git commands it ran, how they ended and what they
//! printed. The status bar shows the last action and Git Output lists them.
//!
//! Reading the repository (the graph, status, diffs, blame) isn't recorded: it
//! runs all the time and changes nothing. The log lives in memory only and is
//! never written to disk or sent anywhere.

use serde::Serialize;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// Actions kept, oldest dropped first.
const KEEP: usize = 200;
/// Output kept per command: the start and the end, with the middle cut out.
const HEAD: usize = 4 * 1024;
const TAIL: usize = 12 * 1024;

/// Operations that only read. Everything else the interface asks git for is an action.
const READS: &[&str] = &[
    "repoRoot", "snapshot", "status", "commitDetails", "commitMessages", "diff", "blobPair", "lastMessage", "getConfig", "isAncestor", "relation", "pushLoss", "onlyOn", "resetPreview",
    "conflictFile", "compareFiles", "summaries", "remoteUrl", "fileHistory", "blame", "reflog", "searchCommits", "treeFiles", "fileAt",
    "worktrees", "lfsFiles", "conflictLabels",
];

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Command {
    pub args: Vec<String>,
    pub code: i32,
    pub ms: u64,
    pub output: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Entry {
    pub id: u64,
    pub op: String,
    pub root: String,
    /// When it started, in milliseconds since 1970.
    pub at: u64,
    pub ms: u64,
    pub ok: bool,
    pub background: bool,
    pub error: Option<String>,
    pub commands: Vec<Command>,
}

static LOG: Mutex<VecDeque<Entry>> = Mutex::new(VecDeque::new());
static NEXT: AtomicU64 = AtomicU64::new(1);

thread_local! {
    // The commands of the action running on this thread, while one is being recorded.
    static CURRENT: RefCell<Option<Vec<Command>>> = const { RefCell::new(None) };
}

pub fn records(op: &str) -> bool {
    !READS.contains(&op)
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Start recording the git commands this thread runs. Dropping the guard stops it,
/// even if the action panics.
pub fn begin() -> Recording {
    CURRENT.with(|c| *c.borrow_mut() = Some(Vec::new()));
    Recording
}

pub struct Recording;

impl Recording {
    /// Stop recording and keep the action, if it ran any git. Returns what was kept.
    pub fn finish(self, op: &str, root: String, background: bool, at: u64, ms: u64, error: Option<String>) -> Option<Entry> {
        let commands = CURRENT.with(|c| c.borrow_mut().take()).unwrap_or_default();
        if commands.is_empty() {
            return None;
        }
        let e = Entry { id: NEXT.fetch_add(1, Ordering::Relaxed), op: op.to_string(), root, at, ms, ok: error.is_none(), background, error, commands };
        let mut log = LOG.lock().unwrap();
        log.push_back(e.clone());
        while log.len() > KEEP {
            log.pop_front();
        }
        Some(e)
    }
}

impl Drop for Recording {
    fn drop(&mut self) {
        CURRENT.with(|c| *c.borrow_mut() = None);
    }
}

/// Called for every git command run; kept only while an action is being recorded.
pub fn record(args: &[&str], code: i32, ms: u64, stdout: &[u8], stderr: &str) {
    CURRENT.with(|c| {
        if let Some(list) = c.borrow_mut().as_mut() {
            let out = clean(&String::from_utf8_lossy(stdout));
            let err = clean(stderr);
            let output = match (out.is_empty(), err.is_empty()) {
                (true, _) => err,
                (false, true) => out,
                (false, false) => format!("{out}\n{err}"),
            };
            list.push(Command { args: args.iter().map(|a| mask(a)).collect(), code, ms, output: clip(&output) });
        }
    });
}

pub fn recent() -> Vec<Entry> {
    LOG.lock().unwrap().iter().cloned().collect()
}

pub fn clear() {
    LOG.lock().unwrap().clear();
}

/// Progress lines redraw themselves with carriage returns ("Receiving objects: 1%…\r…100%"):
/// keep what each line finally said, as a terminal would show it.
fn clean(text: &str) -> String {
    let lines: Vec<&str> = text
        .split('\n')
        .map(|l| l.split('\r').filter(|s| !s.trim().is_empty()).last().unwrap_or("").trim_end())
        .collect();
    lines.join("\n").trim_matches('\n').to_string()
}

fn floor_boundary(s: &str, mut i: usize) -> usize {
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn clip(s: &str) -> String {
    if s.len() <= HEAD + TAIL {
        return s.to_string();
    }
    let head = &s[..floor_boundary(s, HEAD)];
    let tail_start = floor_boundary(s, s.len() - TAIL);
    let tail = &s[tail_start..];
    let cut = s[head.len()..tail_start].lines().count();
    format!("{head}\n… {cut} lines not shown …\n{tail}")
}

/// A password in a URL (https://user:secret@host/…) is never kept.
fn mask(arg: &str) -> String {
    let Some(scheme) = arg.find("://") else { return arg.to_string() };
    let rest = &arg[scheme + 3..];
    let host_end = rest.find('/').unwrap_or(rest.len());
    let Some(at) = rest[..host_end].rfind('@') else { return arg.to_string() };
    let Some(colon) = rest[..at].find(':') else { return arg.to_string() };
    format!("{}{}:•••{}", &arg[..scheme + 3], &rest[..colon], &rest[at..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_what_progress_lines_end_with() {
        assert_eq!(clean("Receiving objects:  1%\rReceiving objects: 100%, done.\nTo origin\n"), "Receiving objects: 100%, done.\nTo origin");
        assert_eq!(clean("a\r\nb"), "a\nb");
    }

    #[test]
    fn hides_passwords_in_urls() {
        assert_eq!(mask("https://me:tok123@github.com/a/b.git"), "https://me:•••@github.com/a/b.git");
        assert_eq!(mask("https://github.com/a/b.git"), "https://github.com/a/b.git");
        assert_eq!(mask("git@github.com:a/b.git"), "git@github.com:a/b.git");
        assert_eq!(mask("https://me@host/x"), "https://me@host/x");
        assert_eq!(mask("--progress"), "--progress");
    }

    #[test]
    fn long_output_keeps_its_start_and_end() {
        let long: String = (0..5000).map(|i| format!("line {i}\n")).collect();
        let c = clip(&long);
        assert!(c.len() < HEAD + TAIL + 100);
        assert!(c.starts_with("line 0\n"));
        assert!(c.trim_end().ends_with("line 4999"));
        assert!(c.contains("lines not shown"));
        let multi = "é".repeat(20_000);
        assert!(clip(&multi).contains("lines not shown") || clip(&multi).len() <= HEAD + TAIL + 100);
    }

    #[test]
    fn records_only_while_an_action_runs() {
        record(&["status"], 0, 1, b"", "");
        let r = begin();
        record(&["push", "https://u:p@h/x"], 0, 12, b"", "To h\n");
        record(&["rev-parse", "HEAD"], 0, 1, b"abc\n", "");
        let e = r.finish("push", "/r".into(), false, now_ms(), 13, None).unwrap();
        assert_eq!(e.commands.len(), 2);
        assert_eq!(e.commands[0].args, vec!["push", "https://u:•••@h/x"]);
        assert_eq!(e.commands[1].output, "abc");
        assert!(e.ok);
        record(&["status"], 0, 1, b"", "");
        let r = begin();
        assert!(r.finish("stage", "/r".into(), false, 0, 0, None).is_none(), "an action that ran no git isn't kept");
        assert!(recent().iter().any(|x| x.id == e.id));
    }
}
