//! Burl: a Git client with a commit graph. The interface (React, in `ui/`) runs
//! in the system web view; everything it does goes through two commands here,
//! `git` and `app`, which run the work off the main thread and answer with JSON.

mod accounts;
pub mod askpass;
mod avatars;
mod editors;
pub mod git;
#[cfg(all(feature = "harness", unix))]
mod harness;
mod menu;
mod platform;
pub mod process;
mod pty;
pub mod scan;
mod settings;
mod updates;
mod watch;

use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;

pub struct AppState {
    pub data_dir: PathBuf,
    pub settings: Arc<settings::Settings>,
    accounts: Arc<accounts::Accounts>,
    avatars: Arc<avatars::Avatars>,
    terms: Arc<pty::Terminals>,
    watcher: watch::RepoWatcher,
    askpass: Mutex<Option<askpass::Handle>>,
    prompts: Mutex<HashMap<u64, Sender<Option<String>>>>,
    prompt_seq: AtomicU64,
    scans: Mutex<HashMap<String, Arc<AtomicBool>>>,
    theme_source: Mutex<String>,
}

type Res = Result<Value, Value>;

fn err(message: impl Into<String>) -> Value {
    json!({ "message": message.into() })
}

fn gerr(e: git::GitError) -> Value {
    serde_json::to_value(e).unwrap_or_else(|_| err("git failed"))
}

// ---------------------------------------------------------------- arguments

struct Args<'a>(&'a [Value]);

impl<'a> Args<'a> {
    fn v(&self, i: usize) -> &Value {
        self.0.get(i).unwrap_or(&Value::Null)
    }
    fn s(&self, i: usize) -> Result<String, Value> {
        self.v(i).as_str().map(String::from).ok_or_else(|| err(format!("Missing argument {i}")))
    }
    fn os(&self, i: usize) -> Option<String> {
        self.v(i).as_str().filter(|s| !s.is_empty()).map(String::from)
    }
    fn b(&self, i: usize) -> bool {
        self.v(i).as_bool().unwrap_or(false)
    }
    fn b_or(&self, i: usize, d: bool) -> bool {
        self.v(i).as_bool().unwrap_or(d)
    }
    fn n(&self, i: usize, d: usize) -> usize {
        self.v(i).as_u64().map(|x| x as usize).unwrap_or(d)
    }
    fn list(&self, i: usize) -> Vec<String> {
        self.v(i).as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
    }
    fn root(&self) -> Result<PathBuf, Value> {
        let r = self.s(0)?;
        let p = PathBuf::from(&r);
        if !p.is_absolute() || !p.is_dir() {
            return Err(err("That repository folder no longer exists."));
        }
        Ok(p)
    }
}

