# 006: Staging, committing and reading changes faster

**Written against** `8f65db9` plus uncommitted work of 2026-12-25. **Severity** P1 for F45, otherwise P2 and P3.
**Covers** F24, F45, F46, F47, F48, F49, F50, F52, F57, F58, F60, F62, F63, F64, F105, F108.
**Windows** working changes, commit box, diff, image diff, several commits, commit details, empty repository, messages.
**Needs** plan 005 step 1, the shared list.

## Why

Staging 8 of 60 files takes 8 hovers and 8 clicks. There's no way to select several files, filter them, or move to the next file from a diff.

## Steps

### 1. Select several files (F45, F46)

- Click selects and opens. ⌘-click (`isMod(e)`) adds or removes one. Shift-click selects a range. ⌘A selects the section. Space stages or unstages the selection.
- With 2 or more selected, the section header reads `8 selected` and its button `Stage 8`; the right-click menu acts on all of them: Stage, Discard, Stash.
- One git command for all of them: `actions.stage(paths)` already takes a list.
- The row's Stage button also shows on selected and focused rows, not only on hover (`styles.css:1604`).
- After staging, the selection moves to the next unstaged file, and an open diff follows it.

### 2. Many files (F47)

From 15 files, a filter box above the list. `Stage all changes` becomes `Stage 12 shown` while filtering. The section's `…` menu has `Show as folders`, remembered; clicking a folder's button stages everything in it.

### 3. Next and previous (F63)

| | macOS | Elsewhere |
|---|---|---|
| Next, previous change in the file | ⌥↓ ⌥↑ | Alt+↓ Alt+↑ |
| Next, previous file | ⌥⌘↓ ⌥⌘↑ | Ctrl+Alt+↓ Ctrl+Alt+↑ |

Add them to `menu.rs` so they appear in Settings › Shortcuts. Past the last change, ⌥↓ goes to the next file. The header shows `3 of 12`. Ctrl+Alt+arrows are taken by some Linux desktops: check for clashes and choose others if needed.

### 4. What changed within a line (F58)

For each run of removed lines followed by added ones, pair them in order when they are at least 40% alike, compare them by word, and mark the differences with `--del-bg-strong` and `--add-bg-strong` (both exist). Put it in `lib/wordDiff.js`, tested. Skip lines over 1,000 characters and hunks over 400 lines. The code is already coloured as HTML, so insert the marks by text position, across tags.

### 5. The diff itself

- **F24**: split view wraps long lines and unified doesn't. Add `Wrap long lines` to the diff's `…`, one setting for both, on by default.
- **F62**: `@@ −1,6 +1,8 @@` becomes `Lines 1–8`, with git's text as the tooltip. "Stage hunk" becomes "Stage this part".
- **F60**: hide the "click lines" tip once lines have been selected once.
- **F64**: image comparison uses a dropdown for its three modes, labels its slider ("Before", "After"), and doesn't offer Blame.

### 6. Commit box

- **F48**: a caret on the commit button with `Commit and push`, ⇧⌘↩. The button remembers the last choice for each repository and says which it is. If the push is rejected, the commit stays and the rejected-push dialog opens.
- **F49**: the count appears from 50 characters, with the tooltip "Most tools cut summaries after 72 characters". The summary field grows to two lines instead of hiding its end.
- **F50**: Amend's tooltip: "Replace the last commit with this one". Unticking restores the draft that was there before.

### 7. Commit and stash details, several commits

- **F52**: the stash's `…` button gets the title "More stash actions".
- **F57**: with several commits selected there are 6 or 7 equal tiles, two switched off. Show the two likeliest (`Compare`, `Cherry-pick 3 commits`) and a `More` menu. Switched-off items there say why.

### 8. Messages and the empty repository

- **F105**: messages cover the commit button for 3.5 seconds, just after a commit. Put them at the bottom of the main card, centred, above the status bar. Only `.toasts` (`styles.css:2416`) and the direction in `Toasts.jsx` change. Update the "Messages" line in `docs/DESIGN.md`.
- **F108**: a new repository says "Stage some files on the right" when there are none, and Push is enabled. Say "Add a file to this folder to begin", with `Open folder` (use `revealLabel()`), and switch Push off until there is a commit.

## Your decision

`Commit and push` as a button that remembers is fastest, but one click then publishes. The other choice is to keep Commit as the button and put Commit and push only in the caret and the shortcut. Suggested: the second.

## Check

- Unit tests: range and toggle selection with a filter on; `wordDiff` pairs, long lines, emoji and accents.
- 2,000 changed files: selecting all, filtering and staging stay instant.
- `make probe`: nothing covers the commit button.
- `make test`, then `make install`.
