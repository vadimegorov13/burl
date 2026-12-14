//! Starting other programs (git, editors, terminals, helpers) the same way on
//! every system. On Windows a program started from a window app gets a console
//! window of its own unless told not to, so every command Burl runs is made
//! here, without one.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// `Command::new`, minus the console window on Windows.
pub fn command(program: impl AsRef<OsStr>) -> Command {
    let mut cmd = Command::new(program);
    no_window(&mut cmd);
    cmd
}

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
pub const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;

pub fn no_window(cmd: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Starts a program Burl doesn't wait for (an editor, a file manager, a
/// terminal). Its exit is collected in the background so it doesn't linger.
pub fn spawn(mut cmd: Command) -> bool {
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    match cmd.spawn() {
        Ok(mut child) => {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            true
        }
        Err(_) => false,
    }
}

/// A program on Burl's search path (see `git::search_path`), like the shell's `which`.
pub fn which(name: &str) -> Option<PathBuf> {
    let path = crate::git::search_path();
    std::env::split_paths(&path).find_map(|dir| program_in(&dir, name))
}

#[cfg(windows)]
fn program_in(dir: &Path, name: &str) -> Option<PathBuf> {
    if Path::new(name).extension().is_some() {
        let p = dir.join(name);
        return p.is_file().then_some(p);
    }
    ["exe", "cmd", "bat"].iter().map(|ext| dir.join(format!("{name}.{ext}"))).find(|p| p.is_file())
}

#[cfg(unix)]
fn program_in(dir: &Path, name: &str) -> Option<PathBuf> {
    let p = dir.join(name);
    is_executable(&p).then_some(p)
}

/// A file the system can run as a program.
#[cfg(unix)]
pub fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    p.metadata().map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
}

#[cfg(windows)]
pub fn is_executable(p: &Path) -> bool {
    p.is_file() && p.extension().and_then(|e| e.to_str()).map(|e| ["exe", "cmd", "bat", "com"].contains(&e.to_ascii_lowercase().as_str())).unwrap_or(false)
}
