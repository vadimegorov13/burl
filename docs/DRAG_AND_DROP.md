# Dragging branches: spec

Status: built 2026-11-13. Everything below is in place; where the build settled something the spec left open or changed it, the text now says what was built (marked *As built*). Tested by `tests/ui/refdrop.test.mjs` (every pair and case of section 6), `tests/ui/dropactions.test.mjs` (every row of section 7 with its question and undo entry, against a stand-in for the Rust side), `src-tauri/tests/git.rs` (section 8) and `make probe` (the engine and the real sidebar and graph in a hidden WebKit view). Not yet tried with a real mouse in the running app. File and line references in section 1 describe the code before this work.

Pick up a branch (or a remote branch, or a tag) in the sidebar or the graph, drop it on something, and Burl offers everything that can sensibly happen between the two. This document lists every source, every target, the menu each pair gets, what each item runs, and how it is undone.

## 1. Why dragging does nothing today

The code for it exists (`dragProps` in `ui/src/components/Sidebar.jsx:10–32`, `dropRef` in `ui/src/actions.js:553–582`) and uses the browser's HTML5 drag and drop. In Burl's window those drops never arrive:

- Burl keeps Tauri's native file-drop handler on, because dropping a folder on the window opens it (`src-tauri/src/lib.rs:693` sends `drop:paths`, `ui/src/components/App.jsx:685` listens). The window builder never calls `disable_drag_drop_handler()`.
- With that handler on, Tauri answers `true` to every drag event (`tauri-runtime-wry 2.12.3`, `src/lib.rs:4786–4817`), and wry then never passes the drag to WebKit (`wry 0.57.2`, `src/wkwebview/drag_drop.rs:69–137`: `super` is only called when the handler answers `false`). `dragstart` still fires, so a branch can be picked up, but `dragover` and `drop` never reach the page, for drags that start inside the page as well.
- Turning the handler off would lose folder drops, and the web view never tells a page a dropped folder's path.

This comes from reading the versions Burl builds against, not from a real mouse drag. Either way the conclusion holds: Tauri documents the same limit on Windows, where Burl is headed.

**So drags inside the window are pointer-based**: mouse down, move, mouse up, with Burl drawing its own drag image and finding the target itself. Native file drops stay as they are.

The same cause broke three other HTML5 drags. Reordering tabs moved to the same engine on 2026-12-14 (`RepoTabs` in `App.jsx`), and so did Repositories (`Home.jsx`: a repository onto Favorites or a group in the side card, along an ordered list, and groups among themselves). The last one, reordering rows in the interactive rebase dialog (`Dialogs.jsx`), moved on 2026-12-25. While something is being dragged, Esc gives up the drag and leaves the dialog open.

## 2. Rules

1. **A drop opens a menu at the pointer, with the obvious action first and already selected** (Merge, on a branch; section 6.9), so one click or Return runs it. Escape or a click elsewhere closes it and nothing happens. **Holding ⌥ (Alt on Windows and Linux) while dropping runs that action at once**, without the menu; it is never one that loses commits, and it can be undone like any other.
2. **It reads as "S onto T"**: S is what was dragged, T is what it was dropped on. The menu offers what flows in that direction first.
3. **Only what can work is offered.** An item that makes no sense for this pair is left out; one that is blocked right now is shown disabled with the reason beside it.
4. **Everything that can be undone records an undo entry** (`run(..., { undo })`). The two that can't (pushing, opening a web page) say so here.
5. **Plain English**, as in the rest of Burl.
6. **Nothing Mac-only.** The engine uses mouse events only and behaves the same in every web view.

## 3. What can be dragged

| Source | Where | Key |
|---|---|---|
| Local branch, including the current one | sidebar row under Local; pill in the graph | `local:<name>` |
| Remote branch | sidebar row under a remote; pill in the graph | `remote:<remote>/<branch>` |
| Tag | sidebar row under Tags; pill in the graph | `tag:<name>` |

A graph pill that stands for a local branch and its remote twin at the same commit drags as the local branch. Rows in the Branch / Tag pop-up and the tiles of a folded Branch / Tag column drag like any pill. The `HEAD` pill of a detached checkout, stashes, worktrees, submodules and LFS patterns don't drag.

A drag starts when the pointer has moved 5 px with the left button down, so clicks and double-clicks (check out) are untouched. Mouse down on a button, link or field inside a row (the eye button, for one) never starts a drag.

