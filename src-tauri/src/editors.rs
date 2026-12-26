//! Code editors and IDEs installed on this computer, and opening files,
//! folders, links and terminals with the system's own tools.
//!
//! - macOS: editors found by bundle id through Spotlight, then in the
//!   Applications folders, with their real icons; `open` for everything else.
//! - Windows: editors in their usual install folders, then their command-line
//!   launchers on PATH; Explorer and Windows Terminal.
//! - Linux: editors' command-line launchers on PATH; `xdg-open`, the file
//!   manager's D-Bus interface, and the usual terminals.

use crate::process::{self, command};
use serde_json::{json, Value};
use std::path::Path;
#[cfg(not(target_os = "macos"))]
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

static CACHE: Mutex<Option<(Instant, Vec<Value>)>> = Mutex::new(None);

/// Every editor found, as `{id, name, short, path, icon}`. Editors are rarely installed or
/// removed, so they're looked for again only after ten minutes, or once one of them is gone.
pub fn detect(cache_dir: &Path) -> Vec<Value> {
    if let Some((at, list)) = CACHE.lock().unwrap().as_ref() {
        if at.elapsed() < Duration::from_secs(600) && list.iter().all(|e| e["path"].as_str().is_some_and(|p| Path::new(p).exists())) {
            return list.clone();
        }
    }
    let list = os::detect(cache_dir);
    *CACHE.lock().unwrap() = Some((Instant::now(), list.clone()));
    list
}

/// The app's icon as a PNG data URL, where the system makes that easy (macOS).
pub fn app_icon(app_path: &str, cache_dir: &Path) -> Option<String> {
    os::app_icon(app_path, cache_dir)
}

/// Whether a file someone picked can be used as an editor.
pub fn is_app(p: &Path) -> bool {
    if cfg!(target_os = "macos") {
        p.extension().map(|e| e == "app").unwrap_or(false) && p.is_dir()
    } else {
        process::is_executable(p)
    }
}

/// Opens `target` (a file or folder) in the editor at `app_path`.
pub fn open_with(app_path: &str, target: &str) {
    os::open_with(app_path, target);
}

/// Opens a file, folder or link the way double-clicking it would.
pub fn open_default(target: &str) {
    os::open_default(target);
}

/// Shows a file selected in the system's file manager.
pub fn reveal(target: &str) {
    os::reveal(target);
}

/// Opens a terminal window in `dir`.
pub fn open_terminal(dir: &str) {
    os::open_terminal(dir);
}

#[cfg(not(target_os = "macos"))]
fn found(id: &str, name: &str, short: &str, path: PathBuf) -> Value {
    json!({ "id": id, "name": name, "short": short, "path": path.to_string_lossy(), "icon": null })
}

// ---------------------------------------------------------------- macOS

#[cfg(target_os = "macos")]
mod os {
    use super::*;
    use std::collections::HashMap;
    use std::path::PathBuf;

    const KNOWN: &[(&str, &str, &str, &str, &str)] = &[
        ("vscode", "Visual Studio Code", "VS Code", "com.microsoft.VSCode", "Visual Studio Code"),
        ("vscode-insiders", "VS Code Insiders", "Insiders", "com.microsoft.VSCodeInsiders", "Visual Studio Code - Insiders"),
        ("cursor", "Cursor", "Cursor", "com.todesktop.230313mzl4w4u92", "Cursor"),
        ("windsurf", "Windsurf", "Windsurf", "com.exafunction.windsurf", "Windsurf"),
        ("zed", "Zed", "Zed", "dev.zed.Zed", "Zed"),
        ("vscodium", "VSCodium", "VSCodium", "com.vscodium", "VSCodium"),
        ("sublime", "Sublime Text", "Sublime", "com.sublimetext.4", "Sublime Text"),
        ("nova", "Nova", "Nova", "com.panic.Nova", "Nova"),
        ("bbedit", "BBEdit", "BBEdit", "com.barebones.bbedit", "BBEdit"),
        ("textmate", "TextMate", "TextMate", "com.macromates.TextMate", "TextMate"),
        ("fleet", "Fleet", "Fleet", "com.jetbrains.fleet", "Fleet"),
        ("intellij", "IntelliJ IDEA", "IntelliJ", "com.jetbrains.intellij", "IntelliJ IDEA"),
        ("intellij-ce", "IntelliJ IDEA CE", "IntelliJ", "com.jetbrains.intellij.ce", "IntelliJ IDEA CE"),
        ("webstorm", "WebStorm", "WebStorm", "com.jetbrains.WebStorm", "WebStorm"),
        ("pycharm", "PyCharm", "PyCharm", "com.jetbrains.pycharm", "PyCharm"),
        ("pycharm-ce", "PyCharm CE", "PyCharm", "com.jetbrains.pycharm.ce", "PyCharm CE"),
        ("goland", "GoLand", "GoLand", "com.jetbrains.goland", "GoLand"),
        ("clion", "CLion", "CLion", "com.jetbrains.CLion", "CLion"),
        ("rider", "Rider", "Rider", "com.jetbrains.rider", "Rider"),
        ("rustrover", "RustRover", "RustRover", "com.jetbrains.rustrover", "RustRover"),
        ("android-studio", "Android Studio", "Studio", "com.google.android.studio", "Android Studio"),
        ("xcode", "Xcode", "Xcode", "com.apple.dt.Xcode", "Xcode"),
    ];

