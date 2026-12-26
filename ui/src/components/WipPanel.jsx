import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { git, bus, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { FoldArrow, Icon, PathLabel, StatusBadge } from './common.jsx';
import { inBrackets, isMod, keys } from '../platform.js';
import { emailProblem } from '../lib/names.js';
import KeyList from './KeyList.jsx';
import { STATUS_INFO, splitPath, whereAt } from '../lib/format.js';
import { filterFiles, folderRows, keepSelected, selectFile } from '../lib/fileList.js';
import { subscribeWork, workNote, workVersion } from '../lib/conflictwork.js';

const drafts = new Map(); // root -> { summary, description, amend, other, opts }

export function FileRow({ file, active, selected = active, several = false, onClick, onContextMenu, hoverAction, note, depth = null }) {
  const { dir, name } = splitPath(file.path);
  const status = (STATUS_INFO[file.status] || STATUS_INFO.M).label.toLowerCase();
  const inFolder = depth != null; // its folder's row is above it
  return (
    <div
      role={inFolder ? 'treeitem' : 'option'}
      aria-level={inFolder ? depth + 1 : undefined}
      aria-selected={!!selected}
      aria-label={[name, status, dir && `in ${dir.replace(/\/$/, '')}`, note].filter(Boolean).join(', ')}
      data-key={file.path}
      data-name={name}
      className={`file-row${active ? ' active' : ''}${selected ? ' picked' : ''}${selected && !several ? ' solo' : ''}`}
      style={inFolder ? { paddingLeft: 12 + depth * 14 } : undefined}
      title={inFolder ? file.path : undefined}
      onClick={onClick}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu && onContextMenu();
      }}
    >
      <StatusBadge status={file.status} />
      <PathLabel path={inFolder ? name : file.path} origPath={file.origPath} />
      {note && <span className="file-note">{note}</span>}
      {hoverAction && <RowButton action={hoverAction} />}
    </div>
  );
}

function RowButton({ action }) {
  return (
    <button
      data-space=""
      className={`file-action ${action.cls || ''}`}
      onClick={(e) => {
        e.stopPropagation();
        action.fn();
      }}
    >
      {action.label}
    </button>
  );
}

function FolderRow({ row, folded, onToggle, action }) {
  return (
    <div role="treeitem" aria-level={row.depth + 1} aria-expanded={!folded} aria-label={`${row.name}, ${row.files.length} file${row.files.length === 1 ? '' : 's'}`} data-key={`${row.dir}/`} data-name={row.name} className="file-row folder" style={{ paddingLeft: 12 + row.depth * 14 }} title={row.dir} onClick={onToggle}>
      <FoldArrow open={!folded} size={11} />
      <span className="folder-name">{row.name}</span>
      <span className="folder-count">{row.files.length}</span>
      <RowButton action={action} />
    </div>
  );
}

// Row metrics (match .fs-head / .file-row in styles.css). Each list scrolls on
// its own; a section never shrinks below a few rows so none can be pushed out of view.
const HEAD_H = 36;
const ROW_H = 27;
const LIST_PAD = 6;
const MIN_ROWS = 3.5;

// Long lists draw only the rows in view (and a screenful around them): a
// repository with thousands of changed files would otherwise take a moment to
// draw each time, and leave the details card empty meanwhile.
const WINDOW_FROM = 150;
const OVERSCAN = 30;

