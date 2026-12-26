# 007: Dialogs, history, palette and menus

**Written against** `8f65db9` plus uncommitted work of 2026-12-25. **Severity** P2.
**Covers** F70 to F84, F101, F103, F104, F106, F111, F112, F113, F114.
**Windows** Undo history, search history, interactive rebase, new branch, clone, worktree, sign-in, errors, updates, palette, commit menu, Git output, terminal, branch picker, side bar, files at a commit.

## Steps

### 1. Interactive rebase (F114, F76)

- **Dragging rows doesn't work in the app.** The rows use the browser's drag and drop (`Dialogs.jsx:117`), which never reaches the page inside Burl's window: Tauri handles drops itself (`src-tauri/src/lib.rs:913`), and nothing turns that off. The dialog says "Drag to reorder" all the same. ⌘↑ and ⌘↓ do work. Move it to pointer events, as the branch dragging already is (`docs/DRAG_AND_DROP.md`, `lib/refDrop.js`).
- Six buttons on every row become one dropdown, coloured by what it does: `Pick ⌄`. Keep the letter keys. Show each letter beside its choice in the menu and remove the sentence that lists them.
- Start is off with no reason until something changes. Say "Change something first" beside it.

### 2. Undo history (F70, F71, F72)

Now each row is git's own text ("reset: moving to HEAD", "merge: Merge made by the 'ort' strategy.") with a blue button.

| git says | Burl says |
|---|---|
| `commit: X` | Committed "X" |
| `commit (amend): X` | Changed the last commit to "X" |
| `checkout: moving from a to b` | Switched from a to b |
| `reset: moving to …` | Moved main to 7ea240d; leave out when it didn't move |
| `merge b: …`, `pull: …`, `rebase (finish): …` | Merged b, Pulled, Rebased feature/x |

- Translate in `lib/reflogText.js`, tested. Anything unknown keeps git's text. The original is the tooltip.
- **Times are wrong.** `read.rs:1068` asks for `%ct`, the commit's own date, so switching branch today shows last month's date. Add `--date=unix` and read the time out of `%gd`, which becomes `HEAD@{1798269568}` (checked). Two entries can share a second, so key rows by position.
- Intro: "Every step in this repository, newest first. Go back to any of them; your uncommitted changes stay."
- Rows select. One footer has `Show in graph`, `Branch here…` and `Go back to here` for the selected row. Only the list scrolls.

### 3. Search history (F74, F75)

A dropdown for what to search (Message, Author, Changed text, File). Show the count. ↑ ↓ and Return. The graph's search says "in 1,500 loaded commits" and offers `Search all history`, which carries the text over. It starts at 1 of 4, not 0 of 4.

### 4. Every text prompt (F77)

`PromptModal` (`UiHost.jsx:46`) closes with whatever is there, and the action then does nothing: an empty name loses the rest. Add `required` and `validate` to fields. The main button is off until they pass; the reason shows under the field. Set it for branch, tag, remote, worktree, group and identity prompts. Branch names: check git's rules as you type, and "feature/x already exists".

### 5. New branch, worktree, clone (F81, F82, F83, F84)

- **New branch** adds a line: "Starts from main at 7ea240d. Your 4 uncommitted changes come along."
- **New worktree**: a Browse button; the folder follows the branch name until it's edited. `actions.js:1426` splits paths on `/`, which breaks on Windows: get the parent and name from the back end.
- **Clone**: with an account, a search over your repositories above the URL field. Align Browse with its field. Offer an address from the clipboard only when Clone is opened, only if it looks like a repository, and show it as a suggestion.
- **Update dialog**: "Later" and "Cancel" do the same. Keep Later.

### 6. When something fails (F78, F79, F80)

- The error dialog offers what helps: `Try again` when the action can run again, `Add account…` for sign-in failures.
- "Create a GitHub token" shows for any server. Pick the page by host (`lib/hosting.js`); for an unknown server, just explain.
- `ssh-add --apple-use-keychain` and `brew install` show on every system. Choose by `isMac`, `isWindows` and `isLinux`: `ssh-add ~/.ssh/id_ed25519` elsewhere.
- The sign-in prompt says who is asking: "github.com needs a token to push lumen." Label the field "Personal access token" where passwords don't work.

### 7. Palette (F101)

"stash" lists repositories whose *path* contains those letters in order, above the command. In `fuzzyMatch` (`Dropdown.jsx:78`), rank whole words in the name first, then name matches, then keywords. A path matches only as unbroken text. Add tags and stashes. Before typing, show the last 5 commands used.

### 8. Menus and small things

- **F103**: in the commit menu, a switched-off item isn't red (`styles.css:2571`); the reason shows once as a note, not five times; Cherry-pick and its options switch off together. Group rarely used items under `More`.
- **F73**: drop "Undo last commit" when Undo would do the same.
- **F104**: Git output prints a command once when an action ran only one, and gets a × button.
- **F106**: the terminal's hide, kill and close become `Hide` and a `…` menu.
- **F111**: a + on Local for a new branch. The tooltip on a branch says "Double-click to switch". A label on the clear-filter button.
- **F112**: the branch picker marks the current branch with ✓, as elsewhere, and lists remote branches in their own group without a search.
- **F113**: "Files at this commit" shows folders that open, and commit ids aren't in capitals.

## Leave alone

The one shared dimming behind dialogs, and their motion.

## Check

- Unit tests: `reflogText`, ranking ("stash", "pull", "lum"), field rules, tips on each system.
- Rust test: reflog time is the step's time, not the commit's.
- `make probe`: the rebase rows reorder with real pointer events.
- By hand in the installed app: drag a row in the rebase dialog. A browser can't prove this one.
- `make test`, then `make install`.