fn ok<T: serde::Serialize>(r: git::R<T>) -> Res {
    r.map(|v| serde_json::to_value(v).unwrap_or(Value::Null)).map_err(gerr)
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

fn emit(app: &AppHandle, event: &str, payload: Value) {
    let _ = app.emit(event, payload);
}

// ---------------------------------------------------------------- git

fn git_op(app: &AppHandle, st: &AppState, op: &str, a: Args) -> Res {
    use git::{read, write};
    let progress_app = app.clone();
    let progress = move |line: &str| emit(&progress_app, "git:progress", json!(line));
    let pr: Option<&dyn Fn(&str)> = Some(&progress);
    let backups = st.data_dir.join("discard-backups");
    match op {
        "repoRoot" => ok(read::repo_root(&a.s(0)?)),
        "snapshot" => {
            let filter = read::GraphFilter::from_value(Some(a.v(2)));
            ok(read::snapshot(&a.root()?, a.n(1, 1500), &filter, a.os(3).as_deref()))
        }
        "status" => ok(read::status_value(&a.root()?)),
        "commitDetails" => ok(read::commit_details(&a.root()?, &a.s(1)?)),
        "commitMessages" => ok(read::commit_messages(&a.root()?, &a.list(1))),
        "diff" => ok(read::diff(&a.root()?, a.v(1))),
        "blobPair" => ok(read::blob_pair(&a.root()?, a.v(1))),
        "stage" => ok(write::stage(&a.root()?, &a.list(1))),
        "unstage" => ok(write::unstage(&a.root()?, &a.list(1))),
        "discard" => ok(write::discard(&a.root()?, a.v(1).as_array().map(|v| v.as_slice()).unwrap_or(&[]), Some(&backups))),
        "discardAll" => ok(write::discard_all(&a.root()?, Some(&backups))),
        "restoreBackup" => ok(write::restore_backup(&a.root()?, &backups, &a.s(1)?, a.b(2))),
        "applyPatch" => {
            let o = a.v(2);
            ok(write::apply_patch(&a.root()?, &a.s(1)?, o["cached"].as_bool().unwrap_or(false), o["reverse"].as_bool().unwrap_or(false)))
        }
        "commit" => ok(write::commit(&a.root()?, &a.s(1)?, a.v(2))),
        "lastMessage" => ok(write::last_message(&a.root()?)),
        "setIdentity" => ok(write::set_identity(&a.s(0)?, &a.s(1)?)),
        "getConfig" => {
            let root = a.os(0).map(PathBuf::from);
            ok(read::get_config(root.as_deref(), &a.list(1)))
        }
        "setConfig" => {
            let root = a.os(0).map(PathBuf::from);
            ok(write::set_config(root.as_deref(), &a.s(1)?, &a.s(2)?, a.v(3).as_str()))
        }
        "checkout" => ok(write::checkout(&a.root()?, &a.s(1)?)),
        "checkoutRemote" => ok(write::checkout_remote(&a.root()?, &a.s(1)?, &a.s(2)?)),
        "createBranch" => ok(write::create_branch(&a.root()?, &a.s(1)?, a.os(2).as_deref(), a.b_or(3, true))),
        "deleteBranch" => ok(write::delete_branch(&a.root()?, &a.s(1)?, a.b(2))),
        "renameBranch" => ok(write::rename_branch(&a.root()?, &a.s(1)?, &a.s(2)?)),
        "restoreBranch" => ok(write::restore_branch(&a.root()?, &a.s(1)?, &a.s(2)?)),
        "deleteRemoteBranch" => ok(write::delete_remote_branch(&a.root()?, &a.s(1)?, &a.s(2)?, pr)),
        "isAncestor" => ok(write::is_ancestor(&a.root()?, &a.s(1)?, &a.s(2)?)),
        "fastForward" => ok(write::fast_forward(&a.root()?, &a.s(1)?, &a.s(2)?)),
        "moveBranch" => ok(write::move_branch(&a.root()?, &a.s(1)?, &a.s(2)?)),
        "relation" => ok(read::relation(&a.root()?, &a.s(1)?, &a.s(2)?)),
        "pushLoss" => ok(read::push_loss(&a.root()?, &a.s(1)?, a.os(2).as_deref())),
        "checkForcePush" => ok(write::check_force_push(&a.root()?, &a.s(1)?, a.os(2).as_deref(), pr)),
        "onlyOn" => ok(read::only_on(&a.root()?, &a.s(1)?, a.os(2).as_deref())),
        "pushBranch" => ok(write::push_branch(&a.root()?, &a.s(1)?, &a.s(2)?, &a.s(3)?, a.v(4), pr)),
        "merge" => ok(write::merge(&a.root()?, &a.s(1)?, a.v(2))),
        "rebase" => ok(write::rebase(&a.root()?, &a.s(1)?, a.os(2).as_deref())),
        "cherryPick" => ok(write::cherry_pick(&a.root()?, &a.s(1)?, a.b(2), a.v(3))),
        "revert" => ok(write::revert(&a.root()?, &a.s(1)?, a.b(2))),
        "cherryPickMany" => ok(write::cherry_pick_many(&a.root()?, &a.list(1))),
        "revertMany" => ok(write::revert_many(&a.root()?, &a.list(1))),
        "compareFiles" => ok(write::compare_files(&a.root()?, &a.s(1)?, a.os(2).as_deref())),
        "amendMessage" => ok(write::amend_message(&a.root()?, &a.s(1)?)),
        "rewriteHistory" => ok(write::rewrite_history(&a.root()?, a.v(1))),
        "setUpstream" => ok(write::set_upstream(&a.root()?, &a.s(1)?, a.os(2).as_deref())),
        "reset" => ok(write::reset(&a.root()?, &a.s(1)?, &a.os(2).unwrap_or_else(|| "mixed".into()))),
        "resetPreview" => ok(write::reset_preview(&a.root()?)),
        "resetHard" => ok(write::reset_hard(&a.root()?, &a.s(1)?, &a.list(2), &backups)),
        "undoResetHard" => ok(write::undo_reset_hard(&a.root()?, &a.s(1)?, &backups, a.os(2).as_deref())),
        "abortOperation" => ok(write::abort_operation(&a.root()?)),
        "continueOperation" => ok(write::continue_operation(&a.root()?)),
        "skipRebaseCommit" => ok(write::skip_rebase_commit(&a.root()?)),
        "resolveConflict" => ok(write::resolve_conflict(&a.root()?, &a.s(1)?, a.v(2).as_str(), a.b_or(3, false))),
        "saveResolution" => ok(write::save_resolution(&a.root()?, &a.s(1)?, &a.s(2)?, a.b_or(3, true))),
        "conflictFile" => ok(read::conflict_file(&a.root()?, &a.s(1)?)),
        "restoreFile" => ok(write::restore_file(&a.root()?, &a.s(1)?, &a.s(2)?, Some(&backups))),
        "stashSave" => ok(write::stash_save(&a.root()?, a.v(1).as_str(), a.v(2))),
        "stashPop" => ok(write::stash_pop(&a.root()?, &a.os(1).unwrap_or_else(|| "stash@{0}".into()))),
        "stashApply" => ok(write::stash_apply(&a.root()?, &a.os(1).unwrap_or_else(|| "stash@{0}".into()))),
        "stashDrop" => ok(write::stash_drop(&a.root()?, &a.s(1)?)),
        "stashStore" => ok(write::stash_store(&a.root()?, &a.s(1)?, &a.os(2).unwrap_or_else(|| "Restored stash".into()))),
        "createTag" => ok(write::create_tag(&a.root()?, &a.s(1)?, &a.s(2)?, a.v(3).as_str())),
        "deleteTag" => ok(write::delete_tag(&a.root()?, &a.s(1)?)),
        "pushTag" => ok(write::push_tag(&a.root()?, &a.s(1)?, &a.s(2)?, pr)),
        "pushAllTags" => ok(write::push_all_tags(&a.root()?, &a.s(1)?, pr)),
        "deleteRemoteTag" => ok(write::delete_remote_tag(&a.root()?, &a.s(1)?, &a.s(2)?, pr)),
        "fetch" => {
            let bg = a.v(1)["background"].as_bool().unwrap_or(false);
            ok(write::fetch(&a.root()?, if bg { None } else { pr }, bg))
        }
        "pull" => {
            let bg = a.v(2)["background"].as_bool().unwrap_or(false);
            ok(write::pull(&a.root()?, &a.os(1).unwrap_or_else(|| "ff".into()), if bg { None } else { pr }, bg))
        }
        "push" => ok(write::push(&a.root()?, a.v(1), pr)),
        "summaries" => Ok(json!(read::summaries(a.list(0)))),
        "checkoutPullRequest" => {
            let o = a.v(1);
            ok(write::checkout_pull_request(&a.root()?, o["number"].as_i64().unwrap_or(0), o["branch"].as_str().unwrap_or(""), o["slug"].as_str().unwrap_or("")))
        }
        "addRemote" => ok(write::add_remote(&a.root()?, &a.s(1)?, &a.s(2)?)),
        "removeRemote" => ok(write::remove_remote(&a.root()?, &a.s(1)?)),
        "renameRemote" => ok(write::rename_remote(&a.root()?, &a.s(1)?, &a.s(2)?)),
        "setRemoteUrl" => ok(write::set_remote_url(&a.root()?, &a.s(1)?, &a.s(2)?)),
        "remoteUrl" => ok(write::remote_url(&a.root()?, &a.s(1)?)),
        "clone" => ok(write::clone(&a.s(0)?, &a.s(1)?, a.v(2)["recurse"].as_bool().unwrap_or(true), pr)),
        "init" => ok(write::init(&a.s(0)?)),
        "addToGitignore" => ok(write::add_to_gitignore(&a.root()?, &a.s(1)?, a.b(2))),
        "fileHistory" => ok(read::file_history(&a.root()?, &a.s(1)?, a.n(2, 500))),
        "blame" => ok(read::blame(&a.root()?, &a.s(1)?, a.os(2).as_deref())),
        "reflog" => ok(read::reflog(&a.root()?, a.n(1, 300))),
        "searchCommits" => ok(read::search_commits(&a.root()?, a.v(1))),
        "treeFiles" => ok(read::tree_files(&a.root()?, &a.s(1)?)),
        "fileAt" => ok(read::file_at(&a.root()?, &a.s(1)?, &a.s(2)?)),
        "worktrees" => ok(read::worktrees(&a.root()?, true)),
        "worktreeAdd" => ok(write::worktree_add(&a.root()?, &a.s(1)?, &a.s(2)?, a.b(3), a.os(4).as_deref())),
        "worktreeRemove" => ok(write::worktree_remove(&a.root()?, &a.s(1)?, a.b(2))),
        "submoduleUpdate" => ok(write::submodule_update(&a.root()?, a.os(1).as_deref(), a.v(2), pr)),
        "submoduleSync" => ok(write::submodule_sync(&a.root()?)),
        "lfsPull" => ok(write::lfs_pull(&a.root()?, pr)),
        "lfsTrack" => ok(write::lfs_track(&a.root()?, &a.s(1)?, false)),
        "lfsUntrack" => ok(write::lfs_track(&a.root()?, &a.s(1)?, true)),
        "lfsInstall" => ok(write::lfs_install(&a.root()?)),
        "lfsFiles" => ok(read::lfs_files(&a.root()?)),
        "applyPatchFile" => ok(write::apply_patch_file(&a.root()?, &a.s(1)?)),
        "bisectStart" => ok(write::bisect_start(&a.root()?, &a.s(1)?, &a.s(2)?)),
        "bisectMark" => ok(write::bisect_mark(&a.root()?, &a.s(1)?, a.os(2).as_deref())),
        "bisectReset" => ok(write::bisect_reset(&a.root()?)),
        "conflictLabels" => ok(read::conflict_labels(&a.root()?)),
        _ => Err(err(format!("Unknown git operation: {op}"))),
    }
}

#[tauri::command]
async fn git_call(app: AppHandle, op: String, args: Vec<Value>) -> Res {
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<AppState>();
        if !git::log::records(&op) {
            return git_op(&app, &st, &op, Args(&args));
        }
        // An action: keep the git it ran for the status bar and Git Output (git/log.rs).
        let rec = git::log::begin();
        let at = git::log::now_ms();
        let started = std::time::Instant::now();
        let r = git_op(&app, &st, &op, Args(&args));
        let error = r.as_ref().err().map(|e| e["message"].as_str().unwrap_or("Failed").to_string());
        let background = args.iter().any(|v| v["background"].as_bool() == Some(true));
        // the repository it ran in: the first argument, or a clone's destination
        let root = args.get(if op == "clone" { 1 } else { 0 }).and_then(|v| v.as_str()).filter(|p| Path::new(p).is_absolute()).unwrap_or("").to_string();
        if let Some(entry) = rec.finish(&op, root, background, at, started.elapsed().as_millis() as u64, error) {
            emit(&app, "git:log", json!(entry));
        }
        r
    })
    .await
    .map_err(|e| err(e.to_string()))?
}

