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
  - Radar: **Pull requests and issues** (Mine, Waiting for my review, Issues, All, then Snoozed), **Uncommitted work** (On this computer) and, with several accounts, **Accounts**.
  - A repository: **Branches**: local, remote, tags, stashes, worktrees.
- **Main card**: the repository tabs on top, edge to edge with no gaps. The active tab has a 1px accent line on top and no line under it, so it runs into the bar below; choosing a tab scrolls it wholly into view, clear of the strip's arrows. Then
  - in a repository, a slim bar: the branch on the left (the repository's name is on its tab, so it isn't repeated), actions as quiet icon buttons on the right, ending with the **Details** toggle (Terminal is in the status bar). What fits is measured: every label, then the main ones, then icons only, then the editor, Pop, Fetch and Branch move one by one into a **»** menu. The branch, Pull, Push, Undo and Details always show.
  - in Repositories and Radar, the chosen list's title and summary, a row with search and filters, then the list. These pages have no second side bar of their own.
- **Details card**: the commit, the changes or the commit box. Hide it with Details in the repository's bar, ⇧⌘J, or a double-click on the gap; clicking a commit brings it back.
- **Status bar**: on the left the branch (opens the branch picker), sync (pull, push or fetch, whichever applies), a merge or rebase in progress, conflicts and changes (each goes to the changes); then work running in the background (auto-fetch, Fetch all and Pull all, Radar refreshing) with a spinner; then the **last thing git did** (in a repository, its own last action; elsewhere, the last anywhere), as the command line with ✓, ⚠ or ✕. On the right: an update when one is found, the terminal, your account and Burl's version (Sponsor).
- **Conflicts**: one bar. The file's header holds the editor's controls (how many are chosen, previous and next, Use all, …, Save), and they take a second line when it's narrow. The sides are named by branch or commit, never “current” and “incoming”: git swaps them in a rebase. Each conflict has one Keep dropdown. What's chosen is kept while you look at other files.
- **During a rebase or a bisect** the branch button, the panel and the status bar say so (“Rebasing feature/search”), from `whereAt` in `lib/format.js`. A bisect's good and bad commits carry an icon and a word in the graph.
- **Git output** (the last action in the status bar, View › Git Output ⇧⌘U, or the palette) lists what Burl asked git to do, newest first: each action's commands exactly as run, how long they took, their exit codes and what git printed, with Copy. Reading the repository isn't listed, background work is marked, and passwords in URLs are hidden. It lives in memory (`src-tauri/src/git/log.rs`, the last 200 actions) and opens above the status bar, growing upwards.
- **Updates**: the daily check puts "Update to x.y.z" in the status bar instead of a dialog; clicking it (or Check for Updates…) shows what's new with Install and Relaunch.

## The graph

- **No lines between rows.** A line goes across only where two commits are far apart in time, labelled with the pause ("12 hours apart"). What counts as far grows with age: a night's pause shows for this week's work, but only a long one shows for work from years back (`timeGaps` in `ui/src/lib/graphGeometry.js`).
- **Any width works.** The graph column fits its lanes up to 260px, and narrower than that the lanes squeeze closer instead of being cut off. Below 5px between lanes it folds into one column of commits. Every commit keeps its size, avatar and lane colour, so you can always see who and which branch.
- **The commit message keeps 240px.** In a small window the details narrow first (to 280px), then the side bar (to 180px), so the middle keeps 420px (`lib/frameWidths.js`). Then the columns give way in order: SHA, Author, a wide Branch / Tag, long dates ("8m", "Nov 2"), the lanes, and last both fold (`fitColumns`). Only what's drawn changes, never the saved widths.
- **Long branch names are cut in the middle** (`MidName`), so names that begin alike stay apart by their ends.
- **The Branch / Tag column** shows the first ref and "+N". Below 92px it folds to one tile a row: the lane's colour, an icon for what the first ref is (✓ checked out, laptop local, cloud remote, tag), and a count when there are more. A column too narrow for its title shows an icon instead.
- **Pointing at a row's Branch / Tag cell** opens a pop-up with every branch and tag on that commit, whole names and what each is ("Checked out · origin", "Local", "Remote", "Tag"). It works like the pills: double-click checks out, right-click opens the menu, and rows drag. One pill that already shows whole opens nothing.

