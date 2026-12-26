//! Reading a repository: history, refs, status, diffs, blame, file history,
//! conflicts, submodules, LFS, bisect and the reflog.

use super::{cache, out, out_ok, run, run_raw, safe_join, GitError, Opts, R};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

pub fn repo_root(dir: &str) -> R<String> {
    let p = Path::new(dir);
    if dir.is_empty() || !p.is_absolute() || !p.exists() {
        return Err(GitError::msg("That folder does not exist."));
    }
    match out(p, &["rev-parse", "--show-toplevel"]) {
        Ok(s) => Ok(s.trim().to_string()),
        Err(e) => Err(GitError { message: "That folder is not a Git repository.".into(), ..e }),
    }
}

pub fn git_dir(root: &Path) -> R<PathBuf> {
    cache::git_dir(root, || Ok(PathBuf::from(out(root, &["rev-parse", "--absolute-git-dir"])?.trim())))
}

pub fn head_hash(root: &Path) -> R<Option<String>> {
    let r = out_ok(root, &["rev-parse", "--verify", "-q", "HEAD"], &[0, 1])?;
    Ok(if r.code == 0 { Some(r.stdout.trim().to_string()) } else { None })
}

static EMPTY_TREE: Mutex<Option<HashMap<PathBuf, String>>> = Mutex::new(None);

pub fn empty_tree(root: &Path) -> R<String> {
    if let Some(h) = EMPTY_TREE.lock().unwrap().get_or_insert_with(HashMap::new).get(root) {
        return Ok(h.clone());
    }
    let h = run(root, &["hash-object", "-t", "tree", "--stdin"], Opts { input: Some(Vec::new()), ..Default::default() })?.stdout.trim().to_string();
    EMPTY_TREE.lock().unwrap().get_or_insert_with(HashMap::new).insert(root.to_path_buf(), h.clone());
    Ok(h)
}

/// What git is in the middle of, if anything.
pub fn repo_state(dir: &Path) -> Option<&'static str> {
    let has = |p: &str| dir.join(p).exists();
    if has("rebase-apply/applying") {
        return Some("am");
    }
    if has("rebase-merge") || has("rebase-apply") {
        return Some("rebase");
    }
    if has("MERGE_HEAD") {
        return Some("merge");
    }
    if has("CHERRY_PICK_HEAD") {
        return Some("cherry-pick");
    }
    if has("REVERT_HEAD") {
        return Some("revert");
    }
    None
}

fn read_git_file(dir: &Path, name: &str) -> Option<String> {
    std::fs::read_to_string(dir.join(name)).ok()
}

// ---------------------------------------------------------------- log

const LOG_FORMAT: &str = "%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%b%x1e";

#[derive(Serialize, Clone, Debug)]
pub struct Commit {
    pub hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    pub time: i64,
    pub subject: String,
    pub body: String,
}

pub fn parse_log(stdout: &str) -> Vec<Commit> {
    let mut commits = Vec::new();
    for rec in stdout.split('\x1e') {
        let rec = rec.strip_prefix('\n').unwrap_or(rec);
        if rec.is_empty() {
            continue;
        }
        let mut f = rec.splitn(7, '\x1f');
        let hash = f.next().unwrap_or("").to_string();
        if hash.is_empty() {
            continue;
        }
        let parents = f.next().unwrap_or("");
        let author = f.next().unwrap_or("").to_string();
        let email = f.next().unwrap_or("").to_string();
        let time = f.next().unwrap_or("0").trim().parse().unwrap_or(0);
        let subject = f.next().unwrap_or("").to_string();
        let rest = f.next().unwrap_or("");
        let body: String = rest.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim().chars().take(240).collect();
        commits.push(Commit {
            hash,
            parents: if parents.is_empty() { vec![] } else { parents.split(' ').map(String::from).collect() },
            author,
            email,
            time,
            subject,
            body,
        });
    }
    commits
}

/// Which branches the graph shows: everything, everything but `hide`, or only `solo`.
#[derive(Default, Clone)]
pub struct GraphFilter {
    pub hide: Vec<String>,
    pub solo: Vec<String>,
}

impl GraphFilter {
    pub fn from_value(v: Option<&Value>) -> Self {
        let list = |k: &str| -> Vec<String> {
            v.and_then(|v| v.get(k)).and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|s| s.as_str().map(String::from)).collect()).unwrap_or_default()
        };
        GraphFilter { hide: list("hide"), solo: list("solo") }
    }
}

pub fn log(root: &Path, limit: usize, has_head: bool, filter: &GraphFilter, known: &HashSet<&str>) -> R<Vec<Commit>> {
    let mut args: Vec<String> = vec!["log".into(), "--date-order".into(), format!("-n{limit}"), format!("--format={LOG_FORMAT}")];
    let solo: Vec<&String> = filter.solo.iter().filter(|r| known.contains(r.as_str())).collect();
    if !solo.is_empty() {
        for r in solo {
            args.push(r.clone());
        }
    } else {
        for r in &filter.hide {
            if let Some(b) = r.strip_prefix("refs/heads/") {
                args.push(format!("--exclude={b}"));
            }
        }
        args.push("--branches".into());
        for r in &filter.hide {
            if let Some(b) = r.strip_prefix("refs/remotes/") {
                args.push(format!("--exclude={b}"));
            }
        }
        args.push("--remotes".into());
        args.push("--tags".into());
    }
    if has_head {
        args.push("HEAD".into());
    }
    args.push("--".into());
    let r = out_ok(root, &args, &[0, 128])?;
    if r.code != 0 {
        return Ok(vec![]);
    }
    Ok(parse_log(&r.stdout))
}

// ---------------------------------------------------------------- refs

fn parse_track(track: &str) -> (i64, i64, bool) {
    let num = |key: &str| -> i64 {
        track.find(key).and_then(|i| track[i + key.len()..].split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()).unwrap_or(0)
    };
    (num("ahead "), num("behind "), track == "gone")
}

pub fn parse_refs(stdout: &str, remote_names: &[String]) -> Value {
    let mut local = vec![];
    let mut remote = vec![];
    let mut tags = vec![];
    let mut sorted: Vec<&String> = remote_names.iter().collect();
    sorted.sort_by_key(|r| std::cmp::Reverse(r.len()));
    for rec in stdout.split('\x1e') {
        let rec = rec.strip_prefix('\n').unwrap_or(rec);
        if rec.is_empty() {
            continue;
        }
        let f: Vec<&str> = rec.split('\x1f').collect();
        let get = |i: usize| f.get(i).copied().unwrap_or("");
        let (refname, objectname, deref, upstream, track, head, symref) = (get(0), get(1), get(2), get(3), get(4), get(5), get(6));
        if !symref.is_empty() {
            continue;
        }
        if let Some(name) = refname.strip_prefix("refs/heads/") {
            let (ahead, behind, gone) = parse_track(track);
            local.push(json!({
                "name": name, "hash": objectname,
                "upstream": if upstream.is_empty() { Value::Null } else { Value::from(upstream.trim_start_matches("refs/remotes/")) },
                "isHead": head == "*", "ahead": ahead, "behind": behind, "gone": gone,
            }));
        } else if let Some(name) = refname.strip_prefix("refs/remotes/") {
            let rname = sorted.iter().find(|r| name.starts_with(&format!("{}/", r))).map(|s| s.to_string()).unwrap_or_else(|| name.split('/').next().unwrap_or("").to_string());
            let short = name.get(rname.len() + 1..).unwrap_or("").to_string();
            remote.push(json!({ "name": name, "remote": rname, "short": short, "hash": objectname }));
        } else if let Some(name) = refname.strip_prefix("refs/tags/") {
            tags.push(json!({ "name": name, "hash": if deref.is_empty() { objectname } else { deref }, "annotated": !deref.is_empty() }));
        }
    }
    json!({ "local": local, "remote": remote, "tags": tags })
}

pub fn remotes(root: &Path) -> R<Vec<String>> {
    Ok(out(root, &["remote"])?.lines().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect())
}

