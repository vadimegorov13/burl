import React, { useEffect, useMemo, useRef, useState } from 'react';
import { git } from '../api.js';
import { relativeTime, shortHash, formatDate } from '../lib/format.js';
import { describeHistory } from '../lib/reflogText.js';
import { installPointerDrag } from '../lib/pointerDrag.js';
import { useFieldList } from '../lib/fieldList.js';
import { Avatar, Icon, Spinner } from './common.jsx';
import { Select } from './Dropdown.jsx';
import { ModalShell } from './UiHost.jsx';
import KeyList from './KeyList.jsx';
import { isMod, keys } from '../platform.js';

// ---------------------------------------------------------------- interactive rebase

const STEP = [
  { value: 'pick', label: 'Pick', key: 'p', about: 'Keep it as it is' },
  { value: 'reword', label: 'Reword', key: 'r', about: 'Keep it, change its message' },
  { value: 'squash', label: 'Squash', key: 's', about: 'Fold it into the commit above, with both messages' },
  { value: 'fixup', label: 'Fixup', key: 'f', about: 'Fold it into the commit above, without its message' },
  { value: 'edit', label: 'Edit', key: 'e', about: 'Stop here so you can change it, then continue' },
  { value: 'drop', label: 'Drop', key: 'd', about: 'Remove it', danger: true },
];
const STEP_MENU = STEP.map((s) => ({ ...s, menuLabel: `${s.label}: ${s.about[0].toLowerCase()}${s.about.slice(1)}`, hint: s.key.toUpperCase() }));