// ---------------------------------------------------------------- app

fn chosen_editor(st: &AppState) -> Option<Value> {
    let s = st.settings.get();
    let editor = s["editor"].as_str().unwrap_or("default");
    if editor == "custom" {
        let c = s["editorCustom"].clone();
        if c["path"].as_str().map(|p| Path::new(p).exists()).unwrap_or(false) {
            return Some(c);
        }
        return None;
    }
    if editor == "default" {
        return None;
    }
    editors::detect(&st.data_dir).into_iter().find(|e| e["id"].as_str() == Some(editor))
}

fn in_repo(root: &str, rel: Option<String>) -> Result<String, Value> {
    match rel {
        Some(r) => git::safe_join(Path::new(root), &r).map(|p| p.to_string_lossy().to_string()).map_err(gerr),
        None => Ok(root.to_string()),
    }
}

fn parse_hex(c: &str) -> Option<tauri::window::Color> {
    let h = c.trim_start_matches('#');
    if h.len() != 6 {
        return None;
    }
    let v = |i: usize| u8::from_str_radix(&h[i..i + 2], 16).ok();
    Some(tauri::window::Color(v(0)?, v(2)?, v(4)?, 255))
}

fn app_op(app: &AppHandle, st: &AppState, op: &str, a: Args) -> Res {
    let win = main_window(app);
    match op {
        "getSettings" => Ok(st.settings.get()),
        "gitLog" => Ok(json!(git::log::recent())),
        "clearGitLog" => {
            git::log::clear();
            Ok(Value::Null)
        }
        "updateSettings" => Ok(st.settings.update(a.v(0))),
        "addRecent" => Ok(st.settings.add_recent(&a.s(0)?)),
        "removeRecent" => {
            let p = a.s(0)?;
            let recent: Vec<Value> = st.settings.value("recent").as_array().cloned().unwrap_or_default().into_iter().filter(|r| r["path"].as_str() != Some(&p)).collect();
            Ok(st.settings.update(&json!({ "recent": recent })))
        }
        "homeDir" => Ok(json!(dirs::home_dir().map(|h| h.to_string_lossy().to_string()))),
        "appInfo" => Ok(json!({ "version": app.package_info().version.to_string(), "debug": cfg!(debug_assertions), "dataDir": st.data_dir, "platform": std::env::consts::OS })),
        "pickFolder" => {
            let o = a.v(0);
            let mut d = app.dialog().file().set_title(o["title"].as_str().unwrap_or("Choose a folder"));
            let start = o["defaultPath"].as_str().map(PathBuf::from).or_else(dirs::home_dir);
            if let Some(s) = start {
                d = d.set_directory(s);
            }
            if let Some(w) = &win {
                d = d.set_parent(w);
            }
            Ok(json!(d.blocking_pick_folder().and_then(|p| p.into_path().ok()).map(|p| p.to_string_lossy().to_string())))
        }
        "pickFile" => {
            let o = a.v(0);
            let mut d = app.dialog().file().set_title(o["title"].as_str().unwrap_or("Choose a file"));
            if let Some(exts) = o["extensions"].as_array() {
                let e: Vec<&str> = exts.iter().filter_map(|x| x.as_str()).collect();
                d = d.add_filter(o["filterName"].as_str().unwrap_or("Files"), &e);
            }
            if let Some(s) = o["defaultPath"].as_str() {
                d = d.set_directory(s);
            }
            if let Some(w) = &win {
                d = d.set_parent(w);
            }
            Ok(json!(d.blocking_pick_file().and_then(|p| p.into_path().ok()).map(|p| p.to_string_lossy().to_string())))
        }
        "watch" => {
            st.watcher.watch(&a.s(0)?);
            Ok(Value::Null)
        }
        "unwatch" => {
            st.watcher.unwatch();
            Ok(Value::Null)
        }
        "openTerminal" => {
            editors::open_terminal(&a.s(0)?);
            Ok(Value::Null)
        }
        "reveal" => {
            let root = a.s(0)?;
            match a.os(1) {
                Some(rel) => editors::reveal(&in_repo(&root, Some(rel))?),
                None => editors::open_default(&root),
            }
            Ok(Value::Null)
        }
        "openFile" => {
            let target = in_repo(&a.s(0)?, a.os(1))?;
            match chosen_editor(st) {
                Some(e) => editors::open_with(e["path"].as_str().unwrap_or(""), &target),
                None => editors::open_default(&target),
            }
            Ok(Value::Null)
        }
        "openInEditor" => {
            let target = a.s(0)?;
            if let Some(id) = a.os(1) {
                let e = if id == "custom" { Some(st.settings.value("editorCustom")) } else { editors::detect(&st.data_dir).into_iter().find(|e| e["id"].as_str() == Some(&id)) };
                if let Some(e) = e.filter(|e| e["path"].is_string()) {
                    editors::open_with(e["path"].as_str().unwrap(), &target);
                    return Ok(json!("ok"));
                }
            }
            match chosen_editor(st) {
                Some(e) => {
                    editors::open_with(e["path"].as_str().unwrap_or(""), &target);
                    Ok(json!("ok"))
                }
                None => Ok(json!("choose")),
            }
        }
        "editors" => Ok(json!(editors::detect(&st.data_dir))),
        "chosenEditor" => Ok(chosen_editor(st).unwrap_or(Value::Null)),
        "chooseEditorApp" => {
            let mut d = app.dialog().file().set_title("Choose an editor or IDE");
            #[cfg(target_os = "macos")]
            {
                d = d.set_directory("/Applications").add_filter("Applications", &["app"]);
            }
            #[cfg(windows)]
            {
                if let Some(dir) = std::env::var_os("ProgramFiles") {
                    d = d.set_directory(dir);
                }
                d = d.add_filter("Programs", &["exe", "cmd", "bat"]);
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                d = d.set_directory("/usr/bin");
            }
            if let Some(w) = &win {
                d = d.set_parent(w);
            }
            let Some(p) = d.blocking_pick_file().and_then(|p| p.into_path().ok()) else { return Ok(Value::Null) };
            if !editors::is_app(&p) {
                return Err(err("That isn’t a program. Choose the editor’s app or its command-line launcher."));
            }
            let path = p.to_string_lossy().to_string();
            let name = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            let short = if name.chars().count() > 12 { format!("{}…", name.chars().take(11).collect::<String>()) } else { name.clone() };
            let custom = json!({ "id": "custom", "name": name, "short": short, "path": path, "icon": editors::app_icon(&path, &st.data_dir) });
            st.settings.update(&json!({ "editor": "custom", "editorCustom": custom }));
            Ok(custom)
        }
        "accounts" => Ok(st.accounts.status()),
        "accountsDetect" => Ok(st.accounts.detect()),
        "accountAdd" => st.accounts.add(a.v(0)).map_err(err),
        "accountRemove" => st.accounts.remove(&a.s(0)?).map_err(err),
        "accountUpdate" => st.accounts.update(&a.s(0)?, a.v(1)).map_err(err),
        "accountDeviceStart" => st.accounts.device_start(&a.s(0)?, &a.os(1).unwrap_or_default()).map_err(err),
        "accountDevicePoll" => st.accounts.device_poll(&a.s(0)?).map_err(err),
        "radar" => Ok(st.accounts.radar()),
        "accountRepos" => Ok(st.accounts.repos()),
        // The folder something is in and its name, as this system writes paths; `sep` joins them again.
        "pathParts" => {
            let p = PathBuf::from(a.s(0)?);
            let text = |x: Option<&std::ffi::OsStr>| x.map(|x| x.to_string_lossy().to_string()).unwrap_or_default();
            Ok(json!({ "parent": text(p.parent().map(|x| x.as_os_str())), "name": text(p.file_name()), "sep": std::path::MAIN_SEPARATOR.to_string() }))
        }
        "scanRepos" => {
            let id = a.s(0)?;
            let dir = a.s(1)?;
            let p = Path::new(&dir);
            if !p.is_absolute() || !p.is_dir() {
                return Err(err("That folder doesn’t exist."));
            }
            let o = a.v(2);
            let depth = if o["depth"].as_str() == Some("all") { usize::MAX } else { o["depth"].as_u64().or_else(|| o["depth"].as_str().and_then(|s| s.parse().ok())).unwrap_or(0) as usize };
            let flag = Arc::new(AtomicBool::new(false));
            st.scans.lock().unwrap().insert(id.clone(), flag.clone());
            let opts = scan::ScanOpts { max_depth: depth, skip_hidden: o["skipHidden"].as_bool() != Some(false), nested: o["nested"].as_bool().unwrap_or(false) };
            let app2 = app.clone();
            let id2 = id.clone();
            let r = scan::scan(p, &opts, &|| flag.load(Ordering::SeqCst), &|mut v| {
                v["id"] = json!(id2);
                emit(&app2, "scan:progress", v);
            });
            st.scans.lock().unwrap().remove(&id);
            Ok(r)
        }
        "cancelScan" => {
            if let Some(f) = st.scans.lock().unwrap().get(&a.s(0)?) {
                f.store(true, Ordering::SeqCst);
            }
            Ok(Value::Null)
        }
        "isRepo" => Ok(json!(git::read::repo_root(&a.s(0)?).is_ok())),
        "openExternal" => {
            let url = a.s(0)?;
            if url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:") {
                editors::open_default(&url);
            }
            Ok(Value::Null)
        }
        "copy" => {
            app.clipboard().write_text(a.s(0).unwrap_or_default()).map_err(|e| err(e.to_string()))?;
            Ok(Value::Null)
        }
        "readClipboard" => Ok(json!(app.clipboard().read_text().ok())),
        "savePatch" => {
            let root = a.root()?;
            let content = git::write::format_patch(&root, &a.list(1)).map_err(gerr)?;
            let name: String = a.os(2).unwrap_or_else(|| "changes".into()).chars().map(|c| if c.is_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '-' }).take(60).collect();
            let mut d = app.dialog().file().set_title("Save patch").set_file_name(format!("{name}.patch")).add_filter("Patch", &["patch", "diff"]);
            if let Some(desk) = dirs::desktop_dir() {
                d = d.set_directory(desk);
            }
            if let Some(w) = &win {
                d = d.set_parent(w);
            }
            let Some(p) = d.blocking_save_file().and_then(|p| p.into_path().ok()) else { return Ok(Value::Null) };
            std::fs::write(&p, content).map_err(|e| err(e.to_string()))?;
            Ok(json!(p.to_string_lossy()))
        }
        "avatars" => {
            if st.settings.value("avatars").as_bool() == Some(false) {
                return Ok(json!({}));
            }
            Ok(st.avatars.get(&a.s(0)?, &a.list(1)))
        }
        "setTitle" => {
            if let Some(w) = &win {
                let _ = w.set_title(&a.os(0).unwrap_or_else(|| "Burl".into()));
            }
            Ok(Value::Null)
        }
        "setAppearance" => {
            let o = a.v(0);
            let mut dark = true;
            if let Some(w) = &win {
                if let Some(src) = o["source"].as_str() {
                    let theme = match src {
                        "dark" => Some(tauri::Theme::Dark),
                        "light" => Some(tauri::Theme::Light),
                        _ => None,
                    };
                    *st.theme_source.lock().unwrap() = src.to_string();
                    let _ = w.set_theme(theme);
                }
                if let Some(c) = o["bg"].as_str().and_then(parse_hex) {
                    let _ = w.set_background_color(Some(c));
                }
                dark = system_dark(w, st);
            }
            let mut patch = serde_json::Map::new();
            if let Some(bg) = o["bg"].as_str() {
                patch.insert("windowBg".into(), json!(bg));
            }
            if let Some(src) = o["source"].as_str() {
                patch.insert("themeSource".into(), json!(src));
            }
            if !patch.is_empty() {
                st.settings.update(&Value::Object(patch));
            }
            Ok(json!({ "systemDark": dark }))
        }
        "setZoom" => {
            let f = a.v(0).as_f64().unwrap_or(1.0).clamp(0.8, 1.4);
            if let Some(w) = &win {
                let _ = w.set_zoom(f);
            }
            Ok(Value::Null)
        }
        "windowState" => Ok(match &win {
            Some(w) => json!({ "focused": w.is_focused().unwrap_or(true), "fullscreen": w.is_fullscreen().unwrap_or(false) }),
            None => json!({ "focused": true, "fullscreen": false }),
        }),
        "windowAction" => {
            if let Some(w) = &win {
                match a.s(0)?.as_str() {
                    "close" => {
                        let _ = w.close();
                    }
                    "minimize" => {
                        let _ = w.minimize();
                    }
                    "fullscreen" => {
                        let _ = w.set_fullscreen(!w.is_fullscreen().unwrap_or(false));
                    }
                    "zoom" => {
                        if w.is_maximized().unwrap_or(false) {
                            let _ = w.unmaximize();
                        } else {
                            let _ = w.maximize();
                        }
                    }
                    "drag" => {
                        let _ = w.start_dragging();
                    }
                    "devtools" => {
                        #[cfg(debug_assertions)]
                        w.open_devtools();
                    }
                    _ => {}
                }
            }
            Ok(Value::Null)
        }
        "checkForUpdates" => updates::check(app).map_err(err),
        "menuShortcuts" => Ok(json!(menu::shortcuts())),
        // Settings › Shortcuts: the person's shortcuts ({ id: accelerator }, "" for none), all of them.
        "setShortcuts" => {
            let map = if a.v(0).is_object() { a.v(0).clone() } else { json!({}) };
            st.settings.update(&json!({ "shortcuts": map }));
            rebuild_menu(app, st, false)?;
            Ok(json!(menu::shortcuts()))
        }
        // While Settings listens for new keys, the menu has no shortcuts, so pressing one doesn't run it.
        "pauseShortcuts" => {
            rebuild_menu(app, st, a.b(0))?;
            Ok(Value::Null)
        }
        "menuCommand" => {
            menu_event(app, &a.s(0)?, true);
            Ok(Value::Null)
        }
        "installUpdate" => updates::install(app).map_err(err),
        _ => Err(err(format!("Unknown app operation: {op}"))),
    }
}

