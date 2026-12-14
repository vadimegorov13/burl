//! The menu bar. Every item sends its id to the window as a `menu` event and
//! the interface decides what it does, except the few `lib.rs` handles itself
//! (links, and on Windows and Linux quitting and the window's own items).
//!
//! macOS gets the Burl menu (About, Settings, Services, Hide, Quit); Windows
//! and Linux put Settings and Quit in File, and About and Check for Updates in Help.

use std::sync::Mutex;
use tauri::menu::{AboutMetadataBuilder, Menu, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Runtime};

/// Every item's shortcut, `(id, accelerator)`. On Windows the web view gets the
/// keys first (WebView2 doesn't pass them to the menu bar), so the interface
/// matches them itself and sends the item back (`ui/src/shortcuts.js`).
static SHORTCUTS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

pub fn shortcuts() -> Vec<(String, String)> {
    SHORTCUTS.lock().unwrap().clone()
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

fn item<R: Runtime>(app: &AppHandle<R>, id: &str, text: &str, accel: Option<&str>) -> tauri::Result<tauri::menu::MenuItem<R>> {
    let mut b = MenuItemBuilder::with_id(id, text);
    if let Some(a) = accel {
        b = b.accelerator(a);
        let mut list = SHORTCUTS.lock().unwrap();
        list.retain(|(i, _)| i != id);
        list.push((id.into(), a.into()));
    }
    b.build(app)
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let mac = cfg!(target_os = "macos");
    let version = app.package_info().version.to_string();
    let about = AboutMetadataBuilder::new()
        .name(Some("Burl"))
        .version(Some(version))
        .copyright(Some("© 2026 Vadim Egorov. MIT licence. Uses your own git."))
        .website(Some(REPO_URL))
        .website_label(Some("Burl on GitHub"))
        .build();
    let file = SubmenuBuilder::new(app, "File")
        .item(&item(app, "open", "Open Repository…", Some("CmdOrCtrl+O"))?)
        .item(&item(app, "clone", "Clone Repository…", Some("CmdOrCtrl+Shift+O"))?)
        .item(&item(app, "init", "New Repository…", Some("CmdOrCtrl+Alt+N"))?)
        .item(&item(app, "scan", "Scan Folder for Repositories…", Some("CmdOrCtrl+Alt+O"))?)
        .separator()
        .item(&item(app, "new-tab", "Open Repository in New Tab…", Some("CmdOrCtrl+T"))?)
        .item(&item(app, "close-tab", "Close Tab", Some("CmdOrCtrl+W"))?)
        .separator()
        .item(&item(app, "apply-patch", "Apply Patch File…", None)?)
        .separator()
        .item(&item(app, "terminal", "Open in External Terminal", Some("CmdOrCtrl+Alt+T"))?)
        .item(&item(app, "finder", reveal_label(), Some("CmdOrCtrl+Alt+F"))?)
        .item(&item(app, "editor", "Open in Editor", Some("CmdOrCtrl+Shift+E"))?);
    let file = if mac {
        file.build()?
    } else {
        file.separator()
            .item(&item(app, "prefs", "Settings…", Some("Ctrl+,"))?)
            .separator()
            .item(&item(app, "quit", if cfg!(windows) { "Exit" } else { "Quit" }, Some("Ctrl+Q"))?)
            .build()?
    };
    // GTK can't do Undo and Redo from the menu (they'd only show, greyed out); the text fields still do.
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
        .item(&item(app, "find", "Find Commit…", Some("CmdOrCtrl+F"))?)
        .item(&item(app, "search", "Search History…", Some("CmdOrCtrl+Shift+G"))?)
        .separator()
        .item(&item(app, "undo-action", "Undo Last Git Action", Some("CmdOrCtrl+Alt+Z"))?)
        .build()?;
    let mut view = SubmenuBuilder::new(app, "View")
        .item(&item(app, "palette", "Command Palette…", Some("CmdOrCtrl+P"))?)
        .separator()
        .item(&item(app, "repositories", "Repositories", Some("CmdOrCtrl+Alt+1"))?)
        .item(&item(app, "launchpad", "Radar", Some("CmdOrCtrl+Alt+2"))?)
        .item(&item(app, "graph", "Graph", Some("CmdOrCtrl+Alt+3"))?)
        .separator()
        .item(&item(app, "refresh", "Refresh", Some("CmdOrCtrl+R"))?)
        .item(&item(app, "show-wip", "Show Working Changes", Some("CmdOrCtrl+Shift+W"))?)
        .item(&item(app, "jump-head", "Jump to HEAD", Some("CmdOrCtrl+Shift+H"))?)
        .item(&item(app, "reflog", "Undo History (Reflog)…", Some("CmdOrCtrl+Shift+Y"))?)
        .item(&item(app, "toggle-panel", "Show or Hide Details", Some("CmdOrCtrl+Shift+J"))?)
        .item(&item(app, "toggle-terminal", "Toggle Terminal", Some("Ctrl+`"))?)
        .item(&item(app, "new-terminal", "New Terminal", Some("Ctrl+Shift+`"))?)
        .item(&item(app, "git-output", "Git Output", Some("CmdOrCtrl+Shift+U"))?)
        .separator()
        .item(&item(app, "zoom-reset", "Actual Size", Some("CmdOrCtrl+0"))?)
        .item(&item(app, "zoom-in", "Zoom In", Some("CmdOrCtrl+="))?)
        .item(&item(app, "zoom-out", "Zoom Out", Some("CmdOrCtrl+-"))?)
        .separator();
    view = if mac { view.fullscreen() } else { view.item(&item(app, "fullscreen", "Full Screen", Some("F11"))?) };
    if cfg!(debug_assertions) {
        view = view.separator().item(&item(app, "devtools", "Web Inspector", Some("CmdOrCtrl+Alt+I"))?);
    }
    let view = view.build()?;
    let repo = SubmenuBuilder::new(app, "Repository")
        .item(&item(app, "fetch", "Fetch All", Some("CmdOrCtrl+Shift+F"))?)
        .item(&item(app, "pull", "Pull", Some("CmdOrCtrl+Shift+L"))?)
        .item(&item(app, "push", "Push", Some("CmdOrCtrl+Shift+P"))?)
        .separator()
        .item(&item(app, "branch", "New Branch…", Some("CmdOrCtrl+B"))?)
        .item(&item(app, "stash", "Stash Changes", Some("CmdOrCtrl+Shift+S"))?)
        .item(&item(app, "stash-message", "Stash with Message…", None)?)
        .item(&item(app, "pop", "Pop Stash", Some("CmdOrCtrl+Shift+Alt+S"))?)
        .separator()
        .item(&item(app, "stage-all", "Stage All Changes", Some("CmdOrCtrl+Shift+A"))?)
        .item(&item(app, "commit", "Commit", Some("CmdOrCtrl+Enter"))?)
        .separator()
        .item(&item(app, "worktree-add", "New Worktree…", None)?)
        .item(&item(app, "submodule-update", "Update Submodules", None)?)
        .item(&item(app, "lfs-pull", "Pull LFS Files", None)?)
        .build()?;
    let mut go = SubmenuBuilder::new(app, "Go").item(&item(app, "tab-next", "Next Tab", Some("Ctrl+Tab"))?).item(&item(app, "tab-prev", "Previous Tab", Some("Ctrl+Shift+Tab"))?).separator();
    for i in 1..=9 {
        go = go.item(&item(app, &format!("tab-{i}"), &format!("Tab {i}"), Some(&format!("CmdOrCtrl+{i}")))?);
    }
    go = go.separator();
    // ⌃⌘1–9 on macOS; Ctrl+Shift+1–9 elsewhere, where ⌘ and ⌃ are both Ctrl
    // (and Ctrl+Alt is AltGr, which types characters on many keyboards).
    let fav = if mac { "Cmd+Ctrl" } else { "Ctrl+Shift" };
    for i in 1..=9 {
        go = go.item(&item(app, &format!("fav-{i}"), &format!("Favorite Repository {i}"), Some(&format!("{fav}+{i}")))?);
    }
    let go = go.build()?;
    let window = if mac {
        SubmenuBuilder::new(app, "Window").minimize().maximize().separator().close_window().separator().item(&item(app, "show-window", "Burl", None)?).build()?
    } else {
        SubmenuBuilder::new(app, "Window").item(&item(app, "minimize", "Minimize", None)?).item(&item(app, "maximize", "Maximize", None)?).build()?
    };
    let mut help = SubmenuBuilder::new(app, "Help")
        .item(&item(app, "shortcuts", "Keyboard Shortcuts", Some("CmdOrCtrl+/"))?)
        .separator()
        .item(&item(app, "github-repo", "Burl on GitHub", None)?)
        .item(&item(app, "report-issue", "Report an Issue…", None)?)
        .item(&item(app, "sponsor", "Sponsor Burl…", None)?);
    if !mac {
        help = help.separator().item(&item(app, "check-updates", "Check for Updates…", None)?).item(&PredefinedMenuItem::about(app, Some("About Burl"), Some(about.clone()))?);
    }
    let help = help.build()?;
    if mac {
        let app_menu = SubmenuBuilder::new(app, "Burl")
            .item(&PredefinedMenuItem::about(app, Some("About Burl"), Some(about))?)
            .separator()
            .item(&item(app, "prefs", "Settings…", Some("CmdOrCtrl+,"))?)
            .item(&item(app, "check-updates", "Check for Updates…", None)?)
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