    static ICONS: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);

    /// Asks Spotlight for all the editors at once: bundle id -> where it is.
    fn spotlight() -> HashMap<String, String> {
        let any: Vec<String> = KNOWN.iter().map(|(_, _, _, bundle, _)| format!("kMDItemCFBundleIdentifier == '{bundle}'")).collect();
        let Ok(out) = command("mdfind").args(["-attr", "kMDItemCFBundleIdentifier"]).arg(any.join(" || ")).output() else { return HashMap::new() };
        best_places(&String::from_utf8_lossy(&out.stdout))
    }

    /// Reads `mdfind -attr` lines ("/Applications/Zed.app   kMDItemCFBundleIdentifier = dev.zed.Zed").
    /// Of several copies, the one in /Applications, then the shortest path.
    pub(super) fn best_places(text: &str) -> HashMap<String, String> {
        let mut hits: Vec<(&str, &str)> = text
            .lines()
            .filter_map(|l| l.split_once("kMDItemCFBundleIdentifier = "))
            .map(|(p, id)| (id.trim(), p.trim()))
            .filter(|(_, p)| p.ends_with(".app") && !["/.Trash/", "/Library/Caches/", "/private/", "/Volumes/"].iter().any(|x| p.contains(x)))
            .collect();
        hits.sort_by(|(_, a), (_, b)| (!a.starts_with("/Applications/")).cmp(&!b.starts_with("/Applications/")).then(a.len().cmp(&b.len())));
        let mut best = HashMap::new();
        for (id, p) in hits {
            best.entry(id.to_string()).or_insert_with(|| p.to_string());
        }
        best
    }

    fn fallback(app: &str) -> Option<String> {
        let home = dirs::home_dir().unwrap_or_default();
        for dir in [PathBuf::from("/Applications"), home.join("Applications"), PathBuf::from("/Applications/Setapp")] {
            let p = dir.join(format!("{app}.app"));
            if p.exists() {
                return Some(p.to_string_lossy().into());
            }
        }
        None
    }

    /// The app's icon as a PNG data URL (its .icns converted with sips, cached on disk).
    pub fn app_icon(app_path: &str, cache_dir: &Path) -> Option<String> {
        use base64::Engine;
        use sha1::{Digest, Sha1};
        if let Some(v) = ICONS.lock().unwrap().get_or_insert_with(HashMap::new).get(app_path) {
            return v.clone();
        }
        let result = (|| {
            let plist = Path::new(app_path).join("Contents/Info.plist");
            let dir = cache_dir.join("app-icons");
            let file = dir.join(format!("{:x}.png", Sha1::digest(app_path.as_bytes())));
            let as_url = |bytes: Vec<u8>| format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes));
            // made last time, and the app hasn't been updated since
            let written = |p: &Path| std::fs::metadata(p).and_then(|m| m.modified()).ok();
            if let (Some(made), Some(updated)) = (written(&file), written(&plist)) {
                if made >= updated {
                    return std::fs::read(&file).ok().map(as_url);
                }
            }
            let out = command("plutil").args(["-extract", "CFBundleIconFile", "raw", "-o", "-"]).arg(&plist).output().ok()?;
            let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let name = if name.is_empty() {
                let o = command("plutil").args(["-extract", "CFBundleIconName", "raw", "-o", "-"]).arg(&plist).output().ok()?;
                String::from_utf8_lossy(&o.stdout).trim().to_string()
            } else {
                name
            };
            if name.is_empty() {
                return None;
            }
            let icns = Path::new(app_path).join("Contents/Resources").join(if name.ends_with(".icns") { name.clone() } else { format!("{name}.icns") });
            if !icns.exists() {
                return None;
            }
            std::fs::create_dir_all(&dir).ok()?;
            command("sips").args(["-s", "format", "png", "-Z", "64"]).arg(&icns).arg("--out").arg(&file).output().ok()?;
            std::fs::read(&file).ok().map(as_url)
        })();
        ICONS.lock().unwrap().get_or_insert_with(HashMap::new).insert(app_path.into(), result.clone());
        result
    }

    pub fn detect(cache_dir: &Path) -> Vec<Value> {
        let places = &spotlight();
        let found: Vec<Option<Value>> = std::thread::scope(|s| {
            let handles: Vec<_> = KNOWN
                .iter()
                .map(|(id, name, short, bundle, app)| {
                    s.spawn(move || {
                        let p = places.get(*bundle).cloned().or_else(|| fallback(app))?;
                        Some(json!({ "id": id, "name": name, "short": short, "path": p, "icon": app_icon(&p, cache_dir) }))
                    })
                })
                .collect();
            handles.into_iter().map(|h| h.join().ok().flatten()).collect()
        });
        found.into_iter().flatten().collect()
    }

    pub fn open_with(app_path: &str, target: &str) {
        let mut c = command("open");
        c.arg("-a").arg(app_path).arg(target);
        process::spawn(c);
    }

    pub fn open_default(target: &str) {
        let mut c = command("open");
        c.arg(target);
        process::spawn(c);
    }

    pub fn reveal(target: &str) {
        let mut c = command("open");
        c.arg("-R").arg(target);
        process::spawn(c);
    }

    pub fn open_terminal(dir: &str) {
        let mut c = command("open");
        c.args(["-a", "Terminal"]).arg(dir);
        process::spawn(c);
    }
}