/// Builds the menu bar again with the person's shortcuts, and tells the interface.
fn rebuild_menu(app: &AppHandle, st: &AppState, paused: bool) -> Result<(), Value> {
    static BUILDING: Mutex<()> = Mutex::new(());
    let _one_at_a_time = BUILDING.lock().unwrap();
    let menu = menu::build(app, &st.settings.value("shortcuts"), paused).map_err(|e| err(e.to_string()))?;
    app.set_menu(menu).map_err(|e| err(e.to_string()))?;
    if !paused {
        emit(app, "shortcuts", json!(menu::shortcuts()));
    }
    Ok(())
}

/// Whether the system itself is in dark mode (not the window's chosen look).
fn system_dark(w: &WebviewWindow, st: &AppState) -> bool {
    let window_dark = || w.theme().map(|t| t == tauri::Theme::Dark).unwrap_or(true);
    if st.theme_source.lock().unwrap().as_str() == "system" {
        return window_dark();
    }
    #[cfg(target_os = "macos")]
    {
        process::command("defaults").args(["read", "-g", "AppleInterfaceStyle"]).output().map(|o| String::from_utf8_lossy(&o.stdout).trim() == "Dark").unwrap_or(true)
    }
    #[cfg(not(target_os = "macos"))]
    {
        window_dark()
    }
}