## 4. Where it can be dropped

| Target | Where | Key |
|---|---|---|
| Local branch | sidebar row; graph pill | `local:<name>` |
| Remote branch | sidebar row; graph pill | `remote:<remote>/<branch>` |
| Tag | sidebar row; graph pill | `tag:<name>` |
| Commit | a graph row, anywhere outside a pill (not the "Uncommitted changes" row) | `commit:<hash>` |
| Remote | the remote's own row in the sidebar (`origin`) | `remote-host:<name>` |
| Local section | the "Local" header | `section:local` |
| Branch folder | a folder row under Local (`feature/`) | `folder:<path>` |
| Tags section | the "Tags" header | `section:tags` |
| Worktrees section | the "Worktrees" header | `section:worktrees` |
| Text | any text field (commit message, filter, prompts) and the terminal | found by element, no key |

When a pill sits inside a commit row, the pill wins if it is a valid target for what is being dragged; otherwise the row is tried.

## 5. While dragging

- **Drag image**: a small pill with the ref's name follows the pointer (offset so it doesn't cover the target), with one line under it saying what a drop here would offer (section 6.1). It ignores the mouse (`pointer-events: none`).
- **The source** dims to half opacity until the drag ends.
- **Valid target under the pointer**: highlighted (accent wash and a dashed accent outline for rows and headers; a 2 px dashed outline for pills; a full-row wash for commit rows). Only one target is highlighted at a time. The highlight is re-applied on every pointer move and scroll, because rows re-render.
- **No valid target**: the drag image fades and loses its hint line. Dropping there does nothing.
- **Cursor**: `grabbing` everywhere (`body.ref-dragging`). Column and panel resize handles don't light up during a drag (`docs/COLUMN_RESIZE_HIGHLIGHT.md`).
- **Edge scrolling**: within 36 px of the top or bottom of the sidebar list or the graph, that list scrolls, faster nearer the edge. The mouse wheel also works during a drag.
- **Spring-loading**: holding over a collapsed section header or a folded folder for 600 ms opens it. The Branch / Tag pop-up opens on hover as usual, and closes when a drag starts.
- **Cancel**: Escape (the key press goes no further), the right mouse button, or the window losing focus. Releasing outside the window cancels.
- **After a drag**, the click the browser sends on mouse up is swallowed, so nothing gets selected or toggled by accident.
- **No text selection**: pressing on something you can drag belongs to the drag. While the button is down on a source, the browser's `selectstart` is refused (that also stops a double-click from selecting a word), any selection is cleared when the drag starts, and `body.drag-active` makes the whole page unselectable until it ends. Burl's window is WebKit on macOS and Linux, which reads only `-webkit-user-select`, so `styles.css` gives every `user-select` its prefixed twin.
- **Stale data**: the source is looked up again in the latest snapshot at drop time. If it is gone: "That branch no longer exists." ("That tag no longer exists." for a tag; the same for a target that has gone.)

*As built*: spring-loading marks collapsed headers and folded folders with `data-spring`, and the engine clicks the element (the sidebar opens them on click). Edge scrolling moves 18 px a frame at the very edge, scaled down with distance, on animation frames; the engine takes the frame scheduler as an option so a test can step frames (a hidden web view gets none).

## 6. What a drop offers

`a` is the number of commits S has that T doesn't; `b` is the number T has that S doesn't. Both come from one git call after the drop (section 8), before the menu opens. Items appear in the order listed; separators are dropped when a group is empty.

Every menu starts with a header `S → T` and one note line:

| `a`, `b` | Note |
|---|---|
| `a > 0`, `b = 0` | "T is `a` commits behind S." |
| `a = 0`, `b > 0` | "T already has everything from S." |
| both `> 0` | "S has `a` commits that T doesn't; T has `b` that S doesn't." |
| both `0` | "S and T are at the same commit." |

For a commit target, T reads "this commit (`abc1234`)".

