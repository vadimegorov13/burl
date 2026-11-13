//! The menu bar. Every item sends its id to the window as a `menu` event;
//! the interface decides what it does.

use tauri::menu::{AboutMetadataBuilder, Menu, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Runtime};

fn item<R: Runtime>(app: &AppHandle<R>, id: &str, text: &str, accel: Option<&str>) -> tauri::Result<tauri::menu::MenuItem<R>> {
    let mut b = MenuItemBuilder::with_id(id, text);
    if let Some(a) = accel {
        b = b.accelerator(a);
    }
    b.build(app)
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let version = app.package_info().version.to_string();
    let about = AboutMetadataBuilder::new().name(Some("Burl")).version(Some(version)).copyright(Some("Uses your own git. No account needed.")).build();
    let app_menu = SubmenuBuilder::new(app, "Burl")
        .item(&PredefinedMenuItem::about(app, Some("About Burl"), Some(about))?)
        .separator()
        .item(&item(app, "prefs", "Settings…", Some("CmdOrCtrl+,"))?)
        .item(&item(app, "prefs-licence", "Licence…", None)?)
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
        .item(&item(app, "finder", "Show in Finder", Some("CmdOrCtrl+Alt+F"))?)
        .item(&item(app, "editor", "Open in Editor", Some("CmdOrCtrl+Shift+E"))?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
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
        .item(&item(app, "toggle-sidebar", "Toggle Sidebar", Some("CmdOrCtrl+J"))?)
        .item(&item(app, "toggle-panel", "Toggle Details Panel", Some("CmdOrCtrl+Shift+J"))?)
        .item(&item(app, "toggle-terminal", "Toggle Terminal", Some("Ctrl+`"))?)
        .item(&item(app, "new-terminal", "New Terminal", Some("Ctrl+Shift+`"))?)
        .separator()
        .item(&item(app, "zoom-reset", "Actual Size", Some("CmdOrCtrl+0"))?)
        .item(&item(app, "zoom-in", "Zoom In", Some("CmdOrCtrl+="))?)
        .item(&item(app, "zoom-out", "Zoom Out", Some("CmdOrCtrl+-"))?)
        .separator()
        .fullscreen();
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
    for i in 1..=9 {
        go = go.item(&item(app, &format!("fav-{i}"), &format!("Favorite Repository {i}"), Some(&format!("CmdOrCtrl+Ctrl+{i}")))?);
    }
    let go = go.build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().separator().close_window().build()?;
    let help = SubmenuBuilder::new(app, "Help").item(&item(app, "shortcuts", "Keyboard Shortcuts", Some("CmdOrCtrl+/"))?).build()?;
    Menu::with_items(app, &[&app_menu, &file, &edit, &view, &repo, &go, &window, &help])
}
