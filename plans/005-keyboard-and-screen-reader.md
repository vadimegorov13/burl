# 005: Everything works from the keyboard

**Written against** `8f65db9` plus uncommitted work of 2026-12-25. **Severity** P1.
**Covers** F34, F35, F36, F37, F38, F39, F40, F41, F42, F107, F118, F119, F120, F121, F123.
**Windows** every list, menu and dialog, messages, Settings.

## Why

Without a mouse you can't open a file's changes, stage one file, open a conflict, or use any row in Radar or Repositories: the rows are plain `div`s with a click handler. Dialogs let Tab wander behind them, and messages are silent to a screen reader. This is also a speed problem: the same work gives everyone arrows, Space and Return.

Not checked: VoiceOver on the real app, and whether Tab reaches buttons there (macOS has a setting for that). Do both by hand at the end.

## Steps

### 1. One list behaviour (F34, F120)

Add `ui/src/lib/useListKeys.js`. A list is one Tab stop; arrows move inside it.

```js
// const list = useListKeys({ count, index, onMove, onOpen, onToggle, onMenu, label });
// <div {...list.props} role="listbox" aria-label="Unstaged files"> … <div {...list.row(i)} role="option">
```

- ↑ ↓, Home, End, Page Up and Page Down move. Return opens. Space toggles (stage, unstage, tick). Shift+F10 and the Menu key open the row's menu at the row. Typing letters jumps to a name.
- Use `aria-activedescendant` with focus on the list, not a moving `tabindex`: long lists draw only the rows in view, so a focused row could be removed.
- Trees (branches) also use ← and → to fold and unfold, with `role="tree"`, `treeitem` and `aria-expanded`.

Use it in this order, one commit each:

| List | File | Return | Space |
|---|---|---|---|
| Changed files | `WipPanel.jsx:11` | open the diff or conflict | stage or unstage |
| Branches, tags, stashes, worktrees | `Sidebar.jsx:17, 43, 145, 187, 261, 296, 317, 351` | check out, or show | |
| Repositories | `Home.jsx:241`, side list `:129` | open | tick |
| Radar | `Launchpad.jsx:360`, side lists `:233, 247, 252` | open | |
| Files at a commit, history, blame | `FileViews.jsx:97, 217, 306` | open | |
| Several commits, comparison | `SelectionPanel.jsx:72, 126` | open | |
| Search results | `Dialogs.jsx:296` | go to the commit | |
| Diff lines | `DiffView.jsx:219` | | select the line |
| Repository tabs, terminal tabs | `App.jsx:389`, `TerminalPanel.jsx:103` | `role="tab"`, ← → | |
| Section headers | `Frame.jsx:83` | a real `<button aria-expanded>` | fold |

Give each view one `h1` and each section an `h2` that look as they do now.

### 2. The graph (F35)

`Graph.jsx:603` handles only ↑ and ↓. Add Home, End, Page Up and Page Down, Return (focus the details), Shift+F10 (commit menu), and `role="listbox"` with a label. Each row's name: message, author, date, branches. Give `.g-scroll` a focus ring: `styles.css:1060` removes the outline.

### 3. Menus (F36, F37)

Submenus are drawn with `keyboard={false}` (`Dropdown.jsx:325`) while the parent keeps listening, so ↓ closes the submenu that → just opened. Reset, merge options, cherry-pick options and Ignore can't be used.

Keep the open path in the top `MenuList`: `path = [3, 0]`. → goes into a submenu and selects its first item, ← and Esc come back out, ↑ ↓ act on the deepest level. Also: Home and End, first letters, `aria-haspopup`, `aria-expanded`, `aria-activedescendant`. Give the menu focus when it opens and return it to the opener on close. `SearchList` gets `role="combobox"` and `listbox`.

### 4. Dialogs (F38, F39)

Make `ModalShell` (`UiHost.jsx:19`) the only dialog frame, and use it for Settings, Scan and the palette.

- `aria-labelledby` points at the title.
- On open, set `inert` on the app behind. Move focus to the first field, or to the safe button. On close, return it to what had it.
- One stack of open dialogs, and only the top one handles Esc. Now Settings and a confirmation both listen on `window`, and `stopPropagation` doesn't stop a second listener on the same element, so one Esc closes both.

### 5. Messages (F40)

`Toasts.jsx:34`: the container gets `role="status"`; errors and warnings get `role="alert"`. The close button gets `aria-label="Dismiss"`. The timer pauses while the pointer or focus is on a message.

### 6. Names (F41, F42, F119)

- Settings `Row` (`Preferences.jsx:199`) creates an id for its label and passes it down, so `Toggle` and `Select` get `aria-labelledby`. The same for `Toggle` in Scan and Git output.
- `aria-label` on the eleven inputs that have only a placeholder: commit summary and description, graph search, branch filter, repository, Radar, undo-history, history and shortcut search, palette, and account token and host.
- The view strip (`App.jsx:105`): ← →, and `aria-label` on each icon.

### 7. Focus you can see (F118, F121)

```css
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
```

Keep fields' own border change. Hover-only buttons appear on focus as well: `.sb-eye`, `.tab-close`, `.hm-star`, `.hm-check`, `.file-action`.

### 8. Shortcut text and small targets (F107, F123)

- `App.jsx:214`, `413` and `430` have ⌃`, ⌘W and ⌘T typed in, which is wrong on Windows and Linux and after a change of shortcut. Use `inBrackets('⌘W')` as elsewhere.
- Controls under 24px (tab close 18, side section + 20, star 20, message close 20) keep their look and get a larger hit area with a transparent `::after`.

## Leave alone

Shortcuts that exist. `docs/DRAG_AND_DROP.md`.

## Check

- Unit tests for `useListKeys` and the menu path.
- `make probe`: every dialog has a name, takes focus, returns it, and only the top one closes on Esc.
- By hand, no mouse: open Burl, stage one file of three, commit, resolve a conflict, switch branch, open a pull request, change a setting.
- By hand: the same with VoiceOver.
- `make test`, then `make install`. Add the rules to `docs/DESIGN.md`.
