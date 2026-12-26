//! A thin layer over the system `git` binary. Every command is started with an
//! argument list (never a shell), so paths and branch names can't be read as
//! shell syntax. Burl never links a Git library: what you see is what `git`
//! itself says, with your config, hooks, signing and credential helpers.

pub mod cache;
pub mod log;
pub mod read;
pub mod write;

use serde::Serialize;
use serde_json::Value;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::RwLock;
const BASE_ARGS: &[&str] = &["-c", "core.quotepath=false", "-c", "color.ui=false", "-c", "log.showSignature=false"];

/// What a failed git command said, in the shape the interface shows.
#[derive(Debug, Clone, Serialize)]
pub struct GitError {
    pub message: String,
    pub stderr: String,
    pub stdout: String,
    pub code: Value,
}

impl GitError {
    pub fn msg(message: impl Into<String>) -> Self {
        GitError { message: message.into(), stderr: String::new(), stdout: String::new(), code: Value::Null }
    }
    pub fn with_code(mut self, code: impl Into<Value>) -> Self {
        self.code = code.into();
        self
    }
}

impl std::fmt::Display for GitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<std::io::Error> for GitError {
    fn from(e: std::io::Error) -> Self {
        GitError::msg(e.to_string())
    }
}

pub type R<T> = Result<T, GitError>;

static EXTRA_ENV: RwLock<Vec<(String, String)>> = RwLock::new(Vec::new());

/// Variables added to every git command (the askpass relay).
pub fn set_extra_env(env: Vec<(String, String)>) {
    *EXTRA_ENV.write().unwrap() = env;
}

/// Where git, git-lfs, gpg and editors' launchers usually live, beyond PATH.
fn extra_path() -> Vec<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        // Apps opened from the Finder get a short PATH that misses Homebrew's git, git-lfs and gpg.
        ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].iter().map(PathBuf::from).collect()
    }
    #[cfg(windows)]
    {
        let mut v = Vec::new();
        for var in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
            if let Some(d) = std::env::var_os(var) {
                v.push(PathBuf::from(d).join("Git").join("cmd"));
            }
        }
        if let Some(d) = std::env::var_os("LOCALAPPDATA") {
            v.push(PathBuf::from(d).join("Programs").join("Git").join("cmd"));
        }
        v
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let mut v: Vec<PathBuf> = ["/usr/local/bin", "/usr/bin", "/bin", "/snap/bin"].iter().map(PathBuf::from).collect();
        if let Some(h) = dirs::home_dir() {
            v.push(h.join(".local").join("bin"));
        }
        v
    }
}

/// PATH with the usual install locations added (in the system's own form:
/// `:` between folders on macOS and Linux, `;` on Windows).
pub fn search_path() -> String {
    let current = std::env::var_os("PATH").unwrap_or_default();
    let mut parts: Vec<PathBuf> = std::env::split_paths(&current).filter(|p| !p.as_os_str().is_empty()).collect();
    for p in extra_path() {
        if !parts.contains(&p) {
            parts.push(p);
        }
    }
    std::env::join_paths(parts).unwrap_or_else(|_| OsString::from(current)).to_string_lossy().into_owned()
}

/// What to say when there's no git to run.
fn git_missing() -> &'static str {
    if cfg!(target_os = "macos") {
        "git was not found. Install the Xcode Command Line Tools (xcode-select --install) or Homebrew git."
    } else if cfg!(windows) {
        "git was not found. Install Git for Windows from https://git-scm.com/download/win, then open Burl again."
    } else {
        "git was not found. Install git with your package manager (for example: sudo apt install git), then open Burl again."
    }
}

/// The environment git runs with.
pub fn build_env() -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = vec![
        ("PATH".into(), search_path()),
        ("GIT_TERMINAL_PROMPT".into(), "0".into()),
        ("GIT_EDITOR".into(), "true".into()),
        ("GIT_SEQUENCE_EDITOR".into(), "true".into()),
        ("GIT_MERGE_AUTOEDIT".into(), "no".into()),
        ("GIT_PAGER".into(), "cat".into()),
    ];
    if std::env::var("LANG").is_err() {
        env.push(("LANG".into(), "en_US.UTF-8".into()));
    }
    env.extend(EXTRA_ENV.read().unwrap().iter().cloned());
    env
}

#[derive(Default)]
pub struct Opts<'a> {
    pub input: Option<Vec<u8>>,
    /// Exit codes that count as success. Empty means just 0.
    pub ok: &'a [i32],
    /// Called with the latest line git printed to stderr (progress).
    pub progress: Option<&'a dyn Fn(&str)>,
    pub optional_locks: bool,
    pub env: Vec<(String, String)>,
}

pub struct Out {
    pub stdout: String,
    pub stderr: String,
    pub code: i32,
}

pub struct RawOut {
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub code: i32,
}

fn first_line(stderr: &str, stdout: &str, sub: &str) -> String {
    let text = if stderr.trim().is_empty() { stdout.trim() } else { stderr.trim() };
    let line = text.lines().find(|l| !l.starts_with("hint:") && !l.trim().is_empty()).map(|s| s.to_string());
    let line = line.unwrap_or_else(|| format!("git {sub} failed"));
    line.trim_start_matches("fatal: ").trim_start_matches("error: ").to_string()
}