#[tauri::command]
async fn app_call(app: AppHandle, op: String, args: Vec<Value>) -> Res {
    tauri::async_runtime::spawn_blocking(move || {
        let st = app.state::<AppState>();
        app_op(&app, &st, &op, Args(&args))
    })
    .await
    .map_err(|e| err(e.to_string()))?
}

// ---------------------------------------------------------------- terminal & prompts

#[tauri::command]
fn term_call(app: AppHandle, op: String, args: Vec<Value>) -> Res {
    let st = app.state::<AppState>();
    let a = Args(&args);
    match op.as_str() {
        "create" => st.terms.create(&a.os(0).unwrap_or_default(), a.n(1, 80) as u16, a.n(2, 24) as u16).map_err(err),
        "kill" => {
            st.terms.kill(&a.s(0)?);
            Ok(Value::Null)
        }
        "titles" => Ok(st.terms.titles(&a.list(0))),
        _ => Err(err(format!("Unknown terminal operation {op}"))),
    }
}

#[tauri::command]
fn term_write(app: AppHandle, id: String, data: String) {
    app.state::<AppState>().terms.write(&id, &data);
}

#[tauri::command]
fn term_resize(app: AppHandle, id: String, cols: u16, rows: u16) {
    app.state::<AppState>().terms.resize(&id, cols, rows);
}

