import React, { useEffect, useMemo, useRef, useState } from 'react';
import { git, app, bus, popupMenu } from '../api.js';
import { fileKeys, inBrackets } from '../platform.js';
import { hunkMarks, markHtml } from '../lib/wordDiff.js';
import { parseDiff, buildHunkPatch, buildLinesPatch, splitRows } from '../lib/diffParse.js';
import { splitPath, STATUS_INFO } from '../lib/format.js';
import { Icon, Spinner, StatusBadge } from './common.jsx';
import { languageFor, useHighlighter } from '../lib/highlight.js';
import ConflictEditor from './ConflictEditor.jsx';
import KeyList from './KeyList.jsx';
import MediaDiff, { isImage } from './MediaDiff.jsx';

const LINE_CAP = 5000;

function Code({ html }) {
  return <span className="code-text" dangerouslySetInnerHTML={{ __html: html || '&#8203;' }} />;
}

/** Which lines a part of the diff is about; git's own words are its tooltip. */
function hunkLabel(h) {
  const [at, n] = h.newLines ? [h.newStart, h.newLines] : [h.oldStart, h.oldLines];
  const what = h.newLines ? '' : 'Removed ';
  const line = what ? 'line' : 'Line';
  return n > 1 ? `${what}${line}s ${at}–${at + n - 1}` : `${what}${line} ${at}`;
}