*As built*: the note line is there when commits are counted (branch, tag and commit targets, and a remote that has S's namesake). Publishing has its own note, "origin doesn't have S yet."; the other menus of 6.5 and 6.6 have none. The header keeps the names' case (menu headers are otherwise upper case). Count hints appear in 6.3 and 6.4 as in 6.2 (`ff-source` "`b` commits", `rebase-source` "replays `a` commits", `reset-source` "S loses `a` commits").

### 6.1 Hint line under the drag image

| Target | Hint |
|---|---|
| Local branch | "Merge into **T** · hold ⌥ to merge at once" (Alt on Windows and Linux) |
| Remote branch, S local | "Push to **T**…" |
| Remote branch, tag (other sources) | "Compare with **T**…" |
| Tag, S local | "Rebase onto **T**…" |
| Commit | "Move **S** here…" |
| Remote | "Push to **T**…" |
| Local section | "New branch…" |
| Folder | "Move into **path/**" |
| Tags section | "New tag…" |
| Worktrees section | "New worktree…" |
| Text | "Type the name" |

### 6.2 Onto a local branch T (S is a local branch, a remote branch or a tag)

| Id | Label | Shown when | Notes |
|---|---|---|---|
| `merge` | Merge S into T | always, first, **primary** | when `a > 0`, `b = 0` it is a fast-forward (as `git merge` does by default), done without switching, hint "fast-forward, `a` commits"; disabled when `a = 0`: "T already has everything from S" |
| `merge-options` ▸ | Merge options | `a > 0` | `merge-noff` "Always make a merge commit", `merge-squash` "Squash: stage all of S's changes on T as one commit to make" |
| `rebase-target` | Rebase T onto S | `a > 0`, `b > 0` | hint "replays `b` commits" |
| — | | | |
| `rebase-source` | Rebase S onto T | S local, `a > 0`, `b > 0` | hint "replays `a` commits" |
| `irebase-source` | Rebase S onto T and edit its commits… | S local, `a > 0`, `b > 0`, `a ≤ 150` | |
| `ff-source` | Fast-forward S to T | S local, `a = 0`, `b > 0` | hint "`b` commits" |
| `push-target` | Push T to S | S remote, `a = 0`, `b > 0` | hint "`b` commits" |
| — | | | |
| `reset-target` | Reset T to S… | `b > 0` | danger; hint "T loses `b` commits" |
| `track` | Make T track S | S remote, T's upstream isn't S | |
| — | | | |
| `compare` | Compare S with T | the two commits differ | |
| `pr` | Open pull request on *host*: S into T | a host is known (`hosting()`), S isn't a tag | disabled when S isn't on the remote yet: "Push S first" |

*As built*, `pr`: the request starts from S's upstream when that is on the host's remote, otherwise from the branch of S's name there; it targets T's upstream branch on that remote, otherwise T's name. A remote branch of another remote gets "Not on *remote*" rather than "Push S first".

### 6.3 A local branch S onto a remote branch T (`origin/y`)

| Id | Label | Shown when | Notes |
|---|---|---|---|
| `push` | Push S to T | always | disabled when `a = 0`: "T already has everything from S"; disabled when `b > 0`: "T has `b` commits S doesn't. Update S first, or force push" |
| `push-force` | Force push S to T… | `b > 0` | danger |
| `track` | Make S track T | S's upstream isn't T | |
| — | | | |
| `ff-source` | Fast-forward S to T | `a = 0`, `b > 0` | |
| `merge-into-source` | Merge T into S | `a > 0`, `b > 0` | |
| `rebase-source` | Rebase S onto T | `a > 0`, `b > 0` | |
| `irebase-source` | Rebase S onto T and edit its commits… | `a > 0`, `b > 0`, `a ≤ 150` | |
| `reset-source` | Reset S to T… | `a > 0` | danger; hint "S loses `a` commits" |
| — | | | |
| `compare` | Compare S with T | commits differ | |
| `pr` | Open pull request on *host*: S into `y` | a host is known | disabled when S isn't on T's remote: "Push S first" |

A remote branch or a tag dropped on a remote branch gets `compare`, plus `pr` when both are branches on the same remote.

### 6.4 A local branch S onto a tag or a commit

`ff-source` (`a = 0`, `b > 0`), `merge-into-source`, `rebase-source`, `irebase-source` (all three: `a > 0`, `b > 0`), `reset-source` (`a > 0`, danger), then `compare`. Labels as in 6.3 with the tag's name or "this commit (`abc1234`)".

A remote branch or a tag dropped on a tag gets `compare` only. Commit rows accept local branches only.

### 6.5 Onto a remote (`origin`)

- **Local branch S**: if `origin/<S>` exists, the menu of 6.3 with that branch as T (header `S → origin`). Otherwise one item, `publish`: "Publish S on origin" with the hint "and track it" when S has no upstream.
- **Tag S**: `push-tag` "Push tag S to origin".
- A remote branch can't be dropped on a remote.

### 6.6 Onto the sidebar's headers and folders

| Target | S | Items |
|---|---|---|
| Local section | local | `branch-new` "New branch from S…"; `move-root` "Move S to the top level (rename to *leaf*)" when S is in a folder |
| Local section | remote `origin/x` | `checkout-remote` "Check out origin/x as x" (or "Switch to x" when x exists); `branch-here` "Create x here without switching" when x doesn't exist; `branch-new` "New branch from origin/x…" |
| Local section | tag | `branch-new` "New branch at S…" |
| Folder `path/` | local, not already directly in it | `move-folder` "Move S into path/ (rename to path/*leaf*)" |
| Tags section | local or remote | `tag-new` "New tag at S…" |
| Worktrees section | local, not the current branch, not already in a worktree | `worktree` "Check out S in a new worktree…" |

*As built*: `move-root` and `move-folder` are disabled when the new name is taken: "There's already a branch called *name*", "There's already a folder called *name*" (other branches live under it), or "*x* is a branch, so it can't be a folder". `checkout-remote` is disabled with "Already on *x*" when *x* is checked out, and like any switch when *x* is checked out in another folder.

### 6.7 Onto text

No menu. A text field gets the ref's name at the caret (replacing a selection) and keeps focus. The terminal gets the name shell-quoted, without Enter.

### 6.8 When a drop is refused (no highlight, nothing on release)

- S onto itself, or onto the pill or row of the same ref.
- A branch or tag target at the same commit as S, unless `track` would still be offered.
- A commit row for anything but a local branch, or the commit S already points at.
- Anything not listed in 6.2–6.7.

## 7. What each item does

"X" is the branch the item changes. When X isn't checked out and the item has to switch to it, the item's hint reads "switches to X" (a disabled reason takes precedence, then this, then a count).

Refs go to git by full name (`refs/heads/…`, `refs/remotes/…`, `refs/tags/…`), which stays unambiguous when a branch and a tag share a name. The exception is the branch git must stay *on*: it is passed by its short name, because `git checkout refs/heads/x` detaches HEAD.

| Id | Runs | Undo |
|---|---|---|
| `ff-target`, `ff-source` | X current: `git.merge(root, other, { ffOnly: true })`. Otherwise `git.fastForward(root, X, other)`, which doesn't touch the working copy | X current: back to where it was (`reset --keep`). Otherwise `git.moveBranch(root, X, before)`, valid wherever HEAD is (`anyHead`) |
| `merge`, `merge-noff`, `merge-squash`, `merge-into-source` | Switch to X if needed, then `git.merge(root, other, opts)` | When HEAD moved: `reset --keep` X to where it was, then switch back to the branch (or commit) that was checked out. A squash commits nothing, so there is no entry; the toast says the changes are staged |
| `rebase-target`, `rebase-source` | X current: `git.rebase(root, onto)`. Otherwise `git.rebase(root, onto, X)`, which switches to X | `reset --keep` X to where it was, then switch back |
| `irebase-source` | `rebase-source`; if it finishes cleanly, open the existing interactive rebase dialog on S's commits (`interactiveRebase(oldest)`, where `oldest` is the commit just above T's tip in `historyInfo().chain`). If T's tip isn't in the chain, toast: "Rebased. Right-click a commit and choose Interactive rebase to edit them." | Each step records its own entry |
| `reset-target`, `reset-source` | Confirm first (below). X current: `git.reset(root, hash, 'keep')`. Otherwise `git.moveBranch(root, X, hash)` | X current: `reset --keep` back. Otherwise `git.moveBranch(root, X, before)`, `anyHead` |
| `push`, `push-target`, `publish` | `git.pushBranch(root, remote, local, remoteBranch, { setUpstream })`, with `setUpstream` true only when the local branch has no upstream | None: a push can't be taken back from Burl |
| `push-force` | `forcePushTo`: fetch, name the commits it would remove (`checkForcePush`), confirm, then `pushBranch` with `{ force: true, expect }` | None |
| `push-tag` | Existing `git.pushTag(root, remote, name)` | None |
| `track` | `git.setUpstream(root, X, 'origin/y')` | `git.setUpstream(root, X, previous)`, where a missing previous upstream unsets it; `anyHead` |
| `checkout-remote` | Existing `checkout(pill)` | Existing |
| `branch-here` | `git.createBranch(root, x, 'origin/x', false)` then `git.setUpstream(root, x, 'origin/x')` | Delete the branch; `anyHead` |
| `branch-new` | Existing `createBranch(hash, presetName)`; preset: `<S>-copy` for a local branch, the short name for a remote branch, empty for a tag | Existing |
| `move-folder`, `move-root` | `git.renameBranch(root, old, new)`, no prompt | Rename back; `anyHead` |
| `tag-new` | Existing `createTag(hash)` | Existing |
| `worktree` | Existing `worktreeAdd(name)` | Existing |
| `compare` | `ctx().select({ type: 'compare', a: T.hash, b: S.hash })`: what S has that T doesn't | View only |
| `pr` | `app.openExternal(host.prUrl(head, base))` | Opens a web page |

