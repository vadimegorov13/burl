//! The git layer against real repositories made in a temporary folder.
//! Ported from the Electron version's tests, plus the features added since.

use burl_lib::git::{read, write};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn sh(cwd: &Path, args: &[&str]) -> String {
    let o = Command::new("git").args(args).current_dir(cwd).env("GIT_EDITOR", "true").output().unwrap();
    assert!(o.status.success(), "git {:?} failed: {}", args, String::from_utf8_lossy(&o.stderr));
    String::from_utf8_lossy(&o.stdout).trim().to_string()
}

fn write_file(root: &Path, rel: &str, text: &str) {
    let p = root.join(rel);
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, text).unwrap();
}

fn read_file(root: &Path, rel: &str) -> String {
    fs::read_to_string(root.join(rel)).unwrap()
}

struct Tmp(PathBuf);
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// The same git settings on every machine: none of the developer's own (signing,
/// hooks, templates) and none of the system's (Git for Windows turns on
/// core.autocrlf, which would change every line ending these tests check).
fn hermetic_git() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let dir = std::env::temp_dir().join(format!("burl-test-config-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let cfg = dir.join("gitconfig");
        fs::write(
            &cfg,
            "[user]\n\tname = Test User\n\temail = test@example.com\n[core]\n\tautocrlf = false\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n[protocol \"file\"]\n\tallow = always\n",
        )
        .unwrap();
        std::env::set_var("GIT_CONFIG_GLOBAL", &cfg);
        std::env::set_var("GIT_CONFIG_NOSYSTEM", "1");
    });
}

/// The real path, in the form git prints it back (Windows: no `\\?\` prefix).
fn canon(p: impl AsRef<Path>) -> PathBuf {
    let c = fs::canonicalize(p).unwrap();
    match c.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(rest) if cfg!(windows) => PathBuf::from(rest),
        _ => c,
    }
}

/// Paths as text, compared the same whichever slash they use.
fn same_path(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.replace('\\', "/").eq_ignore_ascii_case(&b.replace('\\', "/"))
    } else {
        a == b
    }
}

fn tmp() -> Tmp {
    hermetic_git();
    let d = tempfile::Builder::new().prefix("burl-test-").tempdir().unwrap().keep();
    Tmp(canon(d))
}

fn make_repo(base: &Path, name: &str) -> PathBuf {
    let dir = base.join(name);
    fs::create_dir_all(&dir).unwrap();
    sh(&dir, &["init", "-q", "-b", "main"]);
    sh(&dir, &["config", "user.name", "Test User"]);
    sh(&dir, &["config", "user.email", "test@example.com"]);
    sh(&dir, &["config", "commit.gpgsign", "false"]);
    canon(dir)
}

fn snap(root: &Path) -> Value {
    read::snapshot(root, 1500, &read::GraphFilter::default(), None).unwrap()
}

fn paths(list: &Value) -> Vec<String> {
    let mut v: Vec<String> = list.as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap().to_string()).collect();
    v.sort();
    v
}

fn subjects(root: &Path) -> Vec<String> {
    sh(root, &["log", "--format=%s"]).lines().map(String::from).collect()
}

#[test]
fn empty_repository_snapshot() {
    let t = tmp();
    let root = make_repo(&t.0, "empty");
    let found = read::repo_root(root.to_str().unwrap()).unwrap();
    assert!(same_path(&found, root.to_str().unwrap()), "{found} is {}", root.display());
    let s = snap(&root);
    assert!(s["head"].is_null());
    assert_eq!(s["commits"], json!([]));
    assert_eq!(s["branch"], "main");
    write_file(&root, "a.txt", "hello\n");
    assert_eq!(snap(&root)["status"]["unstaged"], json!([{ "path": "a.txt", "status": "?" }]));
    write::stage(&root, &["a.txt".into()]).unwrap();
    assert_eq!(read::status_value(&root).unwrap()["staged"], json!([{ "path": "a.txt", "status": "A" }]));
    write::unstage(&root, &["a.txt".into()]).unwrap(); // no HEAD yet: rm --cached
    assert_eq!(read::status_value(&root).unwrap()["staged"], json!([]));
    write::stage(&root, &[]).unwrap();
    write::commit(&root, "first commit", &json!({})).unwrap();
    let s = snap(&root);
    assert_eq!(s["commits"].as_array().unwrap().len(), 1);
    assert_eq!(s["commits"][0]["subject"], "first commit");
    assert_eq!(s["refs"]["local"][0]["name"], "main");
    assert_eq!(s["refs"]["local"][0]["isHead"], true);
    assert!(read::repo_root(t.0.join("nope").to_str().unwrap()).is_err());
}