/// Every branch, remote branch and tag, as `parse_refs` reads them.
fn refs_text(root: &Path) -> R<String> {
    let fmt = "%(refname)%1f%(objectname)%1f%(*objectname)%1f%(upstream)%1f%(upstream:track,nobracket)%1f%(HEAD)%1f%(symref)%1e";
    out(root, &["for-each-ref", &format!("--format={fmt}"), "refs/heads", "refs/remotes", "refs/tags"])
}

/// How two commits relate: `ahead` is how many commits `a` has that `b` doesn't,
/// `behind` how many `b` has that `a` doesn't.
pub fn relation(root: &Path, a: &str, b: &str) -> R<Value> {
    let s = out(root, &["rev-list", "--left-right", "--count", &format!("{a}...{b}")])?;
    let mut it = s.split_whitespace().map(|n| n.parse::<i64>().unwrap_or(0));
    let ahead = it.next().unwrap_or(0);
    let behind = it.next().unwrap_or(0);
    Ok(json!({ "ahead": ahead, "behind": behind }))
}

/// Where a push of the local branch goes: (remote, branch there, its tracking ref when we have one).
/// `upstream` ("origin/main") says it outright; otherwise git's own push settings decide.
pub fn push_target(root: &Path, local: &str, upstream: Option<&str>) -> R<(String, String, Option<String>)> {
    let list = remotes(root)?;
    let short = match upstream {
        Some(u) => Some(u.to_string()),
        None => {
            let s = out(root, &["for-each-ref", "--format=%(push)%00%(upstream)", &format!("refs/heads/{local}")])?;
            s.trim_end().split('\0').find_map(|r| r.strip_prefix("refs/remotes/").map(String::from))
        }
    };
    let split = short.as_deref().and_then(|s| {
        // a remote's name may have a slash in it: the longest that fits
        list.iter().filter(|r| s.strip_prefix(r.as_str()).is_some_and(|x| x.starts_with('/'))).max_by_key(|r| r.len()).map(|r| (r.clone(), s[r.len() + 1..].to_string()))
    });
    let (remote, branch) = match split {
        Some(x) => x,
        None => {
            let r = if list.iter().any(|r| r == "origin") { Some("origin".to_string()) } else { list.first().cloned() };
            (r.ok_or_else(|| GitError::msg("This repository has no remote. Add one first (Remote > +).").with_code("NO_REMOTE"))?, local.to_string())
        }
    };
    let tracking = format!("refs/remotes/{remote}/{branch}");
    let known = out_ok(root, &["rev-parse", "--verify", "-q", &tracking], &[0, 1])?.code == 0;
    Ok((remote, branch, known.then_some(tracking)))
}

/// What a forced push of `local` would take off the server, as of the last fetch: the commits
/// there that aren't in `local`, leaving out those whose change is (rebased ones, say).
/// `hash` is the commit the server has now; the push is only allowed while that's still so.
pub fn push_loss(root: &Path, local: &str, upstream: Option<&str>) -> R<Value> {
    let (remote, branch, tracking) = push_target(root, local, upstream)?;
    let target = format!("{remote}/{branch}");
    let Some(tracking) = tracking else {
        return Ok(json!({ "remote": remote, "branch": branch, "target": target, "hash": null, "behind": 0, "total": 0, "authors": [], "commits": [] }));
    };
    let mine = format!("refs/heads/{local}");
    let hash = out(root, &["rev-parse", &tracking])?.trim().to_string();
    let behind = relation(root, &mine, &hash)?["behind"].as_i64().unwrap_or(0);
    let me = out_ok(root, &["config", "user.email"], &[0, 1])?.stdout.trim().to_lowercase();
    let mut commits = vec![];
    let mut authors: Vec<(String, bool, usize)> = vec![];
    if behind > 0 {
        let s = out(root, &["log", "--right-only", "--cherry-pick", "--format=%H%x1f%an%x1f%ae%x1f%s%x1e", &format!("{mine}...{hash}"), "--"])?;
        for rec in s.split('\x1e').map(|r| r.trim_start_matches('\n')).filter(|r| !r.is_empty()) {
            let f: Vec<&str> = rec.splitn(4, '\x1f').collect();
            let (h, name, mail, subject) = (f[0], f.get(1).copied().unwrap_or(""), f.get(2).copied().unwrap_or(""), f.get(3).copied().unwrap_or(""));
            let yours = !me.is_empty() && mail.to_lowercase() == me;
            match authors.iter_mut().find(|a| if yours { a.1 } else { !a.1 && a.0 == name }) {
                Some(a) => a.2 += 1,
                None => authors.push((name.to_string(), yours, 1)),
            }
            commits.push(json!({ "hash": h, "author": name, "yours": yours, "subject": subject }));
        }
    }
    authors.sort_by_key(|a| std::cmp::Reverse(a.2));
    let total = commits.len();
    commits.truncate(200);
    let authors: Vec<Value> = authors.into_iter().map(|(name, yours, count)| json!({ "name": name, "yours": yours, "count": count })).collect();
    Ok(json!({ "remote": remote, "branch": branch, "target": target, "hash": hash, "behind": behind, "total": total, "authors": authors, "commits": commits }))
}

/// How many commits only this branch (and `twin`, its copy on a remote) leads to: deleting both leaves them on no branch.
pub fn only_on(root: &Path, branch: &str, twin: Option<&str>) -> R<i64> {
    let mut args = vec!["rev-list".to_string(), "--count".into(), format!("refs/heads/{branch}"), "--not".into(), format!("--exclude=refs/heads/{branch}"), "--exclude=refs/stash".into()];
    if let Some(t) = twin {
        args.push(format!("--exclude=refs/remotes/{t}"));
        // origin/HEAD is only another name for the default branch
        args.push("--exclude=refs/remotes/*/HEAD".into());
    }
    args.push("--all".into());
    Ok(out(root, &args)?.trim().parse().unwrap_or(0))
}

/// Files whose conflicts have been resolved (staged) in the merge, rebase step or cherry-pick under way.
fn resolved_count(root: &Path) -> usize {
    let s = out(root, &["ls-files", "--resolve-undo", "-z"]).unwrap_or_default();
    s.split('\0').filter_map(|l| l.split_once('\t').map(|x| x.1)).collect::<HashSet<_>>().len()
}

pub fn stashes(root: &Path) -> R<Value> {
    let r = out_ok(root, &["stash", "list", "--format=%gd%x1f%H%x1f%at%x1f%gs%x1e"], &[0, 128])?;
    let mut list = vec![];
    if r.code == 0 {
        for rec in r.stdout.split('\x1e') {
            let rec = rec.strip_prefix('\n').unwrap_or(rec);
            if rec.is_empty() {
                continue;
            }
            let f: Vec<&str> = rec.split('\x1f').collect();
            list.push(json!({ "ref": f.first(), "hash": f.get(1), "time": f.get(2).and_then(|t| t.parse::<i64>().ok()).unwrap_or(0), "subject": f.get(3).copied().unwrap_or("") }));
        }
    }
    Ok(Value::Array(list))
}

// ---------------------------------------------------------------- status

fn split_fields(s: &str, n: usize) -> (Vec<&str>, &str) {
    let mut fields = vec![];
    let mut rest = s;
    for _ in 0..n {
        match rest.find(' ') {
            Some(i) => {
                fields.push(&rest[..i]);
                rest = &rest[i + 1..];
            }
            None => {
                fields.push(rest);
                rest = "";
                break;
            }
        }
    }
    (fields, rest)
}

#[derive(Default, Serialize, Clone)]
pub struct Branch {
    pub oid: Option<String>,
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub ahead: i64,
    pub behind: i64,
}

pub struct Status {
    pub branch: Branch,
    pub staged: Vec<Value>,
    pub unstaged: Vec<Value>,
    pub conflicted: Vec<Value>,
}

