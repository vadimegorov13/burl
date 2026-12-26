//! The menu bar. Every item sends its id to the window as a `menu` event and
//! the interface decides what it does, except the few `lib.rs` handles itself
//! (links, and on Windows and Linux quitting and the window's own items).
//!
//! macOS gets the Burl menu (About, Settings, Services, Hide, Quit); Windows
//! and Linux put Settings and Quit in File, and About and Check for Updates in Help.
//!
//! Every item Burl makes can have its shortcut changed (Settings › Shortcuts):
//! the changes are the `shortcuts` setting, `{ id: accelerator }`, where "" means
//! none, and the menu is built again with them. The system's own items (Edit's
//! Copy and Paste, Quit, Hide) keep theirs.

use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;
use tauri::menu::{AboutMetadataBuilder, Menu, MenuItem, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Runtime};

/// A menu item and its shortcut, as Settings › Shortcuts lists it.
#[derive(Clone, Debug, Serialize)]
pub struct Shortcut {
    pub id: String,
    pub label: String,
    /// The menu it's in: "File", "View", …
    pub menu: String,
    /// Its shortcut as Burl ships it.
    pub default: Option<String>,
    /// Its shortcut now (`None`: none).
    pub accel: Option<String>,
}

/// Every item and its shortcut, from the last build. On Windows the web view
/// gets the keys first (WebView2 doesn't pass them to the menu bar), so the
/// interface matches them itself and sends the item back (`ui/src/shortcuts.js`).
static SHORTCUTS: Mutex<Vec<Shortcut>> = Mutex::new(Vec::new());

pub fn shortcuts() -> Vec<Shortcut> {
    SHORTCUTS.lock().unwrap().clone()
}

/// The shortcut an item gets: the person's choice ("" for none), else Burl's.
pub fn chosen(overrides: &Value, id: &str, default: Option<&str>) -> Option<String> {
    match overrides.get(id).and_then(Value::as_str) {
        Some("") => None,
        Some(a) => Some(a.to_string()),
        None => default.map(String::from),
    }
}

pub const SPONSOR_URL: &str = "https://github.com/sponsors/vadimegorov13";
pub const ISSUES_URL: &str = "https://github.com/vadimegorov13/burl/issues/new/choose";
pub const REPO_URL: &str = "https://github.com/vadimegorov13/burl";

/// The web page a Help menu item opens.
pub fn link(id: &str) -> Option<&'static str> {
    match id {
        "sponsor" => Some(SPONSOR_URL),
        "report-issue" => Some(ISSUES_URL),
        "github-repo" => Some(REPO_URL),
        _ => None,
    }
}

/// Makes the items, noting each one's shortcut. `paused` builds them without
/// shortcuts, while Settings listens for new keys (or the menu would take them).
struct Items<'a, R: Runtime> {
    app: &'a AppHandle<R>,
    overrides: &'a Value,
    paused: bool,
    menu: &'static str,
    list: Vec<Shortcut>,
}

impl<R: Runtime> Items<'_, R> {
    fn item(&mut self, id: &str, text: &str, default: Option<&str>) -> tauri::Result<MenuItem<R>> {
        let accel = chosen(self.overrides, id, default);
        self.list.retain(|s| s.id != id);
        self.list.push(Shortcut { id: id.into(), label: text.into(), menu: self.menu.into(), default: default.map(String::from), accel: accel.clone() });
        let mut b = MenuItemBuilder::with_id(id, text);
        if let (Some(a), false) = (accel, self.paused) {
            b = b.accelerator(a);
        }
        b.build(self.app)
    }
}

/// The menu bar, with the person's shortcuts (`overrides`, the `shortcuts` setting).
pub fn build<R: Runtime>(app: &AppHandle<R>, overrides: &Value, paused: bool) -> tauri::Result<Menu<R>> {
    let mut it = Items { app, overrides, paused, menu: "File", list: Vec::new() };
    let menu = build_items(app, &mut it)?;
    *SHORTCUTS.lock().unwrap() = it.list;
    Ok(menu)
}