Success toasts follow the existing ones: "Fast-forwarded main", "Merged feature into main", "Rebased feature onto main", "main now tracks origin/main", "Pushed feature to origin/feature", "Renamed to feature/login".

### Questions asked before running

- **Reset X to Y** (`ui.confirm`, danger when commits leave X). Title: "Reset X to Y?". Message when X isn't checked out: "X will point at the same commit as Y. *N commits that are on X but not on Y will no longer be on it.* Your files don't change, because X isn't checked out. You can undo this." When X is checked out: "X will point at the same commit as Y and your files change to match. *N commits …* Uncommitted changes are kept; if they would be overwritten, nothing happens and Burl says so. You can undo this." Button: "Reset X".
- **Rebasing a pushed branch** (`ui.confirm`, danger), for every rebase item, when the branch being rebased has an upstream that isn't gone and that upstream has commits `onto` doesn't (`git.relation(root, upstream, onto).ahead > 0`). Title: "Rebase a pushed branch?". Message: "X is already on *remote* (*upstream*). Rebasing rewrites its commits, so afterwards you'll need to force push, which replaces the branch for everyone using it." Button: "Rebase".
- **Force push** (`ui.confirm`, danger). Title: "Force push S to T?". Message: "T has `b` commits that S doesn't. They'll be removed from T for everyone. Burl refuses if someone has pushed since your last fetch. This can't be undone from Burl." Button: "Force push".

