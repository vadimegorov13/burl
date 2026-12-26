# 004: Readable text and honest colours

**Written against** `8f65db9` plus uncommitted work of 2026-12-25. **Severity** P1. The smallest plan with the widest effect; do it first.
**Covers** F22, F27, F28, F29, F30, F31, F32, F33, F44, F51, F116, F117, F122.
**Windows** all of them, mostly in the light theme.

## Why

The faint text colour is too weak in 12 of the 13 themes (2.6 to 3.2 against the 4.5 that WCAG AA asks for), and it carries real information: commit dates, column titles, line numbers, settings explanations. Two labels in the light theme are white on almost white.

## Steps

### 1. Faint text (F27)

`ui/src/theme.js`. The lowest contrast against any of the window, card and raised backgrounds, now and after:

| Theme | Now | New value | After |
|---|---|---|---|
| dark-modern | `#6e7071` 3.24 | `faint: '#888a8a'` | 4.65 |
| light-modern | `#8b8b8b` 2.88 | `faint: '#696969'` | 4.65 |
| burl-dark | `#646b78` 2.75 | `faint: '#8b919c'` | 4.65 |
| midnight | 2.80 | `faint: '#888e9b'` | 4.70 |
| graphite | 2.74 | `faint: '#979799'` | 4.65 |
| forest | 2.84 | `faint: '#89958c'` | 4.64 |
| plum | 2.80 | `faint: '#948d9d'` | 4.69 |
| ember | 2.85 | `faint: '#978f87'` | 4.61 |
| neon | 3.03 | `faint: '#86858d'` | 4.65 |
| burl-light | 2.68 | `faint: '#656873'` | 4.66 |
| paper | 2.59 | `faint: '#6a655d'` | 4.65 |
| sky | 2.68 | `faint: '#5f6873'` | 4.63 |
| contrast | 6.92 | no change | 6.92 |

Themes without an `over` block get one, or change the fallback in `derive()` (`theme.js:160`) so it raises the mix until 4.5 is reached. The second also fixes custom themes, so prefer it.

Faint and dim are now close, so stop relying on two shades of grey for order. On selected rows, in menus and on count pills, use `--text-dim`. In `tests/ui/theme.test.mjs:17`, raise the limit from 2 to 4.5 and test against `--bg`, `--bg-elev`, `--bg-elev2` and `--bg-deep`.

### 2. Invisible labels (F28, F29)

`--accent-text` is meant for text on solid accent. Two places use it on a pale tint: `.fv-kind` (`styles.css:6464`) and `.rl-here` (`styles.css:6722`). Measured in the light theme: 1.31 and 1.21.

```css
color: color-mix(in srgb, var(--accent) 60%, var(--text));
```

Check the other six uses (lines 331, 718, 5863, 7349, 7764, 7799): all sit on solid accent today and are right.

### 3. Status colours in the light theme (F116)

Warning `#bf8803` is 2.6 to 2.9 as text and added green `#388a34` is 3.3 to 4.3. Keep them for icons, dots and borders. Add `--warn-text` and `--add-text` in `derive()`: the same as now in dark themes, about `#845800` and `#2b7027` in light ones. Use them in `.tone-warn` (`:3488`), `.tone-ok` (`:3480`), `.wip-count` (`:1395`), `.status-badge` (`:1618`) and `.op-banner` (`:761`). The theme test covers both against a 14% tint.

### 4. The branch label in the details header (F22)

It breaks onto two lines, icon above name, in every repository. `.icon { display: block }` (`:126`) sits inside `.branch-chip { display: inline-block }` (`:8532`).

```css
.detail-card .ph-title .branch-chip { display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%; }
.detail-card .ph-title .branch-chip > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
```

Wrap the name in a `<span>` at `WipPanel.jsx:308`, and make `.ph-title` a flex row so the chip can shrink.

### 5. Buttons that look switched off (F30)

`.rl-actions { opacity: 0.25 }` (`:6712`) makes enabled buttons look disabled. Remove it. Plan 007 changes what these buttons are.

### 6. Red means danger (F44)

"Unstage all" and "Unstage" are red though harmless (`.btn.unstage`, `:388`); "Discard all" is a plain grey bin right beside "Stage all changes".

- `.btn.unstage` takes the neutral button colours.
- Discard all moves into a `…` menu on the Unstaged header, in red with its name: `Discard all changes…`. That adds a click to a rare, destructive action and removes a slip beside a common one.

### 7. Smaller fixes

- **F31**: add one rule: `::placeholder { color: var(--text-faint); opacity: 1 }`. In dark, "Summary (required)" and "feature/my-change" read as if already typed.
- **F33**: a person's initials take the lane's colour in the graph and a colour of their own elsewhere, so one person is orange here and purple there. Use the person's colour everywhere, with a 2px ring in the lane's colour in the graph.
- **F51**: "authored Nov 2, 2026 · Nov 2, 2026 at 5:33 AM" (`CommitPanel.jsx:134`). Show the relative part only when `relativeTime` returns something other than a date.
- **F117**: raise small dark near misses (`.branch-chip`, conflict `!`, red counts) by mixing 15% more text colour.
- **F122**: write the sizes down: text 11, 12, 13, 14.5 and 20px; corners 4, 6, 8 and 10px. Today there are 20 text sizes and 22 corner values. Change them as other plans touch each area, not in one sweep.

## Your decision

**F32**: `main` can be blue in one state and pink in another. Suggested: keep the first lane colour for the current branch. It changes the look of every graph, so see it before agreeing.

## Check

- `node --test tests/ui/theme.test.mjs tests/ui/styles.test.mjs`.
- Look at the graph, Settings, Undo history, Blame and Radar in dark-modern, light-modern and paper.
- `make test`, then `make install`.