// ---------------------------------------------------------------- Windows

#[cfg(windows)]
mod os {
    use super::*;
    use std::os::windows::process::CommandExt;

    /// (id, name, short label, install paths, command-line launchers). Paths start with
    /// an environment variable in braces; a `*` part matches any folder (newest name wins).
    const KNOWN: &[(&str, &str, &str, &[&str], &[&str])] = &[
        ("vscode", "Visual Studio Code", "VS Code", &[r"{LOCALAPPDATA}\Programs\Microsoft VS Code\Code.exe", r"{ProgramFiles}\Microsoft VS Code\Code.exe"], &["code"]),
        (
            "vscode-insiders",
            "VS Code Insiders",
            "Insiders",
            &[r"{LOCALAPPDATA}\Programs\Microsoft VS Code Insiders\Code - Insiders.exe", r"{ProgramFiles}\Microsoft VS Code Insiders\Code - Insiders.exe"],
            &["code-insiders"],
        ),
        ("cursor", "Cursor", "Cursor", &[r"{LOCALAPPDATA}\Programs\cursor\Cursor.exe", r"{ProgramFiles}\Cursor\Cursor.exe"], &["cursor"]),
        ("windsurf", "Windsurf", "Windsurf", &[r"{LOCALAPPDATA}\Programs\Windsurf\Windsurf.exe", r"{ProgramFiles}\Windsurf\Windsurf.exe"], &["windsurf"]),
        ("zed", "Zed", "Zed", &[r"{LOCALAPPDATA}\Programs\Zed\Zed.exe", r"{ProgramFiles}\Zed\Zed.exe"], &["zed"]),
        ("vscodium", "VSCodium", "VSCodium", &[r"{LOCALAPPDATA}\Programs\VSCodium\VSCodium.exe", r"{ProgramFiles}\VSCodium\VSCodium.exe"], &["codium"]),
        ("sublime", "Sublime Text", "Sublime", &[r"{ProgramFiles}\Sublime Text\sublime_text.exe", r"{ProgramFiles}\Sublime Text 3\sublime_text.exe"], &["subl"]),
        ("notepad-plus-plus", "Notepad++", "Notepad++", &[r"{ProgramFiles}\Notepad++\notepad++.exe", r"{ProgramFiles(x86)}\Notepad++\notepad++.exe"], &[]),
        ("fleet", "Fleet", "Fleet", &[r"{LOCALAPPDATA}\Programs\Fleet\Fleet.exe"], &["fleet"]),
        (
            "intellij",
            "IntelliJ IDEA",
            "IntelliJ",
            &[r"{LOCALAPPDATA}\Programs\IntelliJ IDEA Ultimate\bin\idea64.exe", r"{LOCALAPPDATA}\Programs\IntelliJ IDEA\bin\idea64.exe", r"{ProgramFiles}\JetBrains\IntelliJ IDEA 2*\bin\idea64.exe"],
            &["idea"],
        ),
        (
            "intellij-ce",
            "IntelliJ IDEA CE",
            "IntelliJ",
            &[r"{LOCALAPPDATA}\Programs\IntelliJ IDEA Community Edition\bin\idea64.exe", r"{ProgramFiles}\JetBrains\IntelliJ IDEA Community Edition*\bin\idea64.exe"],
            &[],
        ),
        ("webstorm", "WebStorm", "WebStorm", &[r"{LOCALAPPDATA}\Programs\WebStorm\bin\webstorm64.exe", r"{ProgramFiles}\JetBrains\WebStorm*\bin\webstorm64.exe"], &["webstorm"]),
        (
            "pycharm",
            "PyCharm",
            "PyCharm",
            &[r"{LOCALAPPDATA}\Programs\PyCharm Professional\bin\pycharm64.exe", r"{LOCALAPPDATA}\Programs\PyCharm\bin\pycharm64.exe", r"{ProgramFiles}\JetBrains\PyCharm 2*\bin\pycharm64.exe"],
            &["pycharm"],
        ),
        (
            "pycharm-ce",
            "PyCharm CE",
            "PyCharm",
            &[r"{LOCALAPPDATA}\Programs\PyCharm Community\bin\pycharm64.exe", r"{ProgramFiles}\JetBrains\PyCharm Community Edition*\bin\pycharm64.exe"],
            &[],
        ),
        ("goland", "GoLand", "GoLand", &[r"{LOCALAPPDATA}\Programs\GoLand\bin\goland64.exe", r"{ProgramFiles}\JetBrains\GoLand*\bin\goland64.exe"], &["goland"]),
        ("clion", "CLion", "CLion", &[r"{LOCALAPPDATA}\Programs\CLion\bin\clion64.exe", r"{ProgramFiles}\JetBrains\CLion*\bin\clion64.exe"], &["clion"]),
        ("rider", "Rider", "Rider", &[r"{LOCALAPPDATA}\Programs\Rider\bin\rider64.exe", r"{ProgramFiles}\JetBrains\JetBrains Rider*\bin\rider64.exe"], &["rider"]),
        ("rustrover", "RustRover", "RustRover", &[r"{LOCALAPPDATA}\Programs\RustRover\bin\rustrover64.exe", r"{ProgramFiles}\JetBrains\RustRover*\bin\rustrover64.exe"], &["rustrover"]),
        ("android-studio", "Android Studio", "Studio", &[r"{ProgramFiles}\Android\Android Studio\bin\studio64.exe", r"{LOCALAPPDATA}\Programs\Android Studio\bin\studio64.exe"], &["studio"]),
    ];