function FileList({ files, emptyText, row, label, tree, onExtend }) {
  const more = { role: tree ? 'tree' : 'listbox', onExtend, label };
  const ref = useRef(null);
  const [view, setView] = useState({ top: 0, h: 800 });
  const big = files.length > WINDOW_FROM;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!big || !el) return undefined;
    const measure = () => setView((v) => (v.top === el.scrollTop && v.h === el.clientHeight ? v : { top: el.scrollTop, h: el.clientHeight || 800 }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [big]);
  if (!big) {
    return (
      <KeyList className="fs-list" {...more}>
        {files.length === 0 && <div className="fs-empty">{emptyText}</div>}
        {files.map(row)}
      </KeyList>
    );
  }
  const first = Math.max(0, Math.floor(view.top / ROW_H) - OVERSCAN);
  const last = Math.min(files.length, Math.ceil((view.top + view.h) / ROW_H) + OVERSCAN);
  return (
    <KeyList className="fs-list" {...more} innerRef={ref} windowed onScroll={(e) => setView({ top: e.currentTarget.scrollTop, h: e.currentTarget.clientHeight || 800 })}>
      <div style={{ height: first * ROW_H }} />
      {files.slice(first, last).map(row)}
      <div style={{ height: (files.length - last) * ROW_H }} />
    </KeyList>
  );
}

const many = (n) => `${n} file${n === 1 ? '' : 's'}`;

/**
 * One list of files with its header. `all` are its files, `files` the ones the
 * filter leaves. `sel` is what's selected here; `verb` what its button does to
 * them ("Stage"), and `act(files)` does it.
 */