/// The git command in an argument list, past any `-c name=value` before it.
fn subcommand<'a>(args: &[&'a str]) -> &'a str {
    let mut rest = args;
    while let ["-c", _, more @ ..] = rest {
        rest = more;
    }
    rest.first().copied().unwrap_or("")
}

/// Run git and return its raw output when the exit code is accepted.
pub fn run_raw<S: AsRef<str>>(cwd: &Path, args: &[S], o: Opts) -> R<RawOut> {
    let args: Vec<&str> = args.iter().map(|a| a.as_ref()).collect();
    let mut cmd = crate::process::command("git");
    cmd.args(BASE_ARGS).args(&args).current_dir(cwd);
    cmd.env_remove("GIT_DIR").env_remove("GIT_WORK_TREE").env_remove("GIT_INDEX_FILE");
    for (k, v) in build_env() {
        cmd.env(k, v);
    }
    for (k, v) in &o.env {
        cmd.env(k, v);
    }
    if o.optional_locks {
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
    }
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let started = std::time::Instant::now();
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            GitError::msg(git_missing())
        } else {
            GitError::msg(format!("Could not run git: {e}"))
        }
    })?;
    let mut stdin = child.stdin.take();
    let input = o.input.clone();
    let writer = std::thread::spawn(move || {
        if let (Some(mut s), Some(data)) = (stdin.take(), input) {
            let _ = s.write_all(&data);
        }
    });
    let mut stdout_pipe = child.stdout.take().unwrap();
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout_pipe.read_to_end(&mut buf);
        buf
    });
    let mut stderr_pipe = child.stderr.take().unwrap();
    let mut err = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut pending = String::new();
    loop {
        match stderr_pipe.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                err.extend_from_slice(&chunk[..n]);
                if let Some(cb) = o.progress {
                    pending.push_str(&String::from_utf8_lossy(&chunk[..n]));
                    let mut pieces: Vec<&str> = pending.split(['\r', '\n']).collect();
                    let rest = pieces.pop().unwrap_or("").to_string();
                    if let Some(last) = pieces.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).last() {
                        cb(last);
                    }
                    pending = rest;
                }
            }
            Err(_) => break,
        }
    }
    let _ = writer.join();
    let stdout = reader.join().unwrap_or_default();
    let status = child.wait()?;
    let code = status.code().unwrap_or(-1);
    let stderr = String::from_utf8_lossy(&err).to_string();
    log::record(&args, code, started.elapsed().as_millis() as u64, &stdout, &stderr);
    let ok: &[i32] = if o.ok.is_empty() { &[0] } else { o.ok };
    if ok.contains(&code) {
        Ok(RawOut { stdout, stderr, code })
    } else {
        let out_text = String::from_utf8_lossy(&stdout).to_string();
        Err(GitError {
            message: first_line(&stderr, &out_text, subcommand(&args)),
            stderr,
            stdout: out_text,
            code: Value::from(code),
        })
    }
}

pub fn run<S: AsRef<str>>(cwd: &Path, args: &[S], o: Opts) -> R<Out> {
    let r = run_raw(cwd, args, o)?;
    Ok(Out { stdout: String::from_utf8_lossy(&r.stdout).into_owned(), stderr: r.stderr, code: r.code })
}

/// stdout of a git command that must succeed.
pub fn out<S: AsRef<str>>(cwd: &Path, args: &[S]) -> R<String> {
    Ok(run(cwd, args, Opts::default())?.stdout)
}

pub fn out_ok<S: AsRef<str>>(cwd: &Path, args: &[S], ok: &[i32]) -> R<Out> {
    run(cwd, args, Opts { ok, ..Default::default() })
}

/// A path inside the repository; refuses `..` tricks.
pub fn safe_join(root: &Path, rel: &str) -> R<PathBuf> {
    let mut full = root.to_path_buf();
    for part in Path::new(rel).components() {
        use std::path::Component::*;
        match part {
            Normal(p) => full.push(p),
            CurDir => {}
            ParentDir => {
                if !full.pop() || !full.starts_with(root) {
                    return Err(GitError::msg("Path is outside the repository."));
                }
            }
            RootDir | Prefix(_) => return Err(GitError::msg("Path is outside the repository.")),
        }
    }
    if full != root && !full.starts_with(root) {
        return Err(GitError::msg("Path is outside the repository."));
    }
    Ok(full)
}

/// Quote for a POSIX shell (only used for GIT_SEQUENCE_EDITOR and `exec` lines, which git runs with sh).
pub fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// A file's path quoted for the shell git runs its editor and `exec` lines with. On
/// Windows that's Git for Windows' sh, which takes `C:/x/y` more reliably than `C:\x\y`.
pub fn sh_path(p: &Path) -> String {
    let s = p.to_string_lossy();
    if cfg!(windows) {
        sh_quote(&s.replace('\\', "/"))
    } else {
        sh_quote(&s)
    }
}
