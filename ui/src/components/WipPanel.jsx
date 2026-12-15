import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { git, bus, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { Icon, PathLabel, StatusBadge } from './common.jsx';
import { keys } from '../platform.js';

const drafts = new Map(); // root -> { summary, description, amend }

export function FileRow({ file, active, onClick, onContextMenu, hoverAction }) {
  return (
    <div
      className={`file-row${active ? ' active' : ''}`}
      onClick={onClick}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu && onContextMenu();
      }}
    >
      <StatusBadge status={file.status} />
      <PathLabel path={file.path} origPath={file.origPath} />
      {hoverAction && (
        <button
          className={`file-action ${hoverAction.cls || ''}`}
          onClick={(e) => {
            e.stopPropagation();
            hoverAction.fn();
          }}
        >
          {hoverAction.label}
        </button>
      )}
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

function FileList({ files, emptyText, row }) {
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
      <div className="fs-list">
        {files.length === 0 && <div className="fs-empty">{emptyText}</div>}
        {files.map(row)}
      </div>
    );
  }
  const first = Math.max(0, Math.floor(view.top / ROW_H) - OVERSCAN);
  const last = Math.min(files.length, Math.ceil((view.top + view.h) / ROW_H) + OVERSCAN);
  return (
    <div className="fs-list" ref={ref} onScroll={(e) => setView({ top: e.currentTarget.scrollTop, h: e.currentTarget.clientHeight || 800 })}>
      <div style={{ height: first * ROW_H }} />
      {files.slice(first, last).map(row)}
      <div style={{ height: (files.length - last) * ROW_H }} />
    </div>
  );
}

function FileSection({ title, kind, files, buttons, actions, diffSpec, openDiff, emptyText, hoverAction }) {
  const [collapsed, setCollapsed] = useState(false);
  // Equal shares, but a list never grows past its own content: short lists show
  // in full and the long ones split what's left.
  const natural = HEAD_H + Math.max(1, files.length) * ROW_H + LIST_PAD + 1;
  const style = collapsed ? undefined : { flex: '1 1 0', maxHeight: natural, minHeight: Math.min(natural, HEAD_H + ROW_H * MIN_ROWS + LIST_PAD) };
  return (
    <div className={`file-section ${kind}${collapsed ? ' collapsed' : ''}`} style={style}>
      <div className="fs-head">
        <button className="fs-toggle" onClick={() => setCollapsed((c) => !c)}>
          <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={12} />
          {title}
          <span className="fs-count">{files.length}</span>
        </button>
        <div className="fs-actions">{files.length > 0 && buttons}</div>
      </div>
      {!collapsed && (
        <FileList
          files={files}
          emptyText={emptyText}
          row={(f) => (
            <FileRow
              key={f.path}
              file={f}
              active={diffSpec && diffSpec.kind === kind && diffSpec.path === f.path}
              onClick={() => openDiff({ kind, path: f.path, origPath: f.origPath, status: f.status, untracked: f.status === '?' })}
              onContextMenu={() => actions.fileMenu(f, kind)}
              hoverAction={hoverAction(f)}
            />
          )}
        />
      )}
    </div>
  );
}

function splitMessage(msg) {
  const lines = (msg || '').split('\n').filter((l) => !l.startsWith('#'));
  const summary = (lines[0] || '').trim();
  const description = lines.slice(1).join('\n').trim();
  return { summary, description };
}

const DESC_MIN = 56;
const FILES_MIN = 150; // keep at least this much room for the file lists

