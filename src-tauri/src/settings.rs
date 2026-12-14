//! Burl's settings: one JSON file in ~/Library/Application Support/Burl.
//! Keys are kept as plain JSON so the interface owns their meaning; the
//! defaults below fill in anything missing.

use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

fn defaults() -> Map<String, Value> {
    let v = json!({
        "recent": [],
        "tabs": [],
        "activeTab": null,
        "sidebarWidth": 240,
        "panelWidth": 380,
        "diffMode": "unified",
        "avatars": true,
        "gravatar": true,
        "favorites": [],
        "library": [],
        "groups": [],
        "view": null,
        "sidebarCollapsed": false,
        "panelCollapsed": false,
        "lastScan": null,
        "columns": null,
        "showDescription": true,
        "dateFormat": "relative",
        "autoFetch": 5,
        "pullMode": "ff",
        "editor": "default",
        "editorCustom": null,
        "terminalHeight": 260,
        "commitBoxHeight": null,
        "theme": "dark-modern",
        "themeFollowSystem": false,
        "themeLight": "light-modern",
        "themeDark": "dark-modern",
        "accent": null,
        "customTheme": null,
        "uiZoom": 1,
        "windowBg": "#121314",
        "themeSource": "dark",
        "github": { "source": "auto", "useForGit": true },
        "launchpad": { "pinned": [], "snoozed": {} },
        "graphFilters": {},
        "ignoreWhitespace": false,
        "updates": { "auto": true },
        "bounds": null,
    });
    match v {
        Value::Object(m) => m,
        _ => unreachable!(),
    }
}

pub struct Settings {
    file: PathBuf,
    data: Mutex<Map<String, Value>>,
}

/// Older settings (from when the app was called Arbor) use these theme names.
fn migrate(data: &mut Map<String, Value>) {
    for key in ["theme", "themeLight", "themeDark"] {
        if let Some(Value::String(s)) = data.get(key) {
            if let Some(rest) = s.strip_prefix("arbor-") {
                data.insert(key.into(), json!(format!("burl-{rest}")));
            }
        }
    }
}

impl Settings {
    pub fn load(dir: &Path) -> Settings {
        let file = dir.join("settings.json");
        let mut data = defaults();
        if let Ok(text) = std::fs::read_to_string(&file) {
            if let Ok(Value::Object(saved)) = serde_json::from_str::<Value>(&text) {
                for (k, v) in saved {
                    data.insert(k, v);
                }
            }
        }
        migrate(&mut data);
        Settings { file, data: Mutex::new(data) }
    }

    pub fn get(&self) -> Value {
        Value::Object(self.data.lock().unwrap().clone())
    }

    pub fn value(&self, key: &str) -> Value {
        self.data.lock().unwrap().get(key).cloned().unwrap_or(Value::Null)
    }

    pub fn update(&self, patch: &Value) -> Value {
        let snapshot = {
            let mut d = self.data.lock().unwrap();
            if let Value::Object(p) = patch {
                for (k, v) in p {
                    d.insert(k.clone(), v.clone());
                }
            }
            d.clone()
        };
        self.save(&snapshot);
        Value::Object(snapshot)
    }

    pub fn add_recent(&self, path: &str) -> Value {
        let name = Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let recent = self.value("recent");
        let mut list = vec![json!({ "path": path, "name": name, "openedAt": now })];
        for r in recent.as_array().cloned().unwrap_or_default() {
            if r["path"].as_str() != Some(path) && list.len() < 20 {
                list.push(r);
            }
        }
        let mut library = self.value("library").as_array().cloned().unwrap_or_default();
        if !library.iter().any(|p| p.as_str() == Some(path)) {
            library.push(json!(path));
        }
        self.update(&json!({ "recent": list, "library": library }))
    }

    fn save(&self, data: &Map<String, Value>) {
        if let Some(p) = self.file.parent() {
            let _ = std::fs::create_dir_all(p);
        }
        let tmp = self.file.with_extension("json.tmp");
        if let Ok(text) = serde_json::to_vec_pretty(data) {
            if std::fs::write(&tmp, text).is_ok() {
                let _ = std::fs::rename(&tmp, &self.file);
            }
        }
    }
}

/// Burl's folder in the system's data folder, created on first use:
/// ~/Library/Application Support/Burl on macOS, %APPDATA%\Burl on Windows,
/// ~/.local/share/Burl (or $XDG_DATA_HOME/Burl) on Linux. The first time,
/// settings and the picture cache from Arbor (the app's old name) come along.
pub fn data_dir() -> PathBuf {
    let base = dirs::data_dir().unwrap_or_else(|| std::env::temp_dir());
    let dir = match std::env::var("BURL_DATA_DIR") {
        Ok(d) if !d.is_empty() => PathBuf::from(d),
        _ => base.join("Burl"),
    };
    if !dir.join("settings.json").exists() && std::env::var("BURL_DATA_DIR").is_err() {
        let old = base.join("Arbor");
        let _ = std::fs::create_dir_all(&dir);
        if old.join("settings.json").exists() {
            let _ = std::fs::copy(old.join("settings.json"), dir.join("settings.json"));
            copy_dir(&old.join("avatars"), &dir.join("avatars"));
        }
    }
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn copy_dir(from: &Path, to: &Path) {
    let Ok(entries) = std::fs::read_dir(from) else { return };
    let _ = std::fs::create_dir_all(to);
    for e in entries.flatten() {
        let p = e.path();
        if p.is_file() {
            let _ = std::fs::copy(&p, to.join(e.file_name()));
        }
    }
}