## Moving around

- **Switching repositories never shows an empty view.** Each repository's last graph and selection are kept (`memory` in `RepoView.jsx`), so its tab draws at once and refreshes behind; the graph keeps its scroll position. A repository opened for the first time keeps every card in place and only the main card waits, with a spinner that appears after a moment.
- **Long lists draw what's in view.** The changes list in the details card draws only the visible rows when there are more than 150 files.
- **The window** opens where you left it, at the same size (saved as you move or resize it). The very first time it fills the screen (maximized on Windows and Linux). On macOS, closing the window keeps Burl running, like any Mac app: the Dock icon, Window › Burl or opening Burl again brings it back as it was. ⌘Q quits.

## Colour

- `dark-modern` and `light-modern` are the defaults. Older settings move to them once (`lookMigration` in `theme.js`). Every other theme still works: the shell takes its colours from the same variables.
- The accent (`#0078d4` dark, `#005fb8` light) marks the selected item, the focused field, the primary button and the active tab's line. Nothing else is blue.
- Graph lanes, branch colours and the change badges (M, A, D) keep their colours: they carry meaning. In the graph the ring round a commit is its lane, and the disc inside is the person: the same colour (or picture) they have everywhere else.
- **All text reads at 4.5:1 or better, in every theme.** `derive()` in `theme.js` raises `--text-faint` until it does, custom themes included. On a selected row or in a menu, use `--text-dim`. For words in a status colour use `--warn-text`, `--add-text`, `--del-text`, `--mod-text`, `--ren-text` or `--error-text`; the plain colours are for dots, borders and tints. `--accent-text` is only for text on solid accent. `tests/ui/theme.test.mjs` checks all of it.
- **Red means something is lost.** Unstaging isn't red. A rare action that destroys work (Discard all) sits in a … menu with its name, not beside the everyday button.

## Type and spacing

- 13px text; 12px for status, secondary text and column headers. Sentence case everywhere; capitals only in tiny badges.
- Rows are 24px in lists and 32px in the graph. Icon buttons are 26–28px with a 5px corner, no border, and light up on hover.
- Menus: 26px rows; the highlighted row takes the accent. A drag's obvious action is first, highlighted and marked ↩ (`DRAG_AND_DROP.md` 6.9).

## Motion

Motion says what just happened or where something came from. It's quick, quiet, and never in the way of the next click.

- **What you use all day doesn't animate**: the command palette, the graph's search, submenus, tab switching, hover colours. Neither does the size of a card or a list: the graph would be laid out again on every frame.
- **One set of timings** in `ui/styles.css`: `--ease-out` for anything that appears or moves, `--t-fast` (120ms) for hovers, arrows and switches, `--t-base` (150ms) for menus, dialogs and presses, `--t-slow` (200ms) for messages and banners. Never `ease-in`, never `transition: all`; move with `transform` and `opacity` only.
- **Menus grow from the button that opened them** (`Dropdown.jsx` sets the origin). **Dialogs share one dimming**, so it stays put when one follows another.
- **Messages** rise from the bottom of the main card, where they never cover the commit button, fade out where they are, and the rest slide to close the gap. "Pull…" turns into "Pulled" in place (`Toasts.jsx`).
- **Commits that just arrived** (a pull, a fetch, your own commit) are tinted in their lane's colour for a moment. Older history loading in and branches being shown or hidden aren't news and aren't tinted (`lib/newCommits.js`).
- **Everything you press gives a little**: buttons and chips to 97%, big tiles to 98.5%, at once on the way down and in `--t-base` on the way back. Text links, folding headings and list rows don't.
- **Tooltips** (`tooltips.js`): a button's `title` shows after 450ms, growing from the button, with its shortcut dimmer beside it. Move on to the next button and its tooltip is there at once, without the animation. A press, a key or a scroll puts it away. Rows keep the system's tooltip. Components just write `title`.
- **Banners** above the graph slide in when they come up while you're looking, not when you open a repository that already has one.
- **Arrows of folding sections turn** (`FoldArrow`); the list itself opens at once.
- **Reduce motion**: when the system asks for less movement, everything that slides or grows only fades, and scrolling jumps. Anything new that moves goes in that block at the end of `styles.css`; JavaScript asks `lib/motion.js`.