export default function DiffView({ root, spec, version, mode, setMode, onClose, actions, embedded = false, ignoreWhitespace = false, setIgnoreWhitespace, onHistory, onBlame, wrap = true, setWrap, place = null, onMoveFile, tipSeen = false, onTipSeen }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(() => new Map());
  const [showAll, setShowAll] = useState(false);
  const [tools, setTools] = useState(null); // where the conflict editor puts its controls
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

  // What changed within each line, by line.
  const marks = useMemo(() => {
    const m = new Map();
    for (const h of parsed ? parsed.hunks : []) for (const [i, ranges] of hunkMarks(h.lines)) m.set(h.lines[i], ranges);
    return m;
  }, [parsed]);
  const code = (l) => <Code html={markHtml(hl(l.text), marks.get(l))} />;

  // Next and previous change: from the one you went to last, or from where you've scrolled since.
  const bodyRef = useRef(null);
  const spot = useRef({ i: -1, top: 0 });
  const goTo = (i, stops) => {
    const el = bodyRef.current;
    el.querySelectorAll('.here').forEach((r) => r.classList.remove('here'));
    stops[i].classList.add('here');
    el.scrollTop += stops[i].getBoundingClientRect().top - el.getBoundingClientRect().top - 90;
    spot.current = { i, top: el.scrollTop };
  };
  const moveRef = useRef(null);
  moveRef.current = (step) => {
    const el = bodyRef.current;
    const stops = el ? [...el.querySelectorAll('[data-change]')] : [];
    if (el && el.scrollTop !== spot.current.top) {
      const line = el.getBoundingClientRect().top + 91;
      spot.current.i = stops.filter((r) => r.getBoundingClientRect().top <= line).length - 1;
    }
    const i = spot.current.i + step;
    if (stops[i]) return goTo(i, stops);
    return onMoveFile && onMoveFile(step, true);
  };
  useEffect(() => bus.on('diff-move', (step) => moveRef.current(step)), []);
  // Arriving from the change before or after, in another file.
  useEffect(() => {
    spot.current = { i: -1, top: 0 };
    const stops = parsed && spec.at && bodyRef.current ? [...bodyRef.current.querySelectorAll('[data-change]')] : [];
    if (stops.length) goTo(spec.at === 'last' ? stops.length - 1 : 0, stops);
  }, [parsed, spec.at]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleLine = (hi, li) => {
    if (!tipSeen && onTipSeen) onTipSeen();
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
      return actions.applyPatch(lines ? 'Stage lines' : 'Stage part', patch, { cached: true });
    }
    if (op === 'unstage') {
      const patch = lines ? buildLinesPatch(parsed, hi, sel, true) : buildHunkPatch(parsed, hi);
      return actions.applyPatch(lines ? 'Unstage lines' : 'Unstage part', patch, { cached: true, reverse: true });
    }
    if (op === 'discard') {
      const patch = lines ? buildLinesPatch(parsed, hi, sel, true) : buildHunkPatch(parsed, hi);
      const n = lines ? sel.size : parsed.hunks[hi].lines.filter((l) => l.type === '+' || l.type === '-').length;
      return actions.discardPatch(spec.path, patch, n);
    }
  };

  const file = { path: spec.path, origPath: spec.origPath, status: spec.status };
  const { dir, name } = splitPath(spec.path);

  let fileButtons = null;
  if (kind === 'unstaged') {
    fileButtons = (
      <>
        <button className="btn btn-sm ghost dv-tool" onClick={() => actions.discard([file])} title="Discard all changes to this file">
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
    body = <ConflictEditor key={spec.path} root={root} path={spec.path} hl={hl} actions={actions} version={version} onDone={onClose} slot={tools} onHistory={onHistory} onBlame={onBlame} />;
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
      const what = n ? `${n} line${n > 1 ? 's' : ''}` : 'this part';
      hunks.push(
        <div className="hunk" key={hi}>
          <div className="hunk-head">
            <span className="hunk-range" title={h.header}>
              {hunkLabel(h)}
            </span>
            {h.context && <span className="hunk-ctx">{h.context}</span>}
            <span className="ph-spacer" />
            <span className="hunk-buttons">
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
            </span>
          </div>
          {unified ? (
            <table className="dv-table">
              <tbody>
                {h.lines.map((l, li) => {
                  const isChange = l.type === '+' || l.type === '-';
                  const isSel = sel && sel.has(li);
                  const before = h.lines[li - 1];
                  const starts = isChange && !(before && before.type !== ' ');
                  const cls = l.type === '+' ? 'add' : l.type === '-' ? 'del' : l.type === '\\' ? 'meta' : '';
                  return (
                    <tr
                      key={li}
                      role={lineSelectable && isChange ? 'option' : undefined}
                      aria-selected={lineSelectable && isChange ? !!isSel : undefined}
                      data-key={`${hi}:${li}`}
                      data-change={starts ? '' : undefined}
                      className={`dl ${cls}${isSel ? ' sel' : ''}${lineSelectable && isChange ? ' selectable' : ''}`}
                      onClick={lineSelectable && isChange ? () => toggleLine(hi, li) : undefined}
                    >
                      <td className="ln">{l.oldNo ?? ''}</td>
                      <td className="ln">{l.newNo ?? ''}</td>
                      <td className="sign">{l.type === '\\' ? '' : l.type === ' ' ? '' : l.type === '-' ? '−' : '+'}</td>
                      <td className="code">{l.type === '\\' ? <span className="code-text">{l.text}</span> : code(l)}</td>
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
                {splitRows(h).map((r, ri, all) => {
                  const changed = (x) => !!x && ((x.left && x.left.type === '-') || (x.right && x.right.type === '+'));
                  const lc = r.left ? (r.left.type === '-' ? 'del' : '') : 'empty';
                  const rc = r.right ? (r.right.type === '+' ? 'add' : '') : 'empty';
                  return (
                    <tr key={ri} className="dl" data-change={changed(r) && !changed(all[ri - 1]) ? '' : undefined}>
                      <td className={`ln ${lc}`}>{r.left?.oldNo ?? ''}</td>
                      <td className={`code ${lc}`}>{r.left && code(r.left)}</td>
                      <td className={`ln ${rc}`}>{r.right?.newNo ?? ''}</td>
                      <td className={`code ${rc}`}>{r.right && code(r.right)}</td>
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
        {lineSelectable && unified && !tipSeen && <div className="dv-tip">Tip: click lines to select them, then stage or discard just those lines.</div>}
        {ws && (kind === 'unstaged' || kind === 'staged') && <div className="dv-tip">Whitespace changes are hidden, so staging parts or lines is off. Show them again with the ¶ button to stage parts.</div>}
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
  const canOpen = kind !== 'commit' && kind !== 'conflict' && spec.status !== 'D';
  // In a narrow pane the header's tools are in here too.
  const moreMenu = async (anchor) => {
    const known = spec.status !== '?';
    const narrow = anchor.closest('.dv-head').offsetWidth < 700;
    const id = await popupMenu(
      [
        ...(!media && setWrap ? [{ id: 'wrap', label: 'Wrap long lines', checked: wrap }] : []),
        ...(narrow && !media && setIgnoreWhitespace ? [{ id: 'ws', label: 'Hide whitespace changes', checked: ws }] : []),
        ...(narrow && !media ? [{ id: 'split', label: 'Old and new side by side', checked: !unified }] : []),
        ...(media ? [] : [{ type: 'separator' }, { id: 'next', label: 'Next change', hint: '⌥↓' }, { id: 'prev', label: 'Previous change', hint: '⌥↑' }]),
        ...(narrow || !place ? [] : [{ id: 'next-file', label: 'Next file', hint: fileKeys('↓') }, { id: 'prev-file', label: 'Previous file', hint: fileKeys('↑') }]),
        ...(narrow ? [{ type: 'separator' }] : []),
        ...(narrow && onHistory && known ? [{ id: 'history', label: 'File history', icon: 'clock' }] : []),
        ...(narrow && onBlame && !media && known && spec.status !== 'D' ? [{ id: 'blame', label: 'Blame: who changed each line', icon: 'user' }] : []),
        ...(narrow && canOpen ? [{ id: 'open', label: 'Open file', icon: 'external' }] : []),
        ...(narrow && kind === 'unstaged' ? [{ type: 'separator' }, { id: 'discard', label: 'Discard file', icon: 'trash', danger: true }] : []),
      ],
      anchor,
    );
    if (id === 'wrap') setWrap(!wrap);
    if (id === 'next' || id === 'prev') moveRef.current(id === 'next' ? 1 : -1);
    if (id === 'next-file' || id === 'prev-file') onMoveFile(id === 'next-file' ? 1 : -1);
    if (id === 'ws') setIgnoreWhitespace(!ws);
    if (id === 'split') setMode(unified ? 'split' : 'unified');
    if (id === 'history') onHistory(spec.path);
    if (id === 'blame') onBlame(spec.path, kind === 'commit' ? spec.hash : null);
    if (id === 'open') app.openFile(root, spec.path);
    if (id === 'discard') actions.discard([file]);
  };
  return (
    <div className={`diff-view${embedded ? ' embedded' : ''}`}>
      <div className={`dv-head${kind === 'conflict' ? ' conflict' : ''}`}>
        {!embedded && (
          <button className="icon-btn" onClick={onClose} title="Back to graph (Esc)">
            <Icon name="arrowLeft" size={16} />
          </button>
        )}
        <StatusBadge status={spec.status} />
        <div className="dv-path" title={spec.origPath ? `${spec.origPath} → ${spec.path}` : spec.path}>
          {spec.origPath && spec.origPath !== spec.path && <span className="dv-dir">{spec.origPath} → </span>}
          <span className="dv-dir from-start">
            <bdi>{dir}</bdi>
          </span>
          <span className="dv-name">{name}</span>
        </div>
        {kind !== 'conflict' && <span className="dv-kind">{kind === 'commit' ? info.label.toLowerCase() : kind === 'worktree' ? 'vs working copy' : kind}</span>}
        {parsed && !parsed.binary && (
          <span className="dv-stats">
            <span className="add">+{parsed.adds}</span>
            <span className="del">−{parsed.dels}</span>
          </span>
        )}
        <span className="ph-spacer" />
        {place && place.count > 1 && (
          <span className="dv-place">
            <button className="icon-btn" disabled={place.index === 0} onClick={() => onMoveFile(-1)} title={`Previous file${inBrackets(fileKeys('↑'))}`}>
              <Icon name="chevronUp" size={14} />
            </button>
            <span title="This file’s place in the list">
              {place.index + 1} of {place.count}
            </span>
            <button className="icon-btn" disabled={place.index === place.count - 1} onClick={() => onMoveFile(1)} title={`Next file${inBrackets(fileKeys('↓'))}`}>
              <Icon name="chevronDown" size={14} />
            </button>
          </span>
        )}
        {kind !== 'conflict' && !media && setIgnoreWhitespace && (
          <button className={`icon-btn${embedded ? '' : ' dv-tool'}${ws ? ' on' : ''}`} aria-pressed={ws} onClick={() => setIgnoreWhitespace(!ws)} title={ws ? 'Whitespace changes are hidden: click to show them' : 'Hide whitespace changes: spaces, tabs and line endings'}>
            <Icon name="pilcrow" size={14} />
          </button>
        )}
        {!embedded && kind !== 'conflict' && onHistory && spec.status !== '?' && (
          <button className="icon-btn dv-tool" onClick={() => onHistory(spec.path)} title="File history">
            <Icon name="clock" size={14} />
          </button>
        )}
        {!embedded && kind !== 'conflict' && onBlame && !media && spec.status !== '?' && spec.status !== 'D' && (
          <button className="icon-btn dv-tool" onClick={() => onBlame(spec.path, kind === 'commit' ? spec.hash : null)} title="Blame: who changed each line">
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
        {canOpen && (
          <button className="icon-btn dv-tool" onClick={() => app.openFile(root, spec.path)} title="Open file">
            <Icon name="external" size={14} />
          </button>
        )}
        {!embedded && kind !== 'conflict' && (
          <button className={`icon-btn dv-more${media ? ' narrow-only' : ''}`} onClick={(e) => moreMenu(e.currentTarget)} title="More for this file">
            <Icon name="more" size={15} />
          </button>
        )}
        {fileButtons}
        {kind === 'conflict' && <div className="ce-tools" ref={setTools} />}
      </div>
      {kind === 'conflict' ? (
        <div className="dv-body conflict">{body}</div>
      ) : (
        <KeyList className={`dv-body${wrap ? '' : ' no-wrap'}`} innerRef={bodyRef} label={`Changes in ${name}`}>
          {body}
        </KeyList>
      )}
    </div>
  );
}