### When git says no

- **Uncommitted changes in the way** of a switch or a rebase (`would be overwritten`, `commit your changes or stash them`, `cannot rebase: You have unstaged changes`, `Your index contains uncommitted changes`): the existing offer, widened to cover rebases. "You have uncommitted changes. Stash them first? You can pop the stash afterwards." → "Stash and continue". Generalise `checkoutWithStashOffer` (`actions.js:467–489`) into a helper both use.
- **Conflicts**: unchanged. `run` shows the conflict toast and the banner offers Abort, Skip and Continue. No undo entry is recorded for an unfinished operation.
- **Push rejected** because the remote moved (`[rejected]`, `non-fast-forward`, `fetch first`, `stale info`): "The remote has changed since your last fetch." with one choice, "Fetch", which runs the existing fetch.
- Anything else: the existing error dialog.

*As built*: the stash offer (`withStashOffer` in `actions.js`) covers merges too, including the fast-forward-only merge of the checked-out branch; checking out from elsewhere keeps its own wording ("Stash and switch"); and the run after stashing records the same undo entry. A reset of the checked-out branch that would overwrite uncommitted changes shows "Nothing was reset" and says why. The "remote has changed" answer is for branch pushes (`push`, `push-target`, `push-force`, `publish`); a rejected tag push means the remote's tag is different, which fetching doesn't fix, so it gets the error dialog.

### Blocked right now

- **An operation is in progress** (`snap.state` is set, or a bisect is running): every item that moves a branch or switches is disabled with "Finish or abort the *merge* first". `push`, `push-force`, `publish`, `push-tag`, `track`, `compare`, `pr` and the items of 6.6 except `checkout-remote` and `worktree` stay available.
- **A branch checked out in another worktree** (`snap.worktrees` has it with `current` false): every item that would move or switch to that branch is disabled with "Checked out in another folder (*folder name*)". Git refuses these too; Burl just says it first.
- **Burl is busy**: `run` already answers "Please wait: … is still running."

