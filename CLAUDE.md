# CLAUDE.md: Burl

Burl is a Git client for the Mac (Tauri: Rust back end in `src-tauri/`, React interface in `ui/`). It's sold directly, once, with the suite's licence keys; it isn't a Swift app and doesn't depend on suite-kit's code. Read `README.md` first.

## Rules

- **Your own git.** Every git operation is the `git` binary with an argument list (`src-tauri/src/git/`), never a shell and never a Git library. Hooks, config, credential helpers and signing must keep working as they do in Terminal.
- **Nothing leaves the Mac** except what git sends to remotes, GitHub API calls for a signed-in user's avatars and pull requests, Gravatar hashes when allowed, and the update check. No analytics.
- **Undoable by default.** New actions that change a repository record an undo entry (`run(..., { undo })` in `ui/src/actions.js`), or say why they can't.
- **Words**: plain English for people who aren't git experts. "Settings", not "Preferences". Say what will happen and how to get back.
- **Licence**: the suite's scheme (`src-tauri/src/licence.rs`, suite-kit `docs/DISTRIBUTION.md` "Licensing"). Never put the private key in the repository.

## Commands

```sh
make test       # node --test tests/ui/*.mjs and cargo test
make dev        # run from source
make install    # universal release build into /Applications
make harness    # build for scripts/drive.mjs (JS in the window, screenshots)
```

After changing the app, run `make test`, then `make install` (it quits Burl, replaces /Applications/Burl.app and reopens it).

## Git

Commit only when asked. Never add Claude attribution to commits or PRs.
