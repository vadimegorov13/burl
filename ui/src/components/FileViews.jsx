import React, { useEffect, useMemo, useState } from 'react';
import { git, app, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { relativeTime, shortHash, splitPath, formatDate } from '../lib/format.js';
import { languageFor, useHighlighter } from '../lib/highlight.js';
import { Avatar, FoldArrow, Icon, Spinner, StatusBadge } from './common.jsx';
import DiffView from './DiffView.jsx';
import KeyList from './KeyList.jsx';
import { folderRows } from '../lib/fileList.js';

function useEsc(onClose) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.modal-backdrop, .popover')) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
}

function Head({ icon, title, path, children, onClose }) {
  const { dir, name } = splitPath(path);
  return (
    <div className="dv-head">
      <button className="icon-btn" onClick={onClose} title="Back to graph (Esc)">
        <Icon name="arrowLeft" size={16} />
      </button>
      <span className="fv-kind">
        <Icon name={icon} size={13} /> {title}
      </span>
      <div className="dv-path" title={path}>
        <span className="dv-dir">{dir}</span>
        <span className="dv-name">{name}</span>
      </div>
      <span className="ph-spacer" />
      {children}
      <button className="icon-btn" onClick={onClose} title="Close (Esc)">
        <Icon name="x" size={15} />
      </button>
    </div>
  );
}

/** Every commit that changed one file (following renames), and what each changed. */
export function FileHistoryView({ root, path, version, mode, setMode, actions, onClose, onSelectCommit, onBlame }) {
  const [list, setList] = useState(null);
  const [error, setError] = useState(null);
  const [sel, setSel] = useState(0);
  useEsc(onClose);

  useEffect(() => {
    let alive = true;
    setList(null);
    setError(null);
    setSel(0);
    git
      .fileHistory(root, path, 500)
      .then((l) => alive && setList(l))
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, [root, path]);

  const c = list && list[sel];
  const spec = c ? { kind: 'commit', hash: c.hash, base: c.parents[0], path: c.path, origPath: c.origPath || undefined, status: c.status } : null;

  const rowMenu = async (x) => {
    const id = await popupMenu([
      { id: 'show', label: 'Show this commit', icon: 'commit' },
      { id: 'blame', label: 'Blame at this version', icon: 'user' },
      { id: 'restore', label: 'Restore the file to this version…', icon: 'undo', enabled: x.status !== 'D' },
      { type: 'separator' },
      { id: 'sha', label: 'Copy commit SHA', icon: 'copy' },
    ]);
    if (id === 'show') onSelectCommit(x.hash);
    if (id === 'blame') onBlame(x.path, x.hash);
    if (id === 'restore') actions.restoreFile(x.hash, x.path);
    if (id === 'sha') app.copy(x.hash).then(() => ui.toast('SHA copied'));
  };

  return (
    <div className="diff-view file-view">
      <Head icon="clock" title="History" path={path} onClose={onClose}>
        <button className="btn btn-sm ghost" onClick={() => onBlame(path, null)}>
          <Icon name="user" size={13} /> Blame
        </button>
      </Head>
      <div className="fh-body">
        <KeyList className="fh-list" label="History" follow>
          {error && <div className="center-message small"><p>{error.message}</p></div>}
          {!list && !error && <div className="center-message small"><Spinner /></div>}
          {list && list.length === 0 && <div className="center-message small"><p>No commits have touched this file yet.</p></div>}
          {list &&
            list.map((x, i) => (
              <div
                key={x.hash}
                role="option"
                aria-selected={i === sel}
                aria-label={`${x.subject}, ${x.author}, ${relativeTime(x.time)}`}
                data-key={x.hash}
                data-name={x.subject}
                data-enter="dbl"
                className={`fh-row${i === sel ? ' active' : ''}`}
                onClick={() => setSel(i)}
                onDoubleClick={() => onSelectCommit(x.hash)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setSel(i);
                  rowMenu(x);
                }}
              >
                <Avatar name={x.author} email={x.email} size={22} />
                <div className="fh-text">
                  <div className="fh-subject">{x.subject}</div>
                  <div className="fh-meta">
                    <span className="mono">{shortHash(x.hash)}</span> · {x.author} · <span title={formatDate(x.time)}>{relativeTime(x.time)}</span>
                    {x.origPath && x.origPath !== x.path && <span className="fh-rename" title={`${x.origPath} → ${x.path}`}>renamed</span>}
                  </div>
                </div>
                <StatusBadge status={x.status} />
              </div>
            ))}
        </KeyList>
        <div className="fh-diff">
          {spec ? (
            <DiffView key={`${spec.hash}:${spec.path}`} root={root} spec={spec} version={version} mode={mode} setMode={setMode} actions={actions} onClose={onClose} embedded />
          ) : (
            <div className="center-message small"><p className="dim">Pick a commit</p></div>
          )}
        </div>
      </div>
    </div>
  );
}

