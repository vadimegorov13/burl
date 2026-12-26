# 001: Never lose work

**Written against** `8f65db9` plus the uncommitted badge and animation work of 2026-12-25. Line numbers are from that state; find the function by name if they have moved.
**Severity** P1. **Covers** F1, F2, F3, F6, F7, F8, F9, F10, F11, F12, F13, F14, F15, F102.
**Windows** push dialogs, Undo, diff, merge and rebase banner, branch, tag, stash, remote and file menus, commit box.

## Why

Burl's promise is "say what will happen and how to get back" (`CLAUDE.md`). It holds for discarding a file and breaks at the riskier moments: force push, abort, hard reset, discarding a hunk, and undoing something already pushed.

## Rules for this plan

- Every git command stays an argument list in `src-tauri/src/git/`. No shell.
- If an action can be undone, make it undoable and don't add a question. Ask only when it can't be, or when it affects other people.
- Undo entries go through `run(..., { undo })` in `ui/src/actions.js`. `anyHead: true` means the entry doesn't depend on where HEAD is.
- Plain words. Red (`danger: true`) only for actions that destroy something.

## Steps

### 1. Force push names what it removes (F1, F2)

Now: a rejected push (`push`, `actions.js:413`) shows a dialog with a red "Force push" that runs at once: `return () => push({ ...opts, force: true })`. The other route, `forcePush` (`actions.js:1291`), asks first but says it is "refused if someone else pushed in the meantime". That isn't dependable: Burl fetches in the background every 5 minutes by default (`RepoView.jsx:742`), which updates the remote-tracking branch that `--force-with-lease` compares against.

1. Add a read operation `push_loss(root)` in `git/read.rs`, next to `relation`: the commits in `HEAD..<upstream>`, with hash, author and subject, at most 200, plus the total. Register it like the other operations and add it to `ui/src/api.js`.
2. Rewrite `forcePush()` to fetch first (without prune), then call `git.pushLoss`.
   - Nothing would be lost: `Force push feature/x?` / "Replaces feature/x on origin with your version. No commits on the server are lost."
   - Something would be lost: `Force push and remove 3 commits from origin/main?` / "These are on the server but not in your branch: 3 by Omar Haddad." followed by up to 5 subjects and "and N more". Confirm label: `Remove 3 commits`. Danger.
   - The fetch fails: say so and stop. Never force push on old information.
