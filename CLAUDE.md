# CLAUDE.md: Burl

Burl is a Git client for **macOS, Windows and Linux** (Tauri: Rust back end in `src-tauri/`, React interface in `ui/`). It's **free and open source under the MIT licence** (github.com/vadimegorov13/burl, public): no licence keys, no trial, and sponsoring on GitHub is the only money. It isn't a Swift app and doesn't depend on suite-kit's code. Read `README.md` first, and `CONTRIBUTING.md` for the rules contributors follow.

## Rules

- **Your own git.** Every git operation is the `git` binary with an argument list (`src-tauri/src/git/`), never a shell and never a Git library. Hooks, config, credential helpers and signing must keep working as they do in a terminal.
- **Every system.** Shared code and wording mustn't assume a Mac. Mac-only (or Windows- or Linux-only) Rust goes behind `#[cfg(target_os = "…")]`, and the other systems must still build; the interface asks `isMac`/`isWindows`/`isLinux` in `ui/src/platform.js`. Start programs with `process::command` (no console windows on Windows), find them with `process::which`/`git::search_path`, and build paths with `Path`, not `/`. Write shortcut hints the Mac way and pass them through `keys()` (⇧⌘P shows as Ctrl+Shift+P elsewhere); use `isMod(e)` for ⌘-or-Ctrl clicks, and `revealLabel()`/`terminalLabel()`/`keychainName()` for Finder, Terminal.app and Keychain.
- **CI green on all three.** `.github/workflows/ci.yml` runs the tests and builds the app and installers on macOS, Windows and Linux. Don't merge with any of them red.
- **Nothing leaves the computer** except what git sends to remotes, the hosting services' APIs for signed-in accounts (avatars, pull requests, issues, the list of your repositories when cloning), Gravatar lookups when allowed, and the update check (GitHub Releases). No analytics.
- **Undoable by default.** New actions that change a repository record an undo entry (`run(..., { undo })` in `ui/src/actions.js`), or say why they can't.
- **Words**: plain English for people who aren't git experts. "Settings", not "Preferences". Say what will happen and how to get back.
- **Releases** come from `.github/workflows/release.yml` (a `v*` tag makes a draft release for all three systems). Never commit the update key (`~/.config/mac-utilities/burl-updater-key`); it's the `TAURI_SIGNING_PRIVATE_KEY` repository secret.
- Keep the identifier `com.macutilities.Burl` and the updater public key in `tauri.conf.json`: changing them breaks updates and macOS permissions for installed copies.

## Commands

```sh
make test       # node --test tests/ui/*.mjs, then node build.mjs and cargo test
make dev        # run from source
make app        # release build (universal Burl.app on macOS, installers elsewhere)
make install    # macOS: universal release build into /Applications
make harness    # macOS/Linux: build for scripts/drive.mjs (JS in the window, screenshots on macOS)
```

After changing the app, run `make test`, then on this Mac `make install` (it quits Burl, replaces /Applications/Burl.app and reopens it). Changes that only affect Windows or Linux install nothing here; CI checks them.

## Git

Commit only when asked. Never add Claude attribution to commits or PRs.
