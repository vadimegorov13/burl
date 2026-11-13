//! Updates, like VisorPro's: a signed feed in the public burl-site repository,
//! read on request and once a day when automatic checks are on. Every update is
//! signed with Burl's update key (~/.config/mac-utilities/burl-updater-key) and
//! checked against the public key in tauri.conf.json before it's installed.
//! Debug builds never update.

use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

pub const FEED: &str = "https://raw.githubusercontent.com/vadimegorov13/burl-site/main/updates/latest.json";
pub const BETA_FEED: &str = "https://raw.githubusercontent.com/vadimegorov13/burl-site/main/updates/latest-beta.json";

static PENDING: Mutex<Option<tauri_plugin_updater::Update>> = Mutex::new(None);

pub fn check(app: &AppHandle, beta: bool) -> Result<Value, String> {
    if cfg!(debug_assertions) {
        return Ok(json!({ "disabled": true, "message": "Development builds don’t update themselves." }));
    }
    let url = if beta { BETA_FEED } else { FEED };
    let updater = app.updater_builder().endpoints(vec![url.parse().map_err(|e: url::ParseError| e.to_string())?]).map_err(|e| e.to_string())?.build().map_err(|e| e.to_string())?;
    let found = tauri::async_runtime::block_on(updater.check()).map_err(|e| format!("Couldn’t check for updates: {e}"))?;
    match found {
        Some(u) => {
            let v = json!({ "available": true, "version": u.version, "current": u.current_version, "notes": u.body, "date": u.date.map(|d| d.to_string()) });
            *PENDING.lock().unwrap() = Some(u);
            Ok(v)
        }
        None => Ok(json!({ "available": false, "current": app.package_info().version.to_string() })),
    }
}

pub fn install(app: &AppHandle) -> Result<Value, String> {
    let u = PENDING.lock().unwrap().take().ok_or("Check for updates first.")?;
    tauri::async_runtime::block_on(u.download_and_install(|_, _| {}, || {})).map_err(|e| format!("The update couldn’t be installed: {e}"))?;
    let h = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(400));
        h.restart();
    });
    Ok(json!({ "installed": true }))
}