`tests/ui/motion.test.mjs` holds these rules, and `make probe` checks them in a real web view.

## Speed

Starting git costs far more than reading its answer (about 13ms each on a Mac), so what counts is how often it starts.

- **One question, one git.** Ask for many things together (`commitMessages`, `getConfig`, `summaries`) rather than in a loop. Things that don't depend on each other run at the same time (`read::snapshot`).
- **What rarely changes is kept** (`src-tauri/src/git/cache.rs`), each with its own rule for when it stops being true. What a full commit hash names never changes: details, diffs, files, blame. The history is the same until a branch, tag or HEAD moves. Remote addresses are the same until a config file changes. Uncommitted work is never kept. Nothing is written to disk.
- **The history isn't sent twice.** A snapshot's `history` names its list of commits; the window sends it back, and gets the commits only when they're others.
- **What didn't change stays the same object** (`lib/keep.js`), so a screen that's drawn from it has nothing to do. `RepoRow` and `Sidebar` are `memo`: give them the same handlers each time, not new ones.
- **Look things up in a `Map` or a `Set`** when it happens for every row; `includes` and `find` in a loop over a list go slow with the square of its length.
- **git's own index of the history** (the commit-graph) is brought up to date by each fetch and pull, unless `fetch.writeCommitGraph` is set. Any git can use it.
- **Heavy parts load when they're needed**: the terminal with the first terminal, the highlighter just after the window has drawn (`import()`; `build.mjs` makes files of their own of them).
- **Pictures** go through `Picture` (`common.jsx`): asked for at the size they're drawn, with their place held, and not loaded until they're about to be seen.
- **Repositories and Radar share what they know** about each repository (`repoSummaries.js`): the last answer shows at once and is asked for again.

## On other systems

On Windows and Linux the system draws the window frame, so the title bar starts with Back and Forward and shortcuts read Ctrl+ instead of ⌘. Nothing in the shell assumes a Mac.

## From the keyboard

Everything a click does, a key does too.

- **A list is one Tab stop** (`KeyList.jsx`). ↑ ↓, Home, End, Page Up and Page Down move, typing a name jumps to it, Return opens, Space does the row's main small action (stage, tick), ⇧F10 or the Menu key opens its menu, and ← → fold and unfold in the side bar. Tab goes on to the buttons of the row you're on. A new list uses it: give its rows a role and a `data-key`, keep their click handlers, and the keys call those. The graph draws only the rows in view, so it handles the same keys itself.
- **Menus** (`menuKey` in `lib/listKeys.js`): → and Return go into a submenu, ← and Esc come back out.
- **Dialogs** (`useDialog` in `lib/dialogs.js`): the one on top has the keyboard, and what's behind it can't be reached. It starts in its first field, or on the safe button. Esc closes only the top one, and the focus goes back to where it was.
- **Questions with fields** (`ui.prompt`): a name is checked as you type (`lib/names.js`), the reason is under its field, and the main button stays off until everything can be used. A field can follow another one until you edit it, as a worktree's folder follows its branch.
- **Lists under a search field** (`lib/fieldList.js`): the arrows move through the list while you keep typing, and Return takes the row.
- **Errors say what to do next**: Try again for anything that used the network, Add account… when a login was refused, and advice for the server and the system in use (`lib/signin.js`).
- **What a search finds first** (`lib/rank.js`): whole names, then beginnings, then words, then letters in order. A folder's path counts least.
- **Menus say a reason once**, under the group it switches off, and keep rare things in More.
- **The ring** is a 2px outline in the accent colour, on the row rather than the list, and only after a key was used.
- **Names.** A field with only a placeholder needs an `aria-label`; a control in a Settings row gets the row's label by itself. Buttons with only an icon need a `title`.
- **Messages** are read out by a screen reader and stay while the pointer or the keyboard is on them.

