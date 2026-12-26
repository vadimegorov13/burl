import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { git, app, on, bus, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { createActions, journalFor, onJournal } from '../actions.js';
import { setAvatars, takeUnrequested } from '../avatars.js';
import { computeLayout } from '../lib/graphLayout.js';
import { buildRefMap } from '../lib/refs.js';
import { basename, shortHash, laneColor, LANE_COLORS, whereAt } from '../lib/format.js';
import { nextFile } from '../lib/fileList.js';
import { pruneWork } from '../lib/conflictwork.js';
import { nextSnapshot } from '../lib/keep.js';
import { Icon, MidName, Picture, Spinner } from './common.jsx';
import { Popover, SearchList } from './Dropdown.jsx';
import Frame, { sideWidthOf } from './Frame.jsx';
import TerminalPanel, { useTerminals } from './TerminalPanel.jsx';
import { stateFor as termState, toggle as toggleTerminal, setOpen as setTerminalOpen, createSession, typeText } from '../terminals.js';
import { installPointerDrag } from '../lib/pointerDrag.js';
import { trackNearness } from '../lib/nearness.js';
import { sourceFromKey, targetFromKey, canDrop, dropHint, textFor, shellQuote } from '../lib/refDrop.js';
import { current } from '../current.js';
import { setRepoStatus, clearRepoStatus, summarize } from '../status.js';
import { startJob } from '../jobs.js';
import Sidebar from './Sidebar.jsx';
import Graph from './Graph.jsx';
import WipPanel from './WipPanel.jsx';
import CommitPanel from './CommitPanel.jsx';
import { MultiPanel, ComparePanel } from './SelectionPanel.jsx';
import DiffView from './DiffView.jsx';
import { FileHistoryView, BlameView, TreeView } from './FileViews.jsx';
import { keys, inBrackets, isMac } from '../platform.js';
import { TINT_MS, addFresh, newCommits } from '../lib/newCommits.js';

const PAGE = 1500;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function TbButton({ icon, label, onClick, badge, busy, disabled, title, className = '' }) {
  return (
    <button className={`tb-btn ${className}`} onClick={onClick} disabled={disabled} title={title || label}>
      <span className="tb-icon">
        {busy ? <Spinner size={16} /> : <Icon name={icon} size={18} />}
      </span>
      <span className="tb-label">{label}</span>
      {badge ? <span className="tb-badge">{badge}</span> : null}
    </button>
  );
}

function BranchPickerPanel({ snap, actions, close }) {
  const wt = new Set((snap.worktrees || []).map((w) => w.branch));
  const locals = [...snap.refs.local].sort(
    (a, b) => Number(b.isHead) - Number(a.isHead) || Number(wt.has(b.name)) - Number(wt.has(a.name)) || a.name.localeCompare(b.name),
  );
  const localNames = new Set(locals.map((b) => b.name));
  const remotes = snap.refs.remote.filter((r) => !localNames.has(r.short));
  const ab = (b) => [b.behind ? `↓${b.behind}` : '', b.ahead ? `↑${b.ahead}` : ''].filter(Boolean).join(' ') || null;
  const groups = [
    {
      id: 'local',
      items: locals.map((b) => ({
        id: `l:${b.name}`,
        label: b.name,
        icon: b.isHead ? 'check' : wt.has(b.name) ? 'tree' : 'branch',
        iconClass: b.isHead ? 'accent' : wt.has(b.name) ? 'tree' : '',
        current: b.isHead,
        detail: ab(b),
        title: wt.has(b.name) ? `${b.name}: checked out in another worktree` : b.name,
        ref: b,
      })),
    },
    {
      id: 'remote',
      label: 'Remote branches',
      icon: 'cloud',
      limit: 40,
      items: remotes.map((r) => ({ id: `r:${r.name}`, label: r.name, icon: 'cloud', ref: r })),
    },
    {
      id: 'create',
      items: (q) => (q && !localNames.has(q) ? [{ id: `new:${q}`, label: `Create branch “${q}”`, icon: 'plus', static: true }] : []),
    },
  ];
  return (
    <SearchList
      groups={groups}
      placeholder="Search branches"
      emptyText="No branches match"
      onPick={(it, q) => {
        close();
        if (it.id.startsWith('l:')) {
          if (!it.ref.isHead) actions.checkout({ kind: 'local', name: it.ref.name, isHead: false });
        } else if (it.id.startsWith('r:')) {
          actions.checkout({ kind: 'remote', name: it.ref.name, remote: it.ref.remote, short: it.ref.short });
        } else if (it.id.startsWith('new:')) {
          actions.createBranch(null, q);
        }
      }}
      footer={[{ label: 'New branch…', icon: 'plus', onClick: () => (close(), actions.createBranch()) }]}
    />
  );
}

// Opens the repository in your chosen editor/IDE, showing that app's icon.
// The first click (when nothing is chosen yet) asks once; after that it always
// opens the same app. Change it in Settings → General (or right-click the button).
let editorListCache = null;
function useEditorList() {
  const [list, setList] = useState(editorListCache || []);
  useEffect(() => {
    app
      .editors()
      .then((l) => {
        editorListCache = l;
        setList(l);
      })
      .catch(() => {});
  }, []);
  return list;
}

export function chosenEditorFrom(settings, list) {
  if (settings.editor === 'custom') return settings.editorCustom || null;
  if (!settings.editor || settings.editor === 'default') return null;
  return list.find((e) => e.id === settings.editor) || { id: settings.editor, name: 'Editor', short: 'Editor', icon: null };
}

function EditorButton({ root, settings, updateSettings, editor }) {
  const btn = useRef(null);

  const choose = useCallback(
    async (anchor) => {
      const all = editorListCache || (await app.editors().catch(() => []));
      const custom = settings.editorCustom;
      const items = [
        { header: true, label: editor ? 'Open repositories in' : 'Which app should open your repositories?' },
        ...all.map((e) => ({ id: e.id, label: e.name, img: e.icon, checked: !!editor && editor.id === e.id })),
        ...(custom ? [{ id: 'custom', label: custom.name, img: custom.icon, checked: !!editor && editor.id === 'custom' }] : []),
        ...(all.length || custom ? [] : [{ id: '__none', label: 'No editors found', enabled: false }]),
        { type: 'separator' },
        { id: '__other', label: 'Choose another app…', icon: 'folder' },
      ];
      // folded into the » menu, the button has no place of its own: open at the pointer
      const id = await popupMenu(items, anchor || (btn.current.offsetParent ? btn.current : null));
      if (!id) return;
      if (id === '__other') {
        const c = await app.chooseEditorApp();
        if (c) {
          updateSettings({ editor: 'custom', editorCustom: c });
          app.openInEditor(root, 'custom');
        }
        return;
      }
      updateSettings({ editor: id });
      app.openInEditor(root, id);
    },
    [editor, settings.editorCustom, root, updateSettings],
  );

  const open = useCallback(() => {
    if (editor) app.openInEditor(root, settings.editor);
    else choose();
  }, [editor, root, settings.editor, choose]);

  useEffect(() => bus.on('choose-editor', () => choose()), [choose]);
  useEffect(() => bus.on('open-editor', open), [open]);

  return (
    <button
      ref={btn}
      className="tb-btn tb-editor"
      title={editor ? `Open in ${editor.name}${inBrackets('⇧⌘E')} · change it in Settings or right-click` : 'Choose the editor or IDE to open repositories in'}
      onClick={open}
      onContextMenu={(e) => {
        e.preventDefault();
        choose(e.currentTarget);
      }}
    >
      <span className="tb-icon">{editor && editor.icon ? <Picture className="tb-appicon" src={editor.icon} size={20} now /> : <Icon name="code" size={18} />}</span>
      <span className="tb-label">{editor ? editor.short : 'Editor'}</span>
    </button>
  );
}

function useJournal(root) {
  const [, bump] = useState(0);
  useEffect(() => onJournal((r) => r === root && bump((n) => n + 1)), [root]);
  return journalFor(root);
}

/*
 * How much of the toolbar fits, tried in order: every label, the main labels,
 * icons only, then the last buttons one by one into the » menu. The styles go
 * by data-fit, so it's settled before anything is drawn and depends only on the
 * width: nothing flickers while the window is dragged.
 */
const FIT_ICONS = 2;
const OVERFLOW = ['editor', 'pop', 'fetch', 'branch', 'stash']; // Stash only when zoomed in at the smallest size
function fitToolbar(el) {
  if (!el || !el.clientWidth) return;
  const left = el.querySelector('.tb-left');
  const pick = left.querySelector('.tb-pick');
  el.dataset.fit = 'measure'; // the branch button at its full width
  const natural = pick.offsetWidth;
  for (let level = 0; level <= FIT_ICONS + OVERFLOW.length; level++) {
    el.dataset.fit = level;
    if (left.clientWidth >= Math.min(natural, level < FIT_ICONS ? 200 : 90)) return;
  }
}

function Toolbar({ root, snap, busy, actions, settings, updateSettings }) {
  const editor = chosenEditorFrom(settings, useEditorList());
  const bar = useRef(null);
  useLayoutEffect(() => fitToolbar(bar.current)); // a count or a branch name can change what fits
  useEffect(() => {
    const ro = new ResizeObserver(() => fitToolbar(bar.current));
    ro.observe(bar.current);
    return () => ro.disconnect();
  }, []);
  const overflowMenu = async (anchor) => {
    const moved = OVERFLOW.slice(0, Number(bar.current.dataset.fit) - FIT_ICONS);
    const items = {
      stash: { label: 'Stash changes', icon: 'stash', hint: '⇧⌘S', enabled: dirty, run: () => actions.stash() },
      branch: { label: 'New branch…', icon: 'branch', hint: '⌘B', run: () => actions.createBranch() },
      fetch: { label: 'Fetch', icon: 'fetch', hint: '⇧⌘F', enabled: snap.remotes.length > 0, run: () => actions.fetch() },
      pop: { label: 'Pop stash', icon: 'pop', hint: '⌥⇧⌘S', enabled: snap.stashes.length > 0, run: () => actions.pop() },
      editor: { label: editor ? `Open in ${editor.name}` : 'Open in an editor…', icon: 'code', hint: '⇧⌘E', run: () => bus.emit('open-editor') },
    };
    const id = await popupMenu(moved.reverse().map((k) => ({ id: k, ...items[k], run: undefined })), anchor);
    if (id) items[id].run();
  };
  const dirty = snap.status.staged.length + snap.status.unstaged.length > 0;
  const journal = useJournal(root);
  const lastUndo = journal[journal.length - 1];
  const [open, setOpen] = useState(null);
  const branchBtn = useRef(null);
  const close = useCallback(() => setOpen(null), []);
  const toggle = (which, ref) => setOpen((o) => (o && o.which === which ? null : { which, anchor: ref.current.getBoundingClientRect() }));
  // the status bar's branch item opens the branch picker
  useEffect(() => bus.on('open-branch-picker', () => branchBtn.current && toggle('branch', branchBtn)), []); // eslint-disable-line react-hooks/exhaustive-deps
  const detailsShown = !settings.panelCollapsed;

  // The repository's name is on its tab, so the bar starts with the branch.
  return (
    <div className="toolbar" ref={bar}>
      <div className="tb-left">
        <button ref={branchBtn} className={`tb-pick${open && open.which === 'branch' ? ' open' : ''}`} onClick={() => toggle('branch', branchBtn)} title={`${whereAt(snap)}\nSwitch branch`}>
          <span className="tb-pick-value">
            <Icon name="branch" size={13} className="tb-pick-icon" />
            <span className="tb-pick-text">
              <MidName text={whereAt(snap)} />
            </span>
            <Icon name="chevronDown" size={11} className="tb-chev" />
          </span>
        </button>
        {open && open.which === 'branch' && (
          <Popover anchor={open.anchor} onClose={close} ignore={branchBtn.current} className="picker-pop" width={360}>
            <BranchPickerPanel snap={snap} actions={actions} close={close} />
          </Popover>
        )}
      </div>
      <div className="tb-center">
        <div className="tb-split">
          <TbButton
            icon="undo"
            label="Undo"
            onClick={() => actions.undo()}
            title={lastUndo ? `Undo ${lastUndo.label}${inBrackets('⌥⌘Z')}` : 'Undo last commit (keeps the changes)'}
            disabled={!lastUndo && !snap.head}
          />
          <button className="tb-caret" onClick={(e) => actions.undoMenu(e.currentTarget)} title="Undo history">
            <Icon name="chevronDown" size={12} />
          </button>
        </div>
        <div className="tb-split">
          <TbButton
            icon="pull"
            label="Pull"
            badge={snap.behind || null}
            busy={busy === 'Pull' || busy === 'Fetch'}
            onClick={() => actions.pull()}
            disabled={!snap.remotes.length}
            title={snap.remotes.length ? `Pull${inBrackets('⇧⌘L')}` : 'No remote to pull from'}
            className="tb-main"
          />
          <button className="tb-caret" onClick={(e) => actions.pullMenu(e.currentTarget)} title="Pull options" disabled={!snap.remotes.length}>
            <Icon name="chevronDown" size={12} />
          </button>
        </div>
        <div className="tb-split">
          <TbButton icon="push" label="Push" badge={snap.ahead || null} busy={busy === 'Push' || busy === 'Force push'} onClick={() => actions.push()} disabled={!snap.head} title={snap.head ? `Push${inBrackets('⇧⌘P')}` : 'Nothing to push until there’s a commit'} className="tb-main" />
          <button className="tb-caret" onClick={(e) => actions.pushMenu(e.currentTarget)} title="Push options">
            <Icon name="chevronDown" size={12} />
          </button>
        </div>
        <TbButton icon="branch" label="Branch" onClick={() => actions.createBranch()} title={`New branch${inBrackets('⌘B')}`} className="tb-main tb-branch" />
        <div className="tb-split tb-stash">
          <TbButton icon="stash" label="Stash" onClick={actions.stash} disabled={!dirty} title={`Put your changes aside${inBrackets('⇧⌘S')}`} className="tb-main" />
          <button className="tb-caret" onClick={(e) => actions.stashOptionsMenu(e.currentTarget)} title="Stash options" disabled={!dirty}>
            <Icon name="chevronDown" size={12} />
          </button>
        </div>
        <TbButton icon="pop" label="Pop" onClick={() => actions.pop()} disabled={!snap.stashes.length} title={`Bring back the latest stash${inBrackets('⌥⇧⌘S')}`} className="tb-pop" />
      </div>
      <div className="tb-right">
        <TbButton icon="fetch" label="Fetch" onClick={actions.fetch} busy={busy === 'Fetch'} disabled={!snap.remotes.length} title={`Fetch: check the remotes for new commits${inBrackets('⇧⌘F')}`} className="tb-fetch" />
        <EditorButton root={root} settings={settings} updateSettings={updateSettings} editor={editor} />
        <button className="tb-btn tb-overflow" onClick={(e) => overflowMenu(e.currentTarget)} title="More actions">
          <span className="tb-icon">
            <Icon name="chevronsRight" size={18} />
          </span>
        </button>
        <button
          className={`tb-btn${detailsShown ? ' pressed' : ''}`}
          onClick={() => updateSettings({ panelCollapsed: detailsShown })}
          title={`${detailsShown ? 'Hide' : 'Show'} the details on the right${inBrackets('⇧⌘J')}. Clicking a commit shows them again.`}
        >
          <span className="tb-icon">
            <Icon name="layoutSidebarRight" size={18} />
          </span>
          <span className="tb-label">Details</span>
        </button>
      </div>
    </div>
  );
}

// A placeholder with the bar's height, so nothing moves when the repository has loaded.
function ToolbarGhost() {
  return <div className="toolbar toolbar-ghost" />;
}

const OP_LABEL = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert', am: 'Applying patches' };

/** `arrives` for a banner that comes up while you're looking, not one already there when the view opens. */
const useArrival = (live) => useState(live ? ' arrives' : '')[0];

function OpBanner({ snap, actions, live }) {
  const arrival = useArrival(live);
  const state = snap.state;
  const conflicts = snap.status.conflicted.length;
  const label = OP_LABEL[state] || state;
  const go = state === 'merge' ? 'Commit merge' : 'Continue';
  const rb = snap.rebase;
  const editing = state === 'rebase' && rb && rb.editing && !conflicts;
  const step = rb && rb.step && rb.total ? ` (step ${rb.step} of ${rb.total})` : '';
  return (
    <div className={`op-banner${editing ? ' info' : ''}${arrival}`}>
      <Icon name={editing ? 'edit' : 'alert'} size={16} />
      <div className="op-text">
        <b>
          {editing ? 'Rebase paused for editing' : `${label} in progress`}
          {step}.
        </b>{' '}
        {editing
          ? 'Change files and commit, or amend this commit (Amend in the commit box), then continue.'
          : conflicts
            ? `${conflicts} file${conflicts > 1 ? 's have' : ' has'} conflicts. Open ${conflicts > 1 ? 'each one' : 'it'} on the right to pick what to keep, then press ${go}.`
            : `All conflicts are resolved. Press ${go} to finish.`}
      </div>
      <div className="op-buttons">
      {(state === 'rebase' || state === 'am' || state === 'cherry-pick') && !editing && (
        <button className="btn btn-sm" onClick={actions.skip}>
          Skip {state === 'am' ? 'patch' : 'commit'}
        </button>
      )}
      <button className="btn btn-sm" onClick={actions.abort}>
        Abort
      </button>
      <button className="btn btn-sm primary" disabled={conflicts > 0} onClick={actions.continueOp}>
        {go}
      </button>
      </div>
    </div>
  );
}

const bisectFound = (snap, message) => snap.bisect.firstBad || (/^([0-9a-f]{40}) is the first bad commit/m.exec(message || '') || [])[1];

function BisectBanner({ snap, message, actions, live }) {
  const arrival = useArrival(live);
  const found = bisectFound(snap, message);
  const { left, steps } = snap.bisect;
  return (
    <div className={`op-banner bisect${found ? ' found' : ''}${arrival}`}>
      <Icon name="target" size={16} />
      <div className="op-text">
        {found ? (
          <>
            <b>Found it.</b> <span className="mono">{shortHash(found)}</span> is the first bad commit. Stop bisecting to go back to where you were.
          </>
        ) : (
          <>
            <b>Bisecting.</b> Test the checked-out commit <span className="mono">{snap.head ? shortHash(snap.head) : ''}</span>, then mark it.
            {left != null && (left === 0 ? ' This is the last one to check.' : ` ${left} more commit${left === 1 ? '' : 's'} could be the one: about ${steps || 1} more step${(steps || 1) === 1 ? '' : 's'}.`)}
          </>
        )}
      </div>
      <div className="op-buttons">
      {!found && (
        <>
          <button className="btn btn-sm good" onClick={() => actions.bisectMark('good')}>Good</button>
          <button className="btn btn-sm bad" onClick={() => actions.bisectMark('bad')}>Bad</button>
          <button className="btn btn-sm" onClick={() => actions.bisectMark('skip')}>Skip</button>
        </>
      )}
      <button className={`btn btn-sm${found ? ' primary' : ''}`} onClick={actions.bisectReset}>
        Stop bisecting
      </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- dropping a branch's name as text

const TEXT = { kind: 'text' };
const TEXT_INPUTS = new Set(['text', 'search', 'url', 'tel']);

/** A field a dragged name can be typed into (not the terminal's own input). */
function textField(el) {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || el.disabled || el.readOnly) return null;
  if (el.closest('.term-panel')) return null;
  return el instanceof HTMLTextAreaElement || TEXT_INPUTS.has(el.type) ? el : null;
}

/** Puts text at the field's caret (replacing a selection), as if typed, and focuses it. */
function typeIntoField(el, text) {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  el.focus();
  el.setRangeText(text, start, end, 'end');
  el.dispatchEvent(new Event('input', { bubbles: true })); // controlled fields hear it as typing
}

/**
 * Lets branches, remote branches and tags be dragged inside the repository view
 * (docs/DRAG_AND_DROP.md). Drops on a branch, a remote, a header, a folder or a
 * commit go to actions.dropRef; drops on a text field or the terminal type the name.
 */
export function useRefDrag(rootEl, enabled, getSnap, actions, root) {
  useEffect(() => {
    const el = rootEl.current;
    if (!enabled || !el) return undefined;
    return installPointerDrag(el, {
      bodyClass: 'ref-dragging',
      scrollers: '.sb-scroll, .g-scroll',
      source: (srcEl) => {
        const S = sourceFromKey(srcEl.getAttribute('data-drag'), getSnap());
        return S ? { data: S, label: S.name } : null;
      },
      target: (t, S) => {
        const key = t.getAttribute('data-drop');
        if (key) {
          const snap = getSnap();
          const T = targetFromKey(key, snap);
          return T && canDrop(S, T, snap) ? { data: T, hint: dropHint(S, T) } : null;
        }
        if (t.classList.contains('term-body')) return { data: { kind: 'text', terminal: true }, hint: dropHint(S, TEXT) };
        const field = textField(t);
        return field ? { data: { kind: 'text', field }, hint: dropHint(S, TEXT) } : null;
      },
      drop: (S, T, point, _el, keys = {}) => {
        if (T.kind !== 'text') {
          Promise.resolve(actions.dropRef(S, T, point, { now: !!keys.alt })).catch((e) => ui.error('That didn’t work', e));
          return;
        }
        const fresh = sourceFromKey(S.key, getSnap());
        if (!fresh) return ui.toast(S.kind === 'tag' ? 'That tag no longer exists.' : 'That branch no longer exists.');
        if (T.terminal) typeText(root, shellQuote(textFor(fresh)));
        else typeIntoField(T.field, textFor(fresh));
      },
    });
  }, [rootEl, enabled, getSnap, actions, root]);
}

function NoticeBanner({ icon, children, action, live }) {
  const arrival = useArrival(live);
  return (
    <div className={`op-banner info${arrival}`}>
      <Icon name={icon} size={16} />
      <div className="op-text">{children}</div>
      {action}
    </div>
  );
}

// What each repository showed last, so switching back to its tab draws it at
// once (then refreshes) instead of flashing an empty view while git answers.
const memory = new Map(); // root -> { snap, selection, limit }
export const forgetRepo = (root) => memory.delete(root);

/** What to select when nothing is: the working changes if there are any, else HEAD. */
function firstSelection(s) {
  const wip = s.status.staged.length + s.status.unstaged.length + s.status.conflicted.length > 0 || !!s.state;
  return wip || !s.head ? { type: 'wip' } : { type: 'commit', hash: s.head };
}

// Hides the details. It shows only when the pointer comes near it, not whenever
// the pointer is over the panel.
function PanelFold({ onClick }) {
  const ref = useRef(null);
  useEffect(() => trackNearness(ref.current), []);
  return (
    <button ref={ref} className="panel-fold" title={`Hide details${inBrackets('⇧⌘J')} · click any commit to bring them back`} onClick={onClick}>
      <Icon name="chevronRight" size={13} />
    </button>
  );
}

export default function RepoView({ root, settings, updateSettings, onCloseTab, onOpenPath, sideTop = null, tabs = null }) {
  const remembered = memory.get(root);
  const [snap, setSnap] = useState(() => (remembered ? remembered.snap : null));
  const [loadError, setLoadError] = useState(null);
  const [selection, setSelection] = useState(() => (remembered ? remembered.selection : null));
  const [diffSpec, setDiffSpec] = useState(null);
  const [busy, setBusyState] = useState(null);
  const [version, setVersion] = useState(0);
  const [limit, setLimit] = useState(() => (remembered ? remembered.limit : PAGE));
  const [scrollTarget, setScrollTarget] = useState(null);
  const [view, setView] = useState(null); // file history, blame or a commit's files, over the graph
  const [bisectMessage, setBisectMessage] = useState(null);
  useTerminals();
  const busyRef = useRef(null);
  const snapRef = useRef(remembered ? remembered.snap : null);
  const seqRef = useRef(0);
  const limitRef = useRef(remembered ? remembered.limit : PAGE);
  useEffect(() => {
    if (snap) memory.set(root, { snap, selection, limit });
  }, [root, snap, selection, limit]);
  const filter = (settings.graphFilters || {})[root] || null;
  const filterKey = JSON.stringify(filter);
  const filterRef = useRef(filter);
  filterRef.current = filter;

  // The status bar (in App) shows the branch, sync state and changes of this repository.
  useEffect(() => {
    setRepoStatus(root, summarize(snap, busy && (busy.label || busy)));
  }, [root, snap, busy]);
  useEffect(() => () => clearRepoStatus(root), [root]);

  // Commits that arrived since the last look, for the graph to point out.
  const [fresh, setFresh] = useState(null);
  const askedRef = useRef(`${limitRef.current} ${filterKey}`); // what the shown snapshot was asked for
  useEffect(() => {
    if (!fresh) return undefined;
    const t = setTimeout(() => setFresh(null), TINT_MS);
    return () => clearTimeout(t);
  }, [fresh]);

  const liveRef = useRef(false); // the repository has been drawn, so what comes up now is news
  useEffect(() => {
    if (snap) liveRef.current = true;
  }, [snap]);

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    const asked = `${limitRef.current} ${JSON.stringify(filterRef.current)}`;
    try {
      const had = snapRef.current;
      const s = nextSnapshot(had, await git.snapshot(root, limitRef.current, filterRef.current || {}, had && had.history));
      if (seq !== seqRef.current) return;
      // more history or other branches coming into view isn't news
      const came = had && had.commits !== s.commits && asked === askedRef.current ? newCommits(had.commits, s.commits) : [];
      askedRef.current = asked;
      if (came.length) setFresh((f) => addFresh(f || new Map(), came, Date.now()));
      snapRef.current = s;
      setSnap(s);
      setSelection((sel) => sel || firstSelection(s));
      setLoadError(null);
      setVersion((v) => v + 1);
    } catch (e) {
      if (seq === seqRef.current) setLoadError(e);
    }
  }, [root]);

  const setBusy = useCallback((b) => {
    busyRef.current = b;
    setBusyState(b);
  }, []);

  useEffect(() => {
    limitRef.current = limit;
    refresh();
  }, [limit, refresh, filterKey]);

  useEffect(() => {
    app.watch(root);
    app.setTitle(`${basename(root)} — Burl`);
    const offs = [
      on('repo:changed', () => {
        if (!busyRef.current) refresh();
      }),
      on('window:focus', () => {
        if (!busyRef.current) refresh();
      }),
    ];
    return () => {
      offs.forEach((f) => f());
      app.unwatch();
    };
  }, [root, refresh]);

  const hasWip = !!snap && (snap.status.staged.length + snap.status.unstaged.length + snap.status.conflicted.length > 0 || !!snap.state);

  // Pick a sensible selection after each refresh (and drop commits that were rewritten away).
  const knownRef = useRef(remembered ? new Set(remembered.snap.commits.map((c) => c.hash)) : null);
  useEffect(() => {
    if (!snap) return;
    const known = new Set(snap.commits.map((c) => c.hash));
    const prev = knownRef.current;
    knownRef.current = known;
    const gone = (h) => !!h && !!prev && prev.has(h) && !known.has(h);
    const fallback = () => (hasWip || !snap.head ? { type: 'wip' } : { type: 'commit', hash: snap.head });
    setSelection((sel) => {
      if (!sel) return fallback();
      if (sel.type === 'wip' && !hasWip && snap.head) return { type: 'commit', hash: snap.head };
      if (sel.type === 'commit' && gone(sel.hash)) return fallback();
      if (sel.type === 'compare' && (gone(sel.a) || gone(sel.b))) return fallback();
      if (sel.type === 'commits') {
        const left = sel.hashes.filter((h) => known.has(h));
        if (left.length === sel.hashes.length) return sel;
        if (left.length === 0) return fallback();
        if (left.length === 1) return { type: 'commit', hash: left[0] };
        return { ...sel, hashes: left, focus: left.includes(sel.focus) ? sel.focus : left[0], anchor: left.includes(sel.anchor) ? sel.anchor : left[0] };
      }
      return sel;
    });
  }, [snap, hasWip]);

  // Choices made in a conflicted file are kept while it's conflicted.
  useEffect(() => {
    if (snap) pruneWork(root, snap.status.conflicted.map((f) => f.path));
  }, [root, snap]);

  // The files around the open one, in the order their panel shows them.
  const [siblings, setSiblings] = useState([]);
  const same = (a, b) => a.kind === b.kind && a.path === b.path && (a.hash || null) === (b.hash || null) && (a.base || null) === (b.base || null);
  const placeNow = diffSpec ? siblings.findIndex((x) => same(x, diffSpec)) : -1;
  const place = placeNow < 0 ? null : { index: placeNow, count: siblings.length };
  /** Opens the file before or after. `through`: on to its nearest change, not its top. */
  const moveFile = (step, through = false) => {
    const next = placeNow < 0 ? null : siblings[placeNow + step];
    if (next) return setDiffSpec({ ...next, at: through ? (step > 0 ? 'first' : 'last') : undefined });
    if (diffSpec) return ui.toast(through ? (step > 0 ? 'That was the last change.' : 'That was the first change.') : step > 0 ? 'That was the last file.' : 'That was the first file.');
    // nothing open yet: start with the first change there is
    const st = snapRef.current && selection?.type === 'wip' ? snapRef.current.status : null;
    const [kind, f] = !st ? [] : st.conflicted.length ? ['conflict', st.conflicted[0]] : st.unstaged.length ? ['unstaged', st.unstaged[0]] : ['staged', st.staged[0]];
    if (f) setDiffSpec({ kind, path: f.path, origPath: f.origPath, status: f.status, untracked: f.status === '?' });
    return undefined;
  };
  const diffOpen = useRef(false);
  diffOpen.current = !!diffSpec;
  const moveFileRef = useRef(null);
  moveFileRef.current = moveFile;

  // Keep an open working-copy diff pointed at the right list after staging etc.
  useEffect(() => {
    if (!snap || !diffSpec || diffSpec.kind === 'commit' || diffSpec.kind === 'worktree') return;
    const find = (list) => list.find((f) => f.path === diffSpec.path);
    const lists = { unstaged: snap.status.unstaged, staged: snap.status.staged, conflict: snap.status.conflicted };
    if (find(lists[diffSpec.kind])) return;
    const st = find(snap.status.staged);
    const un = find(snap.status.unstaged);
    // Staged: on to the next file that isn't, in the order they were.
    if (diffSpec.kind === 'unstaged' && st) {
      const next = nextFile(siblings.filter((x) => x.kind === 'unstaged').map((x) => x.path), snap.status.unstaged.map((f) => f.path), diffSpec.path);
      const f = next && snap.status.unstaged.find((x) => x.path === next);
      if (f) return setDiffSpec({ kind: 'unstaged', path: f.path, status: f.status, untracked: f.status === '?' });
    }
    if ((diffSpec.kind === 'unstaged' || diffSpec.kind === 'conflict') && st) {
      setDiffSpec({ kind: 'staged', path: st.path, origPath: st.origPath, status: st.status });
    } else if ((diffSpec.kind === 'staged' || diffSpec.kind === 'conflict') && un) {
      setDiffSpec({ kind: 'unstaged', path: un.path, status: un.status, untracked: un.status === '?' });
    } else {
      setDiffSpec(null);
    }
  }, [snap]); // eslint-disable-line react-hooks/exhaustive-deps

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const ctxRef = useRef(null);
  ctxRef.current = {
    root,
    get snap() {
      return snapRef.current;
    },
    get settings() {
      return settingsRef.current;
    },
    refresh,
    busyRef,
    setBusy,
    selectWip: () => {
      setSelection({ type: 'wip' });
    },
    select: (sel) => {
      if (settingsRef.current.panelCollapsed) updateSettings({ panelCollapsed: false });
      setDiffSpec(null);
      setSelection(sel);
    },
    selectCommit: (hash) => selectCommitRef.current(hash),
    openView: (v) => {
      setDiffSpec(null);
      setView(v);
    },
    openPath: (p) => onOpenPath(p),
    openConflict: (path) => {
      setSelection({ type: 'wip' });
      setDiffSpec({ kind: 'conflict', path, status: 'U' });
    },
    updateSettings,
    setBisectMessage,
  };
  const actions = useMemo(() => createActions(() => ctxRef.current), []);

  // Picking a commit or the working changes brings the details panel back if it was folded away.
  const revealPanel = useCallback(() => {
    if (settingsRef.current.panelCollapsed) updateSettings({ panelCollapsed: false });
  }, [updateSettings]);

  const selectCommitRef = useRef(null);
  const selectCommit = useCallback((hash, scroll = true) => {
    revealPanel();
    setSelection((sel) => {
      if (!(sel && sel.type === 'commit' && sel.hash === hash)) setDiffSpec(null);
      return { type: 'commit', hash };
    });
    if (scroll) setScrollTarget({ hash, n: Date.now() });
  }, [revealPanel]);
  selectCommitRef.current = selectCommit;

  // Return on a commit goes on to its files, showing the details if they're hidden.
  const openDetails = useCallback(() => {
    revealPanel();
    setTimeout(() => repoRef.current?.querySelector('.detail-card [data-list]')?.focus(), 30);
  }, [revealPanel]);

  const selectCommits = useCallback((hashes, focus, anchor) => {
    revealPanel();
    setDiffSpec(null);
    setSelection({ type: 'commits', hashes, focus: focus || hashes[0], anchor: anchor || hashes[0] });
  }, [revealPanel]);

  // Esc leaves a multi-selection or comparison (but not while a dialog, menu or text field has it).
  useEffect(() => {
    if (!selection || (selection.type !== 'commits' && selection.type !== 'compare')) return;
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('.modal-backdrop, .popover')) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (diffSpec) return; // the first Esc closes the open diff
      setSelection(selection.type === 'commits' ? { type: 'commit', hash: selection.focus } : selection.b ? { type: 'commit', hash: selection.b } : { type: 'commit', hash: selection.a });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selection, diffSpec]);

  const selectWip = useCallback(() => {
    revealPanel();
    setSelection((sel) => {
      if (!(sel && sel.type === 'wip')) setDiffSpec(null);
      return { type: 'wip' };
    });
  }, [revealPanel]);

  useEffect(
    () =>
      bus.on('menu', (id) => {
        switch (id) {
          case 'refresh':
            return refresh();
          case 'fetch':
            return actions.fetch();
          case 'pull':
            return actions.pull();
          case 'push':
            return actions.push();
          case 'branch':
            return actions.createBranch();
          case 'stash':
            return actions.stash();
          case 'pop':
            return actions.pop();
          case 'stage-all':
            return actions.stageAll();
          case 'commit':
            return bus.emit('commit-now');
          case 'commit-push':
            return bus.emit('commit-now', true);
          case 'next-change':
          case 'prev-change':
          case 'next-file':
          case 'prev-file': {
            const step = id.startsWith('next') ? 1 : -1;
            if (document.querySelector('.modal-backdrop')) return undefined;
            // in a text field ⌥↓ and ⌥↑ go through the text, as they do everywhere
            if (/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName)) return void window.getSelection().modify('move', step > 0 ? 'forward' : 'backward', 'paragraphboundary');
            return id.endsWith('file') || !diffOpen.current ? moveFileRef.current(step) : bus.emit('diff-move', step);
          }
          case 'terminal':
            return app.openTerminal(root);
          case 'finder':
            return app.reveal(root);
          case 'find':
            setDiffSpec(null);
            return setTimeout(() => bus.emit('focus-search'), 0);
          case 'show-wip':
            return selectWip();
          case 'jump-head':
            return snapRef.current && snapRef.current.head && selectCommit(snapRef.current.head);
          case 'stash-message':
            return actions.stashWithMessage();
          case 'editor':
            return bus.emit('open-editor');
          case 'toggle-terminal':
            return toggleTerminal(root);
          case 'new-terminal':
            setTerminalOpen(root, true);
            return createSession(root, null).catch((e) => ui.error('Couldn’t start a terminal', e));
          case 'toggle-panel':
            return updateSettings({ panelCollapsed: !settingsRef.current.panelCollapsed });
          case 'reflog':
            return actions.showReflog();
          case 'search':
            return actions.searchHistory();
          case 'undo-action':
            return actions.undo();
          case 'apply-patch':
            return actions.applyPatchFile();
          case 'worktree-add':
            return actions.worktreeAdd();
          case 'submodule-update':
            return snapRef.current && snapRef.current.submodules.length ? actions.submoduleUpdate() : ui.toast('This repository has no submodules.');
          case 'lfs-pull':
            return snapRef.current && snapRef.current.lfs.used ? actions.lfsPull() : ui.toast('This repository doesn’t use Git LFS.');
        }
      }),
    [actions, refresh, root, selectWip, selectCommit],
  );

  // Background auto-fetch keeps ahead/behind counts fresh. It never prompts.
  useEffect(() => {
    const mins = Number(settings.autoFetch) || 0;
    if (!mins) return undefined;
    const tick = async () => {
      const s = snapRef.current;
      if (!s || !s.remotes.length || busyRef.current || document.hidden) return;
      const job = startJob(`Fetching ${basename(root)}`);
      try {
        await git.fetch(root, { background: true });
        if (!busyRef.current) refresh();
      } catch {}
      job.done();
    };
    const first = setTimeout(tick, 4000);
    const timer = setInterval(tick, mins * 60e3);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [settings.autoFetch, root, refresh]);

  // Expose this repo to the command palette.
  useEffect(() => {
    current.repo = { root, actions, selectCommit, selectWip, refresh, getSnap: () => snapRef.current };
    return () => {
      if (current.repo && current.repo.root === root) current.repo = null;
    };
  }, [root, actions, selectCommit, selectWip, refresh]);

  const { commits, refs, head: headAt, branch: onBranch } = snap || {};

  // Ask for profile pictures of authors we haven't seen yet in this repo.
  useEffect(() => {
    if (!snap || settings.avatars === false) return;
    const emails = takeUnrequested(root, new Set(commits.map((c) => c.email)));
    if (emails.length) app.avatars(root, emails).then(setAvatars).catch(() => {});
  }, [commits, settings.avatars, root]); // eslint-disable-line react-hooks/exhaustive-deps

  // Only what each needs: saving a file changes the status, not the graph.
  const layout = useMemo(() => (commits ? computeLayout(commits, { wip: hasWip, head: headAt }) : null), [commits, hasWip, headAt]);
  const refMap = useMemo(() => buildRefMap(snap), [refs, headAt, onBranch]); // eslint-disable-line react-hooks/exhaustive-deps
  const lanes = LANE_COLORS.join(' '); // a theme brings its own
  const colorOf = useCallback(
    (hash) => {
      const i = layout ? layout.index.get(hash) : null;
      return i == null ? null : laneColor(layout.rows[i].color);
    },
    [layout, lanes], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const loadMore = useCallback(() => {
    const s = snapRef.current;
    if (s && s.commits.length >= s.limit) setLimit((l) => (l === s.limit ? l + PAGE : l));
  }, []);

  const repoRef = useRef(null);
  const getSnap = useCallback(() => snapRef.current, []);
  useRefDrag(repoRef, !!snap, getSnap, actions, root);

  const sidebarWidth = sideWidthOf(settings);
  const panelCollapsed = !!settings.panelCollapsed;
  // The same cards whether the repository has loaded or not, so nothing jumps when it arrives.
  const frame = (side, main, detail) => (
    <div className="repo" ref={repoRef}>
      <Frame
        side={
          <>
            {sideTop}
            {side}
          </>
        }
        main={
          <>
            {tabs}
            {main}
          </>
        }
        sideWidth={sidebarWidth}
        onSideWidth={(w) => updateSettings({ sidebarWidth: w })}
        detail={{
          width: Number(settings.panelWidth) || 360,
          collapsed: panelCollapsed,
          onWidth: (w) => updateSettings({ panelWidth: w }),
          onCollapse: (c) => updateSettings({ panelCollapsed: c }),
          content: detail,
        }}
      />
    </div>
  );

  if (!snap) {
    if (loadError) {
      return frame(
        null,
        <div className="center-message">
          <Icon name="alert" size={28} />
          <h2>Couldn’t open {basename(root)}</h2>
          <p>{loadError.message}</p>
          <p className="dim">{root}</p>
          <div className="row-gap">
            <button className="btn" onClick={refresh}>Try again</button>
            <button className="btn primary" onClick={onCloseTab}>Close tab</button>
          </div>
        </div>,
        null,
      );
    }
    return frame(
      null,
      <>
        <ToolbarGhost />
        <div className="center-message loading-soft">
          <Spinner size={22} />
        </div>
      </>,
      null,
    );
  }

  const terminalOpen = termState(root).open;

  const toolbar = (
    <Toolbar
      root={root}
      snap={snap}
      busy={busy}
      actions={actions}
      settings={settings}
      updateSettings={updateSettings}
    />
  );
  const banners = (
    <>
      {snap.state && <OpBanner snap={snap} actions={actions} live={liveRef.current} />}
      {snap.bisect && <BisectBanner key={bisectFound(snap, bisectMessage) ? 'found' : 'looking'} snap={snap} message={bisectMessage} actions={actions} live={liveRef.current} />}
      {snap.lfs && snap.lfs.used && !snap.lfs.installed && (
        <NoticeBanner live={liveRef.current} icon="box" action={<button className="btn btn-sm" onClick={() => app.openExternal('https://git-lfs.com')}>Get Git LFS</button>}>
          <b>This repository stores large files with Git LFS, which isn’t installed.</b> You’ll see small pointer files instead of the real ones. Install it{isMac ? <> (<span className="mono">brew install git-lfs</span>)</> : ''}, then pull.
        </NoticeBanner>
      )}
      {snap.filtered && (
        <NoticeBanner live={liveRef.current} icon="filter" action={<button className="btn btn-sm" onClick={() => actions.setGraphFilter({ hide: [], solo: [] })}>Show all branches</button>}>
          {filter && filter.solo && filter.solo.length ? (
            <>
              <b>Soloing {filter.solo.map((r) => r.replace(/^refs\/(heads|remotes)\//, '')).join(', ')}.</b> Other branches are hidden from the graph.
            </>
          ) : (
            <>
              <b>{filter.hide.length} branch{filter.hide.length === 1 ? ' is' : 'es are'} hidden</b> from the graph.
            </>
          )}
        </NoticeBanner>
      )}
    </>
  );

  return frame(
    <Sidebar snap={snap} actions={actions} selection={selection} onSelectCommit={selectCommit} colorOf={colorOf} filterKey={filterKey} minute={Math.floor(Date.now() / 60e3)} />,
    <>
      {toolbar}
      {banners}
          <div className="center-main">
          <Graph
            onOpenDetails={openDetails}
            scrollKey={root}
            snap={snap}
            layout={layout}
            refMap={refMap}
            selection={selection}
            onSelectCommit={selectCommit}
            onSelectCommits={selectCommits}
            onSelectWip={selectWip}
            actions={actions}
            scrollTarget={scrollTarget}
            onLoadMore={loadMore}
            hidden={!!diffSpec || !!view}
            fresh={fresh}
            settings={settings}
            updateSettings={updateSettings}
          />
          {view && !diffSpec && view.type === 'history' && (
            <FileHistoryView
              root={root}
              path={view.path}
              version={version}
              mode={settings.diffMode}
              setMode={(m) => updateSettings({ diffMode: m })}
              actions={actions}
              onClose={() => setView(null)}
              onSelectCommit={selectCommit}
              onBlame={(path, rev) => setView({ type: 'blame', path, rev })}
            />
          )}
          {view && !diffSpec && view.type === 'blame' && (
            <BlameView root={root} path={view.path} rev={view.rev} onClose={() => setView(null)} onSelectCommit={(h) => selectCommit(h, false)} onHistory={(path) => setView({ type: 'history', path })} />
          )}
          {view && !diffSpec && view.type === 'tree' && (
            <TreeView root={root} rev={view.rev} onClose={() => setView(null)} onHistory={(path) => setView({ type: 'history', path })} onBlame={(path, rev) => setView({ type: 'blame', path, rev })} />
          )}
          {diffSpec && (
            <DiffView
              root={root}
              spec={diffSpec}
              version={version}
              mode={settings.diffMode}
              setMode={(m) => updateSettings({ diffMode: m })}
              onClose={() => setDiffSpec(null)}
              actions={actions}
              place={place}
              onMoveFile={moveFile}
              wrap={settings.wrapLines !== false}
              setWrap={(v) => updateSettings({ wrapLines: v })}
              tipSeen={!!settings.knowsLines}
              onTipSeen={() => updateSettings({ knowsLines: true })}
              ignoreWhitespace={!!settings.ignoreWhitespace}
              setIgnoreWhitespace={(v) => updateSettings({ ignoreWhitespace: v })}
              onHistory={(path) => {
                setDiffSpec(null);
                setView({ type: 'history', path });
              }}
              onBlame={(path, rev) => {
                setDiffSpec(null);
                setView({ type: 'blame', path, rev });
              }}
            />
          )}
          </div>
          {terminalOpen && (
            <TerminalPanel root={root} height={clamp(settings.terminalHeight || 260, 110, 2000)} setHeight={(h) => updateSettings({ terminalHeight: h })} />
          )}
    </>,
    <>
      <PanelFold onClick={() => updateSettings({ panelCollapsed: true })} />
            {selection?.type === 'wip' && (
              <WipPanel
                root={root}
                snap={snap}
                actions={actions}
                diffSpec={diffSpec}
                openDiff={setDiffSpec}
                setSiblings={setSiblings}
                asFolders={!!settings.filesAsFolders}
                setAsFolders={(v) => updateSettings({ filesAsFolders: v })}
                commitHeight={settings.commitBoxHeight}
                setCommitHeight={(h) => updateSettings({ commitBoxHeight: h })}
              />
            )}
            {selection?.type === 'commit' && (
              <CommitPanel root={root} hash={selection.hash} snap={snap} actions={actions} diffSpec={diffSpec} openDiff={setDiffSpec} setSiblings={setSiblings} onSelectCommit={selectCommit} />
            )}
            {selection?.type === 'commits' && (
              <MultiPanel
                snap={snap}
                hashes={selection.hashes}
                actions={actions}
                onSelectCommit={selectCommit}
                onClear={() => setSelection({ type: 'commit', hash: selection.focus })}
              />
            )}
            {selection?.type === 'compare' && (
              <ComparePanel
                root={root}
                snap={snap}
                a={selection.a}
                b={selection.b}
                version={version}
                diffSpec={diffSpec}
                openDiff={setDiffSpec}
                setSiblings={setSiblings}
                onSelectCommit={selectCommit}
                onSwap={() => {
                  setDiffSpec(null);
                  setSelection({ type: 'compare', a: selection.b, b: selection.a });
                }}
                onClear={() => {
                  setDiffSpec(null);
                  setSelection({ type: 'commit', hash: selection.b || selection.a });
                }}
              />
            )}
    </>,
  );
}