fn build_items<R: Runtime>(app: &AppHandle<R>, it: &mut Items<'_, R>) -> tauri::Result<Menu<R>> {
    let mac = cfg!(target_os = "macos");
    let version = app.package_info().version.to_string();
    let about = AboutMetadataBuilder::new()
        .name(Some("Burl"))
        .version(Some(version))
        .copyright(Some("© 2026 Vadim Egorov. MIT licence. Uses your own git."))
        .website(Some(REPO_URL))
        .website_label(Some("Burl on GitHub"))
        .build();
    it.menu = "File";
    let file = SubmenuBuilder::new(app, "File")
        .item(&it.item("open", "Open Repository…", Some("CmdOrCtrl+O"))?)
        .item(&it.item("clone", "Clone Repository…", Some("CmdOrCtrl+Shift+O"))?)
        .item(&it.item("init", "New Repository…", Some("CmdOrCtrl+Alt+N"))?)
        .item(&it.item("scan", "Scan Folder for Repositories…", Some("CmdOrCtrl+Alt+O"))?)
        .separator()
        .item(&it.item("new-tab", "Open Repository in New Tab…", Some("CmdOrCtrl+T"))?)
        .item(&it.item("close-tab", "Close Tab", Some("CmdOrCtrl+W"))?)
        .separator()
        .item(&it.item("apply-patch", "Apply Patch File…", None)?)
        .separator()
        .item(&it.item("terminal", "Open in External Terminal", Some("CmdOrCtrl+Alt+T"))?)
        .item(&it.item("finder", reveal_label(), Some("CmdOrCtrl+Alt+F"))?)
        .item(&it.item("editor", "Open in Editor", Some("CmdOrCtrl+Shift+E"))?);
    let file = if mac {
        file.build()?
    } else {
        file.separator()
            .item(&it.item("prefs", "Settings…", Some("Ctrl+,"))?)
            .separator()
            .item(&it.item("quit", if cfg!(windows) { "Exit" } else { "Quit" }, Some("Ctrl+Q"))?)
            .build()?
    };
    // GTK can't do Undo and Redo from the menu (they'd only show, greyed out); the text fields still do.
    it.menu = "Edit";
    let mut edit = SubmenuBuilder::new(app, "Edit");
    if !cfg!(target_os = "linux") {
        edit = edit.undo().redo().separator();
    }
    let edit = edit
        .cut()
        .copy()
        .paste()
        .select_all()
        .separator()
        .item(&it.item("find", "Find Commit…", Some("CmdOrCtrl+F"))?)
        .item(&it.item("search", "Search History…", Some("CmdOrCtrl+Shift+G"))?)
        .separator()
        .item(&it.item("undo-action", "Undo Last Git Action", Some("CmdOrCtrl+Alt+Z"))?)
        .build()?;
    it.menu = "View";
    let mut view = SubmenuBuilder::new(app, "View")
        .item(&it.item("palette", "Command Palette…", Some("CmdOrCtrl+P"))?)
        .separator()
        .item(&it.item("repositories", "Repositories", Some("CmdOrCtrl+Alt+1"))?)
        .item(&it.item("launchpad", "Radar", Some("CmdOrCtrl+Alt+2"))?)
        .item(&it.item("graph", "Graph", Some("CmdOrCtrl+Alt+3"))?)
        .separator()
        .item(&it.item("refresh", "Refresh", Some("CmdOrCtrl+R"))?)
        .item(&it.item("show-wip", "Show Working Changes", Some("CmdOrCtrl+Shift+W"))?)
        .item(&it.item("jump-head", "Jump to HEAD", Some("CmdOrCtrl+Shift+H"))?)
        .item(&it.item("reflog", "Undo History (Reflog)…", Some("CmdOrCtrl+Shift+Y"))?)
        .item(&it.item("toggle-panel", "Show or Hide Details", Some("CmdOrCtrl+Shift+J"))?)
        .item(&it.item("toggle-terminal", "Toggle Terminal", Some("Ctrl+`"))?)
        .item(&it.item("new-terminal", "New Terminal", Some("Ctrl+Shift+`"))?)
        .item(&it.item("git-output", "Git Output", Some("CmdOrCtrl+Shift+U"))?)
        .separator()
        .item(&it.item("zoom-reset", "Actual Size", Some("CmdOrCtrl+0"))?)
        .item(&it.item("zoom-in", "Zoom In", Some("CmdOrCtrl+="))?)
        .item(&it.item("zoom-out", "Zoom Out", Some("CmdOrCtrl+-"))?)
        .separator();
    view = if mac { view.fullscreen() } else { view.item(&it.item("fullscreen", "Full Screen", Some("F11"))?) };
    if cfg!(debug_assertions) {
        view = view.separator().item(&it.item("devtools", "Web Inspector", Some("CmdOrCtrl+Alt+I"))?);
    }
    let view = view.build()?;
    it.menu = "Repository";
    let repo = SubmenuBuilder::new(app, "Repository")
        .item(&it.item("fetch", "Fetch All", Some("CmdOrCtrl+Shift+F"))?)
        .item(&it.item("pull", "Pull", Some("CmdOrCtrl+Shift+L"))?)
        .item(&it.item("push", "Push", Some("CmdOrCtrl+Shift+P"))?)
        .separator()
        .item(&it.item("branch", "New Branch…", Some("CmdOrCtrl+B"))?)
        .item(&it.item("stash", "Stash Changes", Some("CmdOrCtrl+Shift+S"))?)
        .item(&it.item("stash-message", "Stash with Message…", None)?)
        .item(&it.item("pop", "Pop Stash", Some("CmdOrCtrl+Shift+Alt+S"))?)
        .separator()
        .item(&it.item("stage-all", "Stage All Changes", Some("CmdOrCtrl+Shift+A"))?)
        .item(&it.item("commit", "Commit", Some("CmdOrCtrl+Enter"))?)
        .item(&it.item("commit-push", "Commit and Push", Some("CmdOrCtrl+Shift+Enter"))?)
        .separator()
        .item(&it.item("worktree-add", "New Worktree…", None)?)
        .item(&it.item("submodule-update", "Update Submodules", None)?)
        .item(&it.item("lfs-pull", "Pull LFS Files", None)?)
        .build()?;
    it.menu = "Go";
    // Ctrl+Alt+arrows switch workspaces on Linux and turn the screen on some PCs.
    let to_file = if mac { "Cmd+Alt" } else { "Alt+Shift" };
    let mut go = SubmenuBuilder::new(app, "Go")
        .item(&it.item("next-change", "Next Change", Some("Alt+Down"))?)
        .item(&it.item("prev-change", "Previous Change", Some("Alt+Up"))?)
        .item(&it.item("next-file", "Next File", Some(&format!("{to_file}+Down")))?)
        .item(&it.item("prev-file", "Previous File", Some(&format!("{to_file}+Up")))?)
        .separator()
        .item(&it.item("tab-next", "Next Tab", Some("Ctrl+Tab"))?).item(&it.item("tab-prev", "Previous Tab", Some("Ctrl+Shift+Tab"))?).separator();
    for i in 1..=9 {
        go = go.item(&it.item(&format!("tab-{i}"), &format!("Tab {i}"), Some(&format!("CmdOrCtrl+{i}")))?);
    }
    go = go.separator();
    // ⌃⌘1–9 on macOS; Ctrl+Shift+1–9 elsewhere, where ⌘ and ⌃ are both Ctrl
    // (and Ctrl+Alt is AltGr, which types characters on many keyboards).
    let fav = if mac { "Cmd+Ctrl" } else { "Ctrl+Shift" };
    for i in 1..=9 {
        go = go.item(&it.item(&format!("fav-{i}"), &format!("Favorite Repository {i}"), Some(&format!("{fav}+{i}")))?);
    }
    let go = go.build()?;
    it.menu = "Window";
    let window = if mac {
        SubmenuBuilder::new(app, "Window").minimize().maximize().separator().close_window().separator().item(&it.item("show-window", "Burl", None)?).build()?
    } else {
        SubmenuBuilder::new(app, "Window").item(&it.item("minimize", "Minimize", None)?).item(&it.item("maximize", "Maximize", None)?).build()?
    };
    it.menu = "Help";
    let mut help = SubmenuBuilder::new(app, "Help")
        .item(&it.item("shortcuts", "Keyboard Shortcuts", Some("CmdOrCtrl+/"))?)
        .separator()
        .item(&it.item("github-repo", "Burl on GitHub", None)?)
        .item(&it.item("report-issue", "Report an Issue…", None)?)
        .item(&it.item("sponsor", "Sponsor Burl…", None)?);
    if !mac {
        help = help.separator().item(&it.item("check-updates", "Check for Updates…", None)?).item(&PredefinedMenuItem::about(app, Some("About Burl"), Some(about.clone()))?);
    }
    let help = help.build()?;
    if mac {
        it.menu = "Burl";
        let app_menu = SubmenuBuilder::new(app, "Burl")
            .item(&PredefinedMenuItem::about(app, Some("About Burl"), Some(about))?)
            .separator()
            .item(&it.item("prefs", "Settings…", Some("CmdOrCtrl+,"))?)
            .item(&it.item("check-updates", "Check for Updates…", None)?)
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .quit()
            .build()?;
        Menu::with_items(app, &[&app_menu, &file, &edit, &view, &repo, &go, &window, &help])
    } else {
        Menu::with_items(app, &[&file, &edit, &view, &repo, &go, &window, &help])
    }
}

