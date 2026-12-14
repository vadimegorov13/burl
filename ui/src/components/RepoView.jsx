import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { git, app, on, bus, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { createActions, journalFor, onJournal } from '../actions.js';
import { setAvatars, takeUnrequested } from '../avatars.js';
import { computeLayout } from '../lib/graphLayout.js';
import { buildRefMap } from '../lib/refs.js';
import { basename, shortHash, laneColor } from '../lib/format.js';
import { Icon, Resizer, Spinner } from './common.jsx';
import { Popover, SearchList } from './Dropdown.jsx';
import RepoChooser from './RepoChooser.jsx';
import TerminalPanel, { useTerminals } from './TerminalPanel.jsx';
import { stateFor as termState, toggle as toggleTerminal, setOpen as setTerminalOpen, createSession, typeText } from '../terminals.js';
import { installPointerDrag } from '../lib/pointerDrag.js';
import { sourceFromKey, targetFromKey, canDrop, dropHint, textFor, shellQuote } from '../lib/refDrop.js';
import { current } from '../current.js';
import { setRepoStatus, clearRepoStatus, summarize } from '../status.js';
import Sidebar from './Sidebar.jsx';
import Graph from './Graph.jsx';
import WipPanel from './WipPanel.jsx';
import CommitPanel from './CommitPanel.jsx';
import { MultiPanel, ComparePanel } from './SelectionPanel.jsx';
import DiffView from './DiffView.jsx';
import { FileHistoryView, BlameView, TreeView } from './FileViews.jsx';
import { keys, revealLabel, terminalLabel } from '../platform.js';

const PAGE = 1500;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function TbButton({ icon, label, onClick, badge, busy, disabled, title }) {
  return (
    <button className="tb-btn" onClick={onClick} disabled={disabled} title={title || label}>
      <span className="tb-icon">
        {busy ? <Spinner size={16} /> : <Icon name={icon} size={18} />}
        {badge ? <span className="tb-badge">{badge}</span> : null}
      </span>
      <span className="tb-label">{label}</span>
    </button>
  );
}

function RepoPickerPanel({ root, settings, onOpenPath, onShowRepos, onOpenDialog, close }) {
  return (
    <RepoChooser
      settings={settings}
      current={root}
      onPick={(p) => {
        close();
        if (p !== root) onOpenPath(p);
      }}
      footer={[
        { label: 'View all repositories', icon: 'list', onClick: () => (close(), onShowRepos()) },
        { label: 'Open folder…', icon: 'folder', onClick: () => (close(), onOpenDialog()) },
      ]}
    />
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
        icon: b.isHead ? 'home' : wt.has(b.name) ? 'tree' : 'branch',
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
      onlyWhenQuery: true,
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

function EditorButton({ root, settings, updateSettings }) {
  const list = useEditorList();
  const editor = chosenEditorFrom(settings, list);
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
      const id = await popupMenu(items, anchor || btn.current);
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
      className="tb-btn"
      title={editor ? `Open in ${editor.name} (${keys('⇧⌘E')}) · change it in Settings or right-click` : 'Choose the editor or IDE to open repositories in'}
      onClick={open}
      onContextMenu={(e) => {
        e.preventDefault();
        choose(e.currentTarget);
      }}
    >
      <span className="tb-icon">{editor && editor.icon ? <img className="tb-appicon" src={editor.icon} alt="" /> : <Icon name="code" size={18} />}</span>
      <span className="tb-label">{editor ? editor.short : 'Editor'}</span>
    </button>
  );
}

function useJournal(root) {
  const [, bump] = useState(0);
  useEffect(() => onJournal((r) => r === root && bump((n) => n + 1)), [root]);
  return journalFor(root);
}

function Toolbar({ root, snap, busy, actions, onCloseTab, settings, updateSettings, onOpenPath, onShowRepos, onOpenDialog, terminalOpen }) {
  const dirty = snap.status.staged.length + snap.status.unstaged.length > 0;
  const journal = useJournal(root);
  const lastUndo = journal[journal.length - 1];
  const [open, setOpen] = useState(null);
  const repoBtn = useRef(null);
  const branchBtn = useRef(null);
  const close = useCallback(() => setOpen(null), []);
  const toggle = (which, ref) => setOpen((o) => (o && o.which === which ? null : { which, anchor: ref.current.getBoundingClientRect() }));
  const isFav = (settings.favorites || []).includes(root);
  // the status bar's branch and repository items open these pickers
  useEffect(() => bus.on('open-branch-picker', () => branchBtn.current && toggle('branch', branchBtn)), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => bus.on('open-repo-picker', () => repoBtn.current && toggle('repo', repoBtn)), []); // eslint-disable-line react-hooks/exhaustive-deps

  const repoContext = async (e) => {
    e.preventDefault();
    const id = await popupMenu([
      { id: 'finder', label: revealLabel(), icon: 'folder', hint: '⌥⌘F' },
      { id: 'terminal', label: terminalLabel(), icon: 'terminal', hint: '⌥⌘T' },
      { id: 'editor', label: 'Open in Editor', icon: 'code', hint: '⇧⌘E' },
      { id: 'copy', label: 'Copy path', icon: 'copy' },
      { type: 'separator' },
      { id: 'remote', label: 'Add remote…', icon: 'cloud' },
      { type: 'separator' },
      { id: 'close', label: 'Close tab', hint: '⌘W' },
    ]);
    if (id === 'finder') app.reveal(root);
    if (id === 'terminal') app.openTerminal(root);
    if (id === 'editor') bus.emit('open-editor');
    if (id === 'copy') app.copy(root).then(() => ui.toast('Path copied'));
    if (id === 'remote') actions.addRemote();
    if (id === 'close') onCloseTab();
  };

  return (
    <div className="toolbar">
      <div className="tb-left">
        <button
          ref={repoBtn}
          className={`tb-pick${open && open.which === 'repo' ? ' open' : ''}`}
          onClick={() => toggle('repo', repoBtn)}
          onContextMenu={repoContext}
          title={root}
        >
          <span className="tb-pick-value">
            <Icon name={isFav ? 'star' : 'folder'} size={13} className={isFav ? 'tb-fav' : 'tb-pick-icon'} />
            {basename(root)} <Icon name="chevronDown" size={11} className="tb-chev" />
          </span>
        </button>
        <Icon name="chevronRight" size={12} className="tb-crumb" />
        <button ref={branchBtn} className={`tb-pick${open && open.which === 'branch' ? ' open' : ''}`} onClick={() => toggle('branch', branchBtn)}>
          <span className="tb-pick-value">
            <Icon name="branch" size={13} className="tb-pick-icon" />
            {snap.branch || (snap.head ? `detached at ${shortHash(snap.head)}` : 'no commits yet')} <Icon name="chevronDown" size={11} className="tb-chev" />
          </span>
        </button>
        {open && open.which === 'repo' && (
          <Popover anchor={open.anchor} onClose={close} ignore={repoBtn.current} className="picker-pop" width={320}>
            <RepoPickerPanel root={root} settings={settings} onOpenPath={onOpenPath} onShowRepos={onShowRepos} onOpenDialog={onOpenDialog} close={close} />
          </Popover>
        )}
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
            title={lastUndo ? `Undo ${lastUndo.label} (${keys('⌥⌘Z')})` : 'Undo last commit (keeps the changes)'}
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
            title={snap.remotes.length ? 'Pull' : 'No remote to pull from'}
          />
          <button className="tb-caret" onClick={(e) => actions.pullMenu(e.currentTarget)} title="Pull options" disabled={!snap.remotes.length}>
            <Icon name="chevronDown" size={12} />
          </button>
        </div>
        <div className="tb-split">
          <TbButton icon="push" label="Push" badge={snap.ahead || null} busy={busy === 'Push' || busy === 'Force push'} onClick={() => actions.push()} />
          <button className="tb-caret" onClick={(e) => actions.pushMenu(e.currentTarget)} title="Push options">
            <Icon name="chevronDown" size={12} />
          </button>
        </div>
        <TbButton icon="branch" label="Branch" onClick={() => actions.createBranch()} />
        <div className="tb-split">
          <TbButton icon="stash" label="Stash" onClick={actions.stash} disabled={!dirty} />
          <button className="tb-caret" onClick={(e) => actions.stashOptionsMenu(e.currentTarget)} title="Stash options" disabled={!dirty}>
            <Icon name="chevronDown" size={12} />
          </button>
        </div>
        <TbButton icon="pop" label="Pop" onClick={() => actions.pop()} disabled={!snap.stashes.length} />
      </div>
      <div className="tb-right">
        <TbButton icon="fetch" label="Fetch" onClick={actions.fetch} busy={busy === 'Fetch'} disabled={!snap.remotes.length} />
        <EditorButton root={root} settings={settings} updateSettings={updateSettings} />
        <button className={`tb-btn${terminalOpen ? ' pressed' : ''}`} onClick={() => toggleTerminal(root)} title={`Toggle terminal (${keys('⌃`')})`}>
          <span className="tb-icon">
            <Icon name="terminal" size={18} />
          </span>
          <span className="tb-label">Terminal</span>
        </button>
      </div>
    </div>
  );
}

const OP_LABEL = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert', am: 'Applying patches' };

function OpBanner({ snap, actions }) {
  const state = snap.state;
  const conflicts = snap.status.conflicted.length;
  const label = OP_LABEL[state] || state;
  const rb = snap.rebase;
  const editing = state === 'rebase' && rb && rb.editing && !conflicts;
  const step = rb && rb.step && rb.total ? ` (step ${rb.step} of ${rb.total})` : '';
  return (
    <div className={`op-banner${editing ? ' info' : ''}`}>
      <Icon name={editing ? 'edit' : 'alert'} size={16} />
      <div className="op-text">
        <b>
          {editing ? 'Rebase paused for editing' : `${label} in progress`}
          {step}.
        </b>{' '}
        {editing
          ? 'Change files and commit, or amend this commit (Amend in the commit box), then continue.'
          : conflicts
            ? `${conflicts} conflicted file${conflicts > 1 ? 's' : ''}: open ${conflicts > 1 ? 'each' : 'it'} on the right to pick what to keep, then continue.`
            : state === 'merge'
              ? 'All conflicts are resolved. Commit the merge to finish.'
              : 'All conflicts are resolved. Continue to finish.'}
      </div>
      {(state === 'rebase' || state === 'am' || state === 'cherry-pick') && !editing && (
        <button className="btn btn-sm" onClick={actions.skip}>
          Skip {state === 'am' ? 'patch' : 'commit'}
        </button>
      )}
      <button className="btn btn-sm" onClick={actions.abort}>
        Abort
      </button>
      <button className="btn btn-sm primary" disabled={conflicts > 0} onClick={actions.continueOp}>
        {state === 'merge' ? 'Commit merge' : 'Continue'}
      </button>
    </div>
  );
}

function BisectBanner({ snap, message, actions }) {
  const b = snap.bisect;
  const found = b.firstBad || (/^([0-9a-f]{40}) is the first bad commit/m.exec(message || '') || [])[1];
  const left = (/Bisecting: (\d+) revisions? left/.exec(message || '') || [])[1];
  const steps = (/roughly (\d+) steps?/.exec(message || '') || [])[1];
  return (
    <div className={`op-banner bisect${found ? ' found' : ''}`}>
      <Icon name="target" size={16} />
      <div className="op-text">
        {found ? (
          <>
            <b>Found it.</b> <span className="mono">{shortHash(found)}</span> is the first bad commit. Stop bisecting to go back to where you were.
          </>
        ) : (
          <>
            <b>Bisecting.</b> Test the checked-out commit <span className="mono">{snap.head ? shortHash(snap.head) : ''}</span>, then mark it.
            {left != null && (left === '0' ? ' This is the last one to check.' : ` ${left} more to check after this${steps && steps !== '0' ? `, about ${steps} step${steps === '1' ? '' : 's'}` : ''}.`)}
          </>
        )}
      </div>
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

function NoticeBanner({ icon, children, action }) {
  return (
    <div className="op-banner info">
      <Icon name={icon} size={16} />
      <div className="op-text">{children}</div>
      {action}
    </div>
  );
}

export default function RepoView({ root, settings, updateSettings, onCloseTab, onOpenPath, onShowRepos, onOpenDialog, sideTop = null, tabs = null, active = true }) {
  const [snap, setSnap] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [selection, setSelection] = useState(null);
  const [diffSpec, setDiffSpec] = useState(null);
  const [busy, setBusyState] = useState(null);
  const [version, setVersion] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  const [scrollTarget, setScrollTarget] = useState(null);
  const [view, setView] = useState(null); // file history, blame or a commit's files, over the graph
  const [bisectMessage, setBisectMessage] = useState(null);
  useTerminals();
  const busyRef = useRef(null);
  const snapRef = useRef(null);
  const seqRef = useRef(0);
  const limitRef = useRef(PAGE);
  const filter = (settings.graphFilters || {})[root] || null;
  const filterKey = JSON.stringify(filter);
  const filterRef = useRef(filter);
  filterRef.current = filter;

  // The status bar (in App) shows the branch, sync state and changes of this repository.
  useEffect(() => {
    setRepoStatus(root, summarize(snap, busy && (busy.label || busy)));
  }, [root, snap, busy]);
  useEffect(() => () => clearRepoStatus(root), [root]);

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current;
    try {
      const s = await git.snapshot(root, limitRef.current, filterRef.current || {});
      if (seq !== seqRef.current) return;
      snapRef.current = s;
      setSnap(s);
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
  const knownRef = useRef(null);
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

  // Keep an open working-copy diff pointed at the right list after staging etc.
  useEffect(() => {
    if (!snap || !diffSpec || diffSpec.kind === 'commit' || diffSpec.kind === 'worktree') return;
    const find = (list) => list.find((f) => f.path === diffSpec.path);
    const lists = { unstaged: snap.status.unstaged, staged: snap.status.staged, conflict: snap.status.conflicted };
    if (find(lists[diffSpec.kind])) return;
    const st = find(snap.status.staged);
    const un = find(snap.status.unstaged);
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
          case 'toggle-sidebar':
            return updateSettings({ sidebarCollapsed: !settingsRef.current.sidebarCollapsed });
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
      try {
        await git.fetch(root, { background: true });
        if (!busyRef.current) refresh();
      } catch {}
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

  // Ask for profile pictures of authors we haven't seen yet in this repo.
  useEffect(() => {
    if (!snap || settings.avatars === false) return;
    const emails = takeUnrequested(root, new Set(snap.commits.map((c) => c.email)));
    if (emails.length) app.avatars(root, emails).then(setAvatars).catch(() => {});
  }, [snap, settings.avatars, root]);

  const layout = useMemo(() => (snap ? computeLayout(snap.commits, { wip: hasWip, head: snap.head }) : null), [snap, hasWip]);
  const refMap = useMemo(() => buildRefMap(snap), [snap]);
  const loadMore = useCallback(() => {
    const s = snapRef.current;
    if (s && s.commits.length >= s.limit) setLimit((l) => (l === s.limit ? l + PAGE : l));
  }, []);

  const repoRef = useRef(null);
  const getSnap = useCallback(() => snapRef.current, []);
  useRefDrag(repoRef, !!snap, getSnap, actions, root);

  if (!snap) {
    // While loading (or when it can't be read) the cards and tabs stay where they are.
    const shell = (content) => (
      <div className="repo">
        <div className="repo-main">
          {!settings.sidebarCollapsed && <div className="card side-card" style={{ width: clamp(settings.sidebarWidth, 170, 520) }}>{sideTop}</div>}
          <div className="center card main-card">
            {tabs}
            {content}
          </div>
        </div>
      </div>
    );
    if (loadError) {
      return shell(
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
      );
    }
    return shell(
      <div className="center-message">
        <Spinner size={22} />
      </div>,
    );
  }

  const terminalOpen = termState(root).open;
  const maxPanel = Math.max(360, (typeof window !== 'undefined' ? window.innerWidth : 1400) - 520);
  const panelWidth = clamp(settings.panelWidth, 280, maxPanel);
  const sidebarWidth = clamp(settings.sidebarWidth, 170, 520);
  const sidebarCollapsed = !!settings.sidebarCollapsed;
  const panelCollapsed = !!settings.panelCollapsed;
  const colorOf = (hash) => {
    const i = layout.index.get(hash);
    return i == null ? null : laneColor(layout.rows[i].color);
  };

  const toolbar = (
    <Toolbar
      root={root}
      snap={snap}
      busy={busy}
      actions={actions}
      onCloseTab={onCloseTab}
      settings={settings}
      updateSettings={updateSettings}
      onOpenPath={onOpenPath}
      onShowRepos={onShowRepos}
      onOpenDialog={onOpenDialog}
      terminalOpen={terminalOpen}
    />
  );
  const banners = (
    <>
      {snap.state && <OpBanner snap={snap} actions={actions} />}
      {snap.bisect && <BisectBanner snap={snap} message={bisectMessage} actions={actions} />}
      {snap.lfs && snap.lfs.used && !snap.lfs.installed && (
        <NoticeBanner icon="box" action={<button className="btn btn-sm" onClick={() => app.openExternal('https://git-lfs.com')}>Get Git LFS</button>}>
          <b>This repository stores large files with Git LFS, which isn’t installed.</b> You’ll see small pointer files instead of the real ones. Install it (<span className="mono">brew install git-lfs</span>), then pull.
        </NoticeBanner>
      )}
      {snap.filtered && (
        <NoticeBanner icon="filter" action={<button className="btn btn-sm" onClick={() => actions.setGraphFilter({ hide: [], solo: [] })}>Show all branches</button>}>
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

  return (
    <div className="repo" ref={repoRef}>
      <div className="repo-main">
        {!sidebarCollapsed && (
          <div className="card side-card" style={{ width: sidebarWidth }}>
            {sideTop}
            <Sidebar width={sidebarWidth} snap={snap} actions={actions} selection={selection} onSelectCommit={selectCommit} colorOf={colorOf} />
          </div>
        )}
        <Resizer
          side="left"
          width={sidebarWidth}
          min={170}
          max={520}
          collapsed={sidebarCollapsed}
          onChange={(w) => updateSettings({ sidebarWidth: w })}
          onCollapse={(c) => updateSettings({ sidebarCollapsed: c })}
        />
        <div className="center card main-card">
          {tabs}
          {toolbar}
          {banners}
          <div className="center-main">
          <Graph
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
        </div>
        <Resizer
          side="right"
          width={panelWidth}
          min={280}
          max={maxPanel}
          collapsed={panelCollapsed}
          onChange={(w) => updateSettings({ panelWidth: w })}
          onCollapse={(c) => updateSettings({ panelCollapsed: c })}
        />
        {!panelCollapsed && (
          <div className="panel card detail-card" style={{ width: panelWidth }}>
            <button className="panel-fold" title={`Hide details (${keys('⇧⌘J')}) · click any commit to bring it back`} onClick={() => updateSettings({ panelCollapsed: true })}>
              <Icon name="chevronRight" size={13} />
            </button>
            {selection?.type === 'wip' && (
              <WipPanel
                root={root}
                snap={snap}
                actions={actions}
                diffSpec={diffSpec}
                openDiff={setDiffSpec}
                commitHeight={settings.commitBoxHeight}
                setCommitHeight={(h) => updateSettings({ commitBoxHeight: h })}
              />
            )}
            {selection?.type === 'commit' && (
              <CommitPanel root={root} hash={selection.hash} snap={snap} actions={actions} diffSpec={diffSpec} openDiff={setDiffSpec} onSelectCommit={selectCommit} />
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
          </div>
        )}
      </div>
    </div>
  );
}