3. The rejected-push dialog offers `Pull` (primary), `Pull with rebase`, and `Force push…` (not red, with the ellipsis), which calls `forcePush()`.
4. In `git/write.rs`, `push`, pass the exact expected commit: `--force-with-lease=refs/heads/<branch>:<hash shown in the dialog>`. This replaces the bare `--force-with-lease`, so anything that arrives after the dialog opened is still refused. (`--force-if-includes` is ignored when an exact hash is given, so it isn't needed.) Do the same at `write.rs:738`.

### 2. Undo knows about pushed commits (F3)

Now: `undo()` (`actions.js:92`) checks only that HEAD hasn't moved. Pushing doesn't move HEAD, so undoing a pushed commit is silent, although `undoLastCommit()` warns.

Add `rewrites: true` to the undo entries for commit, amend, merge, rebase, cherry-pick, revert and reset. In `undo()`, when `e.rewrites` is set and HEAD is on the upstream (`s.upstream && s.ahead === 0`), show the text `undoLastCommit()` already uses. Put that text in one shared function.

### 3. Discarding a hunk or lines can be undone (F6)

Now: `DiffView.jsx:95` asks "This can't be undone." and applies a reversed patch.

1. Give `applyPatch(label, patch, opts, undo)` in `actions.js:950` an undo argument, passed to `run`.
2. For `discard`, remove the confirmation and pass `{ label: 'discard of 3 lines', anyHead: true, fn: () => git.applyPatch(root, patch, {}) }`. Applying the same patch forwards puts the text back (checked with git 2.54).
3. If the file has changed since, `git apply` refuses and changes nothing. Show: "Can't put those lines back: src/x.js has changed since." and keep the entry.
4. Success message: `Discarded 3 lines` with an **Undo** button. Give toasts an optional `action: { label, fn }` in `ui.js` and `Toasts.jsx`, and use it for every discard.

### 4. Abort and Skip say what goes (F7)

Now: `abort` and `skip` (`actions.js:976`, `978`) run on one click.

`git ls-files --resolve-undo` lists the files resolved so far in the current operation (checked: it returns a file as soon as it is staged as resolved). Add its count to the snapshot as `resolved`.

- `resolved === 0`: run at once, as now.
- Otherwise: `Abort the merge?` / "3 files you've already resolved go back to how they were before the merge." Danger, label `Abort merge`. The same for Skip: "This commit is left out of the rebase, along with the 2 files you've resolved for it."

### 5. Hard reset keeps a copy (F8)

Now: `reset(hash, 'hard')` (`actions.js:849`) offers an Undo that restores only the commit.

Before `git reset --hard`, back up changed tracked files with the existing `backup()` (`git/write.rs:63`), as `discard_all` does, and return the id. Undo then resets back and calls `git.restoreBackup`. Change the message to: "Your uncommitted changes are put aside and commits after this one leave the branch. Undo brings both back." A staged file comes back unstaged: say so in the undo message. `backup()` skips files over 50 MB; when any were skipped, name them in the question first.

### 6. Deleting a branch here and on the server (F9)

Now: `delete-both` (`actions.js:1167`) always deletes the local branch by force and has no undo.

Run the same not-merged check as `deleteBranch`. When commits would be left on no branch, add: "2 commits aren't on any other branch." Record an undo for the local branch (recreate it at its hash). Say in the dialog that Undo doesn't bring back the one on the server.

### 7. Amending a pushed commit (F10)

In `WipPanel.jsx`, when Amend is ticked and HEAD is on the upstream, show a line under the box: "Already on origin/main. You'll need to force push after this." No dialog.

### 8. Menus do what dragging does (F11)

Now: `merge` and `rebase` (`actions.js:552`, `561`), used by the menus, skip both the stash offer and the pushed-branch warning in `mergeDrop` and `rebaseDrop` (`actions.js:663`, `711`). Point the menu versions at the same functions.

### 9. Small gaps

- **F12**: add undo to `stashWithMessage` (pop `stash@{0}`) and `pop` (`git.stashStore` with the popped hash). Undoing a pop puts the stash back but doesn't take the changes out of the files: label it "Put the stash back".
- **F14**: a single revert and several reverts behave alike: no question, both undoable.
- **F15**: in `ConfirmModal` (`UiHost.jsx:113`), focus Cancel when `m.danger && !m.undoable`. Pass `undoable: true` from the discards that have an undo.
- **F102**: `danger: true` on every delete, drop and discard item (`actions.js:1107`, `1108`, `1121`, `1131`, `1132`, `1188`, `1240`), with a separator above "Delete from the remote".

## Your decision

**F13**: the undo list is forgotten when Burl quits. The plan's default is honest wording ("until you quit Burl"), because saved entries can go stale. Keeping the list across restarts is a separate, larger change.

## Leave alone

The discard-file flow, Undo History's behaviour (plan 007 covers its wording), and hooks and signing.

## Check

- Rust tests in temporary repositories: `push_loss` counts and authors; a push refused when the server moved after the dialog's hash; hard reset then undo restores both commits and files; branch undo.
- `tests/ui/dropactions.test.mjs` style tests: a rejected push never reaches `push({ force: true })` without `forcePush()`; undo warns when pushed; menu merge and drag merge call the same function.
- By hand, in a throwaway pair of clones: push from the second, force push from the first, read the dialog. Never try this in a real repository.
- `make test`, then `make install`.