*As built*: `push-target` is a push and stays available during an operation too. The other operations read "Finish or abort the rebase first" (cherry-pick, revert), "Finish or abort applying the patches first" (`git am`), and a bisect "Stop bisecting first". When an item has more than one reason, its own comes first ("T already has everything from S"), then the operation, then the other folder.

## 8. Back end (`src-tauri/src/git/`, wired in `lib.rs`)

All are argument lists to the `git` binary, as everywhere else.

| Op | Runs | Notes |
|---|---|---|
| `relation(root, a, b)` → `{ ahead, behind }` | `git rev-list --left-right --count a...b` | read.rs. `ahead` is the left count (only in `a`) |
| `moveBranch(root, name, hash)` | `git branch -f --no-track <name> <hash>` | write.rs. Git refuses when the branch is checked out in any worktree; `--no-track` with a hash leaves the upstream setting alone (both checked against git 2.50) |
| `fastForward(root, branch, target)` (existing) | keep the ancestor check; replace `update-ref` with `git branch -f --no-track <branch> <target's hash>` | **Fixes a hazard**: `update-ref` moves a branch that another worktree has checked out without complaint, and that worktree then shows changes nobody made |
| `pushBranch(root, remote, local, remoteBranch, opts)` | `git push --progress [--force-with-lease=<branch>:<expect>] [-u] <remote> refs/heads/<local>:refs/heads/<remoteBranch>` | write.rs, with progress like `push`. `opts`: `setUpstream`; `force` with `expect`, the commit it replaces (required) |
| `setUpstream(root, branch, upstream)` (existing) | when `upstream` is null: `git branch --unset-upstream <branch>` | for undoing `track` |

*As built*: `fastForward` turns the target into a commit with `git rev-parse --verify -q <target>^{commit}` and then runs `moveBranch`. `relation` is asked with full ref names (`refs/heads/…`, `refs/remotes/…`, `refs/tags/…`) or a commit's hash, so it counts what the refs are now; resets and branch moves use the hashes of the snapshot read again at drop time.

## 9. Front end

| File | Change |
|---|---|
| `ui/src/lib/refDrop.js` (new, no DOM, no React) | Keys to descriptors (`sourceFromKey`, `targetFromKey`, both against a snapshot), `canDrop(S, T, snap)`, `dropHint(S, T)`, `needsRelation(S, T)`, and `dropMenu(S, T, info)` → `{ title, note, items }`. `info` carries `{ ahead, behind }`, `snap.state` and bisect, a worktree lookup, the host, and which remote branches exist. Items use the ids of section 6 and the shape `popupMenu` takes |
| `ui/src/lib/pointerDrag.js` (new) | The engine of section 5, generic: it is told how to read a source from an element, how to judge a target, what hint to show, and what to call on drop. Nothing in it knows about git, so tabs, Home and the rebase dialog can adopt it later |
| `ui/src/components/RepoView.jsx` | Installs the engine on the repository view and hands drops to `actions.dropRef(S, T, point)` |
| `ui/src/components/Sidebar.jsx` | `dragProps` goes. Rows, folder rows, remote rows and the Local, Tags and Worktrees headers get `data-drag` / `data-drop` keys. Sections and folders open when the engine asks (spring-loading) |
| `ui/src/components/Graph.jsx` | Pills get `data-drag` and `data-drop`; commit rows get `data-drop="commit:<hash>"`. The pill tooltip's last line becomes "Double-click to check out · drag onto a branch, a remote or a commit for more" |
| `ui/src/actions.js` | `dropRef(S, T, point)`: re-resolve S, fetch the relation when needed, build the menu, open it at `point`, run the pick as in section 7. Shared stash-offer helper |
| `ui/src/components/Dropdown.jsx` | `MenuList` renders `{ note: true, label }` as a dim line that wraps |
| `ui/styles.css` | Drag image, source dimming, target highlights, `body.ref-dragging`. The old `.sb-item.drop-target` and `.ref-pill.drop-target` rules go |
| `ui/src/components/TerminalPanel.jsx` / `ui/src/terminals.js` | A way to type text into the active session for a text drop |
| `README.md` | One line under "What it does" |