/// What the system's file manager is called.
pub fn reveal_label() -> &'static str {
    if cfg!(target_os = "macos") {
        "Show in Finder"
    } else if cfg!(windows) {
        "Show in Explorer"
    } else {
        "Show in Files"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_changed_shortcut_wins_and_an_empty_one_removes_it() {
        let o = json!({ "fetch": "CmdOrCtrl+K", "push": "" });
        assert_eq!(chosen(&o, "fetch", Some("CmdOrCtrl+Shift+F")).as_deref(), Some("CmdOrCtrl+K"));
        assert_eq!(chosen(&o, "push", Some("CmdOrCtrl+Shift+P")), None);
        assert_eq!(chosen(&o, "pull", Some("CmdOrCtrl+Shift+L")).as_deref(), Some("CmdOrCtrl+Shift+L"));
        assert_eq!(chosen(&o, "stash-message", None), None);
        // no setting yet, or a broken one: Burl's own
        assert_eq!(chosen(&Value::Null, "fetch", Some("CmdOrCtrl+Shift+F")).as_deref(), Some("CmdOrCtrl+Shift+F"));
        assert_eq!(chosen(&json!({ "fetch": 3 }), "fetch", Some("CmdOrCtrl+Shift+F")).as_deref(), Some("CmdOrCtrl+Shift+F"));
    }
}