`tests/ui/keyboard.test.mjs` and `make probe` check this. A screen reader needs trying by hand.

## Changing files

- **Several at once:** click selects and opens, ⌘-click adds, ⇧-click and ⇧↑ ⇧↓ take a range, ⌘A takes the section. The header then counts what's selected and its one button acts on it; so do Space and the right-click menu, each with a single git command.
- **One button per meaning:** the button on a row shows under the pointer, on the row the keyboard is on, or on the one selected file. It isn't repeated on every selected row.
- **Long lists** (15 files or more) have a filter, and "Stage all" then stages what's shown. "Show as folders" is in the section's … menu.
- **Staging moves on:** when the open file is staged, the next one that isn't opens.
- **Next change** goes on into the next file after the last one, in the order its panel shows.
- **Changed words** are marked in lines that are at least 40% alike (`wordDiff.js`). Lines over 1,000 characters and parts over 400 lines are left as they are.
- **Git's terms stay in tooltips:** a part of a diff is "Lines 1–8", and "Stage this part", not "hunk".
- **Commit** is the button. Publishing is a second choice in its caret and a shortcut of its own, because one click shouldn't send work to a server.

## Repositories and Radar

- **Counts are repositories.** “3 repositories to pull · 5 with changes”: never commits in one half and repositories in the other. The dots in the side bar say the same in their tooltip and to a screen reader. Counting and wording are in `ui/src/lib/library.js`.
- **A column earns its place.** Group and Owner show only when a row has one. As the card narrows, the owner goes first, then the group, then the path; the list never scrolls sideways. Tick boxes sit in the margin, so names line up with the title.
- **While repositories are ticked**, Fetch and Pull say how many they act on (“Fetch 3”), and Fetch all and Pull all step aside. New group starts with the ticked ones.
- **The repository chooser lists each repository once**, in the first place it belongs (favorites, its group, recently opened, the rest). Two with the same name show the folders that tell them apart.
- **One click opens a row in Radar**: a pull request or an issue in the browser, uncommitted work in Burl. ⌘-click (Ctrl-click) goes to the other one, and so does the row's menu. Pin and snooze appear at the row's right end, on hover and on the row the keyboard is on.
- **Radar's badge** counts the pull requests that need you, each once, and its tooltip says why: “3 need you: 1 to review, 1 failing, 1 with changes requested”.
- **An empty Burl** shows three large tiles: find, open or clone. The whole tile is the button and 1, 2 and 3 press them. Search, sort and Add repositories wait until there's a repository.
- **Settings** opens on the page used last, at first the top one. Every dropdown in it is as wide as the others, and settings that do nothing yet aren't shown (the signing key while signing is off). What needs doing is a warning with the button that does it.

`tests/ui/library.test.mjs` holds the counting and wording, and `make probe` checks both pages at 960, 1200 and 1440px.

## Shortcuts

Every menu item's shortcut can be changed in Settings › Shortcuts: click it, press the new keys. The menu is built from the choices (`menu.rs`; the `shortcuts` setting holds only what differs, `""` for none), and the hints, the command palette and the Windows and Linux key matcher read the same list, so a change shows everywhere at once. While keys are being pressed the menu is rebuilt without shortcuts, so nothing runs. The system's own keys (Copy, Undo, Quit and so on) are refused, a clash names the other item and asks before moving the keys, and Backspace removes a shortcut.
