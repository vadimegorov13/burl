# Burl's look

Burl looks like a current code editor (VS Code's "Modern" themes): a calm window, panels as cards, and colour only where it means something. These are the rules; `ui/styles.css` (the "VS Code-style workbench" section at the end) and `ui/src/theme.js` hold the values.

## The window

```
┌ title bar ─────────────────────────────────────────────────────────┐
│ ● ● ●  ← →        [ 🔍 lumen — main                    ⌘P ]   👤 ⚙ │
├────────────┬───────────────────────────────────────┬───────────────┤
│ ☰ ◎ ⑂      │ lumen ×  +                             │ details card  │
│ Branches   │ ⑂ main ∨        ↶ ↓ ↑ ⑂ ⤓ │ ⤓ ⌘ >_ ▣   │               │
│ side card  │ main card: graph, Repositories, Radar │               │
└────────────┴───────────────────────────────────────┴───────────────┘
 ⑂ main  ⟳ 2↓  ✎ 3 changes                       Terminal  Sign in  ♡ Burl
```

- **One background** (`--bg-deep`) for the window, the title bar and the status bar. Everything you work in sits on it as a **card**: 1px `--border`, 8px corners, 6px apart. The gaps are the resize handles.
- **The cards' top bars line up**: the side card's view tabs, the repository tabs and the details' header are all `--bar-h` (35px) tall, so their lines run across the window as one. The details' header stays on one line (a long branch name ends in …).
- **The same cards in every view.** `ui/src/components/Frame.jsx` draws the side card, the main card and (in a repository) the details card, so the gaps and widths never change when you move between Repositories, Radar and a repository. The side card's width is shared by all three.
- **Title bar**: the window buttons (macOS; Windows and Linux keep their own frame), Back and Forward through the places you've been (⌘[ ⌘], Alt+← → elsewhere), the **command centre** in the middle (it opens the palette, ⌘P / Ctrl+P, and shows the repository and branch), then your account and Settings. Nothing in it applies to one view only.
- **Side card**: a strip of view tabs on top (Repositories, Radar, Graph; ⌥⌘1–3), the view's title with its actions on hover, then the view's own lists. Section headers are title case and bold, with a chevron, like "Open Editors". It is always there: it can be resized but not hidden.
  - Repositories: Add repositories, then **Library** (All repositories, Open tabs, Favorites, Recently opened) and **Groups**. Drag a repository from the list onto Favorites or a group to add it.
  - Radar: **Waiting on you** (My pull requests, My issues, WIPs, All, then Snoozed) and, with several accounts, **Accounts**.
  - A repository: **Branches**: local, remote, tags, stashes, worktrees.
- **Main card**: the repository tabs on top, edge to edge with no gaps. The active tab has a 1px accent line on top and no line under it, so it runs into the bar below; choosing a tab scrolls it wholly into view, clear of the strip's arrows. Then
  - in a repository, a slim bar: the branch on the left (the repository's name is on its tab, so it isn't repeated), actions as quiet icon buttons on the right, ending with the **Terminal** and **Details** toggles. Labels show only when there's room.
  - in Repositories and Radar, the chosen list's title and summary, a row with search and filters, then the list. These pages have no second side bar of their own.
- **Details card**: the commit, the changes or the commit box. Hide it with Details in the repository's bar, ⇧⌘J, or a double-click on the gap; clicking a commit brings it back.
- **Status bar**: on the left the branch (opens the branch picker), sync (pull, push or fetch, whichever applies), a merge or rebase in progress, conflicts and changes (each goes to the changes); then work running in the background (auto-fetch, Fetch all and Pull all, Radar refreshing) with a spinner; then the **last thing git did** (in a repository, its own last action; elsewhere, the last anywhere), as the command line with ✓, ⚠ or ✕. On the right: an update when one is found, the terminal, your account and Burl's version (Sponsor).
- **Git output** (the last action in the status bar, View › Git Output ⇧⌘U, or the palette) lists what Burl asked git to do, newest first: each action's commands exactly as run, how long they took, their exit codes and what git printed, with Copy. Reading the repository isn't listed, background work is marked, and passwords in URLs are hidden. It lives in memory (`src-tauri/src/git/log.rs`, the last 200 actions) and opens above the status bar, growing upwards.
- **Updates**: the daily check puts "Update to x.y.z" in the status bar instead of a dialog; clicking it (or Check for Updates…) shows what's new with Install and Relaunch.

## The graph

- **No lines between rows.** A line goes across only where two commits are far apart in time, labelled with the pause ("12 hours apart"). What counts as far grows with age: a night's pause shows for this week's work, but only a long one shows for work from years back (`timeGaps` in `ui/src/lib/graphGeometry.js`).
- **Any width works.** The graph column fits its lanes up to 260px, and narrower than that the lanes squeeze closer instead of being cut off. Below 5px between lanes it folds into one column of commits. Every commit keeps its size, avatar and lane colour, so you can always see who and which branch.
- **The Branch / Tag column** shows the first ref and "+N". Below 92px it folds to one tile a row: the lane's colour, an icon for what the first ref is (✓ checked out, laptop local, cloud remote, tag), and a count when there are more. A column too narrow for its title shows an icon instead.
- **Pointing at a row's Branch / Tag cell** opens a pop-up with every branch and tag on that commit, whole names and what each is ("Checked out · origin", "Local", "Remote", "Tag"). It works like the pills: double-click checks out, right-click opens the menu, and rows drag. One pill that already shows whole opens nothing.

## Moving around

- **Switching repositories never shows an empty view.** Each repository's last graph and selection are kept (`memory` in `RepoView.jsx`), so its tab draws at once and refreshes behind; the graph keeps its scroll position. A repository opened for the first time keeps every card in place and only the main card waits, with a spinner that appears after a moment.
- **Long lists draw what's in view.** The changes list in the details card draws only the visible rows when there are more than 150 files.
- **The window** opens where you left it, at the same size (saved as you move or resize it). The very first time it fills the screen (maximized on Windows and Linux). On macOS, closing the window keeps Burl running, like any Mac app: the Dock icon, Window › Burl or opening Burl again brings it back as it was. ⌘Q quits.

## Colour

- `dark-modern` and `light-modern` are the defaults. Older settings move to them once (`lookMigration` in `theme.js`). Every other theme still works: the shell takes its colours from the same variables.
- The accent (`#0078d4` dark, `#005fb8` light) marks the selected item, the focused field, the primary button and the active tab's line. Nothing else is blue.
- Graph lanes, branch colours and the change badges (M, A, D) keep their colours: they carry meaning.

## Type and spacing

- 13px text; 12px for status, secondary text and column headers. Sentence case everywhere; capitals only in tiny badges.
- Rows are 24px in lists and 32px in the graph. Icon buttons are 26–28px with a 5px corner, no border, and light up on hover.
- Menus: 26px rows; the highlighted row takes the accent. A drag's obvious action is first, highlighted and marked ↩ (`DRAG_AND_DROP.md` 6.9).

## On other systems

On Windows and Linux the system draws the window frame, so the title bar starts with Back and Forward and shortcuts read Ctrl+ instead of ⌘. Nothing in the shell assumes a Mac.

## Shortcuts

Every menu item's shortcut can be changed in Settings › Shortcuts: click it, press the new keys. The menu is built from the choices (`menu.rs`; the `shortcuts` setting holds only what differs, `""` for none), and the hints, the command palette and the Windows and Linux key matcher read the same list, so a change shows everywhere at once. While keys are being pressed the menu is rebuilt without shortcuts, so nothing runs. The system's own keys (Copy, Undo, Quit and so on) are refused, a clash names the other item and asks before moving the keys, and Backspace removes a shortcut.