    /// `{VAR}\rest`, with one `*` folder allowed (the last match by name wins, so the newest version).
    fn expand(pattern: &str) -> Option<PathBuf> {
        let rest = pattern.strip_prefix('{')?;
        let (var, rest) = rest.split_once('}')?;
        let mut path = PathBuf::from(std::env::var_os(var)?);
        for part in rest.trim_start_matches('\\').split('\\') {
            if let Some(star) = part.find('*') {
                let (pre, post) = (&part[..star], &part[star + 1..]);
                let mut names: Vec<String> = std::fs::read_dir(&path).ok()?.flatten().filter_map(|e| e.file_name().into_string().ok()).filter(|n| n.starts_with(pre) && n.ends_with(post)).collect();
                names.sort();
                path.push(names.pop()?);
            } else {
                path.push(part);
            }
        }
        path.is_file().then_some(path)
    }

    /// JetBrains Toolbox's launcher scripts (when "shell scripts" are turned on).
    fn toolbox_script(name: &str) -> Option<PathBuf> {
        let p = PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join(r"JetBrains\Toolbox\scripts").join(format!("{name}.cmd"));
        p.is_file().then_some(p)
    }

    pub fn detect(_cache_dir: &Path) -> Vec<Value> {
        KNOWN
            .iter()
            .filter_map(|(id, name, short, paths, clis)| {
                let p = paths.iter().find_map(|p| expand(p)).or_else(|| clis.iter().find_map(|c| process::which(c).or_else(|| toolbox_script(c))))?;
                Some(found(id, name, short, p))
            })
            .collect()
    }