pub fn parse_status(stdout: &str) -> Status {
    let mut st = Status { branch: Branch::default(), staged: vec![], unstaged: vec![], conflicted: vec![] };
    let tokens: Vec<&str> = stdout.split('\0').collect();
    let mut i = 0;
    while i < tokens.len() {
        let t = tokens[i];
        i += 1;
        if t.is_empty() {
            continue;
        }
        if let Some(h) = t.strip_prefix("# ") {
            let (key, val) = h.split_once(' ').unwrap_or((h, ""));
            match key {
                "branch.oid" => st.branch.oid = if val == "(initial)" { None } else { Some(val.into()) },
                "branch.head" => st.branch.head = if val == "(detached)" { None } else { Some(val.into()) },
                "branch.upstream" => st.branch.upstream = Some(val.into()),
                "branch.ab" => {
                    let mut it = val.split(' ');
                    st.branch.ahead = it.next().and_then(|a| a.trim_start_matches('+').parse().ok()).unwrap_or(0);
                    st.branch.behind = it.next().and_then(|b| b.trim_start_matches('-').parse().ok()).unwrap_or(0);
                }
                _ => {}
            }
            continue;
        }
        let kind = t.as_bytes()[0];
        let body = t.get(2..).unwrap_or("");
        match kind {
            b'1' => {
                let (f, rest) = split_fields(body, 7);
                let xy = f[0].as_bytes();
                let sub = f.get(1).map(|s| s.starts_with('S')).unwrap_or(false);
                if xy[0] != b'.' {
                    st.staged.push(json!({ "path": rest, "status": (xy[0] as char).to_string() }));
                }
                if xy[1] != b'.' {
                    let mut v = json!({ "path": rest, "status": (xy[1] as char).to_string() });
                    if sub {
                        v["submodule"] = json!(true);
                    }
                    st.unstaged.push(v);
                }
            }
            b'2' => {
                let (f, rest) = split_fields(body, 8);
                let xy = f[0].as_bytes();
                let orig = tokens.get(i).copied().unwrap_or("");
                i += 1;
                if xy[0] != b'.' {
                    st.staged.push(json!({ "path": rest, "origPath": orig, "status": (xy[0] as char).to_string() }));
                }
                if xy[1] != b'.' {
                    st.unstaged.push(json!({ "path": rest, "status": (xy[1] as char).to_string() }));
                }
            }
            b'u' => {
                let (f, rest) = split_fields(body, 9);
                st.conflicted.push(json!({ "path": rest, "status": "U", "xy": f[0] }));
            }
            b'?' => st.unstaged.push(json!({ "path": body, "status": "?" })),
            _ => {}
        }
    }
    st
}

pub fn status(root: &Path) -> R<Status> {
    let r = run(root, &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], Opts { optional_locks: true, ..Default::default() })?;
    Ok(parse_status(&r.stdout))
}

pub fn status_value(root: &Path) -> R<Value> {
    let st = status(root)?;
    Ok(json!({ "branch": st.branch, "staged": st.staged, "unstaged": st.unstaged, "conflicted": st.conflicted }))
}

// ---------------------------------------------------------------- worktrees

fn real(p: &Path) -> PathBuf {
    std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf())
}

pub fn worktrees(root: &Path, include_self: bool) -> R<Vec<Value>> {
    let r = out_ok(root, &["worktree", "list", "--porcelain"], &[0, 128, 129])?;
    if r.code != 0 {
        return Ok(vec![]);
    }
    let me = real(root);
    let mut list: Vec<Value> = vec![];
    for line in r.stdout.lines() {
        if let Some(p) = line.strip_prefix("worktree ") {
            list.push(json!({ "path": p, "branch": null, "current": real(Path::new(p)) == me }));
        } else if let Some(cur) = list.last_mut() {
            if let Some(b) = line.strip_prefix("branch refs/heads/") {
                cur["branch"] = json!(b);
            } else if let Some(h) = line.strip_prefix("HEAD ") {
                cur["head"] = json!(h);
            } else if line == "detached" {
                cur["detached"] = json!(true);
            } else if line.starts_with("locked") {
                cur["locked"] = json!(true);
            } else if line.starts_with("prunable") {
                cur["prunable"] = json!(true);
            } else if line == "bare" {
                cur["bare"] = json!(true);
            }
        }
    }
    if include_self {
        return Ok(list);
    }
    Ok(list.into_iter().filter(|w| !w["bare"].as_bool().unwrap_or(false) && !w["current"].as_bool().unwrap_or(false)).collect())
}

// ---------------------------------------------------------------- remotes & hosts

pub fn remote_urls(root: &Path) -> Vec<(String, String)> {
    cache::remote_urls(root, || {
        let r = out_ok(root, &["remote", "-v"], &[0, 128]).ok()?;
        let mut urls: Vec<(String, String)> = vec![];
        for line in r.stdout.lines() {
            let mut it = line.split_whitespace();
            if let (Some(n), Some(u)) = (it.next(), it.next()) {
                if !urls.iter().any(|(x, _)| x == n) {
                    urls.push((n.to_string(), u.to_string()));
                }
            }
        }
        Some(urls)
    })
}

static OWNER_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"[:/]([^/:]+)/[^/]+?(?:\.git)?/?$").unwrap());
static SLUG_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)github\.com[:/]+([^/\s]+)/([^/\s]+?)(?:\.git)?/?$").unwrap());

pub fn parse_remote_owner(url: &str) -> Option<String> {
    OWNER_RE.captures(url).map(|c| c[1].to_string())
}

pub fn parse_github_slug(url: &str) -> Option<String> {
    SLUG_RE.captures(url).map(|c| format!("{}/{}", &c[1], &c[2]))
}

// ---------------------------------------------------------------- summaries (repository list)

pub fn summary(dir: &str) -> Value {
    let p = Path::new(dir);
    let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    if dir.is_empty() || !p.exists() {
        return json!({ "path": dir, "missing": true });
    }
    let st = match status(p) {
        Ok(s) => s,
        Err(e) => return json!({ "path": dir, "name": name, "error": e.message }),
    };
    let urls = remote_urls(p);
    let url = urls.iter().find(|(n, _)| n == "origin").or(urls.first()).map(|(_, u)| u.clone());
    let slug = urls.iter().find_map(|(_, u)| parse_github_slug(u));
    // a file both staged and changed since counts once, as it's staged
    let mut seen = HashSet::new();
    let (mut modified, mut added, mut deleted) = (0, 0, 0);
    for f in st.staged.iter().chain(st.unstaged.iter()) {
        if !seen.insert(f["path"].as_str().unwrap_or("")) {
            continue;
        }
        match f["status"].as_str().unwrap_or("") {
            "A" | "?" => added += 1,
            "D" => deleted += 1,
            _ => modified += 1,
        }
    }
    json!({
        "path": dir, "name": name, "branch": st.branch.head, "head": st.branch.oid, "upstream": st.branch.upstream,
        "ahead": st.branch.ahead, "behind": st.branch.behind,
        "counts": { "modified": modified, "added": added, "deleted": deleted, "conflicted": st.conflicted.len() },
        "remote": url, "owner": url.as_deref().and_then(parse_remote_owner), "slug": slug,
    })
}

pub fn summaries(paths: Vec<String>) -> Vec<Value> {
    let n = paths.len();
    let results: Mutex<Vec<Option<Value>>> = Mutex::new(vec![None; n]);
    let next = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|s| {
        for _ in 0..n.min(6) {
            s.spawn(|| loop {
                let k = next.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                if k >= n {
                    break;
                }
                let v = summary(&paths[k]);
                results.lock().unwrap()[k] = Some(v);
            });
        }
    });
    results.into_inner().unwrap().into_iter().map(|v| v.unwrap_or(Value::Null)).collect()
}

// ---------------------------------------------------------------- submodules, LFS, bisect