*As built*: `refDrop.js` also has `menuInfo(snap, rel, hosts)`, which builds `info` from a snapshot, and `relationTarget` / `relationRefs` for the one git call; `dropMenu` returns the branch the items act on as `target` (S's namesake on a remote), and items carry `x` (the local branch they move or switch to) and, for `pr`, `url`. `Dropdown.jsx` also renders `{ header: true, plain: true }` without upper-casing it. RepoView's hook is `useRefDrag` (exported, so `make probe` drives the same code). Text drops go to text, search, URL and phone fields and text areas, not the terminal's own input; the name is typed with `setRangeText` and an `input` event, so React hears it. `make probe` (`scripts/webkit-probe/`) is new: a Swift program that loads a page in a WKWebView that never appears on screen, with three pages (column highlights, the engine, the real sidebar and graph); it needs macOS and `swiftc`, so it isn't part of `make test`.

## 10. Tests

- `tests/ui/refdrop.test.mjs` (`node --test`): for each pair in section 6 and each of the four `a`/`b` cases, the exact list of item ids, which are disabled and why; `canDrop` for every refusal in 6.8; blocked states (operation in progress, branch in another worktree); keys round-trip, including branch names with slashes and remotes whose names contain a slash.
- `src-tauri/tests/git.rs`: `relation` on ahead, behind, diverged and equal; `moveBranch` moves a branch, keeps its upstream, and is refused for the current branch and for a branch in another worktree; `fastForward` is now refused for a branch in another worktree and still refuses diverged branches; `pushBranch` to a differently named remote branch, with `setUpstream`, and forced; `setUpstream` with null unsets.
- The engine, in a real web view without showing a window: load a small page that uses `pointerDrag.js` in a hidden WKWebView and send it mouse events. Check: no drag before 5 px; the right target is highlighted; a pill inside a row wins when valid and the row wins when not; Escape cancels and the following click is swallowed; a drop calls back with the right source, target and point.
- `make test` passes.

*As built*: `tests/ui/dropactions.test.mjs` (new) runs `actions.dropRef` for every item of section 7 against a stand-in for the Rust side, answering the menu and dialogs as a person would, and checks the git calls, the questions and each undo entry by running it. `make probe` runs the engine page (`scripts/webkit-probe/drag.html`: the checks above plus dimming, cursor, re-rendered rows, the right button, releasing outside, losing focus, spring-loading timed from the pointer's arrival, edge scrolling with stepped frames, uninstalling) and `wiring.html` (the real `Sidebar` and `Graph` with RepoView's hook and the real rules: keys, hints, pills over rows, spring-loading the Tags section, text drops into React fields at the caret, the drop menu's note and header). A hidden WKWebView reports `visibilityState: hidden`, gets no animation frames and throttles chained timers, which is why frames are stepped and times are measured rather than waited for.

## 11. Left out, and why

- **Dragging commits** (cherry-pick onto a branch) and **stashes** (apply onto the working copy): other sources, another spec.
- **Moving a tag** by dropping it on a commit: recreating an annotated tag loses its message, and published tags shouldn't move.
- **Deleting by dragging**: there is no natural place to drop, and Delete is one right-click away.
- **Toolbar buttons as targets** (drop on Push or Pull): they act on the current branch, and a second meaning would surprise.
- **Modifier keys that skip the menu** (hold a key to merge at once): a drop that changes history without a menu breaks rule 1.
- **Pushing one remote's branch to another remote**: rare, and easy to do by checking it out.


## 6.9 The primary action (added 2026-12-13)

The owner found that dropping a branch on a branch that was only behind showed "Fast-forward" and "Merge options", and Merge itself took two more clicks. Now `dropMenu` also returns `primary`, the id of the obvious action, marked `primary: true` in the items: the menu opens with it selected (accent row and a ↩ key), and an ⌥-drop (Alt on Windows and Linux) runs it straight away.

| Target | Primary (when enabled and not dangerous) |
|---|---|
| Local branch | `merge` (a fast-forward when T is only behind: `fastForward: true`) |
| Remote branch, S local | `push` |
| Remote | `publish`, `push-tag` |
| Folder | `move-folder` |
| Local, Tags or Worktrees header | `checkout-remote`, `branch-new`, `tag-new`, `worktree` |
| Tag, commit | none: what a drop there means isn't obvious |

`ff-target` stays as an id `runDrop` knows, but the menu no longer offers it on its own: Merge covers it.
