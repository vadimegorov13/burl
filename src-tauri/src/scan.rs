//! Finds git repositories under a folder. A folder counts as a repository when
//! it holds a `.git` folder (a clone) or `.git` file (a worktree or submodule).
//! Repositories aren't searched inside unless `nested` is on, and places
//! repositories don't live are skipped (dependency caches, app bundles, the
//! media folders macOS guards with permission prompts).

use serde_json::{json, Value};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::Instant;

const SKIP_NAMES: &[&str] = &[
    "node_modules", "bower_components", "jspm_packages", "Pods", "Carthage", "DerivedData", "__pycache__", "site-packages", ".venv", "venv", ".tox", ".Trash", ".cache", ".npm", ".yarn",
    ".pnpm-store", ".cargo", ".rustup", ".gradle", ".m2", ".nuget", ".cocoapods", "target",
];
const SKIP_IN_HOME: &[&str] = &["Library", "Pictures", "Music", "Movies", "Applications", "Public"];
const BUNDLE_EXT: &[&str] = &["app", "bundle", "framework", "photoslibrary", "musiclibrary", "tvlibrary", "xcarchive", "dsym", "kext", "plugin", "appex", "xcassets", "imageset", "lproj"];

pub struct ScanOpts {
    pub max_depth: usize,
    pub skip_hidden: bool,
    pub nested: bool,
}

fn is_bundle(name: &str) -> bool {
    Path::new(name).extension().map(|e| BUNDLE_EXT.contains(&e.to_string_lossy().to_lowercase().as_str())).unwrap_or(false)
}

pub fn scan(root: &Path, o: &ScanOpts, cancelled: &dyn Fn() -> bool, progress: &dyn Fn(Value)) -> Value {
    let home = dirs::home_dir().unwrap_or_default();
    let mut repos: Vec<String> = vec![];
    let mut scanned = 0u64;
    let mut last = Instant::now();
    let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::from([(root.to_path_buf(), 0)]);
    while let Some((dir, depth)) = queue.pop_front() {
        if cancelled() {
            repos.sort();
            return json!({ "repos": repos, "scanned": scanned, "cancelled": true });
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        scanned += 1;
        let entries: Vec<_> = entries.flatten().collect();
        let has_git = entries.iter().any(|e| e.file_name() == ".git" && e.file_type().map(|t| t.is_dir() || t.is_file()).unwrap_or(false));
        if has_git {
            repos.push(dir.to_string_lossy().into());
            if !o.nested {
                continue;
            }
        }
        if depth >= o.max_depth {
            continue;
        }
        for e in entries {
            // file_type() doesn't follow symlinks, so link loops can't trap the scan.
            if !e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                continue;
            }
            let name = e.file_name().to_string_lossy().to_string();
            if name == ".git" || (o.skip_hidden && name.starts_with('.')) || SKIP_NAMES.contains(&name.as_str()) || is_bundle(&name) {
                continue;
            }
            if dir == home && SKIP_IN_HOME.contains(&name.as_str()) {
                continue;
            }
            queue.push_back((e.path(), depth + 1));
        }
        if last.elapsed().as_millis() > 120 {
            last = Instant::now();
            progress(json!({ "scanned": scanned, "found": repos.len(), "current": dir.to_string_lossy() }));
        }
    }
    progress(json!({ "scanned": scanned, "found": repos.len(), "current": null }));
    repos.sort_by_key(|a| a.to_lowercase());
    json!({ "repos": repos, "scanned": scanned, "cancelled": false })
}