pub fn submodules(root: &Path) -> Vec<Value> {
    if !root.join(".gitmodules").exists() {
        return vec![];
    }
    let mut names: Vec<(String, String, Option<String>)> = vec![]; // name, path, url
    if let Ok(r) = out_ok(root, &["config", "-f", ".gitmodules", "--get-regexp", r"^submodule\..*\.(path|url)$"], &[0, 1]) {
        let mut map: Vec<(String, Option<String>, Option<String>)> = vec![];
        for line in r.stdout.lines() {
            let Some((key, val)) = line.split_once(' ') else { continue };
            let Some(rest) = key.strip_prefix("submodule.") else { continue };
            let (name, field) = match rest.rsplit_once('.') {
                Some(x) => x,
                None => continue,
            };
            let idx = match map.iter().position(|(n, _, _)| n == name) {
                Some(i) => i,
                None => {
                    map.push((name.to_string(), None, None));
                    map.len() - 1
                }
            };
            if field == "path" {
                map[idx].1 = Some(val.to_string());
            } else {
                map[idx].2 = Some(val.to_string());
            }
        }
        for (n, p, u) in map {
            if let Some(p) = p {
                names.push((n, p, u));
            }
        }
    }
    let mut states: HashMap<String, (String, String)> = HashMap::new();
    if let Ok(r) = out_ok(root, &["submodule", "status"], &[0, 1, 128]) {
        for line in r.stdout.lines() {
            if line.len() < 2 {
                continue;
            }
            let flag = &line[..1];
            let rest = &line[1..];
            let mut it = rest.splitn(2, ' ');
            let sha = it.next().unwrap_or("").to_string();
            let path = it.next().unwrap_or("").split(" (").next().unwrap_or("").trim().to_string();
            let state = match flag {
                "-" => "uninitialized",
                "+" => "changed",
                "U" => "conflict",
                _ => "ok",
            };
            states.insert(path, (sha, state.to_string()));
        }
    }
    names
        .into_iter()
        .map(|(name, path, url)| {
            let (sha, state) = states.get(&path).cloned().unwrap_or_default();
            json!({ "name": name, "path": path, "url": url, "hash": sha, "state": if state.is_empty() { "unknown".to_string() } else { state }, "abs": root.join(&path).to_string_lossy() })
        })
        .collect()
}

static LFS_INSTALLED: Mutex<Option<Option<String>>> = Mutex::new(None);

/// git-lfs version, or None when it isn't installed (checked once).
pub fn lfs_version() -> Option<String> {
    let mut g = LFS_INSTALLED.lock().unwrap();
    if g.is_none() {
        let v = out(Path::new("/"), &["lfs", "version"]).ok().map(|s| s.trim().to_string()).filter(|s| s.starts_with("git-lfs"));
        *g = Some(v);
    }
    g.clone().unwrap()
}

pub fn lfs_patterns(root: &Path) -> Vec<String> {
    let text = std::fs::read_to_string(root.join(".gitattributes")).unwrap_or_default();
    text.lines()
        .filter(|l| l.contains("filter=lfs") && !l.trim_start().starts_with('#'))
        .filter_map(|l| l.split_whitespace().next().map(String::from))
        .collect()
}

pub fn lfs_info(root: &Path) -> Value {
    let patterns = lfs_patterns(root);
    let version = if patterns.is_empty() { None } else { lfs_version() };
    json!({ "used": !patterns.is_empty(), "patterns": patterns, "installed": version.is_some(), "version": version })
}

pub fn lfs_files(root: &Path) -> R<Value> {
    let r = out_ok(root, &["lfs", "ls-files", "--long", "--size"], &[0, 1, 2])?;
    let mut files = vec![];
    for line in r.stdout.lines() {
        // <oid> <*|-> <path> (<size>)
        let mut it = line.splitn(3, ' ');
        let oid = it.next().unwrap_or("");
        let mark = it.next().unwrap_or("");
        let rest = it.next().unwrap_or("");
        let (path, size) = match rest.rfind(" (") {
            Some(i) => (&rest[..i], rest[i + 2..].trim_end_matches(')')),
            None => (rest, ""),
        };
        files.push(json!({ "oid": oid, "downloaded": mark == "*", "path": path, "size": size }));
    }
    Ok(Value::Array(files))
}

/// The first bad commit once it's found, when the log doesn't say (newer git
/// doesn't always write the line): the bad commit is the only one left that
/// isn't known to be good.
fn only_candidate(root: &Path, bad: &Value, good: &[Value]) -> Option<String> {
    let bad = bad.as_str()?;
    if good.is_empty() {
        return None;
    }
    let mut args = vec!["rev-list".to_string(), bad.to_string(), "--not".to_string()];
    args.extend(good.iter().filter_map(|g| g.as_str().map(String::from)));
    let s = out(root, &args).ok()?;
    let left: Vec<&str> = s.lines().filter(|l| !l.is_empty()).collect();
    (left == [bad]).then(|| bad.to_string())
}

/// How many commits could still be the one after this test, and about how many tests that takes.
fn bisect_left(root: &Path, bad: &Value, good: &[Value]) -> Option<(i64, i64)> {
    let mut args = vec!["rev-list", "--bisect-vars", bad.as_str()?, "--not"];
    args.extend(good.iter().filter_map(|g| g.as_str()));
    let s = out(root, &args).ok()?;
    let num = |k: &str| s.lines().find_map(|l| l.strip_prefix(k)?.trim_matches('\'').parse().ok());
    Some((num("bisect_nr=")?, num("bisect_steps=")?))
}

pub fn bisect_state(root: &Path, dir: &Path) -> Value {
    if !dir.join("BISECT_START").exists() {
        return Value::Null;
    }
    let mut bad = Value::Null;
    let mut good = vec![];
    let mut skipped = vec![];
    if let Ok(s) = out(root, &["for-each-ref", "--format=%(refname) %(objectname)", "refs/bisect"]) {
        for line in s.lines() {
            let mut it = line.split(' ');
            let (r, h) = (it.next().unwrap_or(""), it.next().unwrap_or(""));
            if r == "refs/bisect/bad" {
                bad = json!(h);
            } else if r.starts_with("refs/bisect/good") {
                good.push(json!(h));
            } else if r.starts_with("refs/bisect/skip") {
                skipped.push(json!(h));
            }
        }
    }
    let log = read_git_file(dir, "BISECT_LOG").unwrap_or_default();
    let first_bad = log
        .lines()
        .rev()
        .find_map(|l| l.strip_prefix("# first bad commit: [").map(|r| r.split(']').next().unwrap_or("").to_string()))
        .or_else(|| only_candidate(root, &bad, &good));
    let left = if first_bad.is_none() && !good.is_empty() { bisect_left(root, &bad, &good) } else { None };
    let start = read_git_file(dir, "BISECT_START").unwrap_or_default().trim().to_string();
    json!({ "active": true, "bad": bad, "good": good, "skipped": skipped, "firstBad": first_bad, "startedFrom": start, "left": left.map(|l| l.0), "steps": left.map(|l| l.1) })
}

// ---------------------------------------------------------------- snapshot

