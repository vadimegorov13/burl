# Contributing to Burl

Thanks for helping. Burl is a Git client for macOS, Windows and Linux, MIT-licensed. Bug reports, ideas, fixes and features are all welcome.

## Before you start

- **Bugs and ideas**: open an [issue](https://github.com/vadimegorov13/burl/issues/new/choose). For a bug, say which system and Burl version, and the smallest steps that show it.
- **Bigger changes**: open an issue first so we can agree on the approach before you spend time on it. Small fixes can go straight to a pull request.
- **Security problems**: report them privately, not in an issue ([SECURITY.md](SECURITY.md)).

## Setting up

Follow [Build in the README](README.md#build): git, Node.js 22, Rust and Tauri's prerequisites for your system. Then:

```sh
make setup      # or: npm install
make dev        # or: npx tauri dev
make test       # or: npm test
```

The interface is React (`ui/src/`), bundled with esbuild (`build.mjs`); there's no other front-end tooling. The back end is Rust in `src-tauri/`. `README.md` has a map of the code.

## How Burl works, and what to keep

- **Your own git.** Every git operation runs the `git` binary with an argument list (`src-tauri/src/git/`), never through a shell and never through a Git library. Hooks, config, credential helpers and signing must keep working as they do in a terminal.
- **Undoable by default.** An action that changes a repository records an undo entry (`run(..., { undo })` in `ui/src/actions.js`), or says why it can't.
- **Every system.** Burl runs on macOS, Windows and Linux. Code for one system goes behind `#[cfg(target_os = "…")]` in Rust or `isMac`/`isWindows`/`isLinux` from `ui/src/platform.js` in the interface, and the others must still build. Start programs with `process::command` (it keeps console windows from flashing on Windows), write paths with `Path`/`PathBuf` rather than `/`, and write shortcut hints the Mac way (`⇧⌘P`) through `keys()`, which shows `Ctrl+Shift+P` on Windows and Linux and swaps in the keys someone chose in Settings › Shortcuts (a hint in brackets goes through `inBrackets()`, so a removed shortcut leaves no empty brackets). Menu items get their default keys in `src-tauri/src/menu.rs`; keys that aren't menu items, and so can't be changed, go in the list at the end of `ShortcutSettings.jsx` and through `plainKeys()`.
- **Words.** Plain English for people who aren't git experts. Say what will happen and how to get back. "Settings", not "Preferences".
- **Private.** Nothing leaves the computer except what git sends to remotes, the hosting services' APIs for signed-in accounts, Gravatar lookups when allowed, and the update check. No analytics.

## Tests

- `node --test tests/ui/*.mjs`: the interface's logic (no browser needed).
- `cargo test` in `src-tauri/` (after `node build.mjs`, as the app embeds the interface): the git layer against real throwaway repositories, plus unit tests.
- New behaviour comes with a test where it can. A git operation gets a test in `src-tauri/tests/git.rs`.

CI runs all of it, and builds the app and its installers, on macOS, Windows and Linux for every push and pull request. A pull request needs CI green on all three.

## Pull requests

- Keep each one about one thing, with a clear title and a description of what changes for someone using Burl.
- Run `make test` first. Say which systems you tried it on by hand.
- Match the style of the code around you.
- By contributing you agree your work is released under the [MIT licence](LICENSE).
