# 002: Conflicts, rebase and bisect

**Written against** `8f65db9` plus uncommitted work of 2026-12-25. **Severity** P1.
**Covers** F4, F5, F16, F19, F23, F53, F65, F66, F67, F68, F69, F109, F115.
**Windows** conflict editor, merge, rebase and bisect banners, commit box and branch button during them.

## Why

The conflict view has about 14 controls in three bars, several of them duplicates. The brightest, "Mark resolved", stages a file with the `<<<<<<<` markers still in it. Choices already made vanish when another file is opened.

## Steps

### 1. No file is resolved with markers in it (F4)

Now: `resolve(file, null)` (`actions.js:979`) runs `git add` whatever the file holds (`write.rs:581`). Only the editor's own save checks (`ConflictEditor.jsx:204`).

Put the check in `resolve_conflict` in `git/write.rs`: for the "as it is" case, read the working file and look for the editor's pattern `^(<<<<<<<|>>>>>>>)( |$)` on any line. If found, return an error with code `MARKERS_LEFT` unless `force` is passed. In `actions.resolve`, turn that into: `README.md still has conflict markers` / "Lines like <<<<<<< are still in the file. Open it to pick what to keep." with `Open it` (primary) and `Mark resolved anyway` (danger). This covers the header button, the row button and the menu at once. Skip binary files.

### 2. Choices survive opening another file (F5)

Now: the effect at `ConflictEditor.jsx:126` clears `choices`, `customs` and `manual` whenever `path` changes.

Keep a module-level `Map` keyed `root + '\0' + path`, holding `{ working, choices, customs, manual }`, like `drafts` in `WipPanel.jsx`. On open, restore it when the saved `working` text equals the file's; otherwise start fresh. Remove an entry when its file is saved, and all of a repository's entries when the operation ends (`snap.state` becomes empty). In the Conflicts list, show progress on the row: `1 of 3 chosen`.

### 3. One bar instead of two (F65, F19, F66)

In a conflict, `DiffView`'s header keeps: back, badge, path, then the editor's controls. Remove "Take current", "Take incoming" and "Mark resolved" from `fileButtons` (`DiffView.jsx:129`), and remove `ce-bar` (`ConflictEditor.jsx:235`).

```
←  !  src/upload.js        1 of 3 chosen  ⌃ ⌄   [Use all ⌄]   …   [Save and mark resolved]
```

- **Use all** is a dropdown: `All from fix/upload-timeout`, `All from tidy-upload`, `Both, fix/upload-timeout first`, `Both, tidy-upload first`.
- **…** holds: Open in your editor, File history, Blame, Edit the whole file as text, Mark resolved as it is.
- **Each conflict** shows its two sides; clicking a side takes it, as now. The row of five buttons becomes one dropdown, `Keep ⌄`: this side, that side, both ways round, the original (when there is one), write it yourself.
- Name the sides by branch or commit everywhere (`labels.ours`, `labels.theirs`). Remove the words "current" and "incoming".
- **Save** moves up from the footer; the footer goes. Its disabled state says why: `2 conflicts left`.
- Files the editor can't open (binary, deleted on one side) keep simple buttons with the same names: `Use fix/upload-timeout's version`.

### 4. The right names during a rebase (F16)

Git swaps the sides in a rebase, so the tooltip "Keep the version from your current branch" (`DiffView.jsx:132`) is wrong there. The back end already sends the right names and hints (`read.rs:958`). Use them in tooltips and in the file menu (`actions.js:1191`, "Take current version (ours)").

### 5. The two sides line up (F23)

`.ce-side` (`styles.css:6265`) is a `<button>`, which centres its content, so the shorter side starts about 10px lower.

```css
.ce-side { display: flex; flex-direction: column; justify-content: flex-start; align-items: stretch; }
```

### 6. See what was dropped (F67)

After choosing a side, keep one dim line under the result: `Left out: 3 lines from tidy-upload`. Clicking it opens those lines.

### 7. Banners (F68, F115)

`OpBanner` (`RepoView.jsx:292`):
- Text uses the button's words: "2 files have conflicts. Open each one on the right, then **Commit merge**." or "…then **Continue**."
- Buttons wrap under the text when space is short: `.op-banner { flex-wrap: wrap }`, `.op-text { flex: 1 1 260px }`, and the buttons in one group that stays together. At 960px the bisect banner's "Stop…", the way out, is cut off today.

### 8. The rest of the window knows (F109, F53, F69)

- The branch button says `Rebasing feature/search` (from `snap.rebase`), not `detached at 1a2b3c4` (`RepoView.jsx:205`). In a bisect: `Bisecting main`.
- While a rebase has conflicts, the commit box is replaced by "Resolve 1 file, then Continue." It stays during a merge and when a rebase stops for editing, where it is needed.
- Bisect: read `git bisect log` when the repository opens, so steps left survive a restart, and mark good and bad commits in the graph with ✓ and ✕ beside the message. Never by colour alone.

## Leave alone

How the merged text is built (`resolvedLines`, `lib`), and the merge driver.

## Check

- Rust: a file with markers is refused, one without is staged, `force` stages both, binary is staged.
- UI tests: choices restored after switching; not restored when the file changed on disk; cleared when the operation ends.
- `make probe`: both sides' first lines start at the same height; no control is cut off at 1200 and 960 wide.
- By hand: a merge with two files and a rebase that stops once. Check that "your commit" and "the base" are named correctly.
- Do this before plan 003, which changes the same header.
- `make test`, then `make install`.