    pub fn app_icon(_app_path: &str, _cache_dir: &Path) -> Option<String> {
        None
    }

    /// git writes paths with `/`; Explorer only understands `\`. Links stay as they are.
    fn native(target: &str) -> String {
        if target.contains("://") || target.starts_with("mailto:") {
            target.to_string()
        } else {
            target.replace('/', "\\")
        }
    }

    pub fn open_with(app_path: &str, target: &str) {
        let mut c = command(app_path);
        c.arg(native(target));
        process::spawn(c);
    }

    /// Explorer opens files with their app, folders in a window, and links in the browser.
    /// (No `cmd /c start`: cmd would read `&` and `^` in a path or link as commands.)
    pub fn open_default(target: &str) {
        let mut c = command("explorer.exe");
        c.arg(native(target));
        process::spawn(c);
    }

    pub fn reveal(target: &str) {
        let path = native(target);
        let mut c = command("explorer.exe");
        // Explorer wants `/select,"C:\path"` as one argument, quoted only around the path;
        // Windows paths can't contain `"`, so this can't be broken out of.
        c.raw_arg(format!("/select,\"{path}\""));
        process::spawn(c);
    }

    /// Windows Terminal when it's there, otherwise a PowerShell (or Command Prompt)
    /// window. The folder is the new process's working folder, never part of a command line.
    pub fn open_terminal(dir: &str) {
        let dir = dir.replace('/', "\\");
        if let Some(wt) = process::which("wt") {
            let mut c = command(wt);
            c.args(["-d", "."]).current_dir(&dir);
            if process::spawn(c) {
                return;
            }
        }
        for shell in ["pwsh.exe", "powershell.exe", "cmd.exe"] {
            let program = if shell == "cmd.exe" { std::env::var_os("COMSPEC").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("cmd.exe")) } else { PathBuf::from(shell) };
            let mut c = std::process::Command::new(program);
            c.arg(if shell == "cmd.exe" { "/K" } else { "-NoExit" }).current_dir(&dir).creation_flags(process::CREATE_NEW_CONSOLE);
            if c.spawn().is_ok() {
                return;
            }
        }
    }
}

// ---------------------------------------------------------------- Linux and other Unix

#[cfg(all(unix, not(target_os = "macos")))]
mod os {
    use super::*;

    /// (id, name, short label, command-line launchers, the first one found wins).
    const KNOWN: &[(&str, &str, &str, &[&str])] = &[
        ("vscode", "Visual Studio Code", "VS Code", &["code"]),
        ("vscode-insiders", "VS Code Insiders", "Insiders", &["code-insiders"]),
        ("cursor", "Cursor", "Cursor", &["cursor"]),
        ("windsurf", "Windsurf", "Windsurf", &["windsurf"]),
        ("zed", "Zed", "Zed", &["zed", "zeditor", "zedit"]),
        ("vscodium", "VSCodium", "VSCodium", &["codium", "vscodium"]),
        ("sublime", "Sublime Text", "Sublime", &["subl", "sublime_text"]),
        ("fleet", "Fleet", "Fleet", &["fleet"]),
        ("intellij", "IntelliJ IDEA", "IntelliJ", &["idea", "intellij-idea-ultimate", "idea.sh"]),
        ("intellij-ce", "IntelliJ IDEA CE", "IntelliJ", &["intellij-idea-community"]),
        ("webstorm", "WebStorm", "WebStorm", &["webstorm", "webstorm.sh"]),
        ("pycharm", "PyCharm", "PyCharm", &["pycharm", "pycharm-professional", "pycharm.sh"]),
        ("pycharm-ce", "PyCharm CE", "PyCharm", &["pycharm-community"]),
        ("goland", "GoLand", "GoLand", &["goland", "goland.sh"]),
        ("clion", "CLion", "CLion", &["clion", "clion.sh"]),
        ("rider", "Rider", "Rider", &["rider", "rider.sh"]),
        ("rustrover", "RustRover", "RustRover", &["rustrover", "rustrover.sh"]),
        ("android-studio", "Android Studio", "Studio", &["android-studio", "studio", "studio.sh"]),
        ("kate", "Kate", "Kate", &["kate"]),
        ("gnome-text-editor", "Text Editor", "Text Editor", &["gnome-text-editor"]),
        ("gedit", "gedit", "gedit", &["gedit"]),
        ("nvim-qt", "Neovim Qt", "Neovim", &["nvim-qt"]),
        ("emacs", "Emacs", "Emacs", &["emacs"]),
    ];