/// Everything the repository view shows. `have` is the `history` of the commits the interface
/// already has: when they're still the same, `commits` is left out.
///
/// git runs as much at once as it can: only the log waits, for the branches it's about.
pub fn snapshot(root: &Path, limit: usize, filter: &GraphFilter, have: Option<&str>) -> R<Value> {
    let dir = git_dir(root)?;
    let (head, urls, text, st, stash_list, wts, subs, history) = std::thread::scope(|s| {
        let b = s.spawn(|| status(root));
        let c = s.spawn(|| stashes(root));
        let d = s.spawn(|| worktrees(root, false).unwrap_or_default());
        let e = s.spawn(|| submodules(root));
        let f = s.spawn(|| remote_urls(root));
        let g = s.spawn(|| head_hash(root));
        let text = refs_text(root);
        let head = g.join().unwrap();
        let history = match (&head, &text) {
            (Ok(head), Ok(text)) => Some(history(root, &dir, limit, head.as_deref(), filter, text)),
            _ => None,
        };
        (head, f.join().unwrap(), text, b.join().unwrap(), c.join().unwrap(), d.join().unwrap(), e.join().unwrap(), history)
    });
    let (head, text) = (head?, text?);
    let history = history.expect("the history was read once HEAD and the branches were")?;
    let remote_names: Vec<String> = urls.iter().map(|(n, _)| n.clone()).collect();
    let remote_urls: Map<String, Value> = urls.into_iter().map(|(n, u)| (n, json!(u))).collect();
    let ref_list = parse_refs(&text, &remote_names);
    let st = st?;
    let state = repo_state(&dir);
    let merge_message = match state {
        Some("merge") | Some("cherry-pick") | Some("revert") => read_git_file(&dir, "MERGE_MSG"),
        _ => None,
    };
    let rebase = if state == Some("rebase") { rebase_progress(&dir) } else { Value::Null };
    let count = history.commits.len();
    let commits = if have == Some(history.tag.as_str()) { Value::Null } else { serde_json::to_value(&history.commits).unwrap_or(Value::Null) };
    Ok(json!({
        "root": root.to_string_lossy(),
        "head": head,
        "branch": st.branch.head,
        "upstream": st.branch.upstream,
        "ahead": st.branch.ahead,
        "behind": st.branch.behind,
        "commits": commits,
        "history": history.tag,
        "refs": ref_list,
        "remotes": remote_names,
        "remoteUrls": remote_urls,
        "status": { "staged": st.staged, "unstaged": st.unstaged, "conflicted": st.conflicted },
        "stashes": stash_list?,
        "worktrees": wts,
        "submodules": subs,
        "lfs": lfs_info(root),
        "bisect": bisect_state(root, &dir),
        "state": state,
        "rebase": rebase,
        "resolved": if state.is_some() { resolved_count(root) } else { 0 },
        "mergeMessage": merge_message,
        "limit": limit,
        "more": count >= limit,
        "filtered": !filter.hide.is_empty() || !filter.solo.is_empty(),
    }))
}

/// The log, or the one from last time when no branch, tag or HEAD has moved since.
fn history(root: &Path, dir: &Path, limit: usize, head: Option<&str>, filter: &GraphFilter, refs: &str) -> R<std::sync::Arc<cache::History>> {
    let shallow = format!("{:?}", cache::stamp(&dir.join("shallow")));
    let key = cache::tag(&[&limit.to_string(), head.unwrap_or(""), &filter.hide.join("\0"), &filter.solo.join("\0"), &shallow, refs]);
    cache::history(root, key, || {
        let known: HashSet<&str> = refs.split('\x1e').filter_map(|r| r.trim_start_matches('\n').split('\x1f').next()).filter(|r| !r.is_empty()).collect();
        log(root, limit, head.is_some(), filter, &known)
    })
}

/// Where a paused rebase is: step n of m, and the commit it stopped at.
fn rebase_progress(dir: &Path) -> Value {
    let base = if dir.join("rebase-merge").exists() { dir.join("rebase-merge") } else { dir.join("rebase-apply") };
    let num = |names: &[&str]| -> Option<i64> { names.iter().find_map(|n| std::fs::read_to_string(base.join(n)).ok()?.trim().parse().ok()) };
    let head_name = std::fs::read_to_string(base.join("head-name")).ok().map(|s| s.trim().trim_start_matches("refs/heads/").to_string());
    let onto = std::fs::read_to_string(base.join("onto")).ok().map(|s| s.trim().to_string());
    let stopped = std::fs::read_to_string(base.join("stopped-sha")).ok().map(|s| s.trim().to_string());
    let edit = base.join("amend").exists();
    json!({ "step": num(&["msgnum", "next"]), "total": num(&["end", "last"]), "branch": head_name, "onto": onto, "stopped": stopped, "editing": edit })
}

// ---------------------------------------------------------------- commits & diffs

pub fn parse_name_status(stdout: &str) -> Vec<Value> {
    let tokens: Vec<&str> = stdout.split('\0').filter(|x| !x.is_empty()).collect();
    let mut files = vec![];
    let mut i = 0;
    while i < tokens.len() {
        let s = tokens[i];
        let c = s.chars().next().unwrap_or('M');
        if c == 'R' || c == 'C' {
            files.push(json!({ "status": c.to_string(), "origPath": tokens.get(i + 1), "path": tokens.get(i + 2) }));
            i += 3;
        } else {
            files.push(json!({ "status": c.to_string(), "path": tokens.get(i + 1) }));
            i += 2;
        }
    }
    files
}

/// A commit's message, files and signature. A signature that can't be checked now may be
/// later (when you import the key), so only settled answers are kept.
pub fn commit_details(root: &Path, hash: &str) -> R<Value> {
    if !cache::is_hash(hash) {
        return read_commit(root, hash);
    }
    cache::kept(root, &format!("details {hash}"), |v| v["signature"].is_null() || v["signature"]["status"] == "G", || read_commit(root, hash))
}

fn read_commit(root: &Path, hash: &str) -> R<Value> {
    // %G? only asks gpg or ssh when the commit is signed. The files are what changed since the first parent.
    let fmt = "%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%G?%x1f%GS%x1f%GK%x1f%B";
    let s = out(root, &["-c", "log.showRoot=true", "show", &format!("--format={fmt}"), "--name-status", "-z", "-M", "-m", "--first-parent", hash, "--"])?;
    let (about, changed) = s.split_once('\0').unwrap_or((&s, ""));
    let f: Vec<&str> = about.splitn(12, '\x1f').collect();
    let get = |i: usize| f.get(i).copied().unwrap_or("");
    let message = get(11).trim_end().to_string();
    let (subject, description) = match message.find('\n') {
        Some(i) => (message[..i].to_string(), message[i + 1..].trim_start_matches('\n').to_string()),
        None => (message.clone(), String::new()),
    };
    let parents: Vec<String> = if get(1).is_empty() { vec![] } else { get(1).split(' ').map(String::from).collect() };
    let base = match parents.first() {
        Some(p) => p.clone(),
        None => empty_tree(root)?,
    };
    let h = get(0).to_string();
    let mut files = parse_name_status(changed.trim_start_matches('\n'));
    // A stash keeps untracked files in a third parent: list them too.
    let is_stash = parents.len() == 3 && (subject.starts_with("WIP on ") || subject.starts_with("On "));
    if is_stash {
        if let Ok(list) = out(root, &["ls-tree", "-r", "-z", "--name-only", &format!("{h}^3")]) {
            let et = empty_tree(root)?;
            for p in list.split('\0').filter(|x| !x.is_empty()) {
                files.push(json!({ "status": "A", "path": p, "untracked": true, "hash": format!("{h}^3"), "base": et }));
            }
        }
    }
    let signature = match get(8) {
        "" | "N" => Value::Null,
        code => json!({ "status": code, "signer": get(9), "key": get(10) }),
    };
    Ok(json!({
        "hash": h, "parents": parents, "author": get(2), "email": get(3), "time": get(4).parse::<i64>().unwrap_or(0),
        "committer": get(5), "committerEmail": get(6), "committerTime": get(7).parse::<i64>().unwrap_or(0),
        "subject": subject, "description": description, "files": files, "base": base, "stash": is_stash, "signature": signature,
    }))
}

/// The whole messages of several commits, in the order asked for.
pub fn commit_messages(root: &Path, hashes: &[String]) -> R<Value> {
    if hashes.is_empty() {
        return Ok(json!([]));
    }
    let mut args: Vec<String> = ["show", "-s", "-z", "--format=%H%x1f%B"].map(String::from).to_vec();
    args.extend(hashes.iter().cloned());
    args.push("--".into());
    let s = out(root, &args)?;
    let of: HashMap<&str, &str> = s.split('\0').filter_map(|r| r.trim_start_matches('\n').split_once('\x1f')).collect();
    let list = hashes.iter().map(|h| {
        let message = of.get(h.as_str()).ok_or_else(|| GitError::msg(format!("Commit {} wasn’t found.", h.chars().take(7).collect::<String>())))?.trim_end();
        Ok(json!({ "hash": h, "subject": message.lines().next().unwrap_or(""), "message": message }))
    });
    Ok(Value::Array(list.collect::<R<Vec<Value>>>()?))
}

const MAX_DIFF_BYTES: usize = 4 * 1024 * 1024;
const MAX_BLOB_BYTES: usize = 25 * 1024 * 1024;

