# Burl

A fast Git client with a commit graph, for **macOS, Windows and Linux**. Free and open source under the [MIT licence](LICENSE): no account, no subscription, and private repositories aren't a paid tier. Burl runs **your own git**, so your config, hooks, credential helpers and signing keys all keep working.

Website: [burl.vadegor.com](https://burl.vadegor.com)

Burl is a [Tauri](https://tauri.app) app: the back end is Rust (`src-tauri/`), the interface is React in the system's web view (`ui/`): WebKit on macOS, WebView2 on Windows, WebKitGTK on Linux. The Mac app is one universal download (Apple silicon and Intel) of about 18 MB.

## Download

Get the latest version from [GitHub Releases](https://github.com/vadimegorov13/burl/releases/latest):

| System | Download |
|---|---|
| macOS 13 or later (Apple silicon and Intel) | `Burl_<version>_universal.dmg` |
| Windows 10 or 11 (x64) | `Burl_<version>_x64-setup.exe`, or the `.msi` |
| Linux (x64) | `.deb` (Debian, Ubuntu), `.rpm` (Fedora, openSUSE) or `.AppImage` (anywhere) |

Burl needs git: on macOS the Command Line Tools (`xcode-select --install`) or Homebrew's git, on Windows [Git for Windows](https://git-scm.com/download/win), on Linux your distribution's `git` package. Burl updates itself on macOS and Windows and in the AppImage; the `.deb` and `.rpm` update through new downloads.

## What it does

- **Commit graph**: lanes in each branch's colour, avatars, branch/tag/remote pills, ahead/behind, resizable columns. Hide a branch or solo one. Select several commits to cherry-pick, revert, squash, drop, compare or save as a patch.
- **Drag branches**: drop a branch, remote branch or tag (from the sidebar or the graph) on another branch, a remote, a commit, a sidebar header or folder, and a menu offers what can happen between them: fast-forward, merge, rebase, reset, push, track, compare, open a pull request, rename, new branch, tag or worktree. Whatever moves or renames a branch can be undone; a push can't. Drop it on a text field or the terminal to type its name.
- **Changes**: stage one file, several, parts of a file or single lines; go from change to change with the keyboard; see which words changed; discard them (undoable); unified or split diffs with syntax colours; ignore whitespace; image diffs (side by side, swipe across, fade over); binary and Git LFS sizes. Commit with amend, co-authors, sign-off, or skipping hooks once.
- **Conflicts**: a conflict editor that shows each conflict's two sides (and the original, with zdiff3), named after the branches. Take one, both in either order, or write your own; deleted-versus-changed files too. Abort, skip or continue from the banner (merge, rebase, cherry-pick, revert, `git am`).
- **Undo**: the toolbar's Undo takes back Burl's last action: commits, amends, checkouts, resets, merges, rebases, cherry-picks, reverts, squash/drop/reword/move, new/deleted/renamed branches, tags, stashes, and discarded or restored files. **Undo History** (the reflog) goes back to any earlier point.
- **History**: file history across renames, blame (and blame before a change), restore a file from any commit, browse every file at a commit, search all history by message, author, file or changed code, interactive rebase (pick, reword, squash, fixup, edit, drop, reorder), bisect with Good/Bad/Skip in a banner.
- **Remotes**: fetch, pull (merge, ff-only, rebase), push (with lease), background fetch, clone with submodules, tracking, delete remote branches and tags, edit/rename remotes, pull/merge request links for GitHub, GitLab, Bitbucket, Azure DevOps, Gitea and Codeberg. Burl asks in its window when git needs a password, token, passphrase or a yes/no; your credential helper, SSH agent or the GitHub CLI remember them.
- **Accounts**: sign in to GitHub, GitLab, Bitbucket, Gitea/Forgejo and Azure DevOps to see your pull requests and issues in Radar, show avatars and clone your repositories. Tokens stay in the system's password store (macOS Keychain, Windows Credential Manager, or the Secret Service on Linux).
- **Big repositories**: worktrees (create, open, remove), submodules (status, update, open), Git LFS (patterns, pull, track/untrack, a warning when git-lfs is missing).
- **The app**: tabs, a repository library with groups and folder scanning, a command palette, a built-in terminal per repository, open in your editor or IDE, ten themes and your own, Git settings (identity, per-repository identity, signing, defaults), keyboard shortcuts for everything, each one yours to change in Settings.

Nothing leaves your computer except what git sends to your remotes, the hosting services' APIs for accounts you sign in to (avatars, pull requests, issues, and the list of your repositories when you clone), Gravatar lookups when allowed, and the update check. There are no analytics.

## Build

You need git, [Node.js](https://nodejs.org) 22 or later and [Rust](https://rustup.rs), plus Tauri's [system prerequisites](https://tauri.app/start/prerequisites/):

- **macOS**: the Xcode Command Line Tools (`xcode-select --install`).
- **Windows**: the Microsoft C++ Build Tools ("Desktop development with C++") and WebView2 (already on Windows 10 and 11). Use the MSVC Rust toolchain. `make` works in Git Bash or MSYS2; without it, run the commands below by hand.
- **Linux** (Debian/Ubuntu): `sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev libdbus-1-dev`. Fedora: `sudo dnf install webkit2gtk4.1-devel openssl-devel libappindicator-gtk3-devel librsvg2-devel libxdo-devel dbus-devel` and the `@development-tools` group.

```sh
make doctor     # checks the tools
make setup      # npm install (and on macOS the Intel and Apple silicon Rust targets)
make dev        # run from source
make test       # interface tests (node) and Rust tests (cargo)
make app        # release build: the universal Burl.app on macOS, installers for this system elsewhere
```

Without `make`: `npm install`, then `npx tauri dev` to run it, `npm test` for the tests and `npx tauri build` for a release build.

macOS only:

```sh
make install    # build Burl.app and put it in /Applications (quits and reopens Burl)
make probe      # checks in a hidden WebKit view (column highlights, dragging, motion, the keyboard, Repositories and Radar); needs swiftc
make dist       # a Developer ID-signed, notarized DMG made on this Mac
```

`make harness` (macOS and Linux) builds a debug app that `scripts/drive.mjs` can control: it runs JavaScript in the window and takes screenshots (macOS), with a throwaway data folder. `scripts/site-shots/` uses it to take the website's pictures.

## Layout

| Path | Holds |
|---|---|
| `src-tauri/src/git/` | Everything git: `read.rs` (snapshot, log, refs, status, diffs, blobs, conflicts, history, blame, reflog, search, submodules, LFS, bisect) and `write.rs` (staging, commits, branches, merges, rebases, history rewriting, stashes, tags, remotes, worktrees, patches). Every command is an argument list, never a shell. |
| `src-tauri/src/lib.rs` | The two commands the interface calls, `git` and `app`, plus windows, menus, links |
| `src-tauri/src/askpass.rs` | Password and passphrase prompts from git and ssh, relayed to the window (a Unix socket on macOS and Linux, a loopback connection with a one-time token on Windows) |
| `src-tauri/src/process.rs` | Starting programs: no console windows on Windows, finding programs on the search path |
| `src-tauri/src/{pty,watch,github,avatars,editors,scan,settings,updates,menu,platform}.rs` | Terminal, file watching, accounts, pictures, editors, folder scanning, settings, updates, the menu bar, macOS window details |
| `src-tauri/tauri.conf.json` | App settings shared by every system; `tauri.{macos,windows,linux}.conf.json` add each system's installers |
| `src-tauri/tests/git.rs` | The git layer against real repositories |
| `ui/src/` | The interface (React). `bridge.js` connects it to the Rust side; `platform.js` has the words and shortcuts for each system |
| `scripts/` | Build, install, the Mac release, the test driver, the hidden-WebKit probe (`webkit-probe/`), the icon |
| `.github/workflows/` | `ci.yml` (tests and a build on all three systems for every push), `release.yml` (the release builds) |

Settings live in Burl's folder in the system's data folder: `~/Library/Application Support/Burl` on macOS, `%APPDATA%\Burl` on Windows, `~/.local/share/Burl` on Linux.

## Updates and releases

Burl checks once a day (when allowed in Settings › General) and from **Check for Updates…** for `latest.json` in the newest GitHub release, and installs an update only if it's signed with Burl's update key (the public key is in `tauri.conf.json`).

### Releasing

1. Set the version in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` and `package.json`, and commit.
2. Tag it and push the tag: `git tag v1.1.0 && git push origin v1.1.0`.
3. The [Release workflow](.github/workflows/release.yml) builds macOS (universal), Windows (x64) and Linux (x64) and puts the installers and `latest.json` in a **draft** release. Check it, write the notes, and publish it. Burl only sees a release once it's published.

The workflow can also be run by hand from the Actions tab. It signs updates only when the update key is a repository secret; set it once with:

```sh
gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.config/mac-utilities/burl-updater-key
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD   # only if the key has a password
```

Back up that key: without it, installed copies of Burl can't be updated. Without the secret, releases have installers but no update feed.

The Mac app is signed ad hoc unless the Apple secrets are set too (`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`; see [Tauri's guide](https://tauri.app/distribute/sign/macos/)); then it's signed with the Developer ID and notarized.

## Contributing

Bug reports, ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md), and please follow the [code of conduct](CODE_OF_CONDUCT.md). Report security problems privately ([SECURITY.md](SECURITY.md)).

## Sponsor

Burl is free. If it saves you time, [sponsoring it on GitHub](https://github.com/sponsors/vadimegorov13) keeps it going.

## Licence

[MIT](LICENSE). © 2026 Vadim Egorov.
