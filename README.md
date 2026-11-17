# Burl

A Git client for the Mac with a commit graph, sold once. No account, no subscription, and private repositories aren't a paid tier. Burl runs **your own git**, so your config, hooks, credential helpers and signing keys all keep working.

Burl is a [Tauri](https://tauri.app) app: the back end is Rust (`src-tauri/`), the interface is React in the system web view (`ui/`). It's one universal app (Apple silicon and Intel), about 18 MB.

## What it does

- **Commit graph**: lanes in each branch's colour, avatars (GitHub, then Gravatar), branch/tag/remote pills, ahead/behind, resizable columns. Hide a branch or solo one. Select several commits to cherry-pick, revert, squash, drop, compare or save as a patch.
- **Drag branches**: drop a branch, remote branch or tag (from the sidebar or the graph) on another branch, a remote, a commit, a sidebar header or folder, and a menu offers what can happen between them: fast-forward, merge, rebase, reset, push, track, compare, open a pull request, rename, new branch, tag or worktree. Whatever moves or renames a branch can be undone; a push can't. Drop it on a text field or the terminal to type its name.
- **Changes**: stage files, hunks or single lines; discard them (undoable); unified or split diffs with syntax colours; ignore whitespace; image diffs (side by side, swipe, onion skin); binary and Git LFS sizes. Commit with amend, co-authors, sign-off, or skipping hooks once.
- **Conflicts**: a conflict editor that shows each conflict's two sides (and the original, with zdiff3), named after the branches. Take one, both in either order, or write your own; deleted-versus-changed files too. Abort, skip or continue from the banner (merge, rebase, cherry-pick, revert, `git am`).
- **Undo**: the toolbar's Undo takes back Burl's last action: commits, amends, checkouts, resets, merges, rebases, cherry-picks, reverts, squash/drop/reword/move, new/deleted/renamed branches, tags, stashes, and discarded or restored files. **Undo History** (the reflog) goes back to any earlier point.
- **History**: file history across renames, blame (and blame before a change), restore a file from any commit, browse every file at a commit, search all history by message, author, file or changed code, interactive rebase (pick, reword, squash, fixup, edit, drop, reorder), bisect with Good/Bad/Skip in a banner.
- **Remotes**: fetch, pull (merge, ff-only, rebase), push (with lease), background fetch, clone with submodules, tracking, delete remote branches and tags, edit/rename remotes, pull/merge request links for GitHub, GitLab, Bitbucket, Azure DevOps, Gitea and Codeberg. Logins come from your Keychain, SSH agent, or the GitHub CLI; Burl asks (in its window) when git needs a password, token, passphrase or a yes/no.
- **Big repositories**: worktrees (create, open, remove), submodules (status, update, open), Git LFS (patterns, pull, track/untrack, a warning when git-lfs is missing).
- **The app**: tabs, repository library with groups and folder scanning, Radar (your GitHub pull requests and issues), command palette, a built-in terminal per repository, open in your editor, ten themes and your own, Git settings (identity, per-repository identity, signing, defaults), keyboard shortcuts for everything.
- **Licence and updates** (see below).

## Build

```sh
make doctor     # checks the tools
make setup      # npm install + the Intel and Apple silicon Rust targets
make dev        # run from source
make test       # interface tests (node) and Rust tests (cargo)
make probe      # checks in a hidden WebKit view (column highlights, dragging); macOS, needs swiftc
make app        # the universal release Burl.app
make install    # build it and put it in /Applications (quits and reopens Burl)
```

`make harness` builds a debug app that `scripts/drive.mjs` can control: it runs JavaScript in the window and takes screenshots, with a throwaway data folder. `scripts/site-shots/` uses it to take the website's pictures.

## Layout

| Path | Holds |
|---|---|
| `src-tauri/src/git/` | Everything git: `read.rs` (snapshot, log, refs, status, diffs, blobs, conflicts, history, blame, reflog, search, submodules, LFS, bisect) and `write.rs` (staging, commits, branches, merges, rebases, history rewriting, stashes, tags, remotes, worktrees, patches). Every command is an argument list, never a shell. |
| `src-tauri/src/lib.rs` | The two commands the interface calls, `git` and `app`, plus windows, menus, links |
| `src-tauri/src/licence.rs` | Trial and licence keys (below) |
| `src-tauri/src/askpass.rs` | Password and passphrase prompts from git and ssh, relayed to the window |
| `src-tauri/src/{pty,watch,github,avatars,editors,scan,settings,updates,menu,platform}.rs` | Terminal, file watching, GitHub account, pictures, editors, folder scanning, settings, updates, menu bar, macOS window details |
| `src-tauri/tests/git.rs` | The git layer against real repositories |
| `ui/src/` | The interface (React). `bridge.js` connects it to the Rust side |
| `scripts/` | Build, install, release, beta keys, the test driver, the hidden-WebKit probe (`webkit-probe/`), the icon |

Settings live in `~/Library/Application Support/Burl` (moved over from Arbor, the app's earlier name, on first launch).

## Licence

The same scheme as the Mac Utilities Suite (suite-kit `SuiteEntitlements/Licensing`, `docs/DISTRIBUTION.md`):

- A **14-day trial** starts on first launch. When it ends without a licence, Burl shows how to buy or enter a key; your repositories and settings stay.
- A **licence key** (`MUS1-<payload>.<signature>`) is an Ed25519 signature over `{product: "burl", email, name, issued, macs, id}`, checked on the Mac against the suite's public key. Nothing is sent anywhere. A `suite` key unlocks Burl too.
- Keys are kept in **iCloud Keychain** when the build is entitled to it (Developer ID with the provisioning profile) and in `licence.json` either way. Deactivating is this Mac only.
- **`burl://activate?key=MUS1-…`** (the link in the purchase email) activates in one click.
- **Issuing keys**: `make beta-key EMAIL=… NAME=…` (uses suite-kit's `suite-licence`, logs to `~/.config/mac-utilities/issued-keys.csv`). The owner's key is in `~/.config/mac-utilities/owner-burl-licence.txt`.
- `BUY_URL` in `licence.rs` is empty until the store is live, so Buy buttons stay hidden (as in VisorPro).
- Debug builds never lock. `BURL_DEBUG_LICENCE=ended` shows the trial-ended screen.

## Updates and releases

Burl updates itself like VisorPro: a signed feed in the public burl-site repository (`updates/latest.json`, `updates/latest-beta.json` for versions such as `1.1.0-beta.1`), checked once a day when allowed and from **Burl › Check for Updates…**. Every update is signed with `~/.config/mac-utilities/burl-updater-key` (back it up with the licence key) and checked against the public key in `tauri.conf.json`.

`make dist` builds, signs with your Developer ID, notarizes, makes the DMG, signs the update and writes the feed (`ADHOC=1 make dist` is a dry run without a Developer ID). Then attach `Burl-<version>.dmg` and `Burl.app.tar.gz` to a GitHub release of burl-site and push it.

## Other platforms

Tauri runs on Windows and Linux too. The Mac-only parts are small and kept apart: editor detection (Spotlight, `plutil`, `sips`), Finder/Terminal.app, the hidden traffic-light buttons, the iCloud Keychain licence store, and the askpass relay's Unix socket (a named pipe on Windows).