export default function WipPanel({ root, snap, actions, diffSpec, openDiff, commitHeight, setCommitHeight }) {
  const { staged, unstaged, conflicted } = snap.status;
  const draft = drafts.get(root) || { summary: '', description: '', amend: false };
  const [summary, setSummary] = useState(draft.summary);
  const [description, setDescription] = useState(draft.description);
  const [amend, setAmend] = useState(draft.amend);
  const [opts, setOpts] = useState(draft.opts || { noVerify: false, signoff: false });
  const [committing, setCommitting] = useState(false);
  const descRef = useRef(null);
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

  const total = new Set([...staged, ...unstaged, ...conflicted].map((f) => f.path)).size;

  useEffect(() => {
    drafts.set(root, { summary, description, amend, opts });
  }, [root, summary, description, amend, opts]);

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

  const toggleAmend = async (on) => {
    setAmend(on);
    if (on && !summary.trim()) {
      try {
        const m = splitMessage(await git.lastMessage(root));
        setSummary(m.summary);
        setDescription(m.description);
      } catch {}
    }
  };

  const mergeReady = snap.state === 'merge' && conflicted.length === 0;
  const canCommit = !committing && conflicted.length === 0 && summary.trim().length > 0 && (staged.length > 0 || amend || mergeReady);

  let label;
  if (conflicted.length) label = 'Resolve conflicts to commit';
  else if (!staged.length && !amend && !mergeReady) label = unstaged.length ? 'Stage files to commit' : 'Nothing to commit';
  else if (!summary.trim()) label = 'Type a commit summary';
  else if (amend) label = 'Amend previous commit';
  else if (snap.state === 'merge') label = 'Commit merge';
  else label = `Commit changes to ${staged.length} file${staged.length === 1 ? '' : 's'}`;

  const doCommit = async () => {
    if (!canCommit) {
      if (!staged.length && unstaged.length && !amend) ui.toast(`Stage some changes first${keys('⇧⌘A') ? ` (${keys('⇧⌘A')} stages everything)` : ''}.`);
      return;
    }
    setCommitting(true);
    const msg = summary.trim() + (description.trim() ? `\n\n${description.trim()}` : '');
    const ok = await actions.commit(msg, amend, { noVerify: opts.noVerify, signoff: opts.signoff });
    setCommitting(false);
    if (ok) {
      setSummary('');
      setDescription('');
      setAmend(false);
      setOpts((o) => ({ ...o, noVerify: false }));
      drafts.delete(root);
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
      const v = await ui.prompt({ title: 'Add a co-author', fields: [{ name: 'name', label: 'Name', autofocus: true }, { name: 'email', label: 'Email' }], confirmLabel: 'Add' });
      if (v && v.name.trim() && v.email.trim()) who = { name: v.name.trim(), email: v.email.trim() };
    }
    if (!who) return;
    const line = `Co-authored-by: ${who.name} <${who.email}>`;
    setDescription((d) => (d.includes(line) ? d : `${d.replace(/\s+$/, '')}${d.trim() ? (/(^|\n)[\w-]+: .+$/.test(d.trim()) ? '\n' : '\n\n') : ''}${line}`));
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
  useEffect(() => bus.on('commit-now', () => commitRef.current()), []);

  const onKey = (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      doCommit();
    }
  };

  return (
    <div className="wip-panel" ref={panelRef}>
      <div className="panel-header">
        <div className="ph-title">
          {total ? `${total} file change${total === 1 ? '' : 's'}` : 'No changes'} on
          <span className="branch-chip">
            <Icon name="branch" size={11} /> {snap.branch || 'detached HEAD'}
          </span>
        </div>
      </div>
      <div className="wip-files">
        {conflicted.length > 0 && (
          <FileSection
            title="Conflicts"
            kind="conflict"
            files={conflicted}
            actions={actions}
            diffSpec={diffSpec}
            openDiff={openDiff}
            hoverAction={(f) => ({ label: 'Mark resolved', cls: 'stage', fn: () => actions.resolve(f.path, null) })}
          />
        )}
        <FileSection
          title="Unstaged files"
          kind="unstaged"
          files={unstaged}
          actions={actions}
          diffSpec={diffSpec}
          openDiff={openDiff}
          emptyText="Nothing to stage"
          hoverAction={(f) => ({ label: 'Stage', cls: 'stage', fn: () => actions.stage([f.path]) })}
          buttons={
            <>
              <button className="btn btn-xs ghost" onClick={actions.discardAll} title="Discard all unstaged changes">
                <Icon name="trash" size={12} />
              </button>
              <button className="btn btn-xs stage" onClick={actions.stageAll}>
                Stage all changes
              </button>
            </>
          }
        />
        <FileSection
          title="Staged files"
          kind="staged"
          files={staged}
          actions={actions}
          diffSpec={diffSpec}
          openDiff={openDiff}
          emptyText="Stage files to include them in your commit"
          hoverAction={(f) => ({ label: 'Unstage', cls: 'unstage', fn: () => actions.unstage([f.path, ...(f.origPath ? [f.origPath] : [])]) })}
          buttons={
            <button className="btn btn-xs unstage" onClick={actions.unstageAll}>
              Unstage all
            </button>
          }
        />
      </div>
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
          <label className="check amend">
            <input type="checkbox" checked={amend} onChange={(e) => toggleAmend(e.target.checked)} disabled={!snap.head} />
            Amend
          </label>
        </div>
        <div className="summary-wrap">
          <input
            className="summary-input"
            placeholder="Summary (required)"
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
          <span className={`summary-count${summary.length > 72 ? ' over' : ''}`}>{72 - summary.length}</span>
        </div>
        <textarea ref={descRef} className="desc-input" placeholder="Description" value={description} spellCheck onChange={(e) => setDescription(e.target.value)} onKeyDown={onKey} />
        <button className={`btn commit-btn${canCommit ? ' primary' : ''}`} disabled={!canCommit} onClick={doCommit} title={keys('⌘↩')}>
          {committing ? 'Committing…' : label}
        </button>
      </div>
    </div>
  );
}