    /// JetBrains Toolbox's launcher scripts, when they aren't on PATH.
    fn toolbox_script(name: &str) -> Option<PathBuf> {
        let p = dirs::data_dir()?.join("JetBrains/Toolbox/scripts").join(name);
        process::is_executable(&p).then_some(p)
    }

    pub fn detect(_cache_dir: &Path) -> Vec<Value> {
        KNOWN
            .iter()
            .filter_map(|(id, name, short, clis)| {
                let p = clis.iter().find_map(|c| process::which(c).or_else(|| toolbox_script(c)))?;
                Some(found(id, name, short, p))
            })
            .collect()
    }

    pub fn app_icon(_app_path: &str, _cache_dir: &Path) -> Option<String> {
        None
    }

    pub fn open_with(app_path: &str, target: &str) {
        let mut c = command(app_path);
        c.arg(target);
        process::spawn(c);
    }

    pub fn open_default(target: &str) {
        let mut c = command("xdg-open");
        c.arg(target);
        process::spawn(c);
    }

    /// The file manager's own "show this file" (org.freedesktop.FileManager1), which
    /// Files, Dolphin, Nemo, Caja and Thunar answer; otherwise opens the folder it's in.
    pub fn reveal(target: &str) {
        let p = Path::new(target);
        if let Ok(uri) = url::Url::from_file_path(p) {
            let shown = command("dbus-send")
                .args(["--session", "--print-reply", "--dest=org.freedesktop.FileManager1", "--type=method_call", "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1.ShowItems"])
                .arg(format!("array:string:{uri}"))
                .arg("string:")
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false);
            if shown {
                return;
            }
        }
        let folder = if p.is_dir() { p } else { p.parent().unwrap_or(p) };
        open_default(&folder.to_string_lossy());
    }

    /// $TERMINAL, the system's chosen terminal, then the common ones. Each starts in
    /// `dir` (as its working folder, and with its own option where it has one).
    pub fn open_terminal(dir: &str) {
        let wd = |flag: &str| vec![format!("{flag}{dir}")];
        let mut candidates: Vec<(String, Vec<String>)> = Vec::new();
        if let Ok(t) = std::env::var("TERMINAL") {
            if !t.trim().is_empty() {
                candidates.push((t, vec![]));
            }
        }
        candidates.extend([
            ("x-terminal-emulator".to_string(), vec![]),
            ("gnome-terminal".into(), wd("--working-directory=")),
            ("ptyxis".into(), vec!["--new-window".into(), format!("--working-directory={dir}")]),
            ("kgx".into(), wd("--working-directory=")),
            ("konsole".into(), vec!["--workdir".into(), dir.into()]),
            ("xfce4-terminal".into(), wd("--working-directory=")),
            ("mate-terminal".into(), wd("--working-directory=")),
            ("kitty".into(), vec!["-d".into(), dir.into()]),
            ("alacritty".into(), vec!["--working-directory".into(), dir.into()]),
            ("wezterm".into(), vec!["start".into(), "--cwd".into(), dir.into()]),
            ("foot".into(), wd("--working-directory=")),
            ("xterm".into(), vec![]),
        ]);
        for (name, args) in candidates {
            let Some(program) = process::which(&name) else { continue };
            let mut c = command(program);
            c.args(args).current_dir(dir);
            if process::spawn(c) {
                return;
            }
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod mac_tests {
    #[test]
    fn the_copy_in_applications_wins() {
        let text = "/Users/me/Downloads/Zed.app   kMDItemCFBundleIdentifier = dev.zed.Zed\n/Applications/Tools/Zed.app   kMDItemCFBundleIdentifier = dev.zed.Zed\n/Applications/Zed.app   kMDItemCFBundleIdentifier = dev.zed.Zed\n/Users/me/.Trash/Nova.app   kMDItemCFBundleIdentifier = com.panic.Nova\n/Applications/Visual Studio Code.app   kMDItemCFBundleIdentifier = com.microsoft.VSCode\n";
        let got = super::os::best_places(text);
        assert_eq!(got.get("dev.zed.Zed").map(String::as_str), Some("/Applications/Zed.app"));
        assert_eq!(got.get("com.microsoft.VSCode").map(String::as_str), Some("/Applications/Visual Studio Code.app"));
        assert!(!got.contains_key("com.panic.Nova"), "one in the Trash doesn't count");
    }
}