fn s<'a>(v: &'a Value, k: &str) -> Option<&'a str> {
    v.get(k).and_then(|x| x.as_str()).filter(|x| !x.is_empty())
}

/// A file's diff. Between two commits it's always the same, so those are kept.
pub fn diff(root: &Path, spec: &Value) -> R<Value> {
    let fixed = |k: &str| s(spec, k).map_or(true, cache::is_hash);
    if s(spec, "kind") == Some("commit") && s(spec, "hash").is_some() && fixed("hash") && fixed("base") {
        let part = |k: &str| spec[k].to_string();
        let key = format!("diff {} {} {} {} {} {}", part("hash"), part("base"), part("path"), part("origPath"), part("ignoreWhitespace"), part("context"));
        return cache::kept(root, &key, |_| true, || read_diff(root, spec));
    }
    read_diff(root, spec)
}

fn read_diff(root: &Path, spec: &Value) -> R<Value> {
    let kind = s(spec, "kind").unwrap_or("");
    let p = s(spec, "path").unwrap_or("");
    let orig = s(spec, "origPath");
    let mut paths: Vec<String> = vec![];
    if let Some(o) = orig {
        if o != p {
            paths.push(o.into());
        }
    }
    paths.push(p.into());
    let mut base_args: Vec<String> = vec!["diff".into(), "--no-color".into(), "--no-ext-diff".into()];
    if spec.get("ignoreWhitespace").and_then(|v| v.as_bool()).unwrap_or(false) {
        base_args.push("-w".into());
    }
    if let Some(n) = spec.get("context").and_then(|v| v.as_u64()) {
        base_args.push(format!("-U{n}"));
    }
    let with = |extra: &[&str], paths: &[String]| -> Vec<String> {
        let mut a = base_args.clone();
        a.extend(extra.iter().map(|s| s.to_string()));
        a.push("--".into());
        a.extend(paths.iter().cloned());
        a
    };
    let r = match kind {
        "unstaged" => {
            if spec.get("untracked").and_then(|v| v.as_bool()).unwrap_or(false) {
                out_ok(root, &with(&["--no-index"], &["/dev/null".into(), p.into()]), &[0, 1])?
            } else {
                out_ok(root, &with(&[], &paths), &[0])?
            }
        }
        "staged" => out_ok(root, &with(&["--cached", "-M"], &paths), &[0])?,
        "commit" => {
            let b = match s(spec, "base") {
                Some(b) => b.to_string(),
                None => empty_tree(root)?,
            };
            let h = s(spec, "hash").unwrap_or("HEAD");
            out_ok(root, &with(&["-M", &b, h], &paths), &[0])?
        }
        "worktree" => {
            let b = s(spec, "base").unwrap_or("HEAD");
            out_ok(root, &with(&["-M", b], &paths), &[0])?
        }
        "conflict" => {
            let full = safe_join(root, p)?;
            let bytes = std::fs::read(&full)?;
            let text = if bytes.len() > MAX_DIFF_BYTES { String::new() } else { String::from_utf8_lossy(&bytes).into_owned() };
            return Ok(json!({ "text": text, "conflict": true }));
        }
        _ => return Err(GitError::msg(format!("Unknown diff kind {kind}"))),
    };
    if r.stdout.len() > MAX_DIFF_BYTES {
        return Ok(json!({ "text": "", "tooLarge": true }));
    }
    Ok(json!({ "text": r.stdout }))
}

/// Several blobs with two gits, however many there are: one for their sizes, one for what's in
/// them. `None` for one that isn't there, empty for one too big to show.
fn blobs_at(root: &Path, specs: &[String]) -> Vec<Option<Vec<u8>>> {
    // they're asked for one to a line, so a name with a line break in it goes on its own
    if specs.iter().any(|s| s.contains('\n')) {
        return specs.iter().map(|s| single_blob(root, s)).collect();
    }
    let ask = |list: &[&String], how: &str| {
        let input: String = list.iter().map(|s| format!("{s}\n")).collect();
        run_raw(root, &["cat-file", how], Opts { input: Some(input.into_bytes()), ..Default::default() }).map(|r| r.stdout).unwrap_or_default()
    };
    let all: Vec<&String> = specs.iter().collect();
    let sizes = ask(&all, "--batch-check");
    let sizes = String::from_utf8_lossy(&sizes).into_owned();
    // "<hash> blob <size>", or "<what was asked> missing"
    let sizes: Vec<Option<usize>> = sizes.lines().map(|l| l.rsplit_once(" blob ").and_then(|(_, n)| n.parse().ok())).collect();
    if sizes.len() != specs.len() {
        return specs.iter().map(|s| single_blob(root, s)).collect();
    }
    let wanted: Vec<&String> = specs.iter().zip(&sizes).filter(|(_, n)| n.is_some_and(|n| n <= MAX_BLOB_BYTES)).map(|(s, _)| s).collect();
    let text = if wanted.is_empty() { vec![] } else { ask(&wanted, "--batch") };
    let mut at = 0;
    sizes
        .into_iter()
        .map(|size| {
            let size = size?;
            if size > MAX_BLOB_BYTES {
                return Some(Vec::new());
            }
            // a header line, the bytes, a line break
            let start = at + text.get(at..)?.iter().position(|&b| b == b'\n')? + 1;
            at = start + size + 1;
            text.get(start..start + size).map(<[u8]>::to_vec)
        })
        .collect()
}

fn blob_at(root: &Path, spec: &str) -> Option<Vec<u8>> {
    blobs_at(root, &[spec.to_string()]).pop().flatten()
}

fn single_blob(root: &Path, spec: &str) -> Option<Vec<u8>> {
    let size = out(root, &["cat-file", "-s", spec]).ok()?.trim().parse::<usize>().ok()?;
    if size > MAX_BLOB_BYTES {
        return Some(Vec::new());
    }
    run_raw(root, &["cat-file", "blob", spec], Opts::default()).ok().map(|r| r.stdout)
}

fn blob_value(bytes: Option<Vec<u8>>) -> Value {
    use base64::Engine;
    match bytes {
        None => Value::Null,
        Some(b) => {
            let lfs = lfs_pointer(&b);
            json!({ "size": b.len(), "data": if b.len() <= MAX_BLOB_BYTES { base64::engine::general_purpose::STANDARD.encode(&b) } else { String::new() }, "lfs": lfs })
        }
    }
}

/// The oid and size when a blob is a Git LFS pointer rather than the file itself.
pub fn lfs_pointer(b: &[u8]) -> Value {
    if b.len() > 1024 || !b.starts_with(b"version https://git-lfs.github.com/spec/") {
        return Value::Null;
    }
    let t = String::from_utf8_lossy(b);
    let oid = t.lines().find_map(|l| l.strip_prefix("oid sha256:")).unwrap_or("");
    let size = t.lines().find_map(|l| l.strip_prefix("size ")).and_then(|s| s.trim().parse::<u64>().ok()).unwrap_or(0);
    json!({ "oid": oid, "size": size })
}