#[test]
fn branches_merges_details_diffs_staging_stash() {
    let t = tmp();
    let root = make_repo(&t.0, "graph");
    write_file(&root, "file.txt", "one\ntwo\nthree\n");
    write_file(&root, "name with spaces.txt", "x\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "initial"]);
    sh(&root, &["checkout", "-q", "-b", "feature/login"]);
    write_file(&root, "file.txt", "one\ntwo changed\nthree\n");
    sh(&root, &["commit", "-q", "-am", "change two"]);
    sh(&root, &["checkout", "-q", "main"]);
    write_file(&root, "other.txt", "other\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "add other"]);
    let m = write::merge(&root, "feature/login", &json!({ "noFf": true })).unwrap();
    assert_eq!(m["conflicts"], false);
    sh(&root, &["tag", "-a", "v1.0", "-m", "release"]);
    sh(&root, &["mv", "other.txt", "renamed.txt"]);
    sh(&root, &["commit", "-q", "-m", "rename"]);

    let s = snap(&root);
    let commits = s["commits"].as_array().unwrap();
    assert_eq!(commits.len(), 5);
    let merge = commits.iter().find(|c| c["parents"].as_array().unwrap().len() == 2).expect("merge commit");
    let mut names: Vec<&str> = s["refs"]["local"].as_array().unwrap().iter().map(|b| b["name"].as_str().unwrap()).collect();
    names.sort();
    assert_eq!(names, ["feature/login", "main"]);
    assert_eq!(s["refs"]["tags"][0]["name"], "v1.0");
    assert_eq!(s["refs"]["tags"][0]["hash"], merge["hash"], "annotated tag points at the commit");

    let top = read::commit_details(&root, commits[0]["hash"].as_str().unwrap()).unwrap();
    assert_eq!(top["subject"], "rename");
    assert_eq!(top["files"], json!([{ "status": "R", "origPath": "other.txt", "path": "renamed.txt" }]));
    assert!(top["signature"].is_null());

    let first = commits.last().unwrap();
    let d0 = read::commit_details(&root, first["hash"].as_str().unwrap()).unwrap();
    assert_eq!(d0["parents"], json!([]));
    assert_eq!(d0["files"].as_array().unwrap().len(), 2);
    let df = read::diff(&root, &json!({ "kind": "commit", "path": "file.txt", "hash": d0["hash"], "base": d0["base"] })).unwrap();
    assert!(df["text"].as_str().unwrap().contains("+one"));

    // Working-tree changes
    write_file(&root, "file.txt", "one\ntwo changed\nthree\nfour\n");
    write_file(&root, "name with spaces.txt", "y\n");
    write_file(&root, "new dir/new file.txt", "n\n");
    let st = read::status_value(&root).unwrap();
    assert_eq!(paths(&st["unstaged"]), ["file.txt", "name with spaces.txt", "new dir/new file.txt"]);
    let du = read::diff(&root, &json!({ "kind": "unstaged", "path": "new dir/new file.txt", "untracked": true })).unwrap();
    assert!(du["text"].as_str().unwrap().contains("+n"));
    let dm = read::diff(&root, &json!({ "kind": "unstaged", "path": "file.txt" })).unwrap();
    assert!(dm["text"].as_str().unwrap().contains("+four"));

    // Hunk staging with git apply --cached, and back
    write::apply_patch(&root, dm["text"].as_str().unwrap(), true, false).unwrap();
    assert!(read::status_value(&root).unwrap()["staged"].as_array().unwrap().iter().any(|f| f["path"] == "file.txt"));
    let ds = read::diff(&root, &json!({ "kind": "staged", "path": "file.txt" })).unwrap();
    write::apply_patch(&root, ds["text"].as_str().unwrap(), true, true).unwrap();
    assert!(!read::status_value(&root).unwrap()["staged"].as_array().unwrap().iter().any(|f| f["path"] == "file.txt"));

    // Discard keeps a backup that puts the files back
    let backups = t.0.join("backups");
    let r = write::discard(&root, &[json!({ "path": "name with spaces.txt", "status": "M" }), json!({ "path": "new dir/new file.txt", "status": "?" })], Some(&backups)).unwrap();
    assert_eq!(paths(&read::status_value(&root).unwrap()["unstaged"]), ["file.txt"]);
    write::restore_backup(&root, &backups, r["backup"].as_str().unwrap(), false).unwrap();
    assert_eq!(read_file(&root, "name with spaces.txt"), "y\n");
    assert_eq!(read_file(&root, "new dir/new file.txt"), "n\n");
    write::discard(&root, &[json!({ "path": "name with spaces.txt", "status": "M" }), json!({ "path": "new dir/new file.txt", "status": "?" })], None).unwrap();

    // Stash round trip, then a stash of one file only
    write::stash_save(&root, Some("my stash"), &json!({})).unwrap();
    assert_eq!(read::status_value(&root).unwrap()["unstaged"], json!([]));
    let stl = read::stashes(&root).unwrap();
    assert_eq!(stl.as_array().unwrap().len(), 1);
    assert!(stl[0]["subject"].as_str().unwrap().contains("my stash"));
    assert_eq!(write::stash_pop(&root, stl[0]["ref"].as_str().unwrap()).unwrap()["conflicts"], false);
    write_file(&root, "notes.md", "keep me\n");
    write::stash_save(&root, Some("only file"), &json!({ "paths": ["file.txt"] })).unwrap();
    assert_eq!(paths(&read::status_value(&root).unwrap()["unstaged"]), ["notes.md"]);
    let only = read::stashes(&root).unwrap();
    let hash = only[0]["hash"].as_str().unwrap().to_string();
    write::stash_drop(&root, "stash@{0}").unwrap();
    write::stash_store(&root, &hash, "On main: only file").unwrap(); // undo the drop
    assert_eq!(read::stashes(&root).unwrap().as_array().unwrap().len(), 1);
    write::stash_pop(&root, "stash@{0}").unwrap();
    fs::remove_file(root.join("notes.md")).unwrap();

    // Branch create / rename / delete / restore / fast-forward
    write::create_branch(&root, "topic", None, false).unwrap();
    write::rename_branch(&root, "topic", "topic2").unwrap();
    let h = sh(&root, &["rev-parse", "topic2"]);
    write::delete_branch(&root, "topic2", false).unwrap();
    write::restore_branch(&root, "topic2", &h).unwrap();
    assert_eq!(sh(&root, &["rev-parse", "topic2"]), h);
    let local = |s: &Value, n: &str| s["refs"]["local"].as_array().unwrap().iter().find(|b| b["name"] == n).unwrap()["hash"].clone();
    let before = local(&snap(&root), "feature/login");
    write::fast_forward(&root, "feature/login", "main").unwrap();
    assert_ne!(before, local(&snap(&root), "feature/login"));
    let e = write::fast_forward(&root, "main", before.as_str().unwrap()).unwrap_err();
    assert!(e.message.contains("diverged"));
}

fn conflict_repo(base: &Path) -> PathBuf {
    let root = make_repo(base, "conflict");
    write_file(&root, "c.txt", "top\nbase\nbottom\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "base"]);
    sh(&root, &["checkout", "-q", "-b", "other"]);
    write_file(&root, "c.txt", "top\ntheirs\nbottom\n");
    sh(&root, &["commit", "-q", "-am", "theirs"]);
    sh(&root, &["checkout", "-q", "main"]);
    write_file(&root, "c.txt", "top\nours\nbottom\n");
    sh(&root, &["commit", "-q", "-am", "ours"]);
    root
}

#[test]
fn merge_conflicts_reported_and_resolvable() {
    let t = tmp();
    let root = conflict_repo(&t.0);
    let r = write::merge(&root, "other", &json!({})).unwrap();
    assert_eq!(r["conflicts"], true);
    let s = snap(&root);
    assert_eq!(s["state"], "merge");
    assert_eq!(s["status"]["conflicted"].as_array().unwrap().len(), 1);
    assert!(s["mergeMessage"].as_str().unwrap().contains("Merge branch 'other'"));
    let dc = read::diff(&root, &json!({ "kind": "conflict", "path": "c.txt" })).unwrap();
    assert!(dc["text"].as_str().unwrap().contains("<<<<<<<"));

    // The three versions for the conflict editor, with labels in words.
    let cf = read::conflict_file(&root, "c.txt").unwrap();
    assert_eq!(cf["base"], "top\nbase\nbottom\n");
    assert_eq!(cf["ours"], "top\nours\nbottom\n");
    assert_eq!(cf["theirs"], "top\ntheirs\nbottom\n");
    assert_eq!(cf["labels"]["ours"], "main");
    assert_eq!(cf["labels"]["theirs"], "other");

    // Save a hand-made resolution (both sides) and finish the merge.
    write::save_resolution(&root, "c.txt", "top\nours\ntheirs\nbottom\n", true).unwrap();
    assert_eq!(write::continue_operation(&root).unwrap()["conflicts"], false);
    assert!(snap(&root)["state"].is_null());
    assert_eq!(read_file(&root, "c.txt"), "top\nours\ntheirs\nbottom\n");
    let msg = sh(&root, &["log", "-1", "--format=%B"]);
    assert!(msg.starts_with("Merge branch 'other'") && !msg.contains("# Conflicts"), "{msg}");

    // Taking one side, and the abort path.
    sh(&root, &["checkout", "-q", "-b", "x", "HEAD~1"]);
    write_file(&root, "c.txt", "x\n");
    sh(&root, &["commit", "-q", "-am", "x"]);
    assert_eq!(write::merge(&root, "main", &json!({})).unwrap()["conflicts"], true);
    write::resolve_conflict(&root, "c.txt", Some("theirs"), false).unwrap();
    assert_eq!(read_file(&root, "c.txt"), "top\nours\ntheirs\nbottom\n");
    write::abort_operation(&root).unwrap();
    assert!(snap(&root)["state"].is_null());
}

#[test]
fn a_file_with_conflict_markers_is_not_marked_resolved_by_mistake() {
    let t = tmp();
    let root = conflict_repo(&t.0);
    let stopped = |file: &str| snap(&root)["status"]["conflicted"].as_array().unwrap().iter().any(|f| f["path"] == file);
    assert_eq!(write::merge(&root, "other", &json!({})).unwrap()["conflicts"], true);
    let e = write::resolve_conflict(&root, "c.txt", None, false).unwrap_err();
    assert_eq!(e.code, "MARKERS_LEFT");
    assert!(stopped("c.txt"), "nothing was staged");
    // The person says so: staged as it is.
    write::resolve_conflict(&root, "c.txt", None, true).unwrap();
    assert!(!stopped("c.txt"));
    write::abort_operation(&root).unwrap();
    // Edited by hand: a row of = or < in the text isn't a marker.
    assert_eq!(write::merge(&root, "other", &json!({})).unwrap()["conflicts"], true);
    write_file(&root, "c.txt", "Title\n=======\n<<<<<<<<<< arrows\n");
    write::resolve_conflict(&root, "c.txt", None, false).unwrap();
    assert!(!stopped("c.txt"));
    write::abort_operation(&root).unwrap();
    // Windows line ends, and a binary file that happens to hold the same bytes.
    assert_eq!(write::merge(&root, "other", &json!({})).unwrap()["conflicts"], true);
    write_file(&root, "c.txt", "a\r\n>>>>>>>\r\n");
    assert_eq!(write::resolve_conflict(&root, "c.txt", None, false).unwrap_err().code, "MARKERS_LEFT");
    write_file(&root, "c.txt", "\0\n<<<<<<< x\n");
    write::resolve_conflict(&root, "c.txt", None, false).unwrap();
}

#[test]
fn rebase_conflict_labels_and_delete_conflicts() {
    let t = tmp();
    let root = conflict_repo(&t.0);
    sh(&root, &["checkout", "-q", "other"]);
    let r = write::rebase(&root, "main", None).unwrap();
    assert_eq!(r["conflicts"], true);
    let s = snap(&root);
    assert_eq!(s["state"], "rebase");
    assert_eq!(s["rebase"]["branch"], "other");
    let labels = read::conflict_labels(&root).unwrap();
    assert_eq!(labels["state"], "rebase");
    assert_eq!(labels["theirs"], "theirs", "the commit being replayed, by its subject");
    write::abort_operation(&root).unwrap();

    // Modify/delete conflict: keep it deleted.
    sh(&root, &["checkout", "-q", "main"]);
    sh(&root, &["checkout", "-q", "-b", "deleter", "HEAD~1"]);
    sh(&root, &["rm", "-q", "c.txt"]);
    sh(&root, &["commit", "-q", "-m", "delete c"]);
    assert_eq!(write::merge(&root, "main", &json!({})).unwrap()["conflicts"], true);
    write::resolve_conflict(&root, "c.txt", Some("delete"), false).unwrap();
    assert_eq!(write::continue_operation(&root).unwrap()["conflicts"], false);
    assert!(!root.join("c.txt").exists());
}

#[test]
fn push_pull_fetch_against_a_bare_remote() {
    let t = tmp();
    let bare = t.0.join("remote.git");
    sh(&t.0, &["init", "-q", "--bare", "-b", "main", bare.to_str().unwrap()]);
    let root = make_repo(&t.0, "pusher");
    write_file(&root, "a.txt", "a\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "a"]);
    let e = write::push(&root, &json!({}), None).unwrap_err();
    assert!(e.message.contains("no remote"));
    assert_eq!(e.code, "NO_REMOTE");
    write::add_remote(&root, "origin", bare.to_str().unwrap()).unwrap();
    let lines = std::cell::RefCell::new(vec![]);
    let cb = |l: &str| lines.borrow_mut().push(l.to_string());
    assert_eq!(write::push(&root, &json!({}), Some(&cb)).unwrap()["setUpstream"], true);
    let s = snap(&root);
    assert_eq!(s["upstream"], "origin/main");
    assert_eq!(s["refs"]["remote"][0]["name"], "origin/main");
    assert_eq!(s["refs"]["remote"][0]["remote"], "origin");

    let clone2 = t.0.join("clone2");
    write::clone(bare.to_str().unwrap(), clone2.to_str().unwrap(), true, None).unwrap();
    sh(&clone2, &["config", "user.name", "B"]);
    sh(&clone2, &["config", "user.email", "b@example.com"]);
    write_file(&clone2, "b.txt", "b\n");
    sh(&clone2, &["add", "-A"]);
    sh(&clone2, &["commit", "-q", "-m", "b"]);
    write::push(&clone2, &json!({}), None).unwrap();
    write::fetch(&root, None, false).unwrap();
    assert_eq!(snap(&root)["behind"], 1);
    assert_eq!(write::pull(&root, "ff-only", None, false).unwrap()["conflicts"], false);
    let s = snap(&root);
    assert_eq!(s["behind"], 0);
    assert_eq!(s["commits"][0]["subject"], "b");

    sh(&clone2, &["checkout", "-q", "-b", "remote-only"]);
    sh(&clone2, &["push", "-q", "-u", "origin", "remote-only"]);
    write::fetch(&root, None, true).unwrap();
    assert_eq!(write::checkout_remote(&root, "origin/remote-only", "remote-only").unwrap()["existed"], false);
    let s = snap(&root);
    assert_eq!(s["branch"], "remote-only");
    assert_eq!(s["upstream"], "origin/remote-only");

    // Tags to and from the remote
    sh(&root, &["tag", "t1"]);
    write::push_tag(&root, "origin", "t1", None).unwrap();
    assert!(sh(&bare, &["tag"]).contains("t1"));
    write::delete_remote_tag(&root, "origin", "t1", None).unwrap();
    assert!(!sh(&bare, &["tag"]).contains("t1"));
    write::set_remote_url(&root, "origin", bare.to_str().unwrap()).unwrap();
    write::rename_remote(&root, "origin", "upstream").unwrap();
    assert_eq!(read::remotes(&root).unwrap(), ["upstream"]);
}

#[test]
fn parse_status_porcelain_v2() {
    let raw = [
        "# branch.oid abc",
        "# branch.head main",
        "# branch.upstream origin/main",
        "# branch.ab +2 -1",
        "1 .M N... 100644 100644 100644 aaa bbb some file.txt",
        "2 R. N... 100644 100644 100644 aaa bbb R100 new name.txt",
        "old name.txt",
        "u UU N... 100644 100644 100644 100644 a b c conflict file.txt",
        "? untracked file.txt",
        "",
    ]
    .join("\0");
    let s = read::parse_status(&raw);
    assert_eq!(serde_json::to_value(&s.branch).unwrap(), json!({ "oid": "abc", "head": "main", "upstream": "origin/main", "ahead": 2, "behind": 1 }));
    assert_eq!(json!(s.unstaged), json!([{ "path": "some file.txt", "status": "M" }, { "path": "untracked file.txt", "status": "?" }]));
    assert_eq!(json!(s.staged), json!([{ "path": "new name.txt", "origPath": "old name.txt", "status": "R" }]));
    assert_eq!(json!(s.conflicted), json!([{ "path": "conflict file.txt", "status": "U", "xy": "UU" }]));
}

struct Five {
    root: PathBuf,
    h: std::collections::HashMap<&'static str, String>,
}

fn five(base: &Path) -> Five {
    let root = make_repo(base, "five");
    let mut h = std::collections::HashMap::new();
    for n in ["A", "B", "C", "D", "E"] {
        write_file(&root, &format!("{n}.txt"), n);
        sh(&root, &["add", "-A"]);
        sh(&root, &["commit", "-q", "-m", &format!("add {n}")]);
        h.insert(n, sh(&root, &["rev-parse", "HEAD"]));
    }
    Five { root, h }
}

#[test]
fn squash_adjacent_commits_with_a_new_message() {
    let t = tmp();
    let f = five(&t.0);
    let root = &f.root;
    write_file(root, "dirty.txt", "uncommitted");
    let r = write::rewrite_history(root, &json!({ "kind": "squash", "hashes": [f.h["C"], f.h["D"]], "message": "C and D together\n\nbody" })).unwrap();
    assert_eq!(r["conflicts"], false);
    assert_eq!(subjects(root), ["add E", "C and D together", "add B", "add A"]);
    assert!(root.join("C.txt").exists() && root.join("D.txt").exists());
    assert_eq!(read_file(root, "dirty.txt"), "uncommitted", "uncommitted work survives (autostash)");
    assert!(sh(root, &["log", "-1", "--skip=1", "--format=%B"]).contains("body"));
    let e = write::rewrite_history(root, &json!({ "kind": "squash", "hashes": [sh(root, &["rev-parse", "HEAD"]), sh(root, &["rev-parse", "HEAD~2"])], "message": "x" })).unwrap_err();
    assert!(e.message.contains("next to each other"));
}

#[test]
fn drop_reword_and_move() {
    let t = tmp();
    let f = five(&t.0);
    let root = &f.root;
    write::rewrite_history(root, &json!({ "kind": "drop", "hashes": [f.h["B"]] })).unwrap();
    assert_eq!(subjects(root), ["add E", "add D", "add C", "add A"]);
    assert!(!root.join("B.txt").exists());
    let c = sh(root, &["rev-parse", "HEAD~2"]);
    write::rewrite_history(root, &json!({ "kind": "reword", "hashes": [c], "message": "C, renamed" })).unwrap();
    assert_eq!(subjects(root), ["add E", "add D", "C, renamed", "add A"]);
    write_file(root, "staged.txt", "s");
    sh(root, &["add", "staged.txt"]);
    write::rewrite_history(root, &json!({ "kind": "reword", "hashes": [sh(root, &["rev-parse", "HEAD"])], "message": "E, renamed" })).unwrap();
    assert_eq!(subjects(root)[0], "E, renamed");
    assert!(sh(root, &["status", "--porcelain"]).contains("A  staged.txt"), "rewording HEAD leaves staged changes alone");
    sh(root, &["reset", "-q"]);
    fs::remove_file(root.join("staged.txt")).unwrap();
    write::rewrite_history(root, &json!({ "kind": "move", "hashes": [sh(root, &["rev-parse", "HEAD"])], "direction": "down" })).unwrap();
    assert_eq!(subjects(root), ["add D", "E, renamed", "C, renamed", "add A"]);
    write::rewrite_history(root, &json!({ "kind": "move", "hashes": [sh(root, &["rev-parse", "HEAD~3"])], "direction": "up" })).unwrap();
    assert_eq!(subjects(root), ["add D", "E, renamed", "add A", "C, renamed"]);
}

#[test]
fn interactive_rebase_plan() {
    let t = tmp();
    let f = five(&t.0);
    let root = &f.root;
    // From B to E, oldest first: reorder, squash D into C with a message, drop B, reword E.
    let plan = json!({ "kind": "plan", "steps": [
        { "hash": f.h["C"], "action": "pick" },
        { "hash": f.h["D"], "action": "squash", "message": "C+D" },
        { "hash": f.h["B"], "action": "drop" },
        { "hash": f.h["E"], "action": "reword", "message": "E!" },
    ]});
    let r = write::rewrite_history(root, &plan).unwrap();
    assert_eq!(r["conflicts"], false);
    assert_eq!(subjects(root), ["E!", "C+D", "add A"]);
    assert!(!root.join("B.txt").exists() && root.join("D.txt").exists());
    // The plan must cover every commit up to HEAD, and can't start with a squash.
    let e = write::rewrite_history(root, &json!({ "kind": "plan", "steps": [{ "hash": sh(root, &["rev-parse", "HEAD~1"]), "action": "pick" }] })).unwrap_err();
    assert!(e.message.contains("every commit"));
    let e = write::rewrite_history(root, &json!({ "kind": "plan", "steps": [{ "hash": sh(root, &["rev-parse", "HEAD"]), "action": "fixup" }] })).unwrap_err();
    assert!(e.message.contains("nothing before it"));
    // "edit" stops the rebase for changes; continuing finishes it.
    let r = write::rewrite_history(root, &json!({ "kind": "plan", "steps": [{ "hash": sh(root, &["rev-parse", "HEAD~1"]), "action": "edit" }, { "hash": sh(root, &["rev-parse", "HEAD"]), "action": "pick" }] })).unwrap();
    assert_eq!(r["paused"], true);
    assert_eq!(snap(root)["state"], "rebase");
    assert_eq!(snap(root)["rebase"]["editing"], true);
    assert_eq!(write::continue_operation(root).unwrap()["conflicts"], false);
    assert!(snap(root)["state"].is_null());
}

#[test]
fn several_commits_compare_patch_and_merge_limit() {
    let t = tmp();
    let f = five(&t.0);
    let root = &f.root;
    sh(root, &["checkout", "-q", "-b", "side", &f.h["C"]]);
    write_file(root, "S1.txt", "s1");
    sh(root, &["add", "-A"]);
    sh(root, &["commit", "-q", "-m", "side 1"]);
    let s1 = sh(root, &["rev-parse", "HEAD"]);
    write_file(root, "S2.txt", "s2");
    sh(root, &["add", "-A"]);
    sh(root, &["commit", "-q", "-m", "side 2"]);
    let s2 = sh(root, &["rev-parse", "HEAD"]);
    sh(root, &["checkout", "-q", "main"]);
    assert_eq!(write::cherry_pick_many(root, &[s1, s2]).unwrap()["conflicts"], false);
    assert_eq!(&subjects(root)[..2], ["side 2", "side 1"]);
    let top2 = [sh(root, &["rev-parse", "HEAD"]), sh(root, &["rev-parse", "HEAD~1"])];
    write::revert_many(root, &top2).unwrap();
    assert!(!root.join("S1.txt").exists() && !root.join("S2.txt").exists());
    assert_eq!(paths(&write::compare_files(root, &f.h["A"], Some(&f.h["C"])).unwrap()), ["B.txt", "C.txt"]);
    write_file(root, "A.txt", "changed");
    assert!(write::compare_files(root, &f.h["E"], None).unwrap().as_array().unwrap().iter().any(|x| x["path"] == "A.txt"));
    sh(root, &["checkout", "--", "A.txt"]);
    let patch = write::format_patch(root, &[f.h["B"].clone(), f.h["C"].clone()]).unwrap();
    assert_eq!(patch.lines().filter(|l| l.starts_with("From ") && l.len() > 45).count(), 2);

    // A format-patch file applies with git am.
    let pfile = t.0.join("bc.patch");
    fs::write(&pfile, &patch).unwrap();
    sh(root, &["checkout", "-q", "-b", "apply-here", &f.h["A"]]);
    assert_eq!(write::apply_patch_file(root, pfile.to_str().unwrap()).unwrap()["conflicts"], false);
    assert_eq!(&subjects(root)[..2], ["add C", "add B"]);
    sh(root, &["checkout", "-q", "main"]);

    sh(root, &["merge", "-q", "--no-ff", "--no-edit", "side"]);
    let e = write::rewrite_history(root, &json!({ "kind": "drop", "hashes": [f.h["B"]] })).unwrap_err();
    assert!(e.message.contains("since its last merge"));
}

#[test]
fn file_history_blame_reflog_search_tree() {
    let t = tmp();
    let root = make_repo(&t.0, "hist");
    write_file(&root, "old.txt", "one\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "create"]);
    sh(&root, &["mv", "old.txt", "new.txt"]);
    sh(&root, &["commit", "-q", "-m", "rename it"]);
    write_file(&root, "new.txt", "one\ntwo\n");
    sh(&root, &["-c", "user.name=Grace", "commit", "-q", "-am", "add two"]);

    let h = read::file_history(&root, "new.txt", 100).unwrap();
    let list = h.as_array().unwrap();
    assert_eq!(list.len(), 3);
    assert_eq!(list[0]["subject"], "add two");
    assert_eq!(list[1]["status"], "R");
    assert_eq!(list[1]["origPath"], "old.txt");
    assert_eq!(list[2]["path"], "old.txt", "follows the file back past its rename");

    let b = read::blame(&root, "new.txt", None).unwrap();
    let lines = b["lines"].as_array().unwrap();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0]["text"], "one");
    let who = |l: &Value| b["commits"][l["hash"].as_str().unwrap()]["author"].clone();
    assert_eq!(who(&lines[0]), "Test User");
    assert_eq!(who(&lines[1]), "Grace");
    assert_eq!(b["commits"][lines[1]["hash"].as_str().unwrap()]["summary"], "add two");

    let rl = read::reflog(&root, 10).unwrap();
    assert!(rl[0]["action"].as_str().unwrap().starts_with("commit"));
    // A step's time is when it was taken, not the date of the commit it went to.
    let head = sh(&root, &["rev-parse", "HEAD"]);
    let old = Command::new("git").args(["commit-tree", "HEAD^{tree}", "-m", "from long ago"]).current_dir(&root).env("GIT_COMMITTER_DATE", "2001-01-01T00:00:00Z").output().unwrap();
    let old = String::from_utf8_lossy(&old.stdout).trim().to_string();
    sh(&root, &["reset", "-q", "--hard", &old]);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
    let step = read::reflog(&root, 1).unwrap();
    assert_eq!((step[0]["hash"].as_str(), step[0]["subject"].as_str()), (Some(old.as_str()), Some("from long ago")));
    assert!((now - step[0]["time"].as_i64().unwrap()).abs() < 120, "{step}");
    sh(&root, &["reset", "-q", "--hard", &head]);

    let found = |text: &str, mode: &str| read::search_commits(&root, &json!({ "text": text, "mode": mode })).unwrap().as_array().unwrap().len();
    assert_eq!(found("RENAME", "message"), 1);
    assert_eq!(found("grace", "author"), 1);
    assert_eq!(found("two", "content"), 1);
    assert_eq!(found("one", "content"), 1, "a pure rename adds and removes no lines");
    assert_eq!(found("t(w", "content"), 0, "special characters are literal");
    assert_eq!(found("old", "path"), 2);
    assert_eq!(found("", "message"), 0);

    let tree = read::tree_files(&root, "HEAD").unwrap();
    assert_eq!(tree[0]["path"], "new.txt");
    assert_eq!(read::file_at(&root, "HEAD~2", "old.txt").unwrap()["text"], "one\n");

    // Restore an old version of a file.
    let backups = t.0.join("bk");
    let r = write::restore_file(&root, "HEAD~1", "new.txt", Some(&backups)).unwrap();
    assert_eq!(read_file(&root, "new.txt"), "one\n");
    write::restore_backup(&root, &backups, r["backup"].as_str().unwrap(), false).unwrap();
    assert_eq!(read_file(&root, "new.txt"), "one\ntwo\n");
}

#[test]
fn images_binary_and_lfs_pointers() {
    let t = tmp();
    let root = make_repo(&t.0, "bin");
    let png1: Vec<u8> = vec![0x89, b'P', b'N', b'G', 0, 1, 2, 3];
    fs::write(root.join("pic.png"), &png1).unwrap();
    write_file(&root, "big.psd", "version https://git-lfs.github.com/spec/v1\noid sha256:abc123\nsize 12345\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "pics"]);
    fs::write(root.join("pic.png"), [0x89, b'P', b'N', b'G', 9, 9]).unwrap();
    let p = read::blob_pair(&root, &json!({ "kind": "unstaged", "path": "pic.png", "status": "M" })).unwrap();
    assert_eq!(p["old"]["size"], 8);
    assert_eq!(p["new"]["size"], 6);
    let head = sh(&root, &["rev-parse", "HEAD"]);
    let c = read::blob_pair(&root, &json!({ "kind": "commit", "path": "pic.png", "status": "A", "hash": head })).unwrap();
    assert!(c["old"].is_null());
    assert_eq!(c["new"]["size"], 8);
    let l = read::blob_pair(&root, &json!({ "kind": "commit", "path": "big.psd", "status": "A", "hash": head })).unwrap();
    assert_eq!(l["new"]["lfs"]["size"], 12345);
    assert_eq!(l["new"]["lfs"]["oid"], "abc123");
    // LFS use is read from .gitattributes.
    write_file(&root, ".gitattributes", "*.psd filter=lfs diff=lfs merge=lfs -text\n# *.zip filter=lfs\n");
    let info = read::lfs_info(&root);
    assert_eq!(info["used"], true);
    assert_eq!(info["patterns"], json!(["*.psd"]));
}

#[test]
fn submodules_and_worktrees() {
    let t = tmp();
    let lib = make_repo(&t.0, "lib");
    write_file(&lib, "lib.txt", "lib\n");
    sh(&lib, &["add", "-A"]);
    sh(&lib, &["commit", "-q", "-m", "lib"]);
    let app = make_repo(&t.0, "app");
    write_file(&app, "app.txt", "app\n");
    sh(&app, &["add", "-A"]);
    sh(&app, &["commit", "-q", "-m", "app"]);
    sh(&app, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", lib.to_str().unwrap(), "vendor/lib"]);
    sh(&app, &["commit", "-q", "-m", "add lib"]);
    let subs = snap(&app)["submodules"].clone();
    assert_eq!(subs[0]["path"], "vendor/lib");
    assert_eq!(subs[0]["state"], "ok");

    // A fresh clone has it uninitialized until it's updated.
    let clone = t.0.join("app2");
    sh(&t.0, &["-c", "protocol.file.allow=always", "clone", "-q", app.to_str().unwrap(), clone.to_str().unwrap()]);
    let clone = canon(clone);
    assert_eq!(snap(&clone)["submodules"][0]["state"], "uninitialized");
    sh(&clone, &["config", "protocol.file.allow", "always"]);
    std::env::set_var("GIT_CONFIG_COUNT", "1");
    std::env::set_var("GIT_CONFIG_KEY_0", "protocol.file.allow");
    std::env::set_var("GIT_CONFIG_VALUE_0", "always");
    write::submodule_update(&clone, None, &json!({}), None).unwrap();
    assert_eq!(snap(&clone)["submodules"][0]["state"], "ok");
    assert!(clone.join("vendor/lib/lib.txt").exists());

    // Worktrees
    let wt = t.0.join("app-wt");
    write::worktree_add(&app, wt.to_str().unwrap(), "wt-branch", true, None).unwrap();
    let list = read::worktrees(&app, true).unwrap();
    assert!(list.iter().any(|w| w["branch"] == "wt-branch"));
    assert_eq!(snap(&app)["worktrees"].as_array().unwrap().len(), 1, "the snapshot lists the other worktrees");
    write::worktree_remove(&app, wt.to_str().unwrap(), false).unwrap();
    assert!(!wt.exists());
}

// ---------------------------------------------------------------- dragging branches (docs/DRAG_AND_DROP.md, section 8)

#[test]
fn relation_counts_both_sides() {
    let t = tmp();
    let f = five(&t.0);
    let root = &f.root;
    sh(root, &["branch", "behind", &f.h["C"]]);
    sh(root, &["checkout", "-q", "-b", "diverged", &f.h["C"]]);
    write_file(root, "S.txt", "s");
    sh(root, &["add", "-A"]);
    sh(root, &["commit", "-q", "-m", "side"]);
    sh(root, &["checkout", "-q", "main"]);
    let rel = |a: &str, b: &str| read::relation(root, a, b).unwrap();
    assert_eq!(rel("refs/heads/main", "refs/heads/behind"), json!({ "ahead": 2, "behind": 0 }), "ahead");
    assert_eq!(rel("refs/heads/behind", "refs/heads/main"), json!({ "ahead": 0, "behind": 2 }), "behind");
    assert_eq!(rel("refs/heads/main", "refs/heads/diverged"), json!({ "ahead": 2, "behind": 1 }), "diverged");
    assert_eq!(rel("refs/heads/main", &f.h["E"]), json!({ "ahead": 0, "behind": 0 }), "equal");
    sh(root, &["tag", "-a", "v1", "-m", "annotated", &f.h["B"]]);
    assert_eq!(rel("refs/heads/main", "refs/tags/v1"), json!({ "ahead": 3, "behind": 0 }), "an annotated tag counts as its commit");
}

#[test]
fn move_branch_keeps_upstream_and_refuses_checked_out_branches() {
    let t = tmp();
    let f = five(&t.0);
    let root = &f.root;
    sh(root, &["branch", "topic", &f.h["B"]]);
    sh(root, &["config", "branch.topic.remote", "origin"]);
    sh(root, &["config", "branch.topic.merge", "refs/heads/topic"]);
    write::move_branch(root, "topic", &f.h["D"]).unwrap();
    assert_eq!(sh(root, &["rev-parse", "topic"]), f.h["D"]);
    assert_eq!(sh(root, &["config", "branch.topic.merge"]), "refs/heads/topic", "upstream kept");
    write::move_branch(root, "topic", &f.h["A"]).unwrap();
    assert_eq!(sh(root, &["rev-parse", "topic"]), f.h["A"], "moves backwards too (undo)");

    let e = write::move_branch(root, "main", &f.h["A"]).unwrap_err();
    assert!(e.message.contains("cannot force update"), "the current branch: {}", e.message);
    assert_eq!(sh(root, &["rev-parse", "main"]), f.h["E"]);

    let wt = t.0.join("five-wt");
    sh(root, &["worktree", "add", "-q", wt.to_str().unwrap(), "topic"]);
    let e = write::move_branch(root, "topic", &f.h["C"]).unwrap_err();
    assert!(e.message.contains("used by worktree"), "a branch in another worktree: {}", e.message);
    assert_eq!(sh(root, &["rev-parse", "topic"]), f.h["A"]);
}

#[test]
fn fast_forward_refuses_other_worktrees_and_diverged_branches() {
    let t = tmp();
    let f = five(&t.0);
    let root = &f.root;
    // A branch behind main, not checked out anywhere: fast-forwards, keeps its upstream.
    sh(root, &["branch", "behind", &f.h["C"]]);
    sh(root, &["config", "branch.behind.remote", "origin"]);
    sh(root, &["config", "branch.behind.merge", "refs/heads/behind"]);
    write::fast_forward(root, "behind", "refs/heads/main").unwrap();
    assert_eq!(sh(root, &["rev-parse", "behind"]), f.h["E"]);
    assert_eq!(sh(root, &["config", "branch.behind.merge"]), "refs/heads/behind");

    // The same branch checked out in another worktree: refused, and nothing moves.
    write::move_branch(root, "behind", &f.h["C"]).unwrap();
    let wt = t.0.join("five-wt");
    sh(root, &["worktree", "add", "-q", wt.to_str().unwrap(), "behind"]);
    let e = write::fast_forward(root, "behind", "refs/heads/main").unwrap_err();
    assert!(e.message.contains("used by worktree"), "{}", e.message);
    assert_eq!(sh(root, &["rev-parse", "behind"]), f.h["C"]);
    assert_eq!(sh(&wt, &["status", "--porcelain"]), "", "the other worktree shows no changes nobody made");

    // Diverged branches are still refused.
    sh(root, &["checkout", "-q", "-b", "side", &f.h["B"]]);
    write_file(root, "S.txt", "s");
    sh(root, &["add", "-A"]);
    sh(root, &["commit", "-q", "-m", "side"]);
    sh(root, &["checkout", "-q", "main"]);
    let e = write::fast_forward(root, "side", "refs/heads/main").unwrap_err();
    assert!(e.message.contains("diverged"));
}

#[test]
fn set_upstream_and_unset() {
    let t = tmp();
    let bare = t.0.join("remote.git");
    sh(&t.0, &["init", "-q", "--bare", "-b", "main", bare.to_str().unwrap()]);
    let root = make_repo(&t.0, "up");
    write_file(&root, "a.txt", "a\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "a"]);
    write::add_remote(&root, "origin", bare.to_str().unwrap()).unwrap();
    sh(&root, &["push", "-q", "origin", "main"]);
    write::set_upstream(&root, "main", Some("origin/main")).unwrap();
    assert_eq!(snap(&root)["upstream"], "origin/main");
    write::set_upstream(&root, "main", None).unwrap();
    assert!(snap(&root)["upstream"].is_null(), "null unsets it");
}

#[test]
fn push_branch_to_another_name_with_upstream_and_force() {
    let t = tmp();
    let bare = t.0.join("remote.git");
    sh(&t.0, &["init", "-q", "--bare", "-b", "main", bare.to_str().unwrap()]);
    let root = make_repo(&t.0, "pb");
    write_file(&root, "a.txt", "a\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "a"]);
    write::add_remote(&root, "origin", bare.to_str().unwrap()).unwrap();
    let up = |r: &Path| sh(r, &["rev-parse", "--abbrev-ref", "main@{upstream}"]);

    // To a differently named branch, setting the upstream.
    let lines = std::cell::RefCell::new(vec![]);
    let cb = |l: &str| lines.borrow_mut().push(l.to_string());
    write::push_branch(&root, "origin", "main", "trunk", &json!({ "setUpstream": true }), Some(&cb)).unwrap();
    assert_eq!(sh(&bare, &["rev-parse", "trunk"]), sh(&root, &["rev-parse", "main"]));
    assert_eq!(up(&root), "origin/trunk");

    // Without setUpstream the upstream stays as it was.
    write::push_branch(&root, "origin", "main", "copy", &json!({}), None).unwrap();
    assert_eq!(sh(&bare, &["rev-parse", "copy"]), sh(&root, &["rev-parse", "main"]));
    assert_eq!(up(&root), "origin/trunk");

    // History rewritten: a plain push is rejected, a forced one (with lease) replaces it.
    sh(&root, &["commit", "-q", "--amend", "-m", "a, again"]);
    let e = write::push_branch(&root, "origin", "main", "trunk", &json!({}), None).unwrap_err();
    assert!(e.stderr.contains("rejected"), "{}", e.stderr);
    write::push_branch(&root, "origin", "main", "trunk", &json!({ "force": true, "expect": sh(&bare, &["rev-parse", "trunk"]) }), None).unwrap();
    assert_eq!(sh(&bare, &["rev-parse", "trunk"]), sh(&root, &["rev-parse", "main"]));

    // Someone pushed since our last fetch: the lease refuses the force push.
    let other = t.0.join("other");
    write::clone(bare.to_str().unwrap(), other.to_str().unwrap(), false, None).unwrap();
    sh(&other, &["config", "user.name", "B"]);
    sh(&other, &["config", "user.email", "b@example.com"]);
    sh(&other, &["checkout", "-q", "-b", "trunk", "origin/trunk"]);
    write_file(&other, "b.txt", "b\n");
    sh(&other, &["add", "-A"]);
    sh(&other, &["commit", "-q", "-m", "b"]);
    sh(&other, &["push", "-q", "origin", "trunk"]);
    sh(&root, &["commit", "-q", "--amend", "-m", "a, third time"]);
    let seen = sh(&root, &["rev-parse", "origin/trunk"]);
    let e = write::push_branch(&root, "origin", "main", "trunk", &json!({ "force": true }), None).unwrap_err();
    assert!(e.message.contains("which commit"), "a force push must name what it replaces: {}", e.message);
    // Even after a background fetch has moved our copy of the remote branch.
    write::fetch(&root, None, true).unwrap();
    let e = write::push_branch(&root, "origin", "main", "trunk", &json!({ "force": true, "expect": seen }), None).unwrap_err();
    assert!(e.stderr.contains("stale info") || e.stderr.contains("rejected"), "{}", e.stderr);
    assert_eq!(sh(&bare, &["rev-parse", "trunk"]), sh(&other, &["rev-parse", "trunk"]), "their commit is still there");
}

#[test]
fn bisect_finds_the_first_bad_commit() {
    let t = tmp();
    let root = make_repo(&t.0, "bisect");
    let mut hashes = vec![];
    for i in 0..8 {
        write_file(&root, "v.txt", &format!("{} {i}\n", if i >= 5 { "broken" } else { "fine" }));
        sh(&root, &["add", "-A"]);
        sh(&root, &["commit", "-q", "-m", &format!("c{i}")]);
        hashes.push(sh(&root, &["rev-parse", "HEAD"]));
    }
    write::bisect_start(&root, &hashes[7], &hashes[0]).unwrap();
    let b = snap(&root)["bisect"].clone();
    assert_eq!(b["active"], true);
    assert_eq!(b["startedFrom"], "main");
    assert_eq!((b["left"].as_i64(), b["steps"].as_i64()), (Some(3), Some(2)), "known from the repository itself, so it survives a restart");
    let mut out = String::new();
    for _ in 0..6 {
        let bad = read_file(&root, "v.txt").contains("broken");
        out = write::bisect_mark(&root, if bad { "bad" } else { "good" }, None).unwrap()["output"].as_str().unwrap().to_string();
        if out.contains("is the first bad commit") {
            break;
        }
    }
    assert!(out.contains(&hashes[5]), "{out}");
    assert_eq!(snap(&root)["bisect"]["firstBad"], hashes[5], "BISECT_LOG:\n{}", read_file(&root, ".git/BISECT_LOG"));
    write::bisect_reset(&root).unwrap();
    assert!(snap(&root)["bisect"].is_null());
}

#[test]
fn graph_filters_hide_and_solo() {
    let t = tmp();
    let root = make_repo(&t.0, "filters");
    write_file(&root, "a", "a");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "base"]);
    for b in ["one", "two"] {
        sh(&root, &["checkout", "-q", "-b", b, "main"]);
        write_file(&root, b, b);
        sh(&root, &["add", "-A"]);
        sh(&root, &["commit", "-q", "-m", &format!("on {b}")]);
    }
    sh(&root, &["checkout", "-q", "main"]);
    let subs = |f: read::GraphFilter| -> Vec<String> { read::snapshot(&root, 100, &f, None).unwrap()["commits"].as_array().unwrap().iter().map(|c| c["subject"].as_str().unwrap().to_string()).collect() };
    assert_eq!(subs(read::GraphFilter::default()).len(), 3);
    let hidden = subs(read::GraphFilter { hide: vec!["refs/heads/one".into()], solo: vec![] });
    assert!(!hidden.contains(&"on one".to_string()) && hidden.contains(&"on two".to_string()));
    let solo = subs(read::GraphFilter { hide: vec![], solo: vec!["refs/heads/one".into()] });
    assert!(solo.contains(&"on one".to_string()) && !solo.contains(&"on two".to_string()));
}

#[test]
fn commit_options_identity_and_config() {
    let t = tmp();
    let root = make_repo(&t.0, "opts");
    write_file(&root, "a", "a");
    write::stage(&root, &[]).unwrap();
    write::commit(&root, "with sign-off", &json!({ "signoff": true })).unwrap();
    assert!(sh(&root, &["log", "-1", "--format=%B"]).contains("Signed-off-by: Test User <test@example.com>"));
    // A failing hook stops the commit; skipping hooks gets past it.
    // (Git for Windows runs hooks with its own sh, whatever their permissions.)
    write_file(&root, ".git/hooks/pre-commit", "#!/bin/sh\necho 'lint failed' >&2\nexit 1\n");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(root.join(".git/hooks/pre-commit"), fs::Permissions::from_mode(0o755)).unwrap();
    }
    write_file(&root, "b", "b");
    write::stage(&root, &[]).unwrap();
    let e = write::commit(&root, "blocked", &json!({})).unwrap_err();
    assert!(e.stderr.contains("lint failed"));
    write::commit(&root, "skipped hooks", &json!({ "noVerify": true })).unwrap();
    assert_eq!(subjects(&root)[0], "skipped hooks");
    // Local config
    write::set_config(Some(&root), "local", "user.name", Some("Someone Else")).unwrap();
    assert_eq!(read::get_config(Some(&root), &["local:user.name".into()]).unwrap()["local:user.name"], "Someone Else");
    write::set_config(Some(&root), "local", "user.name", None).unwrap();
    assert!(read::get_config(Some(&root), &["local:user.name".into()]).unwrap()["local:user.name"].is_null());
    assert!(write::set_config(Some(&root), "local", "core.hooksPath", Some("/tmp")).is_err(), "only known keys");
    // .gitignore lines and patterns
    write::add_to_gitignore(&root, "build/out.log", false).unwrap();
    write::add_to_gitignore(&root, "*.tmp", true).unwrap();
    write::add_to_gitignore(&root, "*.tmp", true).unwrap();
    assert_eq!(read_file(&root, ".gitignore"), "/build/out.log\n*.tmp\n");
}

#[test]
fn stash_with_untracked_files_shows_them() {
    let t = tmp();
    let root = make_repo(&t.0, "st");
    write_file(&root, "a", "a");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "a"]);
    write_file(&root, "a", "changed");
    write_file(&root, "new.txt", "brand new");
    write::stash_save(&root, Some("both"), &json!({})).unwrap();
    let h = read::stashes(&root).unwrap()[0]["hash"].as_str().unwrap().to_string();
    let d = read::commit_details(&root, &h).unwrap();
    assert_eq!(d["stash"], true);
    let files = d["files"].as_array().unwrap();
    assert!(files.iter().any(|f| f["path"] == "a"));
    let u = files.iter().find(|f| f["path"] == "new.txt").expect("untracked file listed");
    let df = read::diff(&root, &json!({ "kind": "commit", "path": "new.txt", "hash": u["hash"], "base": u["base"] })).unwrap();
    assert!(df["text"].as_str().unwrap().contains("+brand new"));
}

#[test]
fn safe_join_refuses_escapes() {
    let root = Path::new("/tmp/repo");
    assert!(burl_lib::git::safe_join(root, "a/b.txt").is_ok());
    assert!(burl_lib::git::safe_join(root, "../etc/passwd").is_err());
    assert!(burl_lib::git::safe_join(root, "a/../../x").is_err());
    assert!(burl_lib::git::safe_join(root, "/etc/passwd").is_err());
}

#[test]
fn scan_finds_repos_by_depth() {
    use burl_lib::scan::{scan, ScanOpts};
    let t = tmp();
    let r = &t.0;
    for p in ["top", "work/client/app", "work/client/app2", "deep/a/b/c/d/e/repo", "x/node_modules/pkg", ".hidden/secret", "Thing.app/inner", "top/sub/inner"] {
        fs::create_dir_all(r.join(p).join(".git")).unwrap();
    }
    // A link back up the tree mustn't send the scan round in circles.
    #[cfg(unix)]
    std::os::unix::fs::symlink(r, r.join("work/loop")).unwrap();
    let run = |depth: usize, hidden: bool, nested: bool| -> Vec<String> {
        let v = scan(r, &ScanOpts { max_depth: depth, skip_hidden: !hidden, nested }, &|| false, &|_| {});
        v["repos"].as_array().unwrap().iter().map(|s| s.as_str().unwrap().to_string()).collect()
    };
    // Joined part by part, so the separators are the system's (\ on Windows).
    let p = |s: &str| s.split('/').fold(r.to_path_buf(), |a, c| a.join(c)).to_string_lossy().to_string();
    assert_eq!(run(1, false, false), [p("top")]);
    assert_eq!(run(3, false, false), [p("top"), p("work/client/app"), p("work/client/app2")]);
    let all = run(usize::MAX, false, false);
    assert!(all.contains(&p("deep/a/b/c/d/e/repo")));
    assert!(!all.iter().any(|x| x.contains("node_modules") || x.contains(".hidden") || x.contains(".app")));
    assert!(!all.contains(&p("top/sub/inner")));
    let with = run(usize::MAX, true, true);
    assert!(with.contains(&p(".hidden/secret")) && with.contains(&p("top/sub/inner")));
    let cancelled = scan(r, &ScanOpts { max_depth: 9, skip_hidden: true, nested: false }, &|| true, &|_| {});
    assert_eq!(cancelled["cancelled"], true);
}

#[test]
fn git_output_records_what_an_action_ran() {
    use burl_lib::git::log;
    let t = tmp();
    let root = make_repo(&t.0, "logged");
    write_file(&root, "a.txt", "one\n");
    // reading isn't recorded
    snap(&root);
    let rec = log::begin();
    write::stage(&root, &["a.txt".to_string()]).unwrap();
    write::commit(&root, "first", &json!({})).unwrap();
    let e = rec.finish("commit", root.to_string_lossy().to_string(), false, log::now_ms(), 5, None).expect("kept");
    let subs: Vec<&str> = e.commands.iter().filter_map(|c| c.args.iter().find(|a| !a.starts_with('-')).map(|s| s.as_str())).collect();
    assert!(subs.contains(&"add") && subs.contains(&"commit"), "ran: {subs:?}");
    let commit = e.commands.iter().find(|c| c.args.iter().any(|a| a == "commit")).unwrap();
    assert_eq!(commit.code, 0);
    assert!(commit.output.contains("first"), "what git printed: {}", commit.output);
    // after it finished, nothing more is recorded into it
    // (counted for this repository: other tests write to the log at the same time)
    let mine = || log::recent().iter().filter(|e| e.root == root.to_string_lossy()).count();
    let before = mine();
    snap(&root);
    assert_eq!(mine(), before);
    // a failure keeps its exit code and message
    let rec = log::begin();
    let err = write::checkout(&root, "no-such-branch").unwrap_err();
    let e = rec.finish("checkout", root.to_string_lossy().to_string(), false, log::now_ms(), 1, Some(err.message.clone())).expect("kept");
    assert!(!e.ok);
    assert!(e.commands.iter().any(|c| c.code != 0 && !c.output.is_empty()), "{:?}", e.commands);
}

#[test]
fn a_force_push_says_whose_commits_it_would_remove() {
    let t = tmp();
    let bare = t.0.join("remote.git");
    sh(&t.0, &["init", "-q", "--bare", "-b", "main", bare.to_str().unwrap()]);
    let root = make_repo(&t.0, "loss");
    write_file(&root, "a.txt", "a\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "a"]);
    assert_eq!(read::push_loss(&root, "main", None).unwrap_err().code, "NO_REMOTE");
    write::add_remote(&root, "origin", bare.to_str().unwrap()).unwrap();
    assert!(read::push_loss(&root, "main", None).unwrap()["hash"].is_null(), "not on the server yet");
    write::push(&root, &json!({}), None).unwrap();
    assert_eq!(read::push_loss(&root, "main", None).unwrap()["behind"], 0);

    // Someone else pushes two commits, which we haven't fetched.
    let other = t.0.join("other");
    write::clone(bare.to_str().unwrap(), other.to_str().unwrap(), false, None).unwrap();
    for (k, v) in [("user.name", "Omar"), ("user.email", "omar@example.com")] {
        sh(&other, &["config", k, v]);
    }
    for f in ["b.txt", "c.txt"] {
        write_file(&other, f, "x\n");
        sh(&other, &["add", "-A"]);
        sh(&other, &["commit", "-q", "-m", f]);
    }
    sh(&other, &["push", "-q"]);
    write_file(&root, "mine.txt", "m\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "mine"]);
    assert_eq!(read::push_loss(&root, "main", None).unwrap()["total"], 0, "old information");
    let l = write::check_force_push(&root, "main", None, None).unwrap();
    assert_eq!((l["target"].as_str(), l["total"].as_i64()), (Some("origin/main"), Some(2)));
    assert_eq!(l["authors"], json!([{ "name": "Omar", "yours": false, "count": 2 }]));
    assert_eq!(l["commits"][0]["subject"], "c.txt");
    assert_eq!(l["hash"].as_str().unwrap(), sh(&other, &["rev-parse", "HEAD"]));

    // Rebased onto theirs and pushed; then only the wording of our commit changes: nothing is lost.
    write::rebase(&root, "origin/main", None).unwrap();
    write::push(&root, &json!({}), None).unwrap();
    sh(&root, &["commit", "-q", "--amend", "-m", "mine, better words"]);
    let l = write::check_force_push(&root, "main", None, None).unwrap();
    assert_eq!((l["behind"].as_i64(), l["total"].as_i64()), (Some(1), Some(0)));
    // The change itself redone: the old version is ours.
    write_file(&root, "mine.txt", "m, again\n");
    sh(&root, &["commit", "-q", "-a", "--amend", "--no-edit"]);
    let l = read::push_loss(&root, "main", Some("origin/main")).unwrap();
    assert_eq!(l["authors"][0]["yours"], true);
    assert_eq!(l["total"], 1);

    // The server can't be reached: an error, not an answer.
    write::set_remote_url(&root, "origin", t.0.join("gone.git").to_str().unwrap()).unwrap();
    assert!(write::check_force_push(&root, "main", None, None).is_err());
}

#[test]
fn a_hard_reset_can_be_taken_back_with_the_uncommitted_changes() {
    let t = tmp();
    let root = make_repo(&t.0, "hard");
    let backups = t.0.join("backups");
    for (f, m) in [("a.txt", "one"), ("b.txt", "two")] {
        write_file(&root, f, m);
        sh(&root, &["add", "-A"]);
        sh(&root, &["commit", "-q", "-m", m]);
    }
    let (first, tip) = (sh(&root, &["rev-parse", "HEAD~1"]), sh(&root, &["rev-parse", "HEAD"]));
    write_file(&root, "a.txt", "edited");
    sh(&root, &["mv", "b.txt", "moved.txt"]);
    write_file(&root, "new.txt", "staged");
    sh(&root, &["add", "new.txt"]);
    write_file(&root, "loose.txt", "untracked");
    let p = write::reset_preview(&root).unwrap();
    assert_eq!(p, json!({ "files": 4, "tooBig": [] }));

    let r = write::reset_hard(&root, &first, &[], &backups).unwrap();
    assert_eq!(read_file(&root, "a.txt"), "one");
    assert!(!root.join("new.txt").exists() && !root.join("moved.txt").exists());
    assert_eq!(read_file(&root, "loose.txt"), "untracked", "a reset leaves untracked files alone");
    let id = r["backup"].as_str().unwrap();

    // Worked on since: refused, and nothing moves.
    write_file(&root, "a.txt", "newer work");
    let e = write::undo_reset_hard(&root, &tip, &backups, Some(id)).unwrap_err();
    assert_eq!(e.code, "CHANGED_SINCE");
    assert_eq!((read_file(&root, "a.txt").as_str(), sh(&root, &["rev-parse", "HEAD"])), ("newer work", first.clone()));
    write_file(&root, "a.txt", "one");

    write::undo_reset_hard(&root, &tip, &backups, Some(id)).unwrap();
    assert_eq!(sh(&root, &["rev-parse", "HEAD"]), tip);
    assert_eq!((read_file(&root, "a.txt"), read_file(&root, "moved.txt"), read_file(&root, "new.txt")), ("edited".into(), "two".into(), "staged".into()));
    assert!(!root.join("b.txt").exists());

    // No changes: nothing to put aside.
    sh(&root, &["stash", "-u", "-q"]);
    assert!(write::reset_hard(&root, &first, &[], &backups).unwrap()["backup"].is_null());

    // No room for the copy: nothing is reset.
    write_file(&root, "a.txt", "precious");
    write_file(&t.0, "blocked", "a file where the folder should be");
    assert!(write::reset_hard(&root, &tip, &[], &t.0.join("blocked")).is_err());
    assert_eq!(read_file(&root, "a.txt"), "precious");
}

#[test]
fn a_discarded_hunk_goes_back_the_way_it_came_out() {
    let t = tmp();
    let root = make_repo(&t.0, "hunk");
    write_file(&root, "a.txt", "1\n2\n3\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "a"]);
    write_file(&root, "a.txt", "1\ntwo\n3\n");
    let patch = sh(&root, &["diff"]) + "\n";
    write::apply_patch(&root, &patch, false, true).unwrap();
    assert_eq!(read_file(&root, "a.txt"), "1\n2\n3\n");
    write::apply_patch(&root, &patch, false, false).unwrap();
    assert_eq!(read_file(&root, "a.txt"), "1\ntwo\n3\n");
    // the file moved on: refused, untouched
    write::apply_patch(&root, &patch, false, true).unwrap();
    write_file(&root, "a.txt", "something else\n");
    assert!(write::apply_patch(&root, &patch, false, false).is_err());
    assert_eq!(read_file(&root, "a.txt"), "something else\n");
}

#[test]
fn counts_resolved_files_and_commits_only_on_one_branch() {
    let t = tmp();
    let root = make_repo(&t.0, "counts");
    for f in ["a.txt", "b.txt"] {
        write_file(&root, f, "base\n");
    }
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-q", "-m", "base"]);
    sh(&root, &["checkout", "-q", "-b", "topic"]);
    for m in ["t1", "t2"] {
        for f in ["a.txt", "b.txt"] {
            write_file(&root, f, &format!("{m}\n"));
        }
        sh(&root, &["commit", "-q", "-a", "-m", m]);
    }
    sh(&root, &["checkout", "-q", "main"]);
    assert_eq!(read::only_on(&root, "topic", None).unwrap(), 2);
    sh(&root, &["update-ref", "refs/remotes/origin/topic", "topic~1"]);
    assert_eq!(read::only_on(&root, "topic", None).unwrap(), 1);
    assert_eq!(read::only_on(&root, "topic", Some("origin/topic")).unwrap(), 2, "both copies go");
    for f in ["a.txt", "b.txt"] {
        write_file(&root, f, "main\n");
    }
    sh(&root, &["commit", "-q", "-a", "-m", "m"]);
    assert_eq!(snap(&root)["resolved"], 0);
    write::merge(&root, "topic", &json!({})).unwrap();
    assert_eq!(snap(&root)["resolved"], 0);
    write::resolve_conflict(&root, "a.txt", Some("ours"), false).unwrap();
    assert_eq!(snap(&root)["resolved"], 1);
    write::resolve_conflict(&root, "b.txt", Some("theirs"), false).unwrap();
    assert_eq!(snap(&root)["resolved"], 2);
    write::abort_operation(&root).unwrap();
    assert_eq!(snap(&root)["resolved"], 0);
}

/// The git commands an action runs, as `git` was given them.
fn ran(f: impl FnOnce()) -> Vec<String> {
    let rec = burl_lib::git::log::begin();
    f();
    rec.finish("test", String::new(), false, 0, 0, None).map(|e| e.commands.into_iter().map(|c| c.args.join(" ")).collect()).unwrap_or_default()
}

#[test]
fn history_is_read_again_only_when_a_branch_moves() {
    let t = tmp();
    let root = make_repo(&t.0, "r");
    write_file(&root, "a.txt", "1\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-qm", "One"]);
    let all = read::GraphFilter::default();
    let first = snap(&root);
    let tag = first["history"].as_str().unwrap().to_string();
    assert_eq!(first["commits"].as_array().unwrap().len(), 1);

    write_file(&root, "a.txt", "2\n");
    let logs = |list: Vec<String>| list.into_iter().filter(|c| c.starts_with("log ")).count();
    let mut again = Value::Null;
    let n = logs(ran(|| again = read::snapshot(&root, 1500, &all, Some(&tag)).unwrap()));
    assert_eq!(n, 0, "a saved file doesn't make git read the history again");
    assert_eq!(again["history"], tag.as_str());
    assert!(again["commits"].is_null(), "and the commits aren't sent again");
    assert_eq!(again["status"]["unstaged"].as_array().unwrap().len(), 1, "the change itself is there");
    assert_eq!(again["more"], false);

    sh(&root, &["commit", "-qam", "Two"]);
    let moved = read::snapshot(&root, 1500, &all, Some(&tag)).unwrap();
    assert_eq!(moved["commits"][0]["subject"], "Two");
    assert_ne!(moved["history"], tag.as_str());

    sh(&root, &["branch", "side", "HEAD~1"]);
    sh(&root, &["checkout", "-q", "--detach", "side"]);
    let detached = read::snapshot(&root, 1500, &all, moved["history"].as_str()).unwrap();
    assert!(detached["commits"].is_array(), "HEAD on its own counts as a move");
    let one = read::snapshot(&root, 1, &all, detached["history"].as_str()).unwrap();
    assert_eq!((one["commits"].as_array().unwrap().len(), one["more"].as_bool()), (1, Some(true)), "a shorter history is another one");
    let hidden = read::GraphFilter { hide: vec!["refs/heads/main".into(), "refs/heads/master".into()], solo: vec![] };
    assert_eq!(read::snapshot(&root, 1500, &hidden, detached["history"].as_str()).unwrap()["commits"].as_array().unwrap().len(), 1);
}

#[test]
fn remotes_added_in_a_terminal_show_up() {
    let t = tmp();
    let root = make_repo(&t.0, "r");
    assert_eq!(snap(&root)["remotes"], serde_json::json!([]));
    sh(&root, &["remote", "add", "origin", "https://github.com/octo/app.git"]);
    let s = snap(&root);
    assert_eq!((&s["remotes"], &s["remoteUrls"]["origin"]), (&serde_json::json!(["origin"]), &serde_json::json!("https://github.com/octo/app.git")));
    sh(&root, &["remote", "set-url", "origin", "https://github.com/octo/renamed.git"]);
    assert_eq!(snap(&root)["remoteUrls"]["origin"], "https://github.com/octo/renamed.git");
}

#[test]
fn a_commit_is_read_once_with_one_git() {
    let t = tmp();
    let root = make_repo(&t.0, "r");
    write_file(&root, "a.txt", "1\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-qm", "First\n\nWhy it matters.\n\n- and more"]);
    write_file(&root, "b.txt", "1\n");
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-qm", "Second"]);
    let (second, first) = (sh(&root, &["rev-parse", "HEAD"]).trim().to_string(), sh(&root, &["rev-parse", "HEAD~1"]).trim().to_string());
    read::commit_details(&root, &first).unwrap(); // the first commit also asks for the empty tree
    let n = ran(|| {
        let d = read::commit_details(&root, &second).unwrap();
        assert_eq!((d["subject"].as_str(), d["files"].as_array().unwrap().len(), d["base"].as_str()), (Some("Second"), 1, Some(first.as_str())));
    });
    assert_eq!(n.len(), 1, "{n:?}");
    assert!(ran(|| drop(read::commit_details(&root, &second).unwrap())).is_empty(), "the second look needs no git");
    let spec = serde_json::json!({ "kind": "commit", "hash": second, "base": first, "path": "b.txt" });
    let text = read::diff(&root, &spec).unwrap();
    assert!(ran(|| assert_eq!(read::diff(&root, &spec).unwrap(), text)).is_empty());
    assert_eq!(ran(|| drop(read::commit_details(&root, "HEAD").unwrap())).len(), 1, "a name that can move is asked for every time");

    let mut list = Value::Null;
    let n = ran(|| list = read::commit_messages(&root, &[first.clone(), second.clone(), first.clone()]).unwrap());
    assert_eq!(n.len(), 1, "one git, however many messages");
    assert_eq!(list[0]["message"], "First\n\nWhy it matters.\n\n- and more");
    assert_eq!((&list[1]["subject"], &list[2]["hash"]), (&serde_json::json!("Second"), &serde_json::json!(first)));
    assert!(read::commit_messages(&root, &["ab".repeat(20)]).is_err());
}

#[test]
fn settings_are_asked_for_together() {
    let t = tmp();
    let root = make_repo(&t.0, "r");
    sh(&root, &["config", "user.name", "Someone Else"]);
    sh(&root, &["config", "--add", "user.email", "first@example.com"]);
    sh(&root, &["config", "--add", "user.email", "last@example.com"]);
    sh(&root, &["config", "branch.Feature/One.pushRemote", "origin"]);
    let keys: Vec<String> = ["local:user.name", "local:user.email", "local:branch.Feature/One.pushRemote", "local:branch.feature/one.pushRemote", "local:tag.sort", "user.name"].map(String::from).to_vec();
    let mut got = Value::Null;
    let n = ran(|| got = read::get_config(Some(&root), &keys).unwrap());
    assert_eq!(n.len(), 2, "one for the repository's own, one for everything: {n:?}");
    assert_eq!((&got["local:user.name"], &got["user.name"]), (&serde_json::json!("Someone Else"), &serde_json::json!("Someone Else")));
    let last = sh(&root, &["config", "--local", "--get", "user.email"]);
    assert_eq!(got["local:user.email"].as_str(), Some(last.trim()), "the same one git gives");
    assert_eq!(got["local:branch.Feature/One.pushRemote"], "origin");
    assert!(got["local:branch.feature/one.pushRemote"].is_null() && got["local:tag.sort"].is_null());
}

#[test]
fn both_sides_of_a_picture_and_names_with_line_breaks() {
    use base64::Engine;
    let t = tmp();
    let root = make_repo(&t.0, "r");
    let (one, two) = (vec![0u8, 10, 13, 255, 10], vec![9u8; 70_000]);
    std::fs::write(root.join("a b.png"), &one).unwrap();
    sh(&root, &["add", "-A"]);
    sh(&root, &["commit", "-qm", "One"]);
    std::fs::write(root.join("a b.png"), &two).unwrap();
    sh(&root, &["commit", "-qam", "Two"]);
    let (h, b) = (sh(&root, &["rev-parse", "HEAD"]).trim().to_string(), sh(&root, &["rev-parse", "HEAD~1"]).trim().to_string());
    let bytes = |v: &Value| base64::engine::general_purpose::STANDARD.decode(v["data"].as_str().unwrap()).unwrap();
    let mut pair = Value::Null;
    let n = ran(|| pair = read::blob_pair(&root, &serde_json::json!({ "kind": "commit", "hash": h, "base": b, "path": "a b.png", "status": "M" })).unwrap());
    assert_eq!(n.len(), 2, "{n:?}");
    assert_eq!((bytes(&pair["old"]), bytes(&pair["new"])), (one, two));
    let gone = read::blob_pair(&root, &serde_json::json!({ "kind": "commit", "hash": h, "base": b, "path": "nowhere.png", "status": "M" })).unwrap();
    assert!(gone["old"].is_null() && gone["new"].is_null());
}

#[test]
fn a_fetch_leaves_gits_index_of_the_history_unless_told_not_to() {
    let t = tmp();
    let from = make_repo(&t.0, "from");
    write_file(&from, "a.txt", "1\n");
    sh(&from, &["add", "-A"]);
    sh(&from, &["commit", "-qm", "One"]);
    let root = t.0.join("to");
    sh(&t.0, &["clone", "-q", from.to_str().unwrap(), root.to_str().unwrap()]);
    let info = root.join(".git").join("objects").join("info");
    let indexed = || info.join("commit-graph").exists() || info.join("commit-graphs").exists();
    sh(&root, &["config", "fetch.writeCommitGraph", "false"]);
    burl_lib::git::write::fetch(&root, None, true).unwrap();
    assert!(!indexed(), "your own setting stands");
    sh(&root, &["config", "--unset", "fetch.writeCommitGraph"]);
    burl_lib::git::write::fetch(&root, None, true).unwrap();
    assert!(indexed());
    assert!(sh(&root, &["config", "--local", "--list"]).lines().all(|l| !l.starts_with("fetch.writecommitgraph")), "and no setting is left behind");
}