#[tauri::command]
fn askpass_reply(app: AppHandle, id: u64, value: Option<String>) {
    if let Some(tx) = app.state::<AppState>().prompts.lock().unwrap().remove(&id) {
        let _ = tx.send(value);
    }
}

/// Asks in the window. `extra` goes along with the prompt (`accounts`: the accounts to choose from).
fn ask_user(app: &AppHandle, prompt: String, extra: Value) -> Option<String> {
    let st = app.state::<AppState>();
    let id = st.prompt_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let (tx, rx) = channel();
    st.prompts.lock().unwrap().insert(id, tx);
    let mut payload = json!({ "id": id, "prompt": prompt });
    if let (Some(p), Value::Object(e)) = (payload.as_object_mut(), extra) {
        p.extend(e);
    }
    emit(app, "askpass:request", payload);
    if let Some(w) = main_window(app) {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
    let r = rx.recv_timeout(Duration::from_secs(600)).ok().flatten();
    st.prompts.lock().unwrap().remove(&id);
    r
}

// ---------------------------------------------------------------- menu

/// Menu items Burl handles itself; everything else goes to the window as a `menu` event.
/// `typed`: the interface matched the item's shortcut itself (Windows, see menu.rs);
/// if the menu bar saw the same keys, the second of the two is dropped.
fn menu_event(app: &AppHandle, id: &str, typed: bool) {
    static LAST: Mutex<Option<(String, bool, std::time::Instant)>> = Mutex::new(None);
    {
        let mut last = LAST.lock().unwrap();
        if let Some((i, t, at)) = last.as_ref() {
            if i == id && *t != typed && at.elapsed() < Duration::from_millis(150) {
                return;
            }
        }
        *last = Some((id.to_string(), typed, std::time::Instant::now()));
    }
    match id {
        "devtools" => {
            #[cfg(debug_assertions)]
            if let Some(w) = main_window(app) {
                w.open_devtools();
            }
        }
        "sponsor" | "report-issue" | "github-repo" => {
            if let Some(url) = menu::link(id) {
                editors::open_default(url);
            }
        }
        // Windows and Linux: what macOS's own menu items do there.
        "quit" => {
            if let Some(w) = main_window(app) {
                save_bounds(&w, &app.state::<AppState>());
            }
            app.exit(0);
        }
        "fullscreen" | "minimize" | "maximize" => {
            if let Some(w) = main_window(app) {
                let _ = match id {
                    "fullscreen" => w.set_fullscreen(!w.is_fullscreen().unwrap_or(false)),
                    "minimize" => w.minimize(),
                    _ if w.is_maximized().unwrap_or(false) => w.unmaximize(),
                    _ => w.maximize(),
                };
            }
        }
        // macOS: Window › Burl brings back the window that closing hid.
        "show-window" => show_main(app),
        _ => {
            // A command for a hidden window (macOS keeps Burl running after a close) shows it first.
            if let Some(w) = main_window(app) {
                if !w.is_visible().unwrap_or(true) {
                    show_main(app);
                }
            }
            emit(app, "menu", json!(id))
        }
    }
}

// ---------------------------------------------------------------- window

/// Brings the main window back: after a close on macOS (which only hides it), from the Dock, or a second launch.
fn show_main(app: &AppHandle) {
    match main_window(app) {
        Some(w) => {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        None => {
            let _ = create_window(app);
        }
    }
}

/// Remembers where the window is and how big, so it opens the same way next time.
/// The frame is kept from before a window went full screen (or, on Windows and
/// Linux, was maximized), and those states are saved beside it.
fn save_bounds(w: &WebviewWindow, st: &AppState) {
    if w.is_minimized().unwrap_or(false) {
        return;
    }
    let fullscreen = w.is_fullscreen().unwrap_or(false);
    // macOS has no lasting "maximized" state: a zoomed window is just a big frame.
    let maximized = !cfg!(target_os = "macos") && w.is_maximized().unwrap_or(false);
    let old = st.settings.value("bounds");
    let mut b = if old.is_object() { old.clone() } else { json!({}) };
    if (!fullscreen && !maximized) || b.get("width").is_none() {
        let scale = w.scale_factor().unwrap_or(1.0);
        let (Ok(pos), Ok(size)) = (w.outer_position(), w.inner_size()) else { return };
        let p = pos.to_logical::<f64>(scale);
        let s = size.to_logical::<f64>(scale);
        b["x"] = json!(p.x.round());
        b["y"] = json!(p.y.round());
        b["width"] = json!(s.width.round());
        b["height"] = json!(s.height.round());
    }
    b["fullscreen"] = json!(fullscreen);
    b["maximized"] = json!(maximized);
    if b != old {
        st.settings.update(&json!({ "bounds": b }));
    }
}

/// Saves the frame once the window has stopped moving and resizing for a moment
/// (a live resize sends dozens of events a second).
fn bounds_saver(app: AppHandle) -> Sender<()> {
    let (tx, rx) = channel::<()>();
    std::thread::spawn(move || loop {
        if rx.recv().is_err() {
            return;
        }
        loop {
            match rx.recv_timeout(Duration::from_millis(500)) {
                Ok(()) => continue,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => break,
                Err(_) => return,
            }
        }
        if let (Some(w), Some(st)) = (main_window(&app), app.try_state::<AppState>()) {
            save_bounds(&w, &st);
        }
    });
    tx
}

/// A screen's usable area (without the menu bar, Dock or taskbar), in logical pixels.
fn work_area(m: &tauri::Monitor) -> (f64, f64, f64, f64) {
    let a = m.work_area();
    let k = m.scale_factor().max(0.5);
    (a.position.x as f64 / k, a.position.y as f64 / k, a.size.width as f64 / k, a.size.height as f64 / k)
}

/// Where the window opens, in logical pixels: the saved frame while it is still
/// on a screen (shrunk to fit if that screen got smaller), otherwise the whole
/// usable area of the main screen. `None` when no screen can be read.
fn opening_frame(app: &AppHandle, b: &Value) -> Option<(f64, f64, f64, f64)> {
    let monitors = app.available_monitors().unwrap_or_default();
    let saved = (b["x"].as_f64(), b["y"].as_f64(), b["width"].as_f64(), b["height"].as_f64());
    if let (Some(x), Some(y), Some(w), Some(h)) = saved {
        // the screen holding the window's title bar
        let (tx, ty) = (x + w.min(200.0) / 2.0, y + 12.0);
        for m in &monitors {
            let (ax, ay, aw, ah) = work_area(m);
            if tx >= ax && tx < ax + aw && ty >= ay - 40.0 && ty < ay + ah {
                let w = w.min(aw).max(MIN_W.min(aw));
                let h = h.min(ah).max(MIN_H.min(ah));
                let x = x.max(ax).min(ax + aw - w);
                let y = y.max(ay).min(ay + ah - h);
                return Some((x, y, w, h));
            }
        }
    }
    let main = app.primary_monitor().ok().flatten().or_else(|| monitors.into_iter().next())?;
    Some(work_area(&main))
}

const MIN_W: f64 = 960.0;
const MIN_H: f64 = 600.0;

fn create_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let st = app.state::<AppState>();
    // Sizes saved by older builds (without the maximized flag) could be stale: a maximized
    // window was never saved. Those open like the first time, filling the screen.
    let saved = st.settings.value("bounds");
    let first_time = saved["width"].as_f64().is_none() || saved.get("maximized").is_none();
    let b = if first_time { Value::Null } else { saved };
    let bg = st.settings.value("windowBg").as_str().and_then(parse_hex).unwrap_or(tauri::window::Color(21, 23, 28, 255));
    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("Burl")
        .min_inner_size(MIN_W, MIN_H)
        .background_color(bg)
        .visible(false);
    // The first time, macOS gets a window filling the screen; Windows and Linux
    // maximize it (their frame sits outside the size given here).
    match opening_frame(app, &b) {
        Some((x, y, w, h)) if !first_time || cfg!(target_os = "macos") => {
            builder = builder.inner_size(w, h).position(x, y);
        }
        _ => {
            builder = builder.inner_size(1440.0, 900.0).center();
        }
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    }
    let theme = match st.settings.value("themeSource").as_str() {
        Some("light") => Some(tauri::Theme::Light),
        Some("system") => None,
        _ => Some(tauri::Theme::Dark),
    };
    *st.theme_source.lock().unwrap() = st.settings.value("themeSource").as_str().unwrap_or("dark").to_string();
    builder = builder.theme(theme);
    let w = builder.build()?;
    platform::hide_traffic_lights(&w);
    let zoom = st.settings.value("uiZoom").as_f64().unwrap_or(1.0);
    if (zoom - 1.0).abs() > 0.01 {
        let _ = w.set_zoom(zoom);
    }
    if b["maximized"].as_bool() == Some(true) || (first_time && !cfg!(target_os = "macos")) {
        let _ = w.maximize();
    }
    let _ = w.show();
    if b["fullscreen"].as_bool() == Some(true) {
        let _ = w.set_fullscreen(true);
    }
    let w2 = w.clone();
    let app2 = app.clone();
    let last_fs = Arc::new(AtomicBool::new(false));
    let saver = bounds_saver(app.clone());
    // saved once as it opened, so the next launch has this frame even if nothing moves it
    let _ = saver.send(());
    w.on_window_event(move |ev| {
        let st = app2.state::<AppState>();
        let state = |w: &WebviewWindow| json!({ "focused": w.is_focused().unwrap_or(true), "fullscreen": w.is_fullscreen().unwrap_or(false) });
        match ev {
            tauri::WindowEvent::Focused(f) => {
                if *f {
                    emit(&app2, "window:focus", Value::Null);
                }
                emit(&app2, "window:state", state(&w2));
                platform::hide_traffic_lights(&w2);
            }
            tauri::WindowEvent::Moved(_) => {
                let _ = saver.send(());
            }
            tauri::WindowEvent::Resized(_) => {
                let _ = saver.send(());
                let fs = w2.is_fullscreen().unwrap_or(false);
                if last_fs.swap(fs, Ordering::SeqCst) != fs {
                    emit(&app2, "window:state", state(&w2));
                    platform::hide_traffic_lights(&w2);
                }
            }
            tauri::WindowEvent::ThemeChanged(t) => {
                if st.theme_source.lock().unwrap().as_str() == "system" {
                    emit(&app2, "appearance:changed", json!({ "systemDark": *t == tauri::Theme::Dark }));
                }
            }
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                emit(&app2, "drop:paths", json!(paths.iter().map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>()));
            }
            tauri::WindowEvent::CloseRequested { api, .. } => {
                save_bounds(&w2, &st);
                // macOS: closing the window doesn't quit Burl, like any Mac app; the
                // window is only hidden, so the Dock icon brings it back as it was.
                #[cfg(target_os = "macos")]
                {
                    api.prevent_close();
                    if w2.is_fullscreen().unwrap_or(false) {
                        // a hidden full-screen window would leave its empty Space behind
                        let _ = app2.hide();
                    } else {
                        let _ = w2.hide();
                    }
                }
                #[cfg(not(target_os = "macos"))]
                let _ = api;
            }
            tauri::WindowEvent::Destroyed => {
                st.watcher.unwatch();
                st.terms.kill_all();
                for (_, tx) in st.prompts.lock().unwrap().drain() {
                    let _ = tx.send(None);
                }
            }
            _ => {}
        }
    });
    Ok(w)
}