/// Both sides of a file (as base64) for image and binary diffs.
pub fn blob_pair(root: &Path, spec: &Value) -> R<Value> {
    let kind = s(spec, "kind").unwrap_or("");
    let p = s(spec, "path").unwrap_or("");
    let orig = s(spec, "origPath").unwrap_or(p);
    let status = s(spec, "status").unwrap_or("M");
    let working = || -> Option<Vec<u8>> {
        let full = safe_join(root, p).ok()?;
        let meta = std::fs::metadata(&full).ok()?;
        if meta.len() as usize > MAX_BLOB_BYTES {
            return Some(Vec::new());
        }
        std::fs::read(full).ok()
    };
    // where each side is: in git (by name), in the folder, or nowhere
    enum At {
        Git(String),
        Folder,
        Nowhere,
    }
    let unless = |gone: bool, at: At| if gone { At::Nowhere } else { at };
    let (old, new) = match kind {
        "unstaged" => {
            let untracked = spec.get("untracked").and_then(|v| v.as_bool()).unwrap_or(false) || status == "?";
            (unless(untracked, At::Git(format!(":{p}"))), unless(status == "D", At::Folder))
        }
        "staged" => (unless(status == "A", At::Git(format!("HEAD:{orig}"))), unless(status == "D", At::Git(format!(":{p}")))),
        "commit" => {
            let h = s(spec, "hash").unwrap_or("HEAD");
            let old = s(spec, "base").map(|b| At::Git(format!("{b}:{orig}"))).unwrap_or(At::Nowhere);
            (unless(status == "A", old), unless(status == "D", At::Git(format!("{h}:{p}"))))
        }
        "worktree" => (At::Git(format!("{}:{orig}", s(spec, "base").unwrap_or("HEAD"))), unless(status == "D", At::Folder)),
        _ => return Err(GitError::msg(format!("Unknown diff kind {kind}"))),
    };
    let names: Vec<String> = [&old, &new].into_iter().filter_map(|a| if let At::Git(n) = a { Some(n.clone()) } else { None }).collect();
    let mut from_git = blobs_at(root, &names).into_iter();
    let mut read = |at: At| match at {
        At::Git(_) => from_git.next().flatten(),
        At::Folder => working(),
        At::Nowhere => None,
    };
    let (old, new) = (read(old), read(new));
    Ok(json!({ "old": blob_value(old), "new": blob_value(new) }))
}

// ---------------------------------------------------------------- conflicts

/// The three versions of a conflicted file and the working copy with its markers.
pub fn conflict_file(root: &Path, path: &str) -> R<Value> {
    let specs: Vec<String> = (1..=3).map(|stage| format!(":{stage}:{path}")).collect();
    let (mut sides, labels) = std::thread::scope(|s| {
        let l = s.spawn(|| conflict_labels(root));
        (blobs_at(root, &specs).into_iter(), l.join().unwrap())
    });
    let mut text = || -> Value {
        match sides.next().flatten() {
            Some(b) => {
                if b.iter().take(8000).any(|&c| c == 0) {
                    json!({ "binary": true, "size": b.len() })
                } else {
                    json!(String::from_utf8_lossy(&b))
                }
            }
            None => Value::Null,
        }
    };
    let full = safe_join(root, path)?;
    let working = match std::fs::read(&full) {
        Ok(b) => {
            if b.iter().take(8000).any(|&c| c == 0) {
                json!({ "binary": true, "size": b.len() })
            } else if b.len() > MAX_DIFF_BYTES {
                json!({ "tooLarge": true, "size": b.len() })
            } else {
                json!(String::from_utf8_lossy(&b))
            }
        }
        Err(_) => Value::Null,
    };
    Ok(json!({ "path": path, "base": text(), "ours": text(), "theirs": text(), "working": working, "labels": labels? }))
}

