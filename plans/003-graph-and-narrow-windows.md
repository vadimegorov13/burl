# 003: The graph, the toolbar and smaller windows

**Written against** `8f65db9` plus uncommitted work of 2026-12-25. **Severity** P1.
**Covers** F17, F18, F20, F21, F25, F26, F43, F54, F55, F56, F59, F61, F110.
**Windows** repository graph, toolbar, diff header, side bar.

## Why

At 1200px wide, commit messages in a busy repository shrink to two letters and a diff loses its Stage and Close buttons. At 960px, the smallest window Burl allows, messages disappear completely, and so does the branch button.

Measured at the default settings:

| Window | Main card | Message column | What is cut off |
|---|---|---|---|
| 1440 | 794px | 372px | toolbar labels hidden, with about 290px free |
| 1200 | about 554px | 132px, or "AT…" with many branches | Stage file, Open, Close |
| 960 | about 315px | none | messages, branch button, Fetch, editor, terminal, Details |

## Steps

### 1. The details panel leaves room (F17, F20)

Now: `RepoView.jsx:788`

```js
const maxPanel = Math.max(360, window.innerWidth - 520);
```

It ignores the side card (250px by default, up to 520), and is read only when the view draws again.

1. Add `lib/frameWidths.js`: `fitCards(windowWidth, side, detail)` returns the drawn widths. The main card keeps at least **420px**. Shrink the details first (to 280), then the side card (to 180). It changes only what is drawn; the saved widths stay, so a wider window gets them back.
2. At 960 that gives 250 + 420 + 280 less the gaps, so the details end at 280 and the side card at about 220.
3. Follow window resizes with one listener.

### 2. Messages always have room (F17)

Now: `MSG_MIN = 160` (`Graph.jsx:19`) is respected only while a column is being dragged. Everywhere else the other columns take their full width first (`Graph.jsx:399`).

Add `fitColumns(cols, available, lanes)` to `lib/graphGeometry.js`, so it can be tested. When the message would get less than **240px**, in this order, stopping as soon as it fits:

1. SHA and Author are hidden.
2. Branch / Tag narrows, down to its folded width (already built: `REFS_FOLD = 92`).
3. Date switches to a short form (`8m`, `3d`, `Nov 2`), 52px wide, with the full date as the tooltip.
4. The graph column narrows; the lanes squeeze and then fold (already built).

Only what is drawn changes; saved column choices don't. "Uncommitted changes" gets an ellipsis. The search box goes into the header's right side at a fixed width, or becomes an icon that opens over the header.

### 3. The toolbar (F20, F21, F54, F55, F56, F43)

- **Labels when they fit.** Now they are hidden below a 900px card (`styles.css:7640`). Measure instead: show all when they fit; otherwise show Pull, Push, Branch and Stash; otherwise none. Decide once per width, so nothing flickers.
- **Overflow.** When the icons don't fit, the last ones move into a `»` menu in this order: editor, Pop, Fetch, Branch. The branch button (at least 90px), Pull, Push, Undo and Details always stay.
- **Shortcuts in tooltips.** Push, Pull, Branch, Stash, Pop and Fetch say only their name (`RepoView.jsx:237`). Add the live shortcut with `inBrackets(...)`, as Undo does.
- **Different icons.** Pull, Push, Stash, Pop and Fetch are all an arrow with a line. Draw Stash and Pop as a box with an arrow in and out.
- **Bigger carets.** `.tb-caret` from 16px to 20px wide.

### 4. The diff header (F18, F59, F61)

`.dv-head` (`styles.css:1886`) can't shrink: `.dv-path` is `flex: 0 0 auto`.

- `.dv-path { flex: 0 1 auto; min-width: 80px }`, cutting the folder from the start and keeping the file name.
- Always visible: back, badge, name, **Stage file**. The × goes: it does the same as ←, and Esc works too.
- Into a `…` menu when narrow (below 700px of pane): whitespace, history, blame, open, discard file. Show the first three as icons when there is room.
- "whitespace" alone doesn't say what it does. Use an icon with the tooltip "Hide whitespace changes" and a pressed state.
- **Hunk buttons stay in view.** `.hunk` is as wide as its longest line, so its buttons end up off screen. Put them in a group with `position: sticky; right: 8px` and give `.hunk-head` the width of the pane.

### 5. Smaller fixes

- **F25**: the "7 weeks apart" label sits on the dates. Centre it over the message column (`Graph.jsx:716`).
- **F26**: long names that begin alike all read `team/long-branch-na…`. Cut in the middle and keep the last 10 characters: `team/lon…-name-07`. Use one helper for the side bar, the pills and the pickers. The full name stays in the tooltip.
- **F110**: in the side bar, reserve the eye's space on every row, so the ↓3 ↑1 counts line up.

## Decided by the user, 2026-12-25

**F56**: Terminal is in both the toolbar and the footer. `docs/DESIGN.md` says the toolbar ends with Terminal and Details, so removing it changes a written rule. **Footer only:** remove it from the toolbar, keep the footer button and ⌃`, and update `DESIGN.md`. It isn't in the overflow menu either.

## Leave alone

One side bar that can't be hidden, no layout buttons in the title bar, joined tabs, the footer.

## Check

- Unit tests for `fitCards` and `fitColumns` at 960, 1100, 1200, 1440 and 1728, with 1, 6 and 30 lanes: the message is at least 240px wherever the main card is at least 420px.
- `make probe`: at each width, nothing in the toolbar or diff header reaches past its card, with the interface at 100%, 110% and 120%.
- Drag the window slowly from 1728 to 960: nothing jumps back and forth.
- `make test`, then `make install`.
