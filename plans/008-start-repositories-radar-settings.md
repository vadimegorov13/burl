# 008: First run, Repositories, Radar and Settings

**Written against** `8f65db9` plus uncommitted work of 2026-12-25. **Severity** P1 for F85, otherwise P2 and P3.
**Covers** F85 to F100, F124, F125.

## Steps

### 1. First run (F85, F125)

Now the text offers three ways to begin and only one has a button (`Home.jsx:808`), next to a second blue button in the side bar and a search box over an empty list.

With no repositories, the main card shows three large tiles. The whole tile is the button, and 1, 2 and 3 work.

```
┌──────────────────┐ ┌──────────────────┐ ┌──────────────────┐
│ Find my repos    │ │ Open one         │ │ Clone one        │
│ Looks through a  │ │ A folder on this │ │ From GitHub,     │
│ folder you pick  │ │ computer         │ │ GitLab, any URL  │
│                1 │ │                2 │ │                3 │
└──────────────────┘ └──────────────────┘ └──────────────────┘
        Sign in to see pull requests in Radar  ·  optional
```

- Until there's a repository, hide search, sort, Fetch all, Pull all and the blue side bar button.
- Burl already accepts folders dropped on its window (`src-tauri/src/lib.rs:913`) and never says so. Add "or drop a folder here" under the tiles.
- The + beside "New group" sits 3px high; align it with the first line.

### 2. Repositories (F86 to F92)

- **F86**: say what a mark means: `2 conflicts`, not `! 2`. Dots get the same words as a tooltip and an `aria-label`.
- **F87**: "9 to pull · 5 with changes" counts commits, then repositories. Use repositories for both: `3 repositories to pull · 5 with changes`.
- **F88, F89**: hide Owner and Group when no row has one. Give the gutter on the left 28px, not 88. When narrow, drop Owner, then Group, then the path. No sideways scrolling at 960px.
- **F90**: while repositories are ticked, hide the header's Fetch all and Pull all, so only `Fetch 3` and `Pull 3` show.
- **F91**: New group lists your repositories with tick boxes. If some are ticked already, they start ticked.
- **F92**: the repository chooser lists each repository once, shows the folder when two share a name, and marks the current one (`App.jsx:1089` passes `current={null}`).
- "Manual (by name)" in Sort is unclear: call it `My order`, and show it only where dragging works.

### 3. Radar (F93 to F97, F124)

- **F97**: clicking a title opens the browser, while clicking the row does nothing until a double-click. One click anywhere on the row opens it. ⌘-click and the menu offer the other choice (browser or Burl).
- **F93**: the side bar's groups are `Pull requests and issues` (Mine, Waiting for my review, Issues, All, Snoozed) and `Uncommitted work`, which replaces "WIPs". The column "Item" becomes `Title`. This changes wording in `docs/DESIGN.md`; update it there.
- **F94**: the badge's tooltip says what it counts: "3 need you: 1 review, 1 failing, 1 with changes requested".
- **F95**: pin and snooze move to the right edge of the row and show on hover and focus; pinned rows keep a small pin. The two empty columns go.
- **F96, F124**: under the title: repository, number, author, then lines changed. The branch shows only when there's room. End with "…", never mid-letter. The full title is the tooltip. The status column is as wide as its longest label, not a fixed 170px.

### 4. Settings (F98, F99, F100)

- **F98**: a token without a permission it needs is a warning, not a blue note. Use the warning colours and a button, `Replace the token…`, that opens the right page for that server with the permissions ticked.
- **F99**: signing's key type and key show only when signing is on.
- **F100**: Settings opens on the first page in its list, or the last one you used. Every select is 240px wide. Graph columns stay in the graph's gear menu; Settings links there.

## Leave alone

The cards and their widths. Favorites, groups and their shortcuts. Accounts' sign-in flow.

## Check

- Unit tests: the summary's counting, columns by width, the badge's text.
- `make probe` at 960, 1200 and 1440: no sideways scrolling, no text cut mid-letter.
- By hand with an empty library: 1, 2 and 3, then Tab and Return.
- `make test`, then `make install`.
