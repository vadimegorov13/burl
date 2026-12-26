// Git Output: what Burl asked git to do, newest first, with the exact commands
// and what git printed. Opens from the status bar (and the command palette).
import React, { useEffect, useRef, useState } from 'react';
import { app } from '../api.js';
import { ui } from '../ui.js';
import { basename } from '../lib/format.js';
import { FoldArrow, Icon, Spinner } from './common.jsx';
import { Toggle } from './Dropdown.jsx';
import { useGitLog, clearGitLog, mainCommand, commandLine } from '../gitLog.js';
import { useJobs } from '../jobs.js';

/** ok, warn (a command stopped short, as a merge with conflicts does) or danger (it failed). */
export function toneOf(e) {
  if (!e.ok) return 'danger';
  return e.commands.some((c) => c.code !== 0) ? 'warn' : 'ok';
}

export const toneIcon = { ok: 'checkCircle', warn: 'alert', danger: 'xCircle' };

export function when(at, now = Date.now()) {
  const s = Math.max(0, (now - at) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function took(ms) {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60e3) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60e3)} min ${Math.round((ms % 60e3) / 1000)} s`;
}

function asText(e) {
  return e.commands.map((c) => `$ ${commandLine(c, { full: true })}${c.code ? `   (exit ${c.code})` : ''}${c.output ? `\n${c.output}` : ''}`).join('\n\n');
}

function Entry({ e, open, onToggle, showRepo }) {
  const tone = toneOf(e);
  const one = e.commands.length === 1; // then its command is the row itself, in full once it's open
  return (
    <div className={`gitout-row ${tone}${open ? ' open' : ''}`}>
      <button className="gitout-sum" onClick={onToggle} title={open ? 'Hide what git printed' : 'Show what git printed'}>
        <FoldArrow open={open} size={11} className="gitout-chev" />
        <Icon name={toneIcon[tone]} size={13} className="gitout-icon" />
        <span className="gitout-cmd">{commandLine(mainCommand(e), { full: one && open })}</span>
        {e.background && <span className="gitout-tag">in the background</span>}
        <span className="gitout-meta">
          {showRepo && e.root ? `${basename(e.root)} · ` : ''}
          {when(e.at)}
        </span>
      </button>
      {open && (
        <div className="gitout-body">
          {e.error && <div className="gitout-error">{e.error}</div>}
          {e.commands.map((c, i) => (
            <div key={i} className="gitout-c">
              {!one && <div className="gitout-cline">
                <span className="gitout-prompt">$</span>
                <code>{commandLine(c, { full: true })}</code>
                <span className="gitout-cmeta">
                  {c.code ? <span className="gitout-code">exit {c.code}</span> : null}
                  {took(c.ms)}
                </span>
              </div>}
              {c.output ? <pre className="gitout-out">{c.output}</pre> : <div className="gitout-quiet">No output.</div>}
            </div>
          ))}
          <div className="gitout-actions">
            <span>
              {e.root || 'No repository'} · took {took(e.ms)}{one && e.commands[0].code ? ` · exit ${e.commands[0].code}` : ''}
            </span>
            <button className="btn btn-xs" onClick={() => app.copy(asText(e)).then(() => ui.toast('Copied'))}>
              <Icon name="copy" size={12} /> Copy
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function GitOutput({ anchor, onClose, root }) {
  const log = useGitLog();
  const jobs = useJobs();
  const [onlyHere, setOnlyHere] = useState(!!root);
  const here = onlyHere && root;
  const list = log.filter((e) => !here || e.root === root).reverse();
  const [open, setOpen] = useState(() => new Set(list.length ? [list[0].id] : []));
  // Above the status bar, growing upwards as entries open. A click outside, Escape or
  // leaving the window closes it; the status bar item that opened it toggles it instead.
  const ref = useRef(null);
  useEffect(() => {
    const onDown = (e) => {
      if (ref.current && ref.current.contains(e.target)) return;
      if (e.target.closest && e.target.closest('[data-git-output]')) return;
      onClose();
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);
  const toggle = (id) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <div
      ref={ref}
      className="popover gitout-pop"
      style={{
        left: Math.max(8, Math.min(anchor.left, window.innerWidth - 8 - 640)),
        bottom: window.innerHeight - anchor.top + 4,
        maxHeight: Math.min(560, anchor.top - 12),
        transformOrigin: '24px 100%', // grows from the status bar
      }}
    >
      <div className="gitout-head">
        <Icon name="terminal" size={14} />
        <span className="gitout-title">Git output</span>
        <span className="ph-spacer" />
        {root && (
          <label className="gitout-scope">
            Only {basename(root)}
            <Toggle label={`Only ${basename(root)}`} checked={onlyHere} onChange={setOnlyHere} />
          </label>
        )}
        <button className="icon-btn" title="Clear the list" onClick={clearGitLog} disabled={!log.length}>
          <Icon name="trash" size={13} />
        </button>
        <button className="icon-btn" title="Close (Esc)" onClick={onClose}>
          <Icon name="x" size={14} />
        </button>
      </div>
      {jobs.length > 0 && (
        <div className="gitout-jobs">
          {jobs.map((j) => (
            <div key={j.id} className="gitout-job">
              <Spinner size={11} /> {j.label}…
            </div>
          ))}
        </div>
      )}
      <div className="gitout-list">
        {list.length === 0 ? (
          <div className="gitout-empty">
            {here ? `Nothing in ${basename(root)} yet.` : 'Nothing yet.'} Each commit, push, pull or fetch shows here with the git commands Burl ran and what git printed.
          </div>
        ) : (
          list.map((e) => <Entry key={e.id} e={e} open={open.has(e.id)} onToggle={() => toggle(e.id)} showRepo={!here} />)
        )}
      </div>
      <div className="gitout-foot">Kept until Burl quits. Reading the repository (the graph, changes, diffs) isn’t listed.</div>
    </div>
  );
}