const AGE_STEPS = 8;

/** Who last changed each line, and in which commit. */
export function BlameView({ root, path, rev: startRev, onClose, onSelectCommit, onHistory }) {
  const [stack, setStack] = useState([{ path, rev: startRev || null }]);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [hover, setHover] = useState(null);
  const top = stack[stack.length - 1];
  const hl = useHighlighter(languageFor(top.path));
  useEsc(onClose);

  useEffect(() => setStack([{ path, rev: startRev || null }]), [path, startRev]);
  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    git
      .blame(root, top.path, top.rev)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, [root, top.path, top.rev]);

  // Newer changes get a brighter bar.
  const ageOf = useMemo(() => {
    if (!data) return () => 0;
    const times = Object.values(data.commits).map((c) => c.time).filter(Boolean).sort((a, b) => a - b);
    const lo = times[0] || 0;
    const hi = times[times.length - 1] || 1;
    return (t) => (hi === lo ? AGE_STEPS - 1 : Math.round(((t - lo) / (hi - lo)) * (AGE_STEPS - 1)));
  }, [data]);

  const blocks = useMemo(() => {
    if (!data) return [];
    const out = [];
    data.lines.forEach((l, i) => {
      const last = out[out.length - 1];
      if (last && last.hash === l.hash) last.lines.push({ ...l, n: i + 1 });
      else out.push({ hash: l.hash, lines: [{ ...l, n: i + 1 }] });
    });
    return out;
  }, [data]);

  const notCommitted = (h) => /^0+$/.test(h);
  const blockMenu = async (b) => {
    const c = data.commits[b.hash] || {};
    if (notCommitted(b.hash)) return;
    const id = await popupMenu([
      { id: 'show', label: 'Show this commit', icon: 'commit' },
      { id: 'before', label: 'Blame the version before this change', icon: 'undo', enabled: !!c.previous },
      { type: 'separator' },
      { id: 'sha', label: 'Copy commit SHA', icon: 'copy' },
    ]);
    if (id === 'show') onSelectCommit(b.hash);
    if (id === 'before' && c.previous) setStack((s) => [...s, { path: c.previousPath || top.path, rev: c.previous }]);
    if (id === 'sha') app.copy(b.hash).then(() => ui.toast('SHA copied'));
  };

  return (
    <div className="diff-view file-view">
      <Head icon="user" title={top.rev ? `Blame at ${shortHash(top.rev)}` : 'Blame'} path={top.path} onClose={onClose}>
        {stack.length > 1 && (
          <button className="btn btn-sm ghost" onClick={() => setStack((s) => s.slice(0, -1))}>
            <Icon name="arrowLeft" size={12} /> Newer version
          </button>
        )}
        <button className="btn btn-sm ghost" onClick={() => onHistory(top.path)}>
          <Icon name="clock" size={13} /> History
        </button>
      </Head>
      <KeyList className="dv-body blame-body" label="Lines by commit">
        {error && <div className="center-message small"><Icon name="alert" size={22} /><p>{error.message}</p></div>}
        {!data && !error && <div className="center-message small"><Spinner /></div>}
        {data && (
          <table className="dv-table blame-table">
            <tbody>
              {blocks.map((b, bi) => {
                const c = data.commits[b.hash] || {};
                const local = notCommitted(b.hash);
                const age = local ? AGE_STEPS : ageOf(c.time);
                return b.lines.map((l, li) => (
                  <tr key={`${bi}:${li}`} role={li === 0 && !local ? 'option' : undefined} aria-selected={li === 0 && !local ? false : undefined} data-key={`${bi}:${b.hash}`} aria-label={li === 0 && !local ? `${c.summary}, ${c.author}` : undefined} className={`dl${hover === b.hash ? ' hovered' : ''}${li === 0 ? ' block-start' : ''}`} onMouseEnter={() => setHover(b.hash)}>
                    <td
                      data-enter=""
                      className={`blame-gutter age-${age}`}
                      onClick={() => !local && onSelectCommit(b.hash)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        blockMenu(b);
                      }}
                      title={local ? 'Not committed yet' : `${c.summary}\n${c.author} · ${formatDate(c.time)}\n${b.hash}`}
                    >
                      {li === 0 &&
                        (local ? (
                          <span className="blame-info dim">Not committed yet</span>
                        ) : (
                          <span className="blame-info">
                            <Avatar name={c.author} email={c.email} size={16} />
                            <span className="blame-summary">{c.summary}</span>
                            <span className="blame-when">{relativeTime(c.time)}</span>
                          </span>
                        ))}
                    </td>
                    <td className="ln">{l.n}</td>
                    <td className="code">
                      <span className="code-text" dangerouslySetInnerHTML={{ __html: hl(l.text) || '&#8203;' }} />
                    </td>
                  </tr>
                ));
              })}
            </tbody>
          </table>
        )}
      </KeyList>
    </div>
  );
}

