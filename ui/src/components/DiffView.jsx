import React, { useEffect, useMemo, useRef, useState } from 'react';
import { git, app } from '../api.js';
import { ui } from '../ui.js';
import { parseDiff, buildHunkPatch, buildLinesPatch, splitRows } from '../lib/diffParse.js';
import { splitPath, STATUS_INFO } from '../lib/format.js';
import { Icon, Spinner, StatusBadge } from './common.jsx';
import { languageFor, useHighlighter } from '../lib/highlight.js';
import ConflictEditor from './ConflictEditor.jsx';
import MediaDiff, { isImage } from './MediaDiff.jsx';

const LINE_CAP = 5000;

function Code({ html }) {
  return <span className="code-text" dangerouslySetInnerHTML={{ __html: html || '&#8203;' }} />;
}

export default function DiffView({ root, spec, version, mode, setMode, onClose, actions, embedded = false, ignoreWhitespace = false, setIgnoreWhitespace, onHistory, onBlame }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(() => new Map());
  const [showAll, setShowAll] = useState(false);
  const lang = languageFor(spec.path);
  const hl = useHighlighter(lang);
  const reloadKey = spec.kind === 'commit' ? 0 : version;
  const media = spec.kind !== 'conflict' && isImage(spec.path);
  const ws = !!ignoreWhitespace && spec.kind !== 'conflict';

  useEffect(() => {
    let alive = true;
    setError(null);
    if (spec.kind === 'conflict' || media) {
      // After the reset below has run (effects run in order).
      Promise.resolve().then(() => alive && setData({ text: '', skip: true }));
      return () => {
        alive = false;
      };
    }
    git
      .diff(root, ws ? { ...spec, ignoreWhitespace: true } : spec)
      .then((d) => {
        if (!alive) return;
        setData(d);
        setSelected(new Map());
      })
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, [root, spec.kind, spec.path, spec.hash, spec.base, spec.origPath, reloadKey, ws]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setData(null);
    setShowAll(false);
  }, [spec.kind, spec.path, spec.hash, spec.base]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || document.querySelector('.modal-backdrop')) return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const parsed = useMemo(() => (data && !data.conflict && !data.tooLarge && !data.skip ? parseDiff(data.text) : null), [data]);
  const kind = spec.kind;
  const lineSelectable = ((kind === 'unstaged' && !spec.untracked) || kind === 'staged') && !ws;
  const lfsPointer = !!parsed && parsed.hunks.some((h) => h.lines.some((l) => l.text.startsWith('version https://git-lfs.github.com/spec/')));
  const unified = mode !== 'split' || kind === 'conflict';

  const toggleLine = (hi, li) => {
    setSelected((prev) => {
      const next = new Map(prev);
      const set = new Set(next.get(hi) || []);
      set.has(li) ? set.delete(li) : set.add(li);
      if (set.size) next.set(hi, set);
      else next.delete(hi);
      return next;
    });
  };

  const hunkOp = async (hi, op) => {
    const sel = selected.get(hi);
    const lines = sel && sel.size > 0;
    if (op === 'stage') {
      const patch = lines ? buildLinesPatch(parsed, hi, sel, false) : buildHunkPatch(parsed, hi);
      return actions.applyPatch(lines ? 'Stage lines' : 'Stage hunk', patch, { cached: true });
    }
    if (op === 'unstage') {
      const patch = lines ? buildLinesPatch(parsed, hi, sel, true) : buildHunkPatch(parsed, hi);
      return actions.applyPatch(lines ? 'Unstage lines' : 'Unstage hunk', patch, { cached: true, reverse: true });
    }
    if (op === 'discard') {
      const ok = await ui.confirm({
        title: lines ? `Discard ${sel.size} selected line${sel.size > 1 ? 's' : ''}?` : 'Discard this hunk?',
        message: 'These changes will be removed from your working directory. This can’t be undone.',
        confirmLabel: 'Discard',
        danger: true,
      });
      if (!ok) return;
      const patch = lines ? buildLinesPatch(parsed, hi, sel, true) : buildHunkPatch(parsed, hi);
      return actions.applyPatch(lines ? 'Discard lines' : 'Discard hunk', patch, { reverse: true });
    }
  };

  const file = { path: spec.path, origPath: spec.origPath, status: spec.status };
  const { dir, name } = splitPath(spec.path);

  let fileButtons = null;
  if (kind === 'unstaged') {
    fileButtons = (
      <>
        <button className="btn btn-sm ghost" onClick={() => actions.discard([file])} title="Discard all changes to this file">
          <Icon name="trash" size={13} /> <span className="wide-only">Discard file</span>
        </button>
        <button className="btn btn-sm stage" onClick={() => actions.stage([spec.path])}>
          Stage file
        </button>
      </>
    );
  } else if (kind === 'staged') {
    fileButtons = (
      <button className="btn btn-sm unstage" onClick={() => actions.unstage([spec.path, ...(spec.origPath ? [spec.origPath] : [])])}>
        Unstage file
      </button>
    );
  } else if (kind === 'conflict') {
    fileButtons = (
      <>
        <button className="btn btn-sm" onClick={() => actions.resolve(spec.path, 'ours')} title="Keep the version from your current branch">
          Take current
        </button>
        <button className="btn btn-sm" onClick={() => actions.resolve(spec.path, 'theirs')} title="Keep the incoming version">
          Take incoming
        </button>
        <button className="btn btn-sm stage" onClick={() => actions.resolve(spec.path, null)} title="You edited the file yourself. Stage it as resolved.">
          Mark resolved
        </button>
      </>
    );
  }

  let body;
  if (error) {
    body = (
      <div className="center-message small">
        <Icon name="alert" size={22} />
        <p>{error.message}</p>
      </div>
    );
  } else if (!data) {
    body = (
      <div className="center-message small">
        <Spinner />
      </div>
    );
  } else if (data.tooLarge) {
    body = <div className="center-message small"><p>This diff is too large to show.</p></div>;
  } else if (kind === 'conflict') {
    body = <ConflictEditor root={root} path={spec.path} hl={hl} actions={actions} version={version} onDone={onClose} />;
  } else if (media || parsed.binary || lfsPointer) {
    body = <MediaDiff root={root} spec={spec} />;
  } else if (!parsed.hunks.length) {
    body = (
      <div className="center-message small">
        <p>{parsed.header.some((l) => l.startsWith('old mode')) ? 'Only the file mode changed.' : 'No changes to show.'}</p>
      </div>
    );
  } else {
    let budget = showAll ? Infinity : LINE_CAP;
    let hidden = 0;
    const hunks = [];
    parsed.hunks.forEach((h, hi) => {
      if (budget <= 0) {
        hidden += h.lines.length;
        return;
      }
      budget -= h.lines.length;
      const sel = selected.get(hi);
      const n = sel ? sel.size : 0;
      const what = n ? `${n} line${n > 1 ? 's' : ''}` : 'hunk';
      hunks.push(
        <div className="hunk" key={hi}>
          <div className="hunk-head">
            <span className="hunk-range">{h.header.replace(/^(@@[^@]*@@).*$/, '$1')}</span>
            {h.context && <span className="hunk-ctx">{h.context}</span>}
            <span className="ph-spacer" />
            {n > 0 && (
              <button className="link-btn" onClick={() => setSelected((p) => { const m = new Map(p); m.delete(hi); return m; })}>
                clear selection
              </button>
            )}
            {kind === 'unstaged' && !spec.untracked && (
              <>
                <button className="btn btn-xs ghost" onClick={() => hunkOp(hi, 'discard')}>
                  Discard {what}
                </button>
                <button className="btn btn-xs stage" onClick={() => hunkOp(hi, 'stage')}>
                  Stage {what}
                </button>
              </>
            )}
            {kind === 'staged' && (
              <button className="btn btn-xs unstage" onClick={() => hunkOp(hi, 'unstage')}>
                Unstage {what}
              </button>
            )}
          </div>
          {unified ? (
            <table className="dv-table">
              <tbody>
                {h.lines.map((l, li) => {
                  const isChange = l.type === '+' || l.type === '-';
                  const isSel = sel && sel.has(li);
                  const cls = l.type === '+' ? 'add' : l.type === '-' ? 'del' : l.type === '\\' ? 'meta' : '';
                  return (
                    <tr
                      key={li}
                      className={`dl ${cls}${isSel ? ' sel' : ''}${lineSelectable && isChange ? ' selectable' : ''}`}
                      onClick={lineSelectable && isChange ? () => toggleLine(hi, li) : undefined}
                    >
                      <td className="ln">{l.oldNo ?? ''}</td>
                      <td className="ln">{l.newNo ?? ''}</td>
                      <td className="sign">{l.type === '\\' ? '' : l.type === ' ' ? '' : l.type === '-' ? '−' : '+'}</td>
                      <td className="code">{l.type === '\\' ? <span className="code-text">{l.text}</span> : <Code html={hl(l.text)} />}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <table className="dv-table split">
              <colgroup>
                <col className="ln-col" />
                <col />
                <col className="ln-col" />
                <col />
              </colgroup>
              <tbody>
                {splitRows(h).map((r, ri) => {
                  const lc = r.left ? (r.left.type === '-' ? 'del' : '') : 'empty';
                  const rc = r.right ? (r.right.type === '+' ? 'add' : '') : 'empty';
                  return (
                    <tr key={ri} className="dl">
                      <td className={`ln ${lc}`}>{r.left?.oldNo ?? ''}</td>
                      <td className={`code ${lc}`}>{r.left && <Code html={hl(r.left.text)} />}</td>
                      <td className={`ln ${rc}`}>{r.right?.newNo ?? ''}</td>
                      <td className={`code ${rc}`}>{r.right && <Code html={hl(r.right.text)} />}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>,
      );
    });
    body = (
      <>
        {lineSelectable && unified && <div className="dv-tip">Tip: click lines to select them, then stage or discard just those lines.</div>}
        {ws && (kind === 'unstaged' || kind === 'staged') && <div className="dv-tip">Whitespace changes are hidden, so staging by hunk or line is off. Turn “Ignore whitespace” off to stage parts.</div>}
        {hunks}
        {hidden > 0 && (
          <div className="center-message small">
            <button className="btn" onClick={() => setShowAll(true)}>
              Show {hidden.toLocaleString()} more lines
            </button>
          </div>
        )}
      </>
    );
  }

  const info = STATUS_INFO[spec.status] || STATUS_INFO.M;
  return (
    <div className={`diff-view${embedded ? ' embedded' : ''}`}>
      <div className="dv-head">
        {!embedded && (
          <button className="icon-btn" onClick={onClose} title="Back to graph (Esc)">
            <Icon name="arrowLeft" size={16} />
          </button>
        )}
        <StatusBadge status={spec.status} />
        <div className="dv-path" title={spec.origPath ? `${spec.origPath} → ${spec.path}` : spec.path}>
          {spec.origPath && spec.origPath !== spec.path && <span className="dv-dir">{spec.origPath} → </span>}
          <span className="dv-dir">{dir}</span>
          <span className="dv-name">{name}</span>
        </div>
        <span className="dv-kind">{kind === 'commit' ? info.label.toLowerCase() : kind === 'conflict' ? 'conflict' : kind === 'worktree' ? 'vs working copy' : kind}</span>
        {parsed && !parsed.binary && (
          <span className="dv-stats">
            <span className="add">+{parsed.adds}</span>
            <span className="del">−{parsed.dels}</span>
          </span>
        )}
        <span className="ph-spacer" />
        {kind !== 'conflict' && !media && setIgnoreWhitespace && (
          <button className={`chip-toggle${ws ? ' on' : ''}`} onClick={() => setIgnoreWhitespace(!ws)} title="Hide changes that only add or remove spaces, tabs or line endings">
            <span className="wide-only">Ignore </span>whitespace
          </button>
        )}
        {!embedded && onHistory && spec.status !== '?' && (
          <button className="icon-btn" onClick={() => onHistory(spec.path)} title="File history">
            <Icon name="clock" size={14} />
          </button>
        )}
        {!embedded && onBlame && spec.status !== '?' && spec.status !== 'D' && (
          <button className="icon-btn" onClick={() => onBlame(spec.path, kind === 'commit' ? spec.hash : null)} title="Blame: who changed each line">
            <Icon name="user" size={14} />
          </button>
        )}
        {kind !== 'conflict' && !media && (
          <div className="seg">
            <button className={unified ? 'on' : ''} onClick={() => setMode('unified')} title="Unified view">
              <Icon name="unified" size={13} />
            </button>
            <button className={!unified ? 'on' : ''} onClick={() => setMode('split')} title="Split view">
              <Icon name="split" size={13} />
            </button>
          </div>
        )}
        {fileButtons}
        {kind !== 'commit' && spec.status !== 'D' && (
          <button className="icon-btn" onClick={() => app.openFile(root, spec.path)} title="Open file">
            <Icon name="external" size={14} />
          </button>
        )}
        {!embedded && (
          <button className="icon-btn" onClick={onClose} title="Close (Esc)">
            <Icon name="x" size={15} />
          </button>
        )}
      </div>
      <div className={`dv-body${kind === 'conflict' ? ' conflict' : ''}`}>{body}</div>
    </div>
  );
}
