//! Code editors and IDEs installed on this Mac (found by bundle id through
//! Spotlight, then in the Applications folders), with their real icons.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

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

static CACHE: Mutex<Option<(Instant, Vec<Value>)>> = Mutex::new(None);
static ICONS: Mutex<Option<HashMap<String, Option<String>>>> = Mutex::new(None);

fn mdfind(bundle: &str) -> Option<String> {
    let out = Command::new("mdfind").arg(format!("kMDItemCFBundleIdentifier == '{bundle}'")).output().ok()?;
    let mut hits: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|p| p.ends_with(".app") && !["/.Trash/", "/Library/Caches/", "/private/", "/Volumes/"].iter().any(|x| p.contains(x)))
        .map(String::from)
        .collect();
    hits.sort_by(|a, b| (!a.starts_with("/Applications/")).cmp(&!b.starts_with("/Applications/")).then(a.len().cmp(&b.len())));
    hits.into_iter().next()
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
        let out = Command::new("plutil").args(["-extract", "CFBundleIconFile", "raw", "-o", "-"]).arg(&plist).output().ok()?;
        let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let name = if name.is_empty() {
            let o = Command::new("plutil").args(["-extract", "CFBundleIconName", "raw", "-o", "-"]).arg(&plist).output().ok()?;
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
        let dir = cache_dir.join("app-icons");
        std::fs::create_dir_all(&dir).ok()?;
        let file = dir.join(format!("{:x}.png", Sha1::digest(app_path.as_bytes())));
        if !file.exists() {
            Command::new("sips").args(["-s", "format", "png", "-Z", "64"]).arg(&icns).arg("--out").arg(&file).output().ok()?;
        }
        let bytes = std::fs::read(&file).ok()?;
        Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
    })();
    ICONS.lock().unwrap().get_or_insert_with(HashMap::new).insert(app_path.into(), result.clone());
    result
}

pub fn detect(cache_dir: &Path) -> Vec<Value> {
    if let Some((at, list)) = CACHE.lock().unwrap().as_ref() {
        if at.elapsed() < Duration::from_secs(60) {
            return list.clone();
        }
    }
    let found: Vec<Option<Value>> = std::thread::scope(|s| {
        let handles: Vec<_> = KNOWN
            .iter()
            .map(|(id, name, short, bundle, app)| {
                s.spawn(move || {
                    let p = mdfind(bundle).or_else(|| fallback(app))?;
                    Some(json!({ "id": id, "name": name, "short": short, "path": p, "icon": app_icon(&p, cache_dir) }))
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().ok().flatten()).collect()
    });
    let list: Vec<Value> = found.into_iter().flatten().collect();
    *CACHE.lock().unwrap() = Some((Instant::now(), list.clone()));
    list
}

pub fn open_with(app_path: &str, target: &str) {
    let _ = Command::new("open").arg("-a").arg(app_path).arg(target).spawn();
}

pub fn open_default(target: &str) {
    let _ = Command::new("open").arg(target).spawn();
}

pub fn reveal(target: &str) {
    let _ = Command::new("open").arg("-R").arg(target).spawn();
}

pub fn open_terminal(dir: &str) {
    let _ = Command::new("open").args(["-a", "Terminal"]).arg(dir).spawn();
}
