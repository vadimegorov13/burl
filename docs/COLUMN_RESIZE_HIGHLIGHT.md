# Column resize highlight: what is wrong and the fix

Status: built 2026-11-13 as specified below (all four changes). `make probe` checks it in a hidden WebKit view against the real stylesheet (`scripts/webkit-probe/columns.html`): dragging Branch / Tag lights 384–385 only, the sidebar divider 199–201 only, the details divider 738–740 only, `body.resizing` or `body.ref-dragging` alone lights nothing, each handle's 9 px box is centred on its border and `elementFromPoint` finds it across all of it (379.5–388.5 for the border at 385), the resting separators show on each border, and a narrow column cuts its label inside the cell. Run against the stylesheet from before the fix, the same page reproduces the bug's numbers above. Hover can't be produced in a hidden view, so "hovering lights one handle" and "hover stays dark during a drag" rest on the selectors, and the running app is still to be tried by hand. File and line references below describe the code before the fix.

## What the user sees

Dragging a column border in the graph header (or a panel divider) lights up borders that aren't being dragged, several at once, and often not the one under the pointer.

## What was measured

The graph header was rebuilt as a static page (same DOM as `Graph.jsx` and `RepoView.jsx`, the real `ui/styles.css`) and loaded in a hidden WKWebView, the engine Burl runs in. Accent-coloured pixels were read back from snapshots. With every optional column shown (sidebar 200 px, panel 260 px, window 1000 px):

| State | Where the accent line appears (x, px) |
|---|---|
| At rest | nowhere, and the resting separators are missing too |
| Any horizontal drag, as the app does it today (`body.resizing`) | 199–201 sidebar divider, 470 Author, 610 Date, 722 SHA, 738–740 panel divider |
| Same, with the header clipping removed | all of the above plus 384–385 Branch / Tag and 452–453 Graph |

So today, dragging the Branch / Tag border (x = 385) shows nothing at 385 and lights up five other lines. With the default columns (Branch / Tag, Graph, Date) it lights the Date border and both panel dividers.

Hit areas, measured with `elementFromPoint`: each handle is 9 px wide and meant to straddle its border, but only the 4 px inside its own column can be grabbed (Branch / Tag: 379.5–383.5 for a border at 385).

## Two causes

### 1. The highlight is tied to a class on `<body>`, not to the handle being dragged

`ui/styles.css:2667–2673` and `3969–3974`:

```css
.col-resize:hover::after,
body.resizing .col-resize::after { background: var(--accent); top: 0; bottom: 0; width: 2px; }

.resizer:hover::after,
body.resizing .resizer::after { background: var(--accent); width: 2px; left: 2.5px; }
```

`body.resizing` is set by every horizontal drag: column borders (`Graph.jsx:364`) and both panel dividers (`common.jsx:221`). It exists to hold the `col-resize` cursor (`styles.css:77–80`), which is fine. Using it for the highlight means every `.col-resize` and every `.resizer` in the window matches at once.

### 2. The header cell clips its own handle

`ui/styles.css:968–973` gives `.g-col-title` `overflow: hidden`. The handle is an absolutely positioned child that hangs over the cell's edge on purpose (`.col-resize.left { right: -5px }`, `.col-resize.right { left: -5px }`, `styles.css:2649–2655`), and its 1 px line (`::after`, `left: 4px`) sits exactly on the border:

- Left-side columns (Branch / Tag, Graph): the line lands in the cell's 1 px transparent right border, outside the padding box, so it is clipped completely. The dragged border never lights up.
- Right-side columns (Author, Date, SHA): the line lands 1 px outside the cell's left edge. At rest it is clipped; when highlighted it grows to 2 px and 1 px of it shows.
- The resting separators (`--border-strong`, `top: 8px; bottom: 8px`) are clipped for the same reason, so the header shows no separators at all.
- The outer half of every handle's hit area is clipped too.

Together: cause 1 lights everything, cause 2 hides the left-side ones, so what remains is "the wrong borders, several of them".

## The fix

All four changes are needed. They were tried on a copy of the stylesheet in the same hidden WebKit page: dragging Branch / Tag lit only 384–385, dragging the sidebar divider lit only 199–201, hit areas became the full 9 px centred on each border (379.5–388.5 for the border at 385), and a column at its minimum width still clipped its label inside the cell.

1. **Stop clipping the handle** (`ui/styles.css`, first `.g-col-title` block, line 968): remove `overflow: hidden`. Add `min-width: 0` to `.g-col-label` (line 2634), which already has `overflow: hidden` and `text-overflow: ellipsis`, so the label is what gets cut. `.g-msg-title` keeps its own `overflow: hidden`; it holds no handle.

2. **Mark the handle being dragged.**
   - `Graph.jsx`: keep the id of the column being resized in state (set in `startResize`, cleared in its `up`), and give that column's handle the class `dragging` in `headCell`.
   - `common.jsx` `Resizer`: a `dragging` state set on mouse down and cleared on mouse up; add the class `dragging`.

3. **Key the highlight on that class, and silence hover during any drag** (`ui/styles.css`):

   ```css
   body:not(.resizing):not(.resizing-v):not(.ref-dragging) .col-resize:hover::after,
   .col-resize.dragging::after { background: var(--accent); top: 0; bottom: 0; width: 2px; }

   body:not(.resizing):not(.resizing-v):not(.ref-dragging) .resizer:hover::after,
   .resizer.dragging::after { background: var(--accent); width: 2px; left: 2.5px; }
   ```

   The `:not(...)` part matters: while one border is dragged the pointer can cross another handle, and plain `:hover` would light that one as well. `ref-dragging` is the class the branch drag sets (`docs/DRAG_AND_DROP.md`). The existing `.resizer:hover { background: none }` and `.resizer.collapsed:hover` rules stay as they are.

4. **Keep `body.resizing` for the cursor only** (`styles.css:77–80`). No other rule may select on it. `body.resizing-v` (terminal height, commit box) is already used correctly: `.commit-resize.dragging` is per element, and there is one `.term-resize` per view.

### A visible side effect, on purpose

With the clipping gone, the faint resting separators between header titles appear (they were always in the stylesheet, just clipped). They show where to grab. If they aren't wanted, set `.col-resize::after { background: transparent }` at rest; nothing else depends on them.

## Done when

- Dragging any column border highlights that border only, on the border itself, for the whole drag.
- Dragging the sidebar divider or the details-panel divider highlights that divider only; no column border lights up.
- Moving the pointer across other handles during a drag lights nothing else.
- Hovering a handle (no drag) highlights that one handle.
- Each column handle can be grabbed from either side of its border.
- A column at its minimum width shows its label cut with an ellipsis, not spilling into the next column.
- Double-click to reset a column's width still works.
