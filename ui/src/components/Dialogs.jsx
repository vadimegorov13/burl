import React, { useEffect, useMemo, useRef, useState } from 'react';
import { git } from '../api.js';
import { relativeTime, shortHash, formatDate } from '../lib/format.js';
import { Avatar, Icon, Spinner } from './common.jsx';
import { ModalShell } from './UiHost.jsx';
import { isMod, keys } from '../platform.js';

// ---------------------------------------------------------------- interactive rebase

const STEP = [
  { id: 'pick', label: 'Pick', key: 'p', hint: 'Keep it as it is' },
  { id: 'reword', label: 'Reword', key: 'r', hint: 'Keep it, change the message' },
  { id: 'squash', label: 'Squash', key: 's', hint: 'Fold into the commit above, combining messages' },
  { id: 'fixup', label: 'Fixup', key: 'f', hint: 'Fold into the commit above, keeping its message' },
  { id: 'edit', label: 'Edit', key: 'e', hint: 'Stop here so you can change it, then continue' },
  { id: 'drop', label: 'Drop', key: 'd', hint: 'Remove it' },
];

/** Reorder, reword, squash, fix up, edit or drop the commits from one commit up to HEAD. */
export function RebaseDialog({ commits, branch, pushedCount, close }) {
  // commits: oldest first, each { hash, subject, body, message }
  const [rows, setRows] = useState(() => commits.map((c) => ({ ...c, action: 'pick', text: c.message })));
  const [cur, setCur] = useState(rows.length - 1);
  const [dragFrom, setDragFrom] = useState(null);
  const [dropAt, setDropAt] = useState(null);
  const listRef = useRef(null);

  const set = (i, patch) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (from, to) =>
    setRows((r) => {
      if (to < 0 || to >= r.length || from === to) return r;
      const n = [...r];
      const [x] = n.splice(from, 1);
      n.splice(to, 0, x);
      return n;
    });

  // The commit a squash folds into: the nearest kept one above it.
  const targetOf = (i) => {
    for (let j = i - 1; j >= 0; j--) if (rows[j].action !== 'drop' && rows[j].action !== 'squash' && rows[j].action !== 'fixup') return j;
    return -1;
  };
  const problem = useMemo(() => {
    const first = rows.findIndex((r) => r.action !== 'drop');
    if (first === -1) return 'At least one commit has to stay.';
    if (rows[first].action === 'squash' || rows[first].action === 'fixup') return 'The first commit kept can’t be squashed: there’s nothing above it to fold into.';
    if (rows.some((r) => r.action === 'reword' && !r.text.trim())) return 'A reworded commit needs a message.';
    return null;
  }, [rows]);
  const changed = rows.some((r, i) => r.action !== 'pick' || r.hash !== commits[i].hash);

  const setAction = (i, action) => {
    const r = rows[i];
    if (action === 'squash') {
      const t = targetOf(i);
      const base = t >= 0 ? rows[t].text : '';
      set(i, { action, text: `${base}\n\n${r.message}`.trim() });
    } else set(i, { action, text: action === 'reword' ? r.text || r.message : r.message });
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (isMod(e) && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        const to = cur + (e.key === 'ArrowUp' ? -1 : 1);
        move(cur, to);
        setCur(Math.max(0, Math.min(rows.length - 1, to)));
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        setCur((c) => Math.max(0, Math.min(rows.length - 1, c + (e.key === 'ArrowUp' ? -1 : 1))));
        return;
      }
      const s = STEP.find((x) => x.key === e.key.toLowerCase());
      if (s && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        setAction(cur, s.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const start = () => {
    if (problem) return;
    close(rows.map((r) => ({ hash: r.hash, action: r.action, message: r.action === 'reword' || r.action === 'squash' ? r.text.trim() : undefined })));
  };

  return (
    <ModalShell
      title={`Interactive rebase on ${branch}`}
      size="xl"
      onCancel={() => close(null)}
      footer={
        <>
          <span className="dim rb-foot-note">{problem || (pushedCount ? `${pushedCount} of these ${pushedCount === 1 ? 'is' : 'are'} already pushed: you’ll need to force push afterwards.` : 'Uncommitted changes are put aside and restored afterwards.')}</span>
          <button className="btn" onClick={() => close(null)}>Cancel</button>
          <button className="btn primary" disabled={!!problem || !changed} onClick={start}>
            Start rebase
          </button>
        </>
      }
    >
      <p className="rb-help">
        Oldest at the top; they’re replayed top to bottom. Drag to reorder (or {keys('⌘↑ ⌘↓')}). Keys: {STEP.map((s) => `${s.key} ${s.label.toLowerCase()}`).join(' · ')}.
      </p>
      <div className="rb-list" ref={listRef}>
        {rows.map((r, i) => {
          const into = r.action === 'squash' || r.action === 'fixup' ? targetOf(i) : -1;
          return (
            <div
              key={r.hash}
              className={`rb-row a-${r.action}${i === cur ? ' current' : ''}${dropAt === i && dragFrom !== null && dragFrom !== i ? (dragFrom < i ? ' drop-below' : ' drop-above') : ''}`}
              onClick={() => setCur(i)}
              draggable
              onDragStart={(e) => {
                setDragFrom(i);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', r.hash);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDropAt(i);
              }}
              onDragEnd={() => {
                setDragFrom(null);
                setDropAt(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragFrom !== null) move(dragFrom, i);
                setCur(i);
                setDragFrom(null);
                setDropAt(null);
              }}
            >
              <span className="rb-grip" title="Drag to reorder">
                <Icon name="grip" size={13} />
              </span>
              <div className="seg rb-seg">
                {STEP.map((s) => (
                  <button key={s.id} className={r.action === s.id ? 'on' : ''} title={s.hint} onClick={() => setAction(i, s.id)}>
                    {s.label}
                  </button>
                ))}
              </div>
              <div className="rb-main">
                <div className="rb-subject">
                  <span className="mono dim">{shortHash(r.hash)}</span> {r.subject}
                  {into >= 0 && <span className="rb-into">→ into {rows[into].subject}</span>}
                </div>
                {(r.action === 'reword' || r.action === 'squash') && (
                  <textarea
                    className="rb-text"
                    value={r.text}
                    spellCheck
                    rows={Math.min(8, Math.max(2, r.text.split('\n').length))}
                    placeholder={r.action === 'squash' ? 'Message for the combined commit' : 'New message'}
                    onChange={(e) => set(i, { text: e.target.value })}
                    onClick={(e) => e.stopPropagation()}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
    </ModalShell>
  );
}

// ---------------------------------------------------------------- reflog

function describeAction(a) {
  const m = /^([^:(]+)(?:\(([^)]*)\))?:\s*(.*)$/.exec(a || '');
  if (!m) return { kind: 'other', text: a };
  const kind = m[1].trim();
  return { kind: kind.split(' ')[0], text: m[3], detail: m[2] };
}

const KIND_ICON = { commit: 'commit', checkout: 'branch', reset: 'undo', merge: 'merge', rebase: 'swap', 'cherry-pick': 'commit', pull: 'pull', clone: 'download', revert: 'undo' };

/** HEAD's own history: every commit, checkout, reset, rebase and merge, with a way back. */
export function ReflogDialog({ root, head, close }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    git.reflog(root, 400).then(setList, setError);
  }, [root]);
  const shown = (list || []).filter((e) => !q || `${e.action} ${e.subject} ${e.hash}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <ModalShell title="Undo history" size="xl" onCancel={() => close(null)} footer={<button className="btn" onClick={() => close(null)}>Close</button>}>
      <p className="rb-help">
        Everything HEAD has pointed at, newest first, from git’s reflog. Go back to any point: <b>Reset here</b> keeps your uncommitted changes, and the commits you leave behind stay findable here.
      </p>
      <div className="sb-filter rl-filter">
        <Icon name="search" size={13} />
        <input value={q} autoFocus placeholder="Filter" spellCheck={false} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="rl-list">
        {error && <p>{error.message}</p>}
        {!list && !error && <Spinner />}
        {shown.map((e, i) => {
          const d = describeAction(e.action);
          const here = e.hash === head && i === 0;
          return (
            <div key={`${e.selector}`} className={`rl-row${here ? ' here' : ''}`}>
              <Icon name={KIND_ICON[d.kind] || 'clock'} size={14} />
              <div className="rl-text">
                <div>
                  <b>{d.kind}</b>
                  {d.detail ? ` (${d.detail})` : ''}: {d.text}
                </div>
                <div className="dim">
                  <span className="mono">{shortHash(e.hash)}</span> · {e.subject} · <span title={formatDate(e.time)}>{relativeTime(e.time)}</span>
                </div>
              </div>
              {here ? (
                <span className="rl-here">you are here</span>
              ) : (
                <div className="rl-actions">
                  <button className="btn btn-xs" onClick={() => close({ action: 'show', entry: e })}>Show</button>
                  <button className="btn btn-xs" onClick={() => close({ action: 'branch', entry: e })}>Branch here…</button>
                  <button className="btn btn-xs primary" onClick={() => close({ action: 'reset', entry: e })}>Reset here</button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </ModalShell>
  );
}

// ---------------------------------------------------------------- search

const MODES = [
  { id: 'message', label: 'Message', placeholder: 'Words in the commit message' },
  { id: 'author', label: 'Author', placeholder: 'Name or email' },
  { id: 'content', label: 'Changed code', placeholder: 'Text that was added or removed' },
  { id: 'path', label: 'File', placeholder: 'Part of a file name or path' },
];

/** Searches all of history, not just the loaded part of the graph. */
export function SearchDialog({ root, close, initial }) {
  const [text, setText] = useState(initial || '');
  const [mode, setMode] = useState('message');
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const seq = useRef(0);
  const run = async (t = text, m = mode) => {
    if (!t.trim()) return setRes(null);
    const n = ++seq.current;
    setBusy(true);
    setError(null);
    try {
      const r = await git.searchCommits(root, { text: t, mode: m });
      if (n === seq.current) setRes(r);
    } catch (e) {
      if (n === seq.current) setError(e);
    } finally {
      if (n === seq.current) setBusy(false);
    }
  };
  useEffect(() => {
    const t = setTimeout(() => run(), mode === 'content' ? 450 : 220);
    return () => clearTimeout(t);
  }, [text, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const m = MODES.find((x) => x.id === mode);
  return (
    <ModalShell title="Search history" size="xl" onCancel={() => close(null)} footer={<button className="btn" onClick={() => close(null)}>Close</button>}>
      <div className="sr-top">
        <div className="seg">
          {MODES.map((x) => (
            <button key={x.id} className={mode === x.id ? 'on' : ''} onClick={() => setMode(x.id)}>
              {x.label}
            </button>
          ))}
        </div>
        <div className="sb-filter sr-input">
          <Icon name="search" size={13} />
          <input value={text} autoFocus placeholder={m.placeholder} spellCheck={false} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && run()} />
          {busy && <Spinner size={12} />}
        </div>
      </div>
      <div className="rl-list">
        {error && <p className="dim">{error.message}</p>}
        {res && res.length === 0 && <p className="dim sr-empty">No commits found{mode === 'content' ? ' that added or removed that text' : ''}.</p>}
        {res && res.length >= 1000 && <p className="dim">Showing the first 1,000.</p>}
        {res &&
          res.map((c) => (
            <div key={c.hash} className="rl-row sr-row" onClick={() => close({ hash: c.hash })}>
              <Avatar name={c.author} email={c.email} size={22} />
              <div className="rl-text">
                <div>{c.subject}</div>
                <div className="dim">
                  <span className="mono">{shortHash(c.hash)}</span> · {c.author} · <span title={formatDate(c.time)}>{relativeTime(c.time)}</span>
                </div>
              </div>
            </div>
          ))}
      </div>
    </ModalShell>
  );
}