fn subject_of(root: &Path, rev: &str) -> Option<String> {
    out(root, &["log", "-1", "--format=%s", rev, "--"]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn short_name(root: &Path, rev: &str) -> String {
    out(root, &["name-rev", "--name-only", "--no-undefined", "--exclude=refs/tags/*", rev]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && !s.contains('~') && !s.contains('^')).unwrap_or_else(|| rev.chars().take(7).collect())
}

/// What "ours" and "theirs" mean for the operation in progress, in words.
pub fn conflict_labels(root: &Path) -> R<Value> {
    let dir = git_dir(root)?;
    let branch = out(root, &["symbolic-ref", "--short", "-q", "HEAD"]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let head_label = branch.clone().unwrap_or_else(|| "HEAD".into());
    let v = match repo_state(&dir) {
        Some("merge") => {
            let theirs = std::fs::read_to_string(dir.join("MERGE_HEAD")).ok().map(|s| s.lines().next().unwrap_or("").to_string()).unwrap_or_default();
            let msg = read_git_file(&dir, "MERGE_MSG").unwrap_or_default();
            static MERGED_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"Merge (?:remote-tracking )?branch '([^']+)'").unwrap());
            let name = MERGED_RE.captures(&msg).map(|c| c[1].to_string()).unwrap_or_else(|| short_name(root, &theirs));
            json!({ "state": "merge", "ours": head_label, "oursHint": "your branch", "theirs": name, "theirsHint": "being merged in" })
        }
        Some("rebase") => {
            let base = if dir.join("rebase-merge").exists() { dir.join("rebase-merge") } else { dir.join("rebase-apply") };
            let onto = std::fs::read_to_string(base.join("onto")).ok().map(|s| s.trim().to_string()).unwrap_or_default();
            let branch = std::fs::read_to_string(base.join("head-name")).ok().map(|s| s.trim().trim_start_matches("refs/heads/").to_string()).unwrap_or_else(|| "your branch".into());
            let commit = std::fs::read_to_string(dir.join("REBASE_HEAD")).ok().map(|s| s.trim().to_string()).unwrap_or_default();
            json!({ "state": "rebase", "ours": short_name(root, &onto), "oursHint": "the base you're rebasing onto", "theirs": subject_of(root, &commit).unwrap_or_else(|| branch.clone()), "theirsHint": format!("your commit from {branch}") })
        }
        Some(st @ ("cherry-pick" | "revert")) => {
            let file = if st == "revert" { "REVERT_HEAD" } else { "CHERRY_PICK_HEAD" };
            let h = std::fs::read_to_string(dir.join(file)).ok().map(|s| s.trim().to_string()).unwrap_or_default();
            json!({ "state": st, "ours": head_label, "oursHint": "your branch", "theirs": subject_of(root, &h).unwrap_or_else(|| h.chars().take(7).collect()), "theirsHint": if st == "revert" { "the undo of this commit" } else { "the commit being picked" } })
        }
        Some("am") => json!({ "state": "am", "ours": head_label, "oursHint": "your branch", "theirs": "Patch", "theirsHint": "the patch being applied" }),
        _ => json!({ "state": null, "ours": head_label, "oursHint": "your branch", "theirs": "Stash or patch", "theirsHint": "the changes being applied" }),
    };
    Ok(v)
}

// ---------------------------------------------------------------- history, blame, reflog, search

pub fn file_history(root: &Path, path: &str, limit: usize) -> R<Value> {
    let r = out_ok(
        root,
        &["log", "--follow", "-M", &format!("-n{limit}"), "--format=%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f", "--name-status", "-z", "--", path],
        &[0, 128],
    )?;
    let mut list = vec![];
    for rec in r.stdout.split('\x1e').filter(|x| !x.trim_matches(['\n', '\0']).is_empty()) {
        let mut f = rec.splitn(7, '\x1f');
        let hash = f.next().unwrap_or("").to_string();
        let parents = f.next().unwrap_or("");
        let author = f.next().unwrap_or("");
        let email = f.next().unwrap_or("");
        let time = f.next().unwrap_or("0").parse::<i64>().unwrap_or(0);
        let subject = f.next().unwrap_or("");
        let names = f.next().unwrap_or("").trim_start_matches(['\n', '\0']);
        let files = parse_name_status(names);
        let file = files.last().cloned().unwrap_or(json!({ "status": "M", "path": path }));
        list.push(json!({
            "hash": hash, "parents": if parents.is_empty() { vec![] } else { parents.split(' ').collect::<Vec<_>>() },
            "author": author, "email": email, "time": time, "subject": subject,
            "status": file["status"], "path": file["path"], "origPath": file.get("origPath").cloned().unwrap_or(Value::Null),
        }));
    }
    Ok(Value::Array(list))
}

/// Who last changed each line. At a commit that never changes, and it's slow to work out, so it's kept.
pub fn blame(root: &Path, path: &str, rev: Option<&str>) -> R<Value> {
    match rev.filter(|r| cache::is_hash(r)) {
        Some(r) => cache::kept(root, &format!("blame {r} {path}"), |_| true, || read_blame(root, path, rev)),
        None => read_blame(root, path, rev),
    }
}

fn read_blame(root: &Path, path: &str, rev: Option<&str>) -> R<Value> {
    let mut args: Vec<String> = vec!["blame".into(), "--porcelain".into(), "-M".into(), "-C".into()];
    if let Some(r) = rev {
        args.push(r.into());
    }
    args.push("--".into());
    args.push(path.into());
    let text = out(root, &args)?;
    let mut lines: Vec<Value> = vec![];
    let mut commits = Map::new();
    let mut cur_hash = String::new();
    let mut cur: Map<String, Value> = Map::new();
    let mut orig_line = 0i64;
    let mut it = text.lines();
    while let Some(line) = it.next() {
        if let Some(code) = line.strip_prefix('\t') {
            if !commits.contains_key(&cur_hash) {
                commits.insert(cur_hash.clone(), Value::Object(std::mem::take(&mut cur)));
            } else {
                cur.clear();
            }
            lines.push(json!({ "hash": cur_hash, "origLine": orig_line, "text": code }));
            continue;
        }
        let mut parts = line.split(' ');
        let first = parts.next().unwrap_or("");
        if first.len() == 40 && first.chars().all(|c| c.is_ascii_hexdigit()) {
            cur_hash = first.to_string();
            orig_line = parts.next().and_then(|x| x.parse().ok()).unwrap_or(0);
            continue;
        }
        let rest = line.splitn(2, ' ').nth(1).unwrap_or("");
        match first {
            "author" => {
                cur.insert("author".into(), json!(rest));
            }
            "author-mail" => {
                cur.insert("email".into(), json!(rest.trim_start_matches('<').trim_end_matches('>')));
            }
            "author-time" => {
                cur.insert("time".into(), json!(rest.parse::<i64>().unwrap_or(0)));
            }
            "summary" => {
                cur.insert("summary".into(), json!(rest));
            }
            "previous" => {
                let mut p = rest.splitn(2, ' ');
                cur.insert("previous".into(), json!(p.next()));
                cur.insert("previousPath".into(), json!(p.next()));
            }
            "filename" => {
                cur.insert("filename".into(), json!(rest));
            }
            "boundary" => {
                cur.insert("boundary".into(), json!(true));
            }
            _ => {}
        }
    }
    Ok(json!({ "path": path, "rev": rev, "lines": lines, "commits": commits }))
}

/// HEAD's steps, newest first. With `--date=unix` git writes each step's own time in its
/// selector, `HEAD@{1798269568}`; `%ct` would be the date of the commit it went to.
pub fn reflog(root: &Path, limit: usize) -> R<Value> {
    let r = out_ok(root, &["reflog", "show", "--date=unix", &format!("-n{limit}"), "--format=%H%x1f%gd%x1f%gs%x1f%s", "HEAD", "--"], &[0, 128])?;
    let mut list = vec![];
    if r.code == 0 {
        for line in r.stdout.lines() {
            let f: Vec<&str> = line.split('\x1f').collect();
            if f.len() < 4 {
                continue;
            }
            let time = f[1].rsplit_once("@{").and_then(|(_, t)| t.trim_end_matches('}').parse::<i64>().ok()).unwrap_or(0);
            list.push(json!({ "hash": f[0], "action": f[2], "time": time, "subject": f[3] }));
        }
    }
    Ok(Value::Array(list))
}

/// Hashes of commits that match: message, author, changed text (-S) or a path.
pub fn search_commits(root: &Path, query: &Value) -> R<Value> {
    let text = s(query, "text").unwrap_or("");
    let mode = s(query, "mode").unwrap_or("message");
    if text.trim().is_empty() {
        return Ok(json!([]));
    }
    let mut args: Vec<String> = vec!["log".into(), "--all".into(), "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s".into(), "-n1000".into()];
    match mode {
        "author" => {
            args.push(format!("--author={text}"));
            args.push("-i".into());
        }
        // Any added or removed line containing the text (-G), with the text taken literally.
        "content" => args.push(format!("-G{}", text.chars().map(|c| if ".[]()*+?{}|^$\\".contains(c) { format!("\\{c}") } else { c.to_string() }).collect::<String>())),
        "path" => {}
        _ => {
            args.push(format!("--grep={text}"));
            args.push("-i".into());
            args.push("--fixed-strings".into());
        }
    }
    args.push("--".into());
    if mode == "path" {
        args.push(format!(":(glob,icase)**/*{}*", text.replace(['[', ']', '*', '?'], "")));
    }
    let r = out_ok(root, &args, &[0, 128])?;
    let list = r
        .stdout
        .lines()
        .filter(|l| !l.is_empty())
        .map(|l| {
            let f: Vec<&str> = l.splitn(6, '\x1f').collect();
            let g = |i: usize| f.get(i).copied().unwrap_or("");
            json!({ "hash": g(0), "parents": if g(1).is_empty() { vec![] } else { g(1).split(' ').collect::<Vec<_>>() }, "author": g(2), "email": g(3), "time": g(4).parse::<i64>().unwrap_or(0), "subject": g(5) })
        })
        .collect();
    Ok(Value::Array(list))
}

/// Files at a commit, for browsing the whole tree.
pub fn tree_files(root: &Path, rev: &str) -> R<Value> {
    if cache::is_hash(rev) {
        return cache::kept(root, &format!("tree {rev}"), |_| true, || read_tree(root, rev));
    }
    read_tree(root, rev)
}

fn read_tree(root: &Path, rev: &str) -> R<Value> {
    let s = out(root, &["ls-tree", "-r", "-z", "--long", rev])?;
    let mut list = vec![];
    for rec in s.split('\0').filter(|x| !x.is_empty()) {
        let Some((meta, path)) = rec.split_once('\t') else { continue };
        let m: Vec<&str> = meta.split_whitespace().collect();
        list.push(json!({ "path": path, "mode": m.first(), "type": m.get(1), "hash": m.get(2), "size": m.get(3).and_then(|x| x.parse::<u64>().ok()) }));
    }
    Ok(Value::Array(list))
}

/// One file's text at a revision (for the file viewer).
pub fn file_at(root: &Path, rev: &str, path: &str) -> R<Value> {
    let b = blob_at(root, &format!("{rev}:{path}")).ok_or_else(|| GitError::msg("That file isn’t in this commit."))?;
    if b.iter().take(8000).any(|&c| c == 0) {
        return Ok(json!({ "binary": true, "size": b.len(), "blob": blob_value(Some(b)) }));
    }
    Ok(json!({ "text": String::from_utf8_lossy(&b), "size": b.len() }))
}

/// A setting's name as git lists it: the part in the middle keeps its capitals, the rest hasn't any.
fn config_name(key: &str) -> String {
    match (key.find('.'), key.rfind('.')) {
        (Some(a), Some(b)) if a != b => format!("{}{}{}", key[..a].to_lowercase(), &key[a..b], key[b..].to_lowercase()),
        _ => key.to_lowercase(),
    }
}

/// Several settings (`name`, `global:name` or `local:name`), with one git for each place they're
/// asked from rather than one for each setting.
pub fn get_config(root: Option<&Path>, keys: &[String]) -> R<Value> {
    let cwd = root.map(|p| p.to_path_buf()).unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")));
    let mut places: HashMap<Option<&str>, HashMap<String, String>> = HashMap::new();
    let mut m = Map::new();
    for k in keys {
        let (scope, key) = match k.split_once(':') {
            Some((s, k)) => (Some(s), k),
            None => (None, k.as_str()),
        };
        let all = places.entry(scope).or_insert_with(|| {
            let args: &[&str] = match scope {
                Some("global") => &["config", "--global", "--list", "-z"],
                Some("local") => &["config", "--local", "--list", "-z"],
                _ => &["config", "--list", "-z"],
            };
            let text = out_ok(&cwd, args, &[0, 1, 128]).ok().filter(|r| r.code == 0).map(|r| r.stdout).unwrap_or_default();
            // one given twice counts the last time, as it does for git
            text.split('\0').filter(|r| !r.is_empty()).map(|r| r.split_once('\n').unwrap_or((r, ""))).map(|(k, v)| (k.to_string(), v.trim().to_string())).collect()
        });
        m.insert(k.clone(), all.get(&config_name(key)).cloned().map(Value::from).unwrap_or(Value::Null));
    }
    Ok(Value::Object(m))
}