function FileSection({ title, kind, all, files, sel, setSel, verb, act, actAll, actions, diffSpec, openDiff, emptyText, cls, noteOf, asFolders = false, menu }) {
  const [collapsed, setCollapsed] = useState(false);
  const [folded, setFolded] = useState(() => new Set());
  const rows = useMemo(() => (asFolders ? folderRows(files, folded) : files.map((file) => ({ file }))), [asFolders, files, folded]);
  const order = useMemo(() => rows.filter((r) => r.file).map((r) => r.file.path), [rows]);
  const picked = useMemo(() => new Set(sel ? sel.paths : []), [sel]);
  const chosen = picked.size > 1 ? files.filter((f) => picked.has(f.path)) : [];
  const filtered = files.length !== all.length;

  // Equal shares, but a list never grows past its own content: short lists show
  // in full and the long ones split what's left.
  const natural = HEAD_H + Math.max(1, rows.length) * ROW_H + LIST_PAD + 1;
  const style = collapsed ? undefined : { flex: '1 1 0', maxHeight: natural, minHeight: Math.min(natural, HEAD_H + ROW_H * MIN_ROWS + LIST_PAD) };
  // a button on one of several selected files is about all of them
  const targets = (f) => (chosen.length && picked.has(f.path) ? chosen : [f]);

  const click = (e, f) => {
    const toggle = isMod(e);
    setSel(selectFile(sel, order, f.path, { toggle, range: e.shiftKey }));
    if (!toggle && !e.shiftKey) openDiff(specOf(kind, f));
  };
  // ⇧↑ ⇧↓: from the row the keys were on, selected or not
  const extend = (from, to) => setSel(selectFile(picked.has(from) ? sel : selectFile(null, order, from), order, to, { range: true }));
  const onKeyDown = (e) => {
    if (e.target.getAttribute('role') !== 'listbox' && e.target.getAttribute('role') !== 'tree') return;
    if (isMod(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a' && order.length) {
      e.preventDefault();
      setSel({ paths: files.map((f) => f.path), anchor: order[0] });
    } else if (e.key === 'Escape' && chosen.length) {
      // only the selection: the open diff stays
      e.preventDefault();
      e.stopPropagation();
      setSel(null);
    }
  };
  const label = chosen.length ? `${verb} ${chosen.length}` : filtered ? `${verb} ${files.length} shown` : `${verb} all`;

  const draw = (r) =>
    r.file ? (
      <FileRow
        key={r.file.path}
        file={r.file}
        depth={asFolders ? r.depth : null}
        active={!!diffSpec && diffSpec.kind === kind && diffSpec.path === r.file.path}
        selected={picked.has(r.file.path) || (!!diffSpec && !sel && diffSpec.kind === kind && diffSpec.path === r.file.path)}
        several={chosen.length > 0}
        onClick={(e) => click(e, r.file)}
        onContextMenu={() => {
          const them = targets(r.file);
          return them.length > 1 ? actions.filesMenu(them, kind) : actions.fileMenu(r.file, kind);
        }}
        hoverAction={{ label: targets(r.file).length > 1 ? `${verb} ${targets(r.file).length}` : verb, cls, fn: () => act(targets(r.file)) }}
        note={noteOf && noteOf(r.file)}
      />
    ) : (
      <FolderRow
        key={`${r.dir}/`}
        row={r}
        folded={folded.has(r.dir)}
        onToggle={() =>
          setFolded((s) => {
            const n = new Set(s);
            if (!n.delete(r.dir)) n.add(r.dir);
            return n;
          })
        }
        action={{ label: `${verb} ${r.files.length}`, cls, fn: () => act(r.files) }}
      />
    );

  return (
    <div className={`file-section ${kind}${collapsed ? ' collapsed' : ''}`} style={style} onKeyDown={onKeyDown}>
      <div className="fs-head">
        <button className="fs-toggle" aria-expanded={!collapsed} onClick={() => setCollapsed((c) => !c)}>
          <FoldArrow open={!collapsed} />
          <span className="fs-title">{chosen.length ? `${chosen.length} selected` : title}</span>
          {!chosen.length && <span className="fs-count">{filtered ? `${files.length} of ${all.length}` : all.length}</span>}
        </button>
        {files.length > 0 && (
          <div className="fs-actions">
            {menu && (
              <button className="icon-btn" onClick={(e) => menu(e.currentTarget, chosen)} title={`More for ${title.toLowerCase()}`} aria-label={`More for ${title.toLowerCase()}`}>
                <Icon name="more" size={14} />
              </button>
            )}
            {actAll && (
              <button className={`btn btn-xs ${cls}`} onClick={() => (chosen.length ? act(chosen) : filtered ? act(files) : actAll())}>
                {label}
              </button>
            )}
          </div>
        )}
      </div>
      {!collapsed && <FileList files={rows} tree={asFolders} onExtend={extend} label={title} emptyText={all.length ? 'No file matches the filter' : emptyText} row={draw} />}
    </div>
  );
}

// a renamed file is two paths to git
const pathsOf = (files) => files.flatMap((f) => (f.origPath ? [f.path, f.origPath] : [f.path]));
const specOf = (kind, f) => ({ kind, path: f.path, origPath: f.origPath, status: f.status, untracked: f.status === '?' });

function splitMessage(msg) {
  const lines = (msg || '').split('\n').filter((l) => !l.startsWith('#'));
  const summary = (lines[0] || '').trim();
  const description = lines.slice(1).join('\n').trim();
  return { summary, description };
}

const DESC_MIN = 56;
const FILTER_FROM = 15; // files before there's a filter
const FILES_MIN = 150; // keep at least this much room for the file lists

export default function WipPanel({ root, snap, actions, diffSpec, openDiff, setSiblings, asFolders, setAsFolders, commitHeight, setCommitHeight }) {
  const { staged, unstaged, conflicted } = snap.status;
  const draft = drafts.get(root) || { summary: '', description: '', amend: false };
  const [summary, setSummary] = useState(draft.summary);
  const [description, setDescription] = useState(draft.description);
  const [amend, setAmend] = useState(draft.amend);
  const [other, setOther] = useState(draft.other || null); // the message on the other side of Amend
  const [opts, setOpts] = useState(draft.opts || { noVerify: false, signoff: false });
  const [committing, setCommitting] = useState(false);
  useSyncExternalStore(subscribeWork, workVersion);
  const descRef = useRef(null);
  const summaryRef = useRef(null);
  useLayoutEffect(() => {
    const el = summaryRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const line = parseFloat(getComputedStyle(el).lineHeight) || 18;
    el.style.height = `${Math.min(el.scrollHeight + 2, Math.round(line * 2 + 18))}px`;
  });
  const panelRef = useRef(null);
  const boxRef = useRef(null);
  const [boxH, setBoxH] = useState(commitHeight || null);
  const [dragging, setDragging] = useState(false);
  useEffect(() => setBoxH(commitHeight || null), [commitHeight]);

  // Drag the line above "Commit" to make the message area taller; the description grows with it.
  const startResize = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const box = boxRef.current;
    const panel = panelRef.current;
    if (!box || !panel) return;
    const startY = e.clientY;
    const startH = box.getBoundingClientRect().height;
    const descH = descRef.current ? descRef.current.getBoundingClientRect().height : DESC_MIN;
    const min = Math.round(startH - (descH - DESC_MIN));
    // leave the file lists at least their minimum sizes
    const files = panel.querySelector('.wip-files');
    let need = 0;
    for (const el of files ? files.children : []) {
      need += el.classList.contains('collapsed') ? el.getBoundingClientRect().height : parseFloat(getComputedStyle(el).minHeight) || 0;
    }
    const room = files ? files.clientHeight - Math.max(need, FILES_MIN) : 0;
    const max = Math.max(min, Math.min(startH + room, panel.clientHeight - 200));
    let h = startH;
    const move = (ev) => {
      h = Math.round(Math.max(min, Math.min(max, startH - (ev.clientY - startY))));
      setBoxH(h);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing-v');
      setDragging(false);
      setCommitHeight && setCommitHeight(h);
    };
    document.body.classList.add('resizing-v');
    setDragging(true);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const resetSize = () => {
    setBoxH(null);
    setCommitHeight && setCommitHeight(null);
  };

  // One list at a time has a selection.
  const [picked, setPicked] = useState(null); // { kind, paths, anchor }
  const [query, setQuery] = useState('');
  const lists = useMemo(() => {
    const show = (l) => filterFiles(l, query);
    return { conflict: show(conflicted), unstaged: show(unstaged), staged: show(staged) };
  }, [snap.status, query]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!picked) return;
    const kept = keepSelected(picked, lists[picked.kind].map((f) => f.path));
    if (kept !== picked) setPicked(kept && { ...kept, kind: picked.kind });
  }, [lists]); // eslint-disable-line react-hooks/exhaustive-deps
  const section = (kind) => ({
    kind,
    files: lists[kind],
    sel: picked && picked.kind === kind ? picked : null,
    setSel: (s) => setPicked(s && { ...s, kind }),
    actions,
    diffSpec,
    openDiff,
  });

  // What "next file" goes through: the list the open file is in, as it's shown.
  const kind = diffSpec && lists[diffSpec.kind] ? diffSpec.kind : null;
  useEffect(() => {
    if (!kind) return;
    const files = asFolders && kind !== 'conflict' ? folderRows(lists[kind]).filter((x) => x.file).map((x) => x.file) : lists[kind];
    setSiblings(files.map((f) => specOf(kind, f)));
  }, [kind, lists, asFolders]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = new Set([...staged, ...unstaged, ...conflicted].map((f) => f.path)).size;

  useEffect(() => {
    drafts.set(root, { summary, description, amend, other, opts });
  }, [root, summary, description, amend, other, opts]);

  // Pre-fill the message git prepared for a merge / cherry-pick / revert.
  // When the operation ends some other way (Commit merge in the banner, Abort), that prefilled text goes too.
  const prefilled = useRef(null);
  useEffect(() => {
    if (snap.mergeMessage && !summary) {
      const m = splitMessage(snap.mergeMessage);
      setSummary(m.summary);
      setDescription(m.description);
      prefilled.current = m.summary;
    } else if (!snap.mergeMessage && prefilled.current != null) {
      if (summary === prefilled.current) {
        setSummary('');
        setDescription('');
      }
      prefilled.current = null;
    }
  }, [snap.mergeMessage]); // eslint-disable-line react-hooks/exhaustive-deps

  // Amend has its own message: ticking brings up the last commit's, unticking what was there before.
  const toggleAmend = async (on) => {
    const mine = { summary, description };
    setAmend(on);
    if (on && !other && summary.trim()) return; // a message is typed already: it replaces the last one
    let next = other;
    if (on && !next) next = await git.lastMessage(root).then(splitMessage, () => null);
    if (!next) return;
    setOther(mine);
    setSummary(next.summary);
    setDescription(next.description);
  };

  const mergeReady = snap.state === 'merge' && conflicted.length === 0;
  // A rebase commits by itself when it goes on, so the commit box would only be in the way.
  const goesOn = (snap.state === 'rebase' || snap.state === 'am') && !snap.rebase?.editing && (conflicted.length > 0 || snap.resolved > 0);
  const canCommit = !committing && !goesOn && conflicted.length === 0 && summary.trim().length > 0 && (staged.length > 0 || amend || mergeReady);

  let label;
  if (conflicted.length) label = 'Resolve conflicts to commit';
  else if (!staged.length && !amend && !mergeReady) label = unstaged.length ? 'Stage files to commit' : 'Nothing to commit';
  else if (!summary.trim()) label = 'Type a commit summary';
  else if (amend) label = 'Amend previous commit';
  else if (snap.state === 'merge') label = 'Commit merge';
  else label = `Commit changes to ${staged.length} file${staged.length === 1 ? '' : 's'}`;

  // On a branch, there's somewhere to push to (or Burl asks).
  const canPush = canCommit && !!snap.branch && !snap.state;

  const doCommit = async (thenPush = false) => {
    if (!canCommit) {
      if (!staged.length && unstaged.length && !amend) ui.toast(`Stage some changes first${keys('⇧⌘A') ? ` (${keys('⇧⌘A')} stages everything)` : ''}.`);
      return;
    }
    setCommitting(true);
    const msg = summary.trim() + (description.trim() ? `\n\n${description.trim()}` : '');
    const ok = await actions.commit(msg, amend, { noVerify: opts.noVerify, signoff: opts.signoff });
    setCommitting(false);
    if (ok) {
      setOther(null);
      setSummary('');
      setDescription('');
      setAmend(false);
      setOpts((o) => ({ ...o, noVerify: false }));
      drafts.delete(root);
      // when the server says no, the commit stays and the question is about the push
      if (thenPush && canPush) await actions.push();
    }
  };

  // Co-authors from this repository's history, most recent first.
  const addCoAuthor = async (anchor) => {
    const seen = new Map();
    for (const c of snap.commits) {
      const k = c.email.toLowerCase();
      if (!seen.has(k) && c.email) seen.set(k, { name: c.author, email: c.email });
      if (seen.size > 40) break;
    }
    const people = [...seen.values()];
    const id = await popupMenu(
      [
        { header: true, label: 'Add a co-author' },
        ...people.slice(0, 15).map((p, i) => ({ id: `p${i}`, label: p.name, hint: p.email })),
        { type: 'separator' },
        { id: 'other', label: 'Someone else…', icon: 'user' },
      ],
      anchor,
    );
    let who = null;
    if (id && id.startsWith('p')) who = people[Number(id.slice(1))];
    if (id === 'other') {
      const v = await ui.prompt({ title: 'Add a co-author', fields: [{ name: 'name', label: 'Name', autofocus: true, required: true }, { name: 'email', label: 'Email', required: true, validate: emailProblem }], confirmLabel: 'Add' });
      if (v && v.name.trim() && v.email.trim()) who = { name: v.name.trim(), email: v.email.trim() };
    }
    if (!who) return;
    const line = `Co-authored-by: ${who.name} <${who.email}>`;
    setDescription((d) => (d.includes(line) ? d : `${d.replace(/\s+$/, '')}${d.trim() ? (/(^|\n)[\w-]+: .+$/.test(d.trim()) ? '\n' : '\n\n') : ''}${line}`));
  };

  // Rare and destructive things are in a menu with their names instead of a bin beside "Stage all".
  const sectionMenu = (kind) => async (anchor, chosen) => {
    const n = chosen.length;
    const id = await popupMenu(
      [
        { id: 'folders', label: 'Show as folders', checked: asFolders },
        ...(n || lists[kind].length > 1 ? [{ id: 'select', label: n ? 'Select none' : 'Select all', hint: n ? undefined : '⌘A' }] : []),
        { type: 'separator' },
        ...(n ? [{ id: 'stash', label: `Stash ${many(n)}`, icon: 'stash' }] : []),
        ...(kind === 'unstaged' ? [n ? { id: 'discard-some', label: `Discard changes to ${many(n)}…`, icon: 'trash', danger: true } : { id: 'discard', label: 'Discard all changes…', icon: 'trash', danger: true }] : []),
      ],
      anchor,
    );
    if (id === 'folders') return setAsFolders(!asFolders);
    if (id === 'select') return setPicked(n ? null : { kind, paths: lists[kind].map((f) => f.path), anchor: lists[kind][0].path });
    if (id === 'stash') return actions.stashFiles(pathsOf(chosen));
    if (id === 'discard-some') return actions.discard(chosen);
    if (id === 'discard') return actions.discardAll();
  };

  const commitMenu = async (anchor) => {
    const id = await popupMenu(
      [
        { id: 'commit', label: amend ? 'Amend' : 'Commit', hint: '⌘↩', icon: 'commit' },
        { id: 'push', label: amend ? 'Amend and push' : 'Commit and push', hint: '⇧⌘↩', icon: 'push', enabled: canPush },
      ],
      anchor,
    );
    if (id === 'commit') return doCommit();
    if (id === 'push') return doCommit(true);
  };

  const optionsMenu = async (anchor) => {
    const id = await popupMenu(
      [
        { id: 'coauthor', label: 'Add co-author…', icon: 'user' },
        { type: 'separator' },
        { id: 'signoff', label: 'Add “Signed-off-by”', checked: opts.signoff },
        { id: 'noverify', label: 'Skip commit hooks (--no-verify)', checked: opts.noVerify },
      ],
      anchor,
    );
    if (id === 'coauthor') return addCoAuthor(anchor);
    if (id === 'signoff') setOpts((o) => ({ ...o, signoff: !o.signoff }));
    if (id === 'noverify') setOpts((o) => ({ ...o, noVerify: !o.noVerify }));
  };

  const commitRef = useRef(doCommit);
  commitRef.current = doCommit;
  useEffect(() => bus.on('commit-now', (thenPush) => commitRef.current(!!thenPush)), []);

  const onKey = (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      doCommit(e.shiftKey && canPush);
    }
  };

  return (
    <div className="wip-panel" ref={panelRef}>
      <div className="panel-header">
        <div className="ph-title">
          {total ? `${total} file change${total === 1 ? '' : 's'}` : 'No changes'}
          {snap.branch ? ' on' : ''}
          <span className="branch-chip">
            <Icon name="branch" size={11} />
            <span>{whereAt(snap)}</span>
          </span>
        </div>
      </div>
      {(total >= FILTER_FROM || query) && (
        <div className="sb-filter wip-filter">
          <Icon name="search" size={12} />
          <input value={query} placeholder={`Filter ${total} files`} aria-label="Filter the changed files" spellCheck={false} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
            if (e.key !== 'Escape' || !query) return;
            e.preventDefault();
            e.stopPropagation();
            setQuery('');
          }} />
          {query && (
            <button className="icon-btn" onClick={() => setQuery('')} title="Clear the filter">
              <Icon name="x" size={11} />
            </button>
          )}
        </div>
      )}
      <div className="wip-files">
        {conflicted.length > 0 && (
          <FileSection {...section('conflict')} title="Conflicts" all={conflicted} verb="Mark resolved" cls="stage" act={(files) => files.reduce((p, f) => p.then(() => actions.resolve(f.path, null)), Promise.resolve())} noteOf={(f) => workNote(root, f.path)} />
        )}
        <FileSection {...section('unstaged')} title="Unstaged files" all={unstaged} emptyText="Nothing to stage" verb="Stage" cls="stage" act={(files) => actions.stage(files.map((f) => f.path))} actAll={actions.stageAll} asFolders={asFolders} menu={sectionMenu('unstaged')} />
        <FileSection {...section('staged')} title="Staged files" all={staged} emptyText="Stage files to include them in your commit" verb="Unstage" cls="unstage" act={(files) => actions.unstage(pathsOf(files))} actAll={actions.unstageAll} asFolders={asFolders} menu={sectionMenu('staged')} />
      </div>
      {goesOn ? (
        <p className="commit-wait">
          {conflicted.length ? `Resolve ${conflicted.length} file${conflicted.length === 1 ? '' : 's'}, then press Continue above the graph.` : 'Everything is resolved. Press Continue above the graph.'}
        </p>
      ) : (
      <div className={`commit-box${boxH ? ' sized' : ''}`} ref={boxRef} style={boxH ? { height: boxH } : undefined}>
        <div
          className={`commit-resize${dragging ? ' dragging' : ''}`}
          onMouseDown={startResize}
          onDoubleClick={resetSize}
          title="Drag to resize · double-click to reset"
        />
        <div className="commit-head">
          <Icon name="commit" size={14} /> Commit
          {opts.noVerify && (
            <button className="commit-chip warn" title="Commit hooks won’t run for the next commit. Click to turn off." onClick={() => setOpts((o) => ({ ...o, noVerify: false }))}>
              skip hooks <Icon name="x" size={9} />
            </button>
          )}
          {opts.signoff && (
            <button className="commit-chip" title="Adds a Signed-off-by line. Click to turn off." onClick={() => setOpts((o) => ({ ...o, signoff: false }))}>
              sign-off <Icon name="x" size={9} />
            </button>
          )}
          <span className="ph-spacer" />
          <button className="icon-btn" title="Commit options: co-author, sign-off, skip hooks" onClick={(e) => optionsMenu(e.currentTarget)}>
            <Icon name="more" size={14} />
          </button>
          <label className="check amend" title="Replace the last commit with this one">
            <input type="checkbox" checked={amend} onChange={(e) => toggleAmend(e.target.checked)} disabled={!snap.head} />
            Amend
          </label>
        </div>
        {amend && snap.upstream && snap.ahead === 0 && (
          <p className="amend-note">
            <Icon name="alert" size={12} />
            Already on {snap.upstream}. You’ll need to force push after this.
          </p>
        )}
        <div className="summary-wrap">
          {/* grows to a second line instead of hiding its end */}
          <textarea
            ref={summaryRef}
            className="summary-input"
            rows={1}
            placeholder="Summary (required)"
            aria-label="Commit summary"
            value={summary}
            spellCheck
            onChange={(e) => setSummary(e.target.value.replace(/\n/g, ' '))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !(e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                descRef.current?.focus();
              } else onKey(e);
            }}
          />
          {summary.length >= 50 && (
            <span className={`summary-count${summary.length > 72 ? ' over' : ''}`} title="Most tools cut summaries after 72 characters">
              {72 - summary.length}
            </span>
          )}
        </div>
        <textarea ref={descRef} className="desc-input" placeholder="Description" aria-label="Commit description" value={description} spellCheck onChange={(e) => setDescription(e.target.value)} onKeyDown={onKey} />
        <div className="commit-split">
          <button className={`btn commit-btn${canCommit ? ' primary' : ''}`} disabled={!canCommit} onClick={() => doCommit()} title={keys('⌘↩')}>
            {committing ? 'Committing…' : label}
          </button>
          <button className={`btn commit-caret${canCommit ? ' primary' : ''}`} disabled={!canCommit} onClick={(e) => commitMenu(e.currentTarget)} title={`Commit and push${inBrackets('⇧⌘↩')}`} aria-label="More ways to commit" aria-haspopup="menu">
            <Icon name="chevronDown" size={13} />
          </button>
        </div>
      </div>
      )}
    </div>
  );
}