/** Every file at a commit, and any one file's contents. */
export function TreeView({ root, rev, onClose, onHistory, onBlame }) {
  const [files, setFiles] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(null);
  const [content, setContent] = useState(null);
  const hl = useHighlighter(sel ? languageFor(sel) : null);
  useEsc(onClose);

  useEffect(() => {
    let alive = true;
    git.treeFiles(root, rev).then((f) => alive && setFiles(f.filter((x) => x.type === 'blob')), (e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, [root, rev]);
  useEffect(() => {
    if (!sel) return undefined;
    let alive = true;
    setContent(null);
    git.fileAt(root, rev, sel).then((c) => alive && setContent(c), (e) => alive && setContent({ error: e.message }));
    return () => {
      alive = false;
    };
  }, [root, rev, sel]);

  const shown = (files || []).filter((f) => !q || f.path.toLowerCase().includes(q.toLowerCase()));
  // Folders, shut until you open them; a filter shows its matches wherever they are.
  const [open, setOpen] = useState(() => new Set());
  const rows = useMemo(() => (q ? shown.map((file) => ({ file, depth: null })) : folderRows(files || [], { has: (d) => !open.has(d) })), [files, q, open]); // eslint-disable-line react-hooks/exhaustive-deps
  const flip = (d) =>
    setOpen((s) => {
      const n = new Set(s);
      if (!n.delete(d)) n.add(d);
      return n;
    });
  const lines = content && typeof content.text === 'string' ? content.text.replace(/\n$/, '').split('\n') : null;
  return (
    <div className="diff-view file-view">
      <Head icon="folder" title={<>Files at <span className="fv-rev mono">{/^[0-9a-f]{40,}$/.test(rev) ? shortHash(rev) : rev}</span></>} path={sel || ''} onClose={onClose}>
        {sel && (
          <>
            <button className="btn btn-sm ghost" onClick={() => onHistory(sel)}>
              <Icon name="clock" size={13} /> History
            </button>
            <button className="btn btn-sm ghost" onClick={() => onBlame(sel, rev)}>
              <Icon name="user" size={13} /> Blame
            </button>
          </>
        )}
      </Head>
      <div className="fh-body">
        <div className="fh-list">
          <div className="sb-filter">
            <Icon name="search" size={13} />
            <input value={q} placeholder={files ? `Filter ${files.length} files` : 'Filter'} aria-label="Filter files" spellCheck={false} onChange={(e) => setQ(e.target.value)} />
          </div>
          {error && <p className="dim">{error.message}</p>}
          {!files && !error && <div className="center-message small"><Spinner /></div>}
          <KeyList label="Files" role={q ? 'listbox' : 'tree'} follow={!!q}>
            {rows.slice(0, 3000).map(({ dir, name, depth, file }) => {
              if (dir) {
                const isOpen = open.has(dir);
                return (
                  <div key={`d:${dir}`} role="treeitem" aria-level={depth + 1} aria-expanded={isOpen} data-key={`d:${dir}`} data-name={name} className="fh-row tv-row" style={{ paddingLeft: 10 + depth * 14 }} onClick={() => flip(dir)} title={dir}>
                    <FoldArrow open={isOpen} size={11} />
                    <Icon name="folder" size={13} />
                    <span className="tv-name">{name}</span>
                  </div>
                );
              }
              const p = splitPath(file.path);
              return (
                <div key={file.path} role={q ? 'option' : 'treeitem'} aria-level={q ? undefined : depth + 1} aria-selected={sel === file.path} data-key={file.path} data-name={p.name} className={`fh-row tv-row${sel === file.path ? ' active' : ''}`} style={q ? undefined : { paddingLeft: 27 + depth * 14 }} onClick={() => setSel(file.path)} title={file.path}>
                  <Icon name="file" size={13} />
                  <span className="tv-name">{p.name}</span>
                  {q && <span className="tv-dir dim">{p.dir}</span>}
                </div>
              );
            })}
            {files && rows.length === 0 && <p className="dim tv-none">No files match.</p>}
            {rows.length > 3000 && <p className="dim tv-none">Showing the first 3,000. Filter to find the rest.</p>}
          </KeyList>
        </div>
        <div className="fh-diff dv-body">
          {!sel && <div className="center-message small"><p className="dim">Pick a file</p></div>}
          {sel && !content && <div className="center-message small"><Spinner /></div>}
          {content && content.error && <div className="center-message small"><p>{content.error}</p></div>}
          {content && content.binary && <div className="center-message small"><Icon name="file" size={22} /><p>Binary file</p></div>}
          {lines && (
            <table className="dv-table">
              <tbody>
                {lines.slice(0, 20000).map((l, i) => (
                  <tr key={i} className="dl">
                    <td className="ln">{i + 1}</td>
                    <td className="code">
                      <span className="code-text" dangerouslySetInnerHTML={{ __html: hl(l) || '&#8203;' }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
