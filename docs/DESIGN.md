# Burl's look

Burl looks like a current code editor (VS Code's "Modern" themes): a calm window, panels as cards, and colour only where it means something. These are the rules; `ui/styles.css` (the "VS Code-style workbench" section at the end) and `ui/src/theme.js` hold the values.

## The window

```
┌ title bar ─────────────────────────────────────────────────────────┐
│ ● ● ●  ← →        [ 🔍 lumen — main                    ⌘P ]   ▣ ▭ ▣ │ 👤 ⚙ │
├────────────┬───────────────────────────────────────┬───────────────┤
│ ☰ ◎ ⑂      │ lumen ×  +                             │ details card  │
│ side card  │ ★ lumen › ⑂ main            ↶ ↓ ↑ ⑂ ⤓ │               │
│            │ main card: graph, home, Radar          │               │
└────────────┴───────────────────────────────────────┴───────────────┘
 ⑂ main  ⟳ 2↓  ✎ 3 changes                       Terminal  Sign in  ♡ Burl
```

- **One background** (`--bg-deep`) for the window, the title bar and the status bar. Everything you work in sits on it as a **card**: 1px `--border`, 8px corners, 6px apart. The gaps are the resize handles.
- **Title bar**: the window buttons (macOS; Windows and Linux keep their own frame), Back and Forward through the places you've been (⌘[ ⌘], Alt+← → elsewhere), the **command centre** in the middle (it opens the palette, ⌘P / Ctrl+P, and shows the repository and branch), then the layout toggles (side bar, terminal, details), your account and Settings.
- **Side card**: a strip of view tabs on top (Repositories, Radar, Graph; ⌥⌘1–3), the view's title with its actions on hover, then the view's list. Section headers are title case and bold, with a chevron, like "Open Editors".
- **Main card**: the repository tabs on top (the active tab has a 1px accent line and joins the card), then a slim bar: the repository and branch as a breadcrumb on the left, actions as quiet icon buttons on the right. Labels show only when there's room.
- **Details card**: the commit, the changes or the commit box.
- **Status bar**: the branch (opens the branch picker), sync (pull, push or fetch, whichever applies), a merge or rebase in progress, conflicts and changes (each goes to the changes), then the terminal, your account and Burl's version (Sponsor).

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
