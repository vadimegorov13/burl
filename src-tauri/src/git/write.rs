//! Changing a repository. Operations that can stop half way (merge, rebase,
//! cherry-pick, revert, stash apply, patches) report `{ conflicts: true }`
//! instead of failing, so the interface can show the conflict banner.

use super::read::{git_dir, head_hash, parse_github_slug, parse_name_status, push_loss, push_target, remotes, repo_root, repo_state, status};
use super::{out, out_ok, run, safe_join, sh_path, GitError, Opts, R};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub type Progress<'a> = Option<&'a dyn Fn(&str)>;

fn quiet(root: &Path, args: &[&str]) -> R<()> {
    run(root, args, Opts::default()).map(|_| ())
}

fn with_paths(base: &[&str], paths: &[String]) -> Vec<String> {
    let mut a: Vec<String> = base.iter().map(|s| s.to_string()).collect();
    a.push("--".into());
    a.extend(paths.iter().cloned());
    a
}

fn background_env(background: bool) -> Vec<(String, String)> {
    if background {
        vec![("BURL_ASKPASS_MODE".into(), "background".into())]
    } else {
        vec![]
    }
}

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

pub fn temp_dir(prefix: &str) -> R<PathBuf> {
    let n = TEMP_SEQ.fetch_add(1, Ordering::SeqCst);
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let dir = std::env::temp_dir().join(format!("{prefix}{}-{t}-{n}", std::process::id()));
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

// ---------------------------------------------------------------- index

pub fn stage(root: &Path, paths: &[String]) -> R<()> {
    if paths.is_empty() {
        quiet(root, &["add", "-A"])
    } else {
        run(root, &with_paths(&["add", "-A"], paths), Opts::default()).map(|_| ())
    }
}

pub fn unstage(root: &Path, paths: &[String]) -> R<()> {
    let head = head_hash(root)?;
    if paths.is_empty() {
        return if head.is_some() { quiet(root, &["reset", "-q"]) } else { quiet(root, &["rm", "--cached", "-r", "-q", "--ignore-unmatch", "."]) };
    }
    let args = if head.is_some() { with_paths(&["reset", "-q", "HEAD"], paths) } else { with_paths(&["rm", "--cached", "-r", "-q", "--ignore-unmatch"], paths) };
    run(root, &args, Opts::default()).map(|_| ())
}

/// The largest file that is copied aside before it's overwritten, and the most copied at once.
const BACKUP_FILE_MAX: u64 = 50 * 1024 * 1024;
const BACKUP_TOTAL_MAX: u64 = 500 * 1024 * 1024;

/// Copies of the files a discard is about to overwrite, so it can be undone.
/// `files`: [{path, status}] from the unstaged list. Returns the backup's folder name.
fn backup(root: &Path, files: &[(String, String)], backups: Option<&Path>) -> Option<String> {
    let dir = backups?;
    let id = format!("{}-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_millis(), TEMP_SEQ.fetch_add(1, Ordering::SeqCst));
    let target = dir.join(&id);
    let mut manifest = vec![];
    let mut total: u64 = 0;
    for (path, st) in files {
        let src = safe_join(root, path).ok()?;
        if st == "D" {
            manifest.push(json!({ "path": path, "kind": "deleted" }));
            continue;
        }
        let Ok(meta) = std::fs::symlink_metadata(&src) else { continue };
        if !meta.is_file() || meta.len() > BACKUP_FILE_MAX || total + meta.len() > BACKUP_TOTAL_MAX {
            manifest.push(json!({ "path": path, "kind": "skipped" }));
            continue;
        }
        let dst = target.join("files").join(path);
        if let Some(p) = dst.parent() {
            std::fs::create_dir_all(p).ok()?;
        }
        if std::fs::copy(&src, &dst).is_ok() {
            total += meta.len();
            manifest.push(json!({ "path": path, "kind": "file" }));
        } else {
            manifest.push(json!({ "path": path, "kind": "skipped" }));
        }
    }
    std::fs::create_dir_all(&target).ok()?;
    std::fs::write(target.join("manifest.json"), serde_json::to_vec(&json!({ "root": root.to_string_lossy(), "files": manifest })).ok()?).ok()?;
    Some(id)
}

pub fn discard(root: &Path, files: &[Value], backups: Option<&Path>) -> R<Value> {
    let list: Vec<(String, String)> = files.iter().map(|f| (f["path"].as_str().unwrap_or("").to_string(), f["status"].as_str().unwrap_or("").to_string())).filter(|(p, _)| !p.is_empty()).collect();
    let id = backup(root, &list, backups);
    let untracked: Vec<String> = list.iter().filter(|(_, s)| s == "?").map(|(p, _)| p.clone()).collect();
    let tracked: Vec<String> = list.iter().filter(|(_, s)| s != "?").map(|(p, _)| p.clone()).collect();
    if !tracked.is_empty() {
        run(root, &with_paths(&["checkout"], &tracked), Opts::default())?;
    }
    if !untracked.is_empty() {
        run(root, &with_paths(&["clean", "-f", "-q"], &untracked), Opts::default())?;
    }
    Ok(json!({ "backup": id }))
}

pub fn discard_all(root: &Path, backups: Option<&Path>) -> R<Value> {
    let st = status(root)?;
    let list: Vec<(String, String)> = st.unstaged.iter().map(|f| (f["path"].as_str().unwrap_or("").to_string(), f["status"].as_str().unwrap_or("").to_string())).collect();
    let id = backup(root, &list, backups);
    if list.iter().any(|(_, s)| s != "?") {
        quiet(root, &["checkout", "--", "."])?;
    }
    if list.iter().any(|(_, s)| s == "?") {
        quiet(root, &["clean", "-f", "-d", "-q"])?;
    }
    Ok(json!({ "backup": id }))
}

fn backup_manifest(backups: &Path, id: &str) -> R<(PathBuf, Value)> {
    if id.contains('/') || id.contains('\\') || id.contains("..") {
        return Err(GitError::msg("Bad backup."));
    }
    let dir = backups.join(id);
    let manifest = serde_json::from_slice(&std::fs::read(dir.join("manifest.json")).map_err(|_| GitError::msg("That backup is gone."))?).map_err(|_| GitError::msg("That backup is damaged."))?;
    Ok((dir, manifest))
}

/// Refuses when a file in the backup has been worked on since: putting the copy back would lose that.
/// (After a discard or a hard reset, those files are clean or gone.)
fn check_untouched(root: &Path, backups: &Path, id: &str) -> R<()> {
    let (_, manifest) = backup_manifest(backups, id)?;
    let st = status(root)?;
    let touched = |p: &str| st.unstaged.iter().chain(&st.staged).chain(&st.conflicted).any(|f| f["path"].as_str() == Some(p));
    let changed: Vec<String> = manifest["files"].as_array().into_iter().flatten().filter_map(|f| f["path"].as_str()).filter(|p| touched(p)).map(String::from).collect();
    match changed.as_slice() {
        [] => Ok(()),
        [one] => Err(GitError::msg(format!("{one} has changed since.")).with_code("CHANGED_SINCE")),
        [one, rest @ ..] => Err(GitError::msg(format!("{one} and {} more have changed since.", rest.len())).with_code("CHANGED_SINCE")),
    }
}

/// Puts discarded files back. `careful`: not over anything changed since.
pub fn restore_backup(root: &Path, backups: &Path, id: &str, careful: bool) -> R<Value> {
    if careful {
        check_untouched(root, backups, id)?;
    }
    let (dir, manifest) = backup_manifest(backups, id)?;
    let mut restored = 0;
    let mut skipped = 0;
    for f in manifest["files"].as_array().cloned().unwrap_or_default() {
        let path = f["path"].as_str().unwrap_or("");
        let dst = safe_join(root, path)?;
        match f["kind"].as_str() {
            Some("file") => {
                if let Some(p) = dst.parent() {
                    std::fs::create_dir_all(p)?;
                }
                std::fs::copy(dir.join("files").join(path), &dst)?;
                restored += 1;
            }
            Some("deleted") => {
                let _ = std::fs::remove_file(&dst);
                restored += 1;
            }
            _ => skipped += 1,
        }
    }
    let _ = std::fs::remove_dir_all(&dir);
    Ok(json!({ "restored": restored, "skipped": skipped }))
}

pub fn apply_patch(root: &Path, patch: &str, cached: bool, reverse: bool) -> R<()> {
    let mut args = vec!["apply", "--whitespace=nowarn"];
    if cached {
        args.push("--cached");
    }
    if reverse {
        args.push("--reverse");
    }
    args.push("-");
    run(root, &args, Opts { input: Some(patch.as_bytes().to_vec()), ..Default::default() }).map(|_| ())
}

pub fn commit(root: &Path, message: &str, opts: &Value) -> R<()> {
    let flag = |k: &str| opts.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
    let mut args = vec!["commit", "-F", "-"];
    if flag("amend") {
        args.push("--amend");
    }
    if flag("noVerify") {
        args.push("--no-verify");
    }
    if flag("signoff") {
        args.push("--signoff");
    }
    if flag("allowEmpty") {
        args.push("--allow-empty");
    }
    run(root, &args, Opts { input: Some(message.as_bytes().to_vec()), ..Default::default() }).map(|_| ()).map_err(signing_hint)
}

/// Make the usual signing failures say what to do.
fn signing_hint(mut e: GitError) -> GitError {
    let all = format!("{}\n{}", e.stderr, e.message);
    if all.contains("gpg failed to sign") || all.contains("failed to write commit object") && all.contains("gpg") {
        let ask = if cfg!(target_os = "macos") {
            "If GPG asks for a passphrase in Terminal, install pinentry-mac (brew install pinentry-mac) and add “pinentry-program $(which pinentry-mac)” to ~/.gnupg/gpg-agent.conf."
        } else if cfg!(windows) {
            "If your key has a passphrase, install Gpg4win (gpg4win.org): it can ask for it in a window."
        } else {
            "If your key has a passphrase, install a graphical pinentry (for example pinentry-gnome3) so GPG can ask for it in a window."
        };
        e.message = format!("Git couldn’t sign the commit with GPG. {ask} Or turn off commit signing in Settings › Git.");
    } else if all.contains("ssh-keygen") || all.contains("Couldn't load public key") || all.contains("No private key found") {
        e.message = "Git couldn’t sign the commit with your SSH key. Check user.signingkey in Settings › Git, and that the key is loaded (ssh-add).".into();
    }
    e
}

pub fn last_message(root: &Path) -> R<String> {
    Ok(out(root, &["log", "-1", "--format=%B"])?.trim_end().to_string())
}

pub fn set_identity(name: &str, email: &str) -> R<()> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
    quiet(&home, &["config", "--global", "user.name", name])?;
    quiet(&home, &["config", "--global", "user.email", email])
}

/// Set or unset a git config value. scope: "global" or "local".
pub fn set_config(root: Option<&Path>, scope: &str, key: &str, value: Option<&str>) -> R<()> {
    let allowed = ["user.name", "user.email", "commit.gpgsign", "tag.gpgsign", "gpg.format", "user.signingkey", "pull.rebase", "fetch.prune", "init.defaultBranch", "push.autoSetupRemote", "core.autocrlf", "rebase.autoStash", "merge.conflictStyle", "gpg.program", "gpg.ssh.program"];
    if !allowed.contains(&key) {
        return Err(GitError::msg(format!("Burl doesn’t change {key}.")));
    }
    let cwd = match (scope, root) {
        ("local", Some(r)) => r.to_path_buf(),
        ("local", None) => return Err(GitError::msg("Open a repository first.")),
        _ => dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")),
    };
    let sflag = if scope == "local" { "--local" } else { "--global" };
    match value {
        Some(v) if !v.is_empty() => quiet(&cwd, &["config", sflag, key, v]),
        _ => out_ok(&cwd, &["config", sflag, "--unset", key], &[0, 5]).map(|_| ()),
    }
}

// ---------------------------------------------------------------- branches

pub fn checkout(root: &Path, r: &str) -> R<()> {
    quiet(root, &["checkout", r, "--"])
}

pub fn checkout_remote(root: &Path, remote_ref: &str, local: &str) -> R<Value> {
    let exists = out_ok(root, &["rev-parse", "--verify", "-q", &format!("refs/heads/{local}")], &[0, 1])?;
    if exists.code == 0 {
        quiet(root, &["checkout", local, "--"])?;
        return Ok(json!({ "existed": true }));
    }
    quiet(root, &["checkout", "-b", local, "--track", remote_ref])?;
    Ok(json!({ "existed": false }))
}

pub fn create_branch(root: &Path, name: &str, start: Option<&str>, checkout: bool) -> R<()> {
    let mut args = if checkout { vec!["checkout", "-b", name] } else { vec!["branch", name] };
    if let Some(s) = start {
        args.push(s);
    }
    quiet(root, &args)
}

pub fn delete_branch(root: &Path, name: &str, force: bool) -> R<()> {
    quiet(root, &["branch", if force { "-D" } else { "-d" }, name])
}

pub fn rename_branch(root: &Path, old: &str, new: &str) -> R<()> {
    quiet(root, &["branch", "-m", old, new])
}

pub fn delete_remote_branch(root: &Path, remote: &str, branch: &str, progress: Progress) -> R<()> {
    run(root, &["push", "--progress", remote, "--delete", branch], Opts { progress, ..Default::default() }).map(|_| ())
}

pub fn is_ancestor(root: &Path, a: &str, b: &str) -> R<bool> {
    Ok(out_ok(root, &["merge-base", "--is-ancestor", a, b], &[0, 1])?.code == 0)
}

/// Moves a branch that isn't checked out forward to `target`. `git branch -f`
/// (not `update-ref`) so git refuses a branch checked out in any worktree,
/// whose files would otherwise show changes nobody made.
pub fn fast_forward(root: &Path, branch: &str, target: &str) -> R<()> {
    if !is_ancestor(root, &format!("refs/heads/{branch}"), target)? {
        return Err(GitError::msg(format!("{branch} cannot be fast-forwarded to {target}; the branches have diverged.")));
    }
    let hash = out(root, &["rev-parse", "--verify", "-q", &format!("{target}^{{commit}}")])?.trim().to_string();
    move_branch(root, branch, &hash)
}

/// Points a branch that isn't checked out (here or in another worktree) at a
/// commit. With a hash as the start point, `--no-track` leaves its upstream alone.
pub fn move_branch(root: &Path, name: &str, hash: &str) -> R<()> {
    quiet(root, &["branch", "-f", "--no-track", name, hash])
}

/// Points a branch at a commit (used to undo a branch deletion).
pub fn restore_branch(root: &Path, name: &str, hash: &str) -> R<()> {
    quiet(root, &["branch", name, hash])
}

fn conflict_aware_env<S: AsRef<str>>(root: &Path, args: &[S], env: Vec<(String, String)>, progress: Progress) -> R<Value> {
    match run(root, args, Opts { env, progress, ..Default::default() }) {
        Ok(o) => match repo_state(&git_dir(root)?) {
            // Stopped on purpose (an "edit" step): not a conflict, but not finished either.
            Some(state) => Ok(json!({ "conflicts": false, "paused": true, "state": state, "output": o.stdout })),
            None => Ok(json!({ "conflicts": false, "output": o.stdout })),
        },
        Err(e) => {
            if let Some(state) = repo_state(&git_dir(root)?) {
                return Ok(json!({ "conflicts": true, "state": state, "message": e.message, "stderr": e.stderr, "stdout": e.stdout }));
            }
            let st = status(root)?;
            if !st.conflicted.is_empty() {
                return Ok(json!({ "conflicts": true, "state": null, "message": e.message, "stderr": e.stderr, "stdout": e.stdout }));
            }
            Err(e)
        }
    }
}

fn conflict_aware<S: AsRef<str>>(root: &Path, args: &[S]) -> R<Value> {
    conflict_aware_env(root, args, vec![], None)
}

pub fn merge(root: &Path, r: &str, opts: &Value) -> R<Value> {
    let flag = |k: &str| opts.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
    let mut args = vec!["merge", "--no-edit"];
    if flag("ffOnly") {
        args.push("--ff-only");
    }
    if flag("noFf") {
        args.push("--no-ff");
    }
    if flag("squash") {
        args.push("--squash");
    }
    args.push(r);
    conflict_aware(root, &args)
}

pub fn rebase(root: &Path, onto: &str, branch: Option<&str>) -> R<Value> {
    let mut args = vec!["rebase", onto];
    if let Some(b) = branch {
        args.push(b);
    }
    conflict_aware(root, &args)
}

pub fn cherry_pick(root: &Path, hash: &str, is_merge: bool, opts: &Value) -> R<Value> {
    let mut args = vec!["cherry-pick"];
    if is_merge {
        args.extend(["-m", "1"]);
    }
    if opts.get("noCommit").and_then(|v| v.as_bool()).unwrap_or(false) {
        args.push("--no-commit");
    }
    if opts.get("recordOrigin").and_then(|v| v.as_bool()).unwrap_or(false) {
        args.push("-x");
    }
    args.push(hash);
    conflict_aware(root, &args)
}

pub fn revert(root: &Path, hash: &str, is_merge: bool) -> R<Value> {
    let mut args = vec!["revert", "--no-edit"];
    if is_merge {
        args.extend(["-m", "1"]);
    }
    args.push(hash);
    conflict_aware(root, &args)
}

pub fn cherry_pick_many(root: &Path, hashes: &[String]) -> R<Value> {
    let mut args = vec!["cherry-pick".to_string()];
    args.extend(hashes.iter().cloned());
    conflict_aware(root, &args)
}

pub fn revert_many(root: &Path, hashes: &[String]) -> R<Value> {
    let mut args = vec!["revert".to_string(), "--no-edit".to_string()];
    args.extend(hashes.iter().cloned());
    conflict_aware(root, &args)
}

pub fn format_patch(root: &Path, hashes: &[String]) -> R<String> {
    let mut s = String::new();
    for h in hashes {
        s.push_str(&out(root, &["format-patch", "-1", "--stdout", h])?);
    }
    Ok(s)
}

pub fn compare_files(root: &Path, a: &str, b: Option<&str>) -> R<Value> {
    let mut args = vec!["diff", "--name-status", "-z", "-M", a];
    if let Some(b) = b {
        args.push(b);
    }
    args.push("--");
    Ok(Value::Array(parse_name_status(&out(root, &args)?)))
}

pub fn amend_message(root: &Path, message: &str) -> R<()> {
    run(root, &["commit", "--amend", "--only", "--no-verify", "-F", "-"], Opts { input: Some(message.as_bytes().to_vec()), ..Default::default() }).map(|_| ()).map_err(signing_hint)
}

/// HEAD's first-parent chain, newest first, stopping at the first merge.
fn linear_chain(root: &Path) -> R<Vec<(String, bool)>> {
    let raw = out(root, &["rev-list", "--first-parent", "--parents", "--max-count=20000", "HEAD"])?;
    let mut chain = vec![];
    for line in raw.trim().lines() {
        let mut it = line.split(' ');
        let h = it.next().unwrap_or("").to_string();
        let parents: Vec<&str> = it.collect();
        if parents.len() > 1 {
            break;
        }
        chain.push((h, parents.is_empty()));
    }
    Ok(chain)
}

/// Rewrites recent history on the current branch with a scripted interactive rebase.
///
/// kind: "drop" | "squash" | "reword" | "move" | "plan"
///   plan: steps (oldest first): [{hash, action: pick|reword|squash|fixup|drop|edit, message?}],
///         every commit from the oldest one up to HEAD, in the new order.
pub fn rewrite_history(root: &Path, spec: &Value) -> R<Value> {
    let kind = spec["kind"].as_str().unwrap_or("");
    let hashes: Vec<String> = spec["hashes"].as_array().map(|a| a.iter().filter_map(|h| h.as_str().map(String::from)).collect()).unwrap_or_default();
    let message = spec["message"].as_str();
    let direction = spec["direction"].as_str().unwrap_or("");
    let head = head_hash(root)?.ok_or_else(|| GitError::msg("This repository has no commits yet."))?;
    if kind == "reword" && hashes.first() == Some(&head) {
        amend_message(root, message.unwrap_or(""))?;
        return Ok(json!({ "conflicts": false }));
    }
    let chain = linear_chain(root)?;
    let pos = |h: &str| chain.iter().position(|(x, _)| x == h);
    let only = || GitError::msg("Only commits on the current branch since its last merge can be changed this way.");
    let tmp = temp_dir("burl-rebase-")?;
    let amend = |file: &Path| format!("exec git commit --amend --only --no-verify --allow-empty -F {}", sh_path(file));
    let mut lines: Vec<String>;
    let deepest: usize;

    if kind == "plan" {
        let steps = spec["steps"].as_array().cloned().unwrap_or_default();
        if steps.is_empty() {
            return Err(GitError::msg("Nothing to do."));
        }
        let mut max = 0;
        for st in &steps {
            let h = st["hash"].as_str().unwrap_or("");
            max = max.max(pos(h).ok_or_else(only)?);
        }
        if steps.len() != max + 1 {
            return Err(GitError::msg("The plan has to list every commit from the oldest one up to HEAD."));
        }
        deepest = max;
        lines = vec![];
        for (i, st) in steps.iter().enumerate() {
            let h = st["hash"].as_str().unwrap_or("");
            let action = st["action"].as_str().unwrap_or("pick");
            let msg_file = tmp.join(format!("msg-{i}.txt"));
            match action {
                "pick" => lines.push(format!("pick {h}")),
                "drop" => lines.push(format!("drop {h}")),
                "edit" => lines.push(format!("edit {h}")),
                "reword" => {
                    std::fs::write(&msg_file, st["message"].as_str().unwrap_or(""))?;
                    lines.push(format!("pick {h}"));
                    lines.push(amend(&msg_file));
                }
                "squash" | "fixup" => {
                    if !lines.iter().any(|l| l.starts_with("pick ") || l.starts_with("edit ")) {
                        return Err(GitError::msg("The first commit kept can’t be squashed: there’s nothing before it to squash into."));
                    }
                    lines.push(format!("fixup {h}"));
                    if let Some(m) = st["message"].as_str().filter(|_| action == "squash") {
                        std::fs::write(&msg_file, m)?;
                        lines.push(amend(&msg_file));
                    }
                }
                other => return Err(GitError::msg(format!("Unknown step {other}"))),
            }
        }
    } else {
        for h in &hashes {
            pos(h).ok_or_else(only)?;
        }
        let mut d = hashes.iter().filter_map(|h| pos(h)).max().unwrap_or(0);
        if kind == "move" && direction == "down" {
            d += 1;
            if d >= chain.len() {
                return Err(GitError::msg("That commit can’t move further down."));
            }
        }
        if kind == "move" && direction == "up" && pos(&hashes[0]) == Some(0) {
            return Err(GitError::msg("That commit is already the newest."));
        }
        deepest = d;
        let affected: Vec<String> = chain[..=deepest].iter().rev().map(|(h, _)| h.clone()).collect();
        let msg_file = tmp.join("message.txt");
        if let Some(m) = message {
            std::fs::write(&msg_file, m)?;
        }
        lines = affected.iter().map(|h| format!("pick {h}")).collect();
        let is_sel = |l: &str| hashes.iter().any(|h| l.ends_with(h.as_str()));
        match kind {
            "drop" => {
                for l in lines.iter_mut() {
                    if is_sel(l) {
                        *l = l.replacen("pick", "drop", 1);
                    }
                }
            }
            "squash" => {
                let idx: Vec<usize> = lines.iter().enumerate().filter(|(_, l)| is_sel(l)).map(|(i, _)| i).collect();
                if idx.len() < 2 {
                    return Err(GitError::msg("Pick at least two commits to squash."));
                }
                if idx[idx.len() - 1] - idx[0] != idx.len() - 1 {
                    return Err(GitError::msg("Squash needs commits that are next to each other."));
                }
                for &i in &idx[1..] {
                    lines[i] = lines[i].replacen("pick", "fixup", 1);
                }
                lines.insert(idx[idx.len() - 1] + 1, amend(&msg_file));
            }
            "reword" => {
                let i = lines.iter().position(|l| l.ends_with(hashes[0].as_str())).unwrap();
                lines.insert(i + 1, amend(&msg_file));
            }
            "move" => {
                let i = lines.iter().position(|l| l.ends_with(hashes[0].as_str())).unwrap();
                let j = if direction == "down" { i - 1 } else { i + 1 };
                lines.swap(i, j);
            }
            other => return Err(GitError::msg(format!("Unknown rewrite {other}"))),
        }
    }
    let oldest = &chain[deepest];
    let base = if oldest.1 { "--root".to_string() } else { format!("{}^", oldest.0) };
    let todo = tmp.join("todo.txt");
    std::fs::write(&todo, lines.join("\n") + "\n")?;
    let env = vec![("GIT_SEQUENCE_EDITOR".into(), format!("cp {}", sh_path(&todo)))];
    let r = conflict_aware_env(root, &["rebase", "-i", "--autostash", "--no-autosquash", &base], env, None);
    let _ = std::fs::remove_dir_all(&tmp);
    r
}

/// Sets the branch a local branch tracks; `None` stops it tracking any.
pub fn set_upstream(root: &Path, branch: &str, upstream: Option<&str>) -> R<()> {
    match upstream {
        Some(u) => quiet(root, &["branch", &format!("--set-upstream-to={u}"), branch]),
        None => quiet(root, &["branch", "--unset-upstream", branch]),
    }
}

pub fn reset(root: &Path, hash: &str, mode: &str) -> R<()> {
    if !["soft", "mixed", "hard", "keep"].contains(&mode) {
        return Err(GitError::msg("Bad reset mode"));
    }
    quiet(root, &["reset", &format!("--{mode}"), hash])
}

/// Every tracked file a hard reset would overwrite or delete, with "D" for those not on disk.
fn tracked_changes(root: &Path) -> R<Vec<(String, String)>> {
    let st = status(root)?;
    let mut paths: Vec<String> = vec![];
    for f in st.staged.iter().chain(&st.unstaged).chain(&st.conflicted) {
        if f["status"] == "?" {
            continue;
        }
        for k in ["path", "origPath"] {
            if let Some(p) = f[k].as_str().filter(|p| !paths.iter().any(|x| x == p)) {
                paths.push(p.to_string());
            }
        }
    }
    paths.into_iter().map(|p| Ok((p.clone(), if safe_join(root, &p)?.symlink_metadata().is_ok() { "M".into() } else { "D".into() }))).collect()
}

/// What a hard reset would touch: how many files with uncommitted changes, and which are too big to put aside.
pub fn reset_preview(root: &Path) -> R<Value> {
    let files = tracked_changes(root)?;
    let mut total = 0;
    let mut too_big = vec![];
    for (p, _) in files.iter().filter(|f| f.1 != "D") {
        let Ok(m) = safe_join(root, p)?.symlink_metadata() else { continue };
        if !m.is_file() || m.len() > BACKUP_FILE_MAX || total + m.len() > BACKUP_TOTAL_MAX {
            too_big.push(p.clone());
        } else {
            total += m.len();
        }
    }
    Ok(json!({ "files": files.len(), "tooBig": too_big }))
}

/// A hard reset that first puts uncommitted changes aside. `accepted`: files the user agreed to lose
/// (too big to copy). When anything else can't be copied, nothing is reset.
pub fn reset_hard(root: &Path, hash: &str, accepted: &[String], backups: &Path) -> R<Value> {
    let files = tracked_changes(root)?;
    let mut id = None;
    if !files.is_empty() {
        let failed = || GitError::msg("Your uncommitted changes couldn’t be put aside, so nothing was reset. Commit or stash them, then try again.");
        let b = backup(root, &files, Some(backups)).ok_or_else(failed)?;
        let (dir, manifest) = backup_manifest(backups, &b)?;
        let lost = manifest["files"].as_array().into_iter().flatten().any(|f| f["kind"] == "skipped" && !accepted.iter().any(|a| Some(a.as_str()) == f["path"].as_str()));
        if lost {
            let _ = std::fs::remove_dir_all(&dir);
            return Err(failed());
        }
        id = Some(b);
    }
    reset(root, hash, "hard")?;
    Ok(json!({ "backup": id }))
}

/// Takes a hard reset back: the branch, then the uncommitted changes (unstaged).
pub fn undo_reset_hard(root: &Path, hash: &str, backups: &Path, id: Option<&str>) -> R<Value> {
    if let Some(id) = id {
        check_untouched(root, backups, id)?;
    }
    reset(root, hash, "keep")?;
    match id {
        Some(id) => restore_backup(root, backups, id, false),
        None => Ok(json!({ "restored": 0, "skipped": 0 })),
    }
}

pub fn abort_operation(root: &Path) -> R<()> {
    match repo_state(&git_dir(root)?) {
        Some(state) => quiet(root, &[state, "--abort"]),
        None => Ok(()),
    }
}

pub fn continue_operation(root: &Path) -> R<Value> {
    match repo_state(&git_dir(root)?) {
        None => Ok(json!({ "conflicts": false })),
        Some("merge") => {
            // No editor runs, so strip git's "# Conflicts:" notes from the prepared message ourselves.
            quiet(root, &["commit", "--no-edit", "--cleanup=strip"]).map_err(signing_hint)?;
            Ok(json!({ "conflicts": false }))
        }
        Some(state) => conflict_aware(root, &[state, "--continue"]),
    }
}

pub fn skip_rebase_commit(root: &Path) -> R<Value> {
    let state = repo_state(&git_dir(root)?).unwrap_or("rebase");
    let state = if state == "am" { "am" } else if state == "cherry-pick" || state == "revert" { state } else { "rebase" };
    conflict_aware(root, &[state, "--skip"])
}

/// A line git writes around a conflict: "<<<<<<< name" or ">>>>>>> name".
fn has_conflict_markers(bytes: &[u8]) -> bool {
    if bytes.iter().take(8000).any(|&c| c == 0) {
        return false; // a binary file has no lines to look at
    }
    let marker = |l: &[u8]| (l.starts_with(b"<<<<<<<") || l.starts_with(b">>>>>>>")) && matches!(l.get(7), None | Some(b' ' | b'\r'));
    bytes.split(|&c| c == b'\n').any(marker)
}

/// side: "ours" | "theirs" take that side; "delete" removes the file; anything else marks it resolved as it is,
/// which is refused while it still has conflict markers unless `force`.
pub fn resolve_conflict(root: &Path, file: &str, side: Option<&str>, force: bool) -> R<()> {
    match side {
        Some("ours") | Some("theirs") => {
            quiet(root, &["checkout", &format!("--{}", side.unwrap()), "--", file])?;
            quiet(root, &["add", "--", file])
        }
        Some("delete") => quiet(root, &["rm", "-q", "--", file]),
        _ if !force && std::fs::read(safe_join(root, file)?).is_ok_and(|b| has_conflict_markers(&b)) => {
            Err(GitError::msg(format!("{file} still has conflict markers.")).with_code("MARKERS_LEFT"))
        }
        _ => quiet(root, &["add", "--", file]),
    }
}

/// Writes the merged text the user put together and marks the file resolved.
pub fn save_resolution(root: &Path, file: &str, content: &str, mark: bool) -> R<()> {
    std::fs::write(safe_join(root, file)?, content)?;
    if mark {
        quiet(root, &["add", "--", file])?;
    }
    Ok(())
}

/// Restores one file to how it was at `rev` (in the working copy and index).
pub fn restore_file(root: &Path, rev: &str, file: &str, backups: Option<&Path>) -> R<Value> {
    let exists = safe_join(root, file)?.exists();
    let id = backup(root, &[(file.to_string(), if exists { "M".into() } else { "D".into() })], backups);
    quiet(root, &["checkout", rev, "--", file])?;
    Ok(json!({ "backup": id }))
}

// ---------------------------------------------------------------- stash & tags

pub fn stash_save(root: &Path, message: Option<&str>, opts: &Value) -> R<()> {
    let flag = |k: &str| opts.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
    let mut args: Vec<String> = vec!["stash".into(), "push".into()];
    if flag("staged") {
        args.push("--staged".into());
    } else if opts.get("includeUntracked").and_then(|v| v.as_bool()).unwrap_or(true) {
        args.push("--include-untracked".into());
    }
    if flag("keepIndex") {
        args.push("--keep-index".into());
    }
    if let Some(m) = message.filter(|m| !m.is_empty()) {
        args.push("-m".into());
        args.push(m.into());
    }
    if let Some(paths) = opts.get("paths").and_then(|p| p.as_array()) {
        if !paths.is_empty() {
            args.push("--".into());
            args.extend(paths.iter().filter_map(|p| p.as_str().map(String::from)));
        }
    }
    let r = run(root, &args, Opts::default())?;
    if r.stdout.contains("No local changes to save") {
        return Err(GitError::msg("There are no changes to stash."));
    }
    Ok(())
}

fn conflict_aware_stash(root: &Path, args: &[&str]) -> R<Value> {
    match run(root, args, Opts::default()) {
        Ok(_) => Ok(json!({ "conflicts": false })),
        Err(e) => {
            if !status(root)?.conflicted.is_empty() {
                return Ok(json!({ "conflicts": true, "message": e.message }));
            }
            Err(e)
        }
    }
}

pub fn stash_pop(root: &Path, r: &str) -> R<Value> {
    conflict_aware_stash(root, &["stash", "pop", r])
}

pub fn stash_apply(root: &Path, r: &str) -> R<Value> {
    conflict_aware_stash(root, &["stash", "apply", r])
}

pub fn stash_drop(root: &Path, r: &str) -> R<()> {
    quiet(root, &["stash", "drop", r])
}

/// Puts a dropped stash back (undo).
pub fn stash_store(root: &Path, hash: &str, message: &str) -> R<()> {
    quiet(root, &["stash", "store", "-m", message, hash])
}

pub fn create_tag(root: &Path, name: &str, hash: &str, message: Option<&str>) -> R<()> {
    match message.filter(|m| !m.is_empty()) {
        Some(m) => quiet(root, &["tag", "-a", name, "-m", m, hash]),
        None => quiet(root, &["tag", name, hash]),
    }
}

pub fn delete_tag(root: &Path, name: &str) -> R<()> {
    quiet(root, &["tag", "-d", name])
}

pub fn push_tag(root: &Path, remote: &str, name: &str, progress: Progress) -> R<()> {
    run(root, &["push", "--progress", remote, &format!("refs/tags/{name}")], Opts { progress, ..Default::default() }).map(|_| ())
}

pub fn push_all_tags(root: &Path, remote: &str, progress: Progress) -> R<()> {
    run(root, &["push", "--progress", remote, "--tags"], Opts { progress, ..Default::default() }).map(|_| ())
}

pub fn delete_remote_tag(root: &Path, remote: &str, name: &str, progress: Progress) -> R<()> {
    run(root, &["push", "--progress", remote, &format!(":refs/tags/{name}")], Opts { progress, ..Default::default() }).map(|_| ())
}

// ---------------------------------------------------------------- remotes

/// `git fetch` or `git pull` that also brings git's index of the history (the commit-graph) up to
/// date, which makes the graph several times quicker to read in a long history. git keeps it inside
/// .git and any git can use it. If your config says whether to write it, that stands.
fn with_history_index(root: &Path, args: &[&str]) -> Vec<String> {
    // looking this up isn't part of the fetch, so it's off this thread, where Git Output would list it
    let look = || out_ok(root, &["config", "--get", "fetch.writeCommitGraph"], &[0, 1]).map(|r| r.code == 0).unwrap_or(true);
    let chosen = std::thread::scope(|s| s.spawn(look).join().unwrap_or(true));
    let extra: &[&str] = if chosen { &[] } else { &["-c", "fetch.writeCommitGraph=true"] };
    extra.iter().chain(args).map(|s| s.to_string()).collect()
}

pub fn fetch(root: &Path, progress: Progress, background: bool) -> R<()> {
    run(root, &with_history_index(root, &["fetch", "--all", "--prune", "--progress"]), Opts { progress, env: background_env(background), ..Default::default() }).map(|_| ())
}

pub fn pull(root: &Path, mode: &str, progress: Progress, background: bool) -> R<Value> {
    let mut args = vec!["pull", "--progress", "--autostash"];
    match mode {
        "ff-only" => args.push("--ff-only"),
        "rebase" => args.push("--rebase"),
        _ => args.extend(["--no-rebase", "--ff"]),
    }
    match run(root, &with_history_index(root, &args), Opts { progress, env: background_env(background), ..Default::default() }) {
        Ok(_) => Ok(json!({ "conflicts": false })),
        Err(e) => match repo_state(&git_dir(root)?) {
            Some(state) => Ok(json!({ "conflicts": true, "state": state, "message": e.message })),
            None => Err(e),
        },
    }
}

/// Fetches the branch a forced push of `local` would replace, then says what that would remove.
/// When the fetch fails so does this: never force push on old information.
pub fn check_force_push(root: &Path, local: &str, upstream: Option<&str>, progress: Progress) -> R<Value> {
    let (remote, _, _) = push_target(root, local, upstream)?;
    run(root, &["fetch", "--progress", &remote], Opts { progress, ..Default::default() })?;
    push_loss(root, local, upstream)
}

/// An ordinary push of the current branch. Forced ones name their branch and what it must
/// still be on the server: `push_branch`.
pub fn push(root: &Path, opts: &Value, progress: Progress) -> R<Value> {
    let remote = opts.get("remote").and_then(|v| v.as_str());
    let st = status(root)?;
    let branch = st.branch.head.clone().ok_or_else(|| GitError::msg("You are not on a branch (detached HEAD). Create a branch first, then push it."))?;
    if st.branch.upstream.is_some() && remote.is_none() {
        run(root, &["push", "--progress"], Opts { progress, ..Default::default() })?;
        return Ok(json!({ "setUpstream": false }));
    }
    let list = remotes(root)?;
    let target = remote.map(String::from).or_else(|| if list.iter().any(|r| r == "origin") { Some("origin".into()) } else { list.first().cloned() });
    let target = target.ok_or_else(|| GitError::msg("This repository has no remote. Add one first (Remote > +).").with_code("NO_REMOTE"))?;
    let mut args: Vec<String> = vec!["push".into(), "--progress".into(), "-u".into()];
    args.push(target.clone());
    args.push(format!("refs/heads/{branch}:refs/heads/{branch}"));
    run(root, &args, Opts { progress, ..Default::default() })?;
    Ok(json!({ "setUpstream": true, "remote": target }))
}

/// Pushes one local branch to a branch of any name on a remote.
/// `opts`: `setUpstream`; `force` with `expect`, the commit the branch is on there: git refuses
/// if it has moved on, even when a background fetch has already seen the newer commits.
pub fn push_branch(root: &Path, remote: &str, local: &str, remote_branch: &str, opts: &Value, progress: Progress) -> R<()> {
    let flag = |k: &str| opts.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
    let mut args: Vec<String> = vec!["push".into(), "--progress".into()];
    if flag("force") {
        let expect = opts.get("expect").and_then(|v| v.as_str()).filter(|h| h.len() >= 40 && h.chars().all(|c| c.is_ascii_hexdigit()));
        let expect = expect.ok_or_else(|| GitError::msg("A force push has to say which commit it replaces."))?;
        args.push(format!("--force-with-lease=refs/heads/{remote_branch}:{expect}"));
    }
    if flag("setUpstream") {
        args.push("-u".into());
    }
    args.push(remote.into());
    args.push(format!("refs/heads/{local}:refs/heads/{remote_branch}"));
    run(root, &args, Opts { progress, ..Default::default() }).map(|_| ())
}

pub fn add_remote(root: &Path, name: &str, url: &str) -> R<()> {
    quiet(root, &["remote", "add", name, url])
}

pub fn remove_remote(root: &Path, name: &str) -> R<()> {
    quiet(root, &["remote", "remove", name])
}

pub fn rename_remote(root: &Path, old: &str, new: &str) -> R<()> {
    quiet(root, &["remote", "rename", old, new])
}

pub fn set_remote_url(root: &Path, name: &str, url: &str) -> R<()> {
    quiet(root, &["remote", "set-url", name, url])
}

pub fn remote_url(root: &Path, name: &str) -> R<Option<String>> {
    let r = out_ok(root, &["remote", "get-url", name], &[0, 2, 128])?;
    Ok(if r.code == 0 { Some(r.stdout.trim().to_string()) } else { None })
}

pub fn clone(url: &str, dest: &str, recurse: bool, progress: Progress) -> R<String> {
    let d = Path::new(dest);
    let parent = d.parent().ok_or_else(|| GitError::msg("Choose a folder to clone into."))?;
    if !parent.exists() {
        return Err(GitError::msg(format!("Folder {} does not exist.", parent.display())));
    }
    if d.exists() && std::fs::read_dir(d).map(|mut x| x.next().is_some()).unwrap_or(false) {
        return Err(GitError::msg(format!("{dest} already exists and is not empty.")));
    }
    let mut args = vec!["clone", "--progress"];
    if recurse {
        args.push("--recurse-submodules");
    }
    args.extend([url, dest]);
    run(parent, &args, Opts { progress, ..Default::default() })?;
    Ok(dest.to_string())
}

pub fn init(dir: &str) -> R<String> {
    std::fs::create_dir_all(dir)?;
    quiet(Path::new(dir), &["init"])?;
    repo_root(dir)
}

/// Adds a line to .gitignore. `rel` is a path ("build/out.log") or, with `pattern`, a pattern as is ("*.log").
pub fn add_to_gitignore(root: &Path, rel: &str, pattern: bool) -> R<()> {
    let file = root.join(".gitignore");
    let mut content = std::fs::read_to_string(&file).unwrap_or_default();
    let line = if pattern { rel.to_string() } else { format!("/{}", rel.trim_start_matches('/')) };
    if content.lines().any(|l| l == line) {
        return Ok(());
    }
    if !content.is_empty() && !content.ends_with('\n') {
        content.push('\n');
    }
    content.push_str(&line);
    content.push('\n');
    std::fs::write(file, content)?;
    Ok(())
}

pub fn checkout_pull_request(root: &Path, number: i64, branch: &str, slug: &str) -> R<Value> {
    let urls = super::read::remote_urls(root);
    let remote = urls.iter().find(|(_, u)| parse_github_slug(u).as_deref() == Some(slug)).or_else(|| urls.iter().find(|(n, _)| n == "origin")).map(|(n, _)| n.clone());
    let remote = remote.ok_or_else(|| GitError::msg("This repository has no GitHub remote for that pull request."))?;
    let exists = out_ok(root, &["rev-parse", "--verify", "-q", &format!("refs/heads/{branch}")], &[0, 1])?.code == 0;
    if !exists {
        quiet(root, &["fetch", &remote, &format!("pull/{number}/head:{branch}")])?;
    }
    quiet(root, &["checkout", branch, "--"])?;
    Ok(json!({ "branch": branch, "existed": exists }))
}

// ---------------------------------------------------------------- worktrees, submodules, LFS, patches, bisect

pub fn worktree_add(root: &Path, path: &str, branch: &str, new_branch: bool, start: Option<&str>) -> R<()> {
    let mut args = vec!["worktree", "add"];
    if new_branch {
        args.extend(["-b", branch, path]);
        if let Some(s) = start {
            args.push(s);
        }
    } else {
        args.extend([path, branch]);
    }
    quiet(root, &args)
}

pub fn worktree_remove(root: &Path, path: &str, force: bool) -> R<()> {
    let mut args = vec!["worktree", "remove"];
    if force {
        args.push("--force");
    }
    args.push(path);
    quiet(root, &args)
}

pub fn submodule_update(root: &Path, path: Option<&str>, opts: &Value, progress: Progress) -> R<()> {
    let mut args: Vec<&str> = vec!["submodule", "update", "--init", "--progress"];
    if opts.get("recursive").and_then(|v| v.as_bool()).unwrap_or(true) {
        args.push("--recursive");
    }
    if opts.get("remote").and_then(|v| v.as_bool()).unwrap_or(false) {
        args.push("--remote");
    }
    if let Some(p) = path {
        args.push("--");
        args.push(p);
    }
    run(root, &args, Opts { progress, ..Default::default() }).map(|_| ())
}

pub fn submodule_sync(root: &Path) -> R<()> {
    quiet(root, &["submodule", "sync", "--recursive"])
}

pub fn lfs_pull(root: &Path, progress: Progress) -> R<()> {
    run(root, &["lfs", "pull"], Opts { progress, ..Default::default() }).map(|_| ())
}

pub fn lfs_track(root: &Path, pattern: &str, untrack: bool) -> R<()> {
    quiet(root, &["lfs", if untrack { "untrack" } else { "track" }, pattern])
}

pub fn lfs_install(root: &Path) -> R<()> {
    quiet(root, &["lfs", "install", "--local"])
}

/// Applies a .patch/.diff file: `git am` for mailbox patches (made by format-patch), `git apply` otherwise.
pub fn apply_patch_file(root: &Path, file: &str) -> R<Value> {
    let head = std::fs::read(file).map_err(|_| GitError::msg("Couldn’t read that patch file."))?;
    let text = String::from_utf8_lossy(&head[..head.len().min(4096)]).to_string();
    let mailbox = text.starts_with("From ") && text.contains("\nSubject:");
    if mailbox {
        conflict_aware(root, &["am", "--3way", file])
    } else {
        conflict_aware(root, &["apply", "--3way", "--whitespace=nowarn", file])
    }
}

pub fn bisect_start(root: &Path, bad: &str, good: &str) -> R<Value> {
    quiet(root, &["bisect", "reset"]).ok();
    let o = run(root, &["bisect", "start", bad, good, "--"], Opts::default())?;
    Ok(json!({ "output": o.stdout.trim() }))
}

pub fn bisect_mark(root: &Path, mark: &str, hash: Option<&str>) -> R<Value> {
    if !["good", "bad", "skip"].contains(&mark) {
        return Err(GitError::msg("Mark a commit good, bad or skip."));
    }
    let mut args = vec!["bisect", mark];
    if let Some(h) = hash {
        args.push(h);
    }
    let o = run(root, &args, Opts::default())?;
    Ok(json!({ "output": o.stdout.trim() }))
}

pub fn bisect_reset(root: &Path) -> R<()> {
    quiet(root, &["bisect", "reset"])
}