/** Reorder, reword, squash, fix up, edit or drop the commits from one commit up to HEAD. */
export function RebaseDialog({ commits, branch, pushedCount, close }) {
  // commits: oldest first, each { hash, subject, body, message }
  const [rows, setRows] = useState(() => commits.map((c) => ({ ...c, action: 'pick', text: c.message })));
  const [cur, setCur] = useState(rows.length - 1);
  const [drop, setDrop] = useState(null); // where a dragged row would go: { hash, below }
  const wrapRef = useRef(null);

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
      if (s && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setAction(cur, s.value);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Rows are dragged with the pointer: the browser's own drag and drop never reaches the page in Burl's window.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  useEffect(() => {
    const at = (hash) => rowsRef.current.findIndex((r) => r.hash === hash);
    return installPointerDrag(wrapRef.current, {
      scrollers: '.rb-list',
      source: (el) => {
        const r = rowsRef.current[at(el.dataset.drag)];
        return r ? { data: r.hash, label: r.subject } : null;
      },
      target: (el, hash, point) => {
        const row = el.closest('.rb-row');
        if (!row || !wrapRef.current?.contains(row)) return void setDrop(null);
        const box = row.getBoundingClientRect();
        const to = { hash: row.dataset.drag, below: point.y > box.top + box.height / 2 };
        setDrop((d) => (d && d.hash === to.hash && d.below === to.below ? d : to));
        return { data: to };
      },
      drop: (hash, to) => {
        setDrop(null);
        const from = at(hash);
        let i = at(to.hash) + (to.below ? 1 : 0);
        if (i > from) i -= 1;
        move(from, i);
        setCur(i);
      },
      cancel: () => setDrop(null),
    });
  }, []);
  useEffect(() => {
    wrapRef.current?.querySelector('.rb-row.current')?.scrollIntoView({ block: 'nearest' });
  }, [cur]);

  const start = () => {
    if (problem) return;
    close(rows.map((r) => ({ hash: r.hash, action: r.action, message: r.action === 'reword' || r.action === 'squash' ? r.text.trim() : undefined })));
  };

  const note = problem || (!changed && 'Change something first.') || (pushedCount ? `${pushedCount} of these ${pushedCount === 1 ? 'is' : 'are'} already pushed: you’ll need to force push afterwards.` : 'Uncommitted changes are put aside and restored afterwards.');
  return (
    <ModalShell
      title={`Interactive rebase on ${branch}`}
      size="xl"
      className="fill"
      onCancel={() => close(null)}
      footer={
        <>
          <span className="dim rb-foot-note" role="status">{note}</span>
          <button className="btn" onClick={() => close(null)}>Cancel</button>
          <button className="btn primary" disabled={!!problem || !changed} onClick={start}>
            Start rebase
          </button>
        </>
      }
    >
      <p className="rb-help">Oldest at the top; they’re replayed from top to bottom. Drag to reorder, or press {keys('⌘↑')} and {keys('⌘↓')}.</p>
      <div className="rb-wrap" ref={wrapRef}>
        <div className="rb-list">
          {rows.map((r, i) => {
            const into = r.action === 'squash' || r.action === 'fixup' ? targetOf(i) : -1;
            const mark = drop && drop.hash === r.hash ? (drop.below ? ' drop-below' : ' drop-above') : '';
            return (
              <div key={r.hash} data-drag={r.hash} className={`rb-row a-${r.action}${i === cur ? ' current' : ''}${mark}`} onClick={() => setCur(i)} onFocus={() => setCur(i)}>
                <span className="rb-grip" title="Drag to reorder">
                  <Icon name="grip" size={13} />
                </span>
                <Select label={`What to do with ${r.subject}`} value={r.action} options={STEP_MENU} width={98} className="rb-step" onChange={(v) => setAction(i, v)} />
                <div className="rb-main">
                  <div className="rb-subject">
                    <span className="mono dim">{shortHash(r.hash)}</span> {r.subject}
                    {into >= 0 && <span className="rb-into">into “{rows[into].subject}”</span>}
                  </div>
                  {(r.action === 'reword' || r.action === 'squash') && (
                    <textarea
                      className="rb-text"
                      value={r.text}
                      aria-label={r.action === 'squash' ? 'Message for the combined commit' : 'New message'}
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
      </div>
    </ModalShell>
  );
}

// ---------------------------------------------------------------- undo history (git's reflog)

/** HEAD's own history: every commit, checkout, reset, rebase and merge, with a way back. */
export function ReflogDialog({ root, head, branch, close }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    git.reflog(root, 400).then((l) => setList(describeHistory(l, branch)), setError);
  }, [root, branch]);
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (list || []).filter((e) => !t || `${e.text} ${e.action} ${e.subject} ${e.hash}`.toLowerCase().includes(t));
  }, [list, q]);
  const isHere = (e) => e.at === 0 && e.hash === head;
  const f = useFieldList(shown.length, (i) => close({ action: 'show', entry: shown[i] }));
  const sel = shown[f.at];
  const go = (action) => sel && close({ action, entry: sel });
  return (
    <ModalShell
      title="Undo history"
      size="xl"
      className="fill steady"
      onCancel={() => close(null)}
      footer={
        <>
          <button className="btn footer-first" onClick={() => close(null)}>Close</button>
          <button className="btn" disabled={!sel} onClick={() => go('show')}>Show in graph</button>
          <button className="btn" disabled={!sel} onClick={() => go('branch')}>Branch here…</button>
          <button className="btn primary" disabled={!sel || isHere(sel)} title={sel && isHere(sel) ? 'You are here now' : undefined} onClick={() => go('reset')}>Go back to here…</button>
        </>
      }
    >
      <p className="rb-help">Every step in this repository, newest first. Go back to any of them; your uncommitted changes stay.</p>
      <div className="sb-filter rl-filter">
        <Icon name="search" size={13} />
        <input value={q} autoFocus placeholder="Filter" aria-label="Filter the history" spellCheck={false} onChange={(e) => (setQ(e.target.value), f.setAt(0))} onKeyDown={f.onKeyDown} />
      </div>
      <KeyList className="rl-list" label="Steps" innerRef={f.listRef} follow>
        {error && <p className="rl-empty">{error.message}</p>}
        {!list && !error && <Spinner />}
        {list && !shown.length && <p className="dim rl-empty">{q ? 'No steps match.' : 'Nothing has happened here yet.'}</p>}
        {shown.map((e, i) => (
          <div key={e.at} data-key={e.at} data-name={e.text} role="option" aria-selected={i === f.at} className={`rl-row${i === f.at ? ' on' : ''}`} onClick={() => f.setAt(i)} title={e.action}>
            <Icon name={e.icon} size={14} />
            <div className="rl-text">
              <div>{e.text}</div>
              <div className="dim">
                <span className="mono">{shortHash(e.hash)}</span>
                {e.text.includes(e.subject) ? '' : ` · ${e.subject}`}
              </div>
            </div>
            {isHere(e) && <span className="rl-here">You are here</span>}
            <span className="rl-time" title={formatDate(e.time)}>{relativeTime(e.time)}</span>
          </div>
        ))}
      </KeyList>
    </ModalShell>
  );
}

// ---------------------------------------------------------------- search

const MODES = [
  { value: 'message', label: 'Message', placeholder: 'Words in the commit message' },
  { value: 'author', label: 'Author', placeholder: 'Name or email' },
  { value: 'content', label: 'Changed text', placeholder: 'Text that was added or removed' },
  { value: 'path', label: 'File', placeholder: 'Part of a file name or path' },
];

/** Searches all of history, not just the loaded part of the graph. */
export function SearchDialog({ root, close, initial }) {
  const [text, setText] = useState(initial || '');
  const [mode, setMode] = useState('message');
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const seq = useRef(0);
  const list = res || [];
  const f = useFieldList(list.length, (i) => close({ hash: list[i].hash }));
  const run = async (t = text, m = mode) => {
    const n = ++seq.current;
    setError(null);
    if (!t.trim()) {
      setBusy(false);
      return setRes(null);
    }
    setBusy(true);
    try {
      const r = await git.searchCommits(root, { text: t, mode: m });
      if (n === seq.current) {
        setRes(r);
        f.setAt(0);
      }
    } catch (e) {
      if (n === seq.current) {
        setRes(null);
        setError(e);
      }
    } finally {
      if (n === seq.current) setBusy(false);
    }
    return undefined;
  };
  useEffect(() => {
    const t = setTimeout(() => run(), mode === 'content' ? 450 : 220);
    return () => clearTimeout(t);
  }, [text, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const m = MODES.find((x) => x.value === mode);
  const count = res && (res.length >= 1000 ? 'The first 1,000 commits' : res.length === 1 ? '1 commit' : `${res.length} commits`);
  return (
    <ModalShell
      title="Search history"
      size="xl"
      className="fill steady"
      onCancel={() => close(null)}
      footer={
        <>
          <span className="dim rb-foot-note" role="status">{busy ? 'Searching…' : count || ''}</span>
          <button className="btn" onClick={() => close(null)}>Close</button>
          <button className="btn primary" disabled={!list.length} onClick={() => close({ hash: list[f.at].hash })}>Show in graph</button>
        </>
      }
    >
      <div className="sr-top">
        <Select label="Search in" value={mode} options={MODES} width={136} onChange={setMode} />
        <div className="sb-filter sr-input">
          <Icon name="search" size={13} />
          <input value={text} autoFocus placeholder={m.placeholder} aria-label={m.placeholder} spellCheck={false} onChange={(e) => setText(e.target.value)} onKeyDown={f.onKeyDown} />
          {busy && <Spinner size={12} />}
        </div>
      </div>
      <KeyList className="rl-list" label="Commits found" innerRef={f.listRef}>
        {error && <p className="rl-empty">{error.message}</p>}
        {!res && !busy && !error && <p className="dim rl-empty">Looks through every branch, including commits the graph hasn’t loaded.</p>}
        {res && res.length === 0 && <p className="dim rl-empty">No commits found{mode === 'content' ? ' that added or removed that text' : ''}.</p>}
        {list.map((c, i) => (
          <div key={c.hash} data-key={c.hash} data-name={c.subject} role="option" aria-selected={i === f.at} className={`rl-row sr-row${i === f.at ? ' on' : ''}`} onClick={() => close({ hash: c.hash })}>
            <Avatar name={c.author} email={c.email} size={22} />
            <div className="rl-text">
              <div>{c.subject}</div>
              <div className="dim">
                <span className="mono">{shortHash(c.hash)}</span> · {c.author}
              </div>
            </div>
            <span className="rl-time" title={formatDate(c.time)}>{relativeTime(c.time)}</span>
          </div>
        ))}
      </KeyList>
    </ModalShell>
  );
}