// ---------------------------------------------------------------- start

pub fn run() {
    let data_dir = settings::data_dir();
    let settings = Arc::new(settings::Settings::load(&data_dir));
    let mut builder = tauri::Builder::default();
    // One Burl at a time, except copies with their own data folder (tests, the harness).
    if std::env::var("BURL_DATA_DIR").is_err() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| show_main(app)));
    }
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build());
    let builder = builder.invoke_handler(tauri::generate_handler![git_call, app_call, term_call, term_write, term_resize, askpass_reply, harness_result]);
    let app = builder
        .setup(move |app| {
            let handle = app.handle().clone();
            let h1 = handle.clone();
            let h2 = handle.clone();
            let h3 = handle.clone();
            let h_choose = handle.clone();
            let accts = Arc::new(accounts::Accounts::new(
                settings.clone(),
                Box::new(accounts::store::Keychain),
                Box::new(accounts::cli::System),
                Box::new(move || {
                    if let Some(st) = h1.try_state::<AppState>() {
                        st.avatars.reset_account();
                    }
                    emit(&h1, "accounts:changed", Value::Null);
                }),
                Box::new(move |prompt, choices| ask_user(&h_choose, prompt.to_string(), json!({ "accounts": choices }))),
            ));
            let (acc_gh, acc_gl) = (accts.clone(), accts.clone());
            let s2 = settings.clone();
            let avatars = avatars::Avatars::new(
                &data_dir,
                Arc::new(move |payload| emit(&h2, "avatars:update", payload)),
                Arc::new(move || acc_gh.github_token()),
                Arc::new(move || acc_gl.gitlab_tokens()),
                Arc::new(move || s2.value("gravatar").as_bool() != Some(false)),
            );
            let terms = Arc::new(pty::Terminals::new(Arc::new(move |ev: &str, payload: Value| emit(&h3, ev, payload))));
            let h4 = handle.clone();
            let watcher = watch::RepoWatcher::new(Arc::new(move || emit(&h4, "repo:changed", Value::Null)));
            app.manage(AppState {
                data_dir: data_dir.clone(),
                settings: settings.clone(),
                accounts: accts.clone(),
                avatars,
                terms,
                watcher,
                askpass: Mutex::new(None),
                prompts: Mutex::new(HashMap::new()),
                prompt_seq: AtomicU64::new(0),
                scans: Mutex::new(HashMap::new()),
                theme_source: Mutex::new("dark".into()),
            });
            let h5 = handle.clone();
            let acc_git = accts.clone();
            match askpass::setup(&data_dir, move |prompt, mode| {
                if let Some(answer) = acc_git.answer_git_prompt(&prompt, mode == "background") {
                    return answer;
                }
                if mode == "background" {
                    return None;
                }
                ask_user(&h5, prompt, Value::Null)
            }) {
                Ok(h) => {
                    git::set_extra_env(h.env.clone());
                    *app.state::<AppState>().askpass.lock().unwrap() = Some(h);
                }
                Err(e) => eprintln!("askpass relay unavailable: {e}"),
            }
            app.set_menu(menu::build(&handle, &settings.value("shortcuts"), false)?)?;
            app.on_menu_event(|app, event| menu_event(app, event.id().0.as_str(), false));
            create_window(&handle)?;
            #[cfg(all(feature = "harness", unix))]
            harness::start(handle.clone());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Burl");
    app.run(|handle, event| match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => show_main(handle),
        tauri::RunEvent::Exit => {
            if let Some(st) = handle.try_state::<AppState>() {
                if let Some(w) = main_window(handle) {
                    save_bounds(&w, &st);
                }
                st.terms.kill_all();
                st.avatars.save();
                if let Some(h) = st.askpass.lock().unwrap().as_ref() {
                    h.cleanup();
                }
            }
        }
        _ => {}
    });
}

#[cfg(all(feature = "harness", unix))]
#[tauri::command]
fn harness_result(id: u64, payload: Value) {
    harness::result(id, payload);
}

#[cfg(not(all(feature = "harness", unix)))]
#[tauri::command]
fn harness_result(_id: u64, _payload: Value) {}
