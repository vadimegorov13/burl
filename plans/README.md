# Plans from the design critique of 2026-12-25

Burl scored **24 out of 40**: a clear, calm app with a strong graph, held back by risky moments that aren't protected, a layout that breaks in smaller windows, and work that needs a mouse. Every window was looked at in 98 pictures, measured in both default themes, and read in the code. [FINDINGS.md](FINDINGS.md) lists all 125 weak points, each with its plan.

The user chose on 2026-12-25 to build all eight, in this order, each tested and installed before the next.

## The plans, in the order to do them

| Order | Plan | Fixes | Size | Status |
|---|---|---|---|---|
| 1 | [004 Readable text and honest colours](004-readable-text-and-colour.md) | faint text, invisible labels, wrong reds | small | Done |
| 2 | [001 Never lose work](001-never-lose-work.md) | force push, undo after a push, abort, discard | medium | Done |
| 3 | [002 Conflicts, rebase and bisect](002-conflicts.md) | markers staged by mistake, lost choices, three bars | medium | Done |
| 4 | [003 The graph, the toolbar and smaller windows](003-graph-and-narrow-windows.md) | vanishing messages and buttons | medium | Done |
| 5 | [005 Everything works from the keyboard](005-keyboard-and-screen-reader.md) | lists, menus, dialogs, focus | large | Done |
| 6 | [006 Staging, committing and reading changes faster](006-changes-and-diff.md) | several files at once, next file, word changes | large | Done |
| 7 | [007 Dialogs, history, palette and menus](007-dialogs-history-and-menus.md) | rebase dragging, undo history, prompts, errors | large | Done |
| 8 | [008 First run, Repositories, Radar and Settings](008-start-repositories-radar-settings.md) | first run, lists, warnings | medium | Done |

**What depends on what:** 002 before 003 (both change the diff header). 005 before 006 (selecting several files is built on the shared list). The others can go in any order, one at a time: most of them touch `styles.css`.

## Window by window

| Window | Weakest points | Plans |
|---|---|---|
| Graph | messages shrink to two letters at 1200px and vanish at 960; long branch names look alike | 003 |
| Toolbar | ten icons with no labels at 1440px, though there's room; five of them are arrows | 003 |
| Side bar | rows can't be reached by keyboard; long names cut at the telling end | 005, 003 |
| Working changes | one file at a time; no filter; harmless Unstage is red, Discard is a grey bin | 006, 004 |
| Commit box | no warning when amending a pushed commit; no commit and push | 001, 006 |
| Commit details | repeats the date; branch label breaks in two in the header beside it | 004 |
| Several commits | six or seven equal buttons | 006 |
| Diff | loses Stage at 1200px; discarding a hunk can't be undone; no word-level changes | 003, 001, 006 |
| Image diff | a row of three modes, slider without labels | 006 |
| Blame, file history | title unreadable in the light theme; mouse only | 004, 005 |
| Conflict editor | "Mark resolved" accepts markers; choices vanish; about 14 controls | 002 |
| Merge, rebase, bisect | Abort asks nothing; the way out is cut off at 960px | 001, 002 |
| Repositories | rows need a mouse; empty columns; scrolls sideways at 960px | 008, 005 |
| First run | three ways in, one button | 008 |
| Radar | rows need a mouse; a click on the row does nothing; details cut mid-letter | 008, 005 |
| Settings | switches have no name; a missing permission looks like a tip; Esc closes too much | 008, 005 |
| Command palette | "stash" finds repositories first | 007 |
| Push dialogs | force push runs at once and doesn't say whose commits go | 001 |
| New branch, clone, worktree | empty names do nothing; no starting point shown | 007 |
| Undo history | git's own words, wrong times, buttons that look switched off | 007, 004 |
| Search history | four buttons for one choice, no count | 007 |
| Interactive rebase | dragging doesn't work; six buttons a row | 007 |
| Errors, sign-in | only "Close"; Mac and GitHub advice for everyone | 007 |
| Git output, terminal | commands shown twice; three look-alike buttons | 007 |
| Messages | cover the commit button; silent to screen readers | 006, 005 |
| Light theme | faint text, status colours and two labels too pale | 004 |

## Decisions that are yours

| Question | Suggested | Plan |
|---|---|---|
| Keep the undo list after quitting? | No, but say "until you quit" | 001 |
| Take Terminal out of the toolbar, since it's in the footer? | **Decided: yes, footer only** | 003 |
| Keep one colour for the current branch? | Look at it first | 004 |
| Should the commit button remember "and push"? | No: put it in the caret and a shortcut | 006 |

## What wasn't checked

The pictures come from Burl's real interface and git code running on made-up repositories in a hidden view, not from the installed app. Not covered: VoiceOver, Windows and Linux, the terminal's contents, and real force pushes, aborts and hard resets, which were read in the code only.
