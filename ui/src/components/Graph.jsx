import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { WIP_HASH } from '../lib/graphLayout.js';
import { laneGeometry, autoGraphWidth, fitColumns, timeGaps, gapLabel, MSG_ROOM, REFS_FOLD } from '../lib/graphGeometry.js';
import { laneColor, colorFor, hexToRgba, initials, relativeTime, shortTime, formatDate, shortHash } from '../lib/format.js';
import { commitMatches, refKind } from '../lib/refs.js';
import { app, bus } from '../api.js';
import { ui } from '../ui.js';
import { Icon, MidName } from './common.jsx';
import { refKeys } from './Sidebar.jsx';
import { avatarImage, useAvatarVersion } from '../avatars.js';
import { COLUMN_DEFS, DEFAULT_COLUMNS, resolveColumns } from '../lib/columns.js';
import { currentTheme, isLightColor, onThemeChange, themeVersion } from '../theme.js';
import { Popover } from './Dropdown.jsx';
import KeyList from './KeyList.jsx';
import { moveTo } from '../lib/listKeys.js';
import { inBrackets, isMod, keys, revealLabel } from '../platform.js';

const ROW_H = 32;
const NODE_R = 10.5;
const GEAR_W = 30;
const SEARCH_ROOM = 320; // a message column narrower than this has the search as an icon
const OVERSCAN = 12;
const CORNER = 8;

function strokePath(ctx, color, dashed, build) {
  ctx.strokeStyle = color;
  ctx.setLineDash(dashed ? [3, 3] : []);
  ctx.beginPath();
  build();
  ctx.stroke();
}

function drawGraph(canvas, rows, first, last, width, opts) {
  const dpr = window.devicePixelRatio || 1;
  const height = Math.max(1, (last - first) * ROW_H);
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext('2d');
  const theme = currentTheme();
  const BG = theme.vars['--graph-bg'];
  const RING = theme.dark ? '#ffffff' : theme.vars['--text'];
  const { x: X, folded } = opts.geo;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Lines first
  for (let i = first; i < last; i++) {
    const r = rows[i];
    const y0 = (i - first) * ROW_H;
    const ym = y0 + ROW_H / 2;
    const y1 = y0 + ROW_H;
    const cx = X(r.col);
    ctx.lineWidth = 2;

    for (let k = 0; k < r.before.length && !folded; k++) {
      const l = r.before[k];
      if (!l) continue;
      const color = laneColor(l.color);
      const xk = X(k);
      if (l.hash !== r.hash) {
        strokePath(ctx, color, l.dashed, () => {
          ctx.moveTo(xk, y0);
          ctx.lineTo(xk, y1);
        });
      } else if (k === r.col) {
        strokePath(ctx, color, l.dashed, () => {
          ctx.moveTo(xk, y0);
          ctx.lineTo(xk, ym);
        });
      } else {
        const s = Math.sign(cx - xk);
        const rad = Math.min(CORNER, Math.abs(cx - xk), ROW_H / 2);
        strokePath(ctx, color, l.dashed, () => {
          ctx.moveTo(xk, y0);
          ctx.lineTo(xk, ym - rad);
          ctx.quadraticCurveTo(xk, ym, xk + s * rad, ym);
          ctx.lineTo(cx, ym);
        });
      }
    }

    for (const e of folded ? [] : r.parentEdges) {
      const color = laneColor(e.color);
      const xt = X(e.to);
      if (e.to === r.col) {
        strokePath(ctx, color, r.isWip, () => {
          ctx.moveTo(cx, ym);
          ctx.lineTo(cx, y1);
        });
      } else {
        const s = Math.sign(xt - cx);
        const rad = Math.min(CORNER, Math.abs(xt - cx), ROW_H / 2);
        strokePath(ctx, color, r.isWip, () => {
          ctx.moveTo(cx, ym);
          ctx.lineTo(xt - s * rad, ym);
          ctx.quadraticCurveTo(xt, ym, xt, ym + rad);
          ctx.lineTo(xt, y1);
        });
      }
    }

    // connector from the branch/tag column to the node
    if (opts.refMap.has(r.hash)) {
      ctx.lineWidth = 1.5;
      ctx.globalAlpha = 0.55;
      strokePath(ctx, laneColor(r.color), false, () => {
        ctx.moveTo(0, ym);
        ctx.lineTo(cx - NODE_R, ym);
      });
      ctx.globalAlpha = 1;
    }
  }

  // Nodes on top
  ctx.setLineDash([]);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 7.5px -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif';
  for (let i = first; i < last; i++) {
    const r = rows[i];
    const ym = (i - first) * ROW_H + ROW_H / 2;
    const cx = X(r.col);
    const color = laneColor(r.color);
    const dim = opts.matchSet && !r.isWip && !opts.matchSet.has(i);
    const selected = opts.selectedSet.has(r.hash);
    if (dim) {
      // opaque backing so the lane line doesn't show through a faded node
      ctx.globalAlpha = 1;
      ctx.fillStyle = BG;
      ctx.beginPath();
      ctx.arc(cx, ym, r.isMerge ? 5 : NODE_R, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = dim ? 0.28 : 1;
    if (r.isWip) {
      ctx.fillStyle = BG;
      ctx.beginPath();
      ctx.arc(cx, ym, NODE_R, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 2.5]);
      ctx.strokeStyle = color;
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (r.isMerge) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(cx, ym, 5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // a ring in the lane's colour says which branch; inside it, who
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(cx, ym, NODE_R, 0, Math.PI * 2);
      ctx.fill();
      const img = avatarImage(r.commit.email);
      if (img) {
        // profile picture inside a ring of the lane color
        const ir = NODE_R - 2;
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, ym, ir, 0, Math.PI * 2);
        ctx.clip();
        ctx.fillStyle = BG;
        ctx.fillRect(cx - ir, ym - ir, ir * 2, ir * 2);
        ctx.drawImage(img, cx - ir, ym - ir, ir * 2, ir * 2);
        ctx.restore();
      } else {
        const person = colorFor(r.commit.email || r.commit.author);
        ctx.fillStyle = BG;
        ctx.beginPath();
        ctx.arc(cx, ym, NODE_R - 1.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = person;
        ctx.beginPath();
        ctx.arc(cx, ym, NODE_R - 2.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = isLightColor(person) ? 'rgba(12, 14, 18, 0.88)' : '#ffffff';
        ctx.fillText(initials(r.commit.author), cx, ym + 0.5);
      }
    }
    if (selected) {
      ctx.lineWidth = 2;
      ctx.strokeStyle = RING;
      ctx.beginPath();
      ctx.arc(cx, ym, (r.isMerge ? 5 : NODE_R) + 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

const refIcon = (p) => (p.kind === 'head' ? 'target' : p.isHead ? 'check' : p.kind === 'local' ? 'laptop' : p.kind === 'remote' ? 'cloud' : 'tag');

// What a pill, a tile or a pop-up row does when pressed: double-click checks
// it out, right-click opens its menu, and it drags like the side bar's rows.
const refHandlers = (p, actions) => ({
  onDoubleClick: (e) => {
    e.stopPropagation();
    actions.checkout(p);
  },
  onContextMenu: (e) => {
    e.preventDefault();
    e.stopPropagation();
    actions.refMenu(p);
  },
  ...(p.kind === 'head' ? {} : refKeys(`${p.kind}:${p.name}`)),
});

function RefPills({ pills, color, actions, folded }) {
  if (!pills || !pills.length) return null;
  const [first, ...rest] = pills;
  if (folded) {
    // a folded column: one tile in the lane's colour, its icon saying what the first ref is
    return (
      <span
        className={`ref-tile ${first.kind}${first.isHead ? ' is-head' : ''}`}
        style={{ borderColor: hexToRgba(color, 0.9), background: hexToRgba(color, first.isHead ? 0.5 : 0.26) }}
        {...refHandlers(first, actions)}
      >
        <Icon name={refIcon(first)} size={12} strokeWidth={first.isHead ? 3 : 2.2} />
        {rest.length > 0 && <span className="ref-tile-count">{pills.length}</span>}
      </span>
    );
  }
  // a row with several refs opens the pop-up instead of a tooltip, which says the same
  const pill = (p) => (
    <span
      key={`${p.kind}:${p.name}`}
      className={`ref-pill ${p.kind}${p.isHead ? ' is-head' : ''}`}
      style={{ borderColor: hexToRgba(color, 0.9), background: hexToRgba(color, p.isHead ? 0.42 : 0.2) }}
      title={
        rest.length ? undefined
        : p.kind === 'head' ? p.name
        : `${p.name}${p.kind === 'local' && p.remotes.length ? `  (also ${p.remotes.join(', ')})` : ''}\nDouble-click to check out · drag onto a branch, a remote or a commit for more`
      }
      {...refHandlers(p, actions)}
    >
      {p.isHead && p.kind !== 'head' && <Icon name="check" size={11} strokeWidth={3} />}
      {p.kind === 'local' && <Icon name="laptop" size={11} />}
      {(p.kind === 'remote' || (p.kind === 'local' && p.remotes.length > 0)) && <Icon name="cloud" size={11} />}
      {p.kind === 'tag' && <Icon name="tag" size={11} />}
      <span className="ref-name">
        <MidName text={p.name} />
      </span>
    </span>
  );
  return (
    <div className="ref-pills">
      {pill(first)}
      {rest.length > 0 && (
        <span className="ref-more" style={{ borderColor: hexToRgba(color, 0.6) }}>
          +{rest.length}
        </span>
      )}
    </div>
  );
}

/**
 * Every branch and tag on a commit, opened by pointing at the row's Branch / Tag
 * cell. It sits outside the column, so long names show whole, and each row
 * works like the pill it stands for.
 */
function RefPopover({ pop, pills, actions, onSelect, onEnter, onLeave }) {
  const ref = useRef(null);
  const [place, setPlace] = useState(null);
  const { rect, color } = pop;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = el.offsetHeight;
    const left = Math.max(8, Math.min(rect.left + 4, window.innerWidth - el.offsetWidth - 8));
    // it overlaps the cell by a few pixels, so the pointer never crosses the next row on its way in
    const below = rect.bottom - 3 + h <= window.innerHeight - 8;
    setPlace(below ? { left, top: rect.bottom - 3 } : { left, top: Math.max(8, rect.top + 3 - h) });
  }, [rect, pills.length]);
  return (
    <div
      ref={ref}
      className="ref-pop"
      style={{ ...(place || { left: rect.left + 4, top: rect.bottom - 3, visibility: 'hidden' }), maxWidth: Math.min(480, window.innerWidth - 16), minWidth: Math.max(220, rect.width - 8) }}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
    >
      <div className="ref-pop-list">
        {pills.map((p) => (
          <div
            key={`${p.kind}:${p.name}`}
            className={`ref-pop-item${p.isHead ? ' is-head' : ''}`}
            onMouseDown={(e) => e.button === 0 && onSelect()}
            {...refHandlers(p, actions)}
          >
            <span className="ref-tile small" style={{ borderColor: hexToRgba(color, 0.9), background: hexToRgba(color, p.isHead ? 0.5 : 0.26) }}>
              <Icon name={refIcon(p)} size={11} strokeWidth={p.isHead ? 3 : 2.2} />
            </span>
            <span className="ref-pop-name">{p.name}</span>
            <span className="ref-pop-kind">{refKind(p)}</span>
          </div>
        ))}
      </div>
      <div className="ref-pop-foot">Double-click to check out · right-click for more · drag onto a branch or a commit</div>
    </div>
  );
}

function WipSummary({ snap }) {
  const all = new Map();
  for (const f of [...snap.status.staged, ...snap.status.unstaged, ...snap.status.conflicted]) {
    if (!all.has(f.path)) all.set(f.path, f.status);
  }
  let mod = 0;
  let add = 0;
  let del = 0;
  for (const s of all.values()) {
    if (s === 'A' || s === '?') add++;
    else if (s === 'D') del++;
    else mod++;
  }
  return (
    <span className="wip-summary">
      <span className="wip-label">Uncommitted changes</span>
      {mod > 0 && (
        <span className="wip-count mod">
          <Icon name="edit" size={11} /> {mod}
        </span>
      )}
      {add > 0 && (
        <span className="wip-count add">
          <Icon name="plus" size={11} /> {add}
        </span>
      )}
      {del > 0 && (
        <span className="wip-count del">
          <Icon name="minus" size={11} /> {del}
        </span>
      )}
      {snap.state && <span className="wip-count warn">{snap.state} in progress</span>}
    </span>
  );
}

function ColumnsMenu({ cols, settings, updateSettings }) {
  const toggle = (id) => updateSettings({ columns: { ...cols, [id]: { ...cols[id], show: !cols[id].show } } });
  const row = (checked, label, onClick, hint) => (
    <div className="mn-item" role="menuitemcheckbox" aria-checked={!!checked} data-key={label} onClick={onClick}>
      <span className="mn-check">{checked && <Icon name="check" size={12} strokeWidth={2.6} />}</span>
      <span className="mn-label">{label}</span>
      {hint && <span className="mn-hint">{hint}</span>}
    </div>
  );
  return (
    <KeyList className="mn" role="menu" label="Columns" autoFocus>
      <div className="mn-header">Columns</div>
      {COLUMN_DEFS.filter((d) => !d.flex).map((d) => (
        <React.Fragment key={d.id}>{row(cols[d.id].show, d.label, () => toggle(d.id))}</React.Fragment>
      ))}
      <div className="mn-sep" />
      {row(settings.showDescription !== false, 'Show commit description', () => updateSettings({ showDescription: settings.showDescription === false }))}
      <div className="mn-header">Date format</div>
      {row(settings.dateFormat !== 'absolute', 'Relative', () => updateSettings({ dateFormat: 'relative' }), '3 days ago')}
      {row(settings.dateFormat === 'absolute', 'Absolute', () => updateSettings({ dateFormat: 'absolute' }), 'Nov 9, 11:08 AM')}
      <div className="mn-sep" />
      <div className="mn-item" role="menuitemcheckbox" aria-checked={false} data-key="reset" onClick={() => updateSettings({ columns: { ...cols, ...Object.fromEntries(Object.keys(DEFAULT_COLUMNS).map((id) => [id, { ...cols[id], width: DEFAULT_COLUMNS[id].width }])) } })}>
        <span className="mn-check" />
        <span className="mn-label">Reset column widths</span>
      </div>
    </KeyList>
  );
}

// The tint on a commit that just arrived. A row scrolled back into view is drawn
// again, so the tint starts from as far along as it already is.
const MARKS = { good: { icon: 'check', label: 'Works', title: 'Marked good' }, bad: { icon: 'x', label: 'Broken', title: 'Marked bad' }, first: { icon: 'x', label: 'First bad commit', title: 'The commit that broke it' }, skip: { icon: 'minus', label: 'Skipped', title: 'Skipped: it couldn’t be tested' } };

/** What you said about a commit while bisecting: an icon and a word, not only a colour. */
function BisectMark({ kind }) {
  const m = MARKS[kind];
  return (
    <span className={`g-mark ${kind === 'first' ? 'bad' : kind}`} title={m.title}>
      <Icon name={m.icon} size={11} strokeWidth={2.4} />
      {m.label}
    </span>
  );
}

function FreshTint({ at }) {
  const [delay] = useState(() => at - Date.now());
  return <span className="g-fresh" style={{ animationDelay: `${delay}ms` }} />;
}

// Where each repository's graph was scrolled to, so coming back to its tab finds it there.
const scrollMemory = new Map();

const rowId = (hash) => `commit-${hash}`;

export default function Graph({ scrollKey, onOpenDetails, snap, layout, refMap, selection, onSelectCommit, onSelectCommits, onSelectWip, actions, scrollTarget, onLoadMore, hidden, fresh, settings, updateSettings }) {
  const scrollRef = useRef(null);
  const canvasRef = useRef(null);
  const searchRef = useRef(null);
  const gearRef = useRef(null);
  const [scrollTop, setScrollTop] = useState(() => scrollMemory.get(scrollKey) || 0);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const top = scrollMemory.get(scrollKey);
    if (el && top) el.scrollTop = top;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [viewH, setViewH] = useState(800);
  const [sbw, setSbw] = useState(0);
  const [query, setQuery] = useState('');
  const [matchPos, setMatchPos] = useState(-1);
  const [gearAnchor, setGearAnchor] = useState(null);
  const [dragCols, setDragCols] = useState(null);
  const [resizingCol, setResizingCol] = useState(null); // the column whose border is being dragged
  const rows = layout.rows;
  const lanes = layout.width;
  const autoGraphW = autoGraphWidth(lanes);

  const savedCols = useMemo(() => resolveColumns(settings.columns), [settings.columns]);
  const cols = dragCols ? dragCols.cols : savedCols;
  const [viewW, setViewW] = useState(0);
  const want = {
    refs: cols.refs.show ? cols.refs.width : 0,
    graph: cols.graph.show ? (cols.graph.width == null ? autoGraphW : cols.graph.width) : 0,
    author: cols.author.show ? cols.author.width : 0,
    date: cols.date.show ? cols.date.width : 0,
    sha: cols.sha.show ? cols.sha.width : 0,
  };
  // What's drawn: in a narrow window the columns give way to the message. While
  // a border is dragged the others hold still at the widths they had.
  const W = dragCols ? dragCols.drawn : fitColumns(want, viewW ? viewW - Math.max(GEAR_W, sbw) : 0, lanes);
  const geo = useMemo(() => laneGeometry(W.graph, lanes), [W.graph, lanes]);
  const refsFolded = W.refs > 0 && W.refs < REFS_FOLD;
  const gaps = useMemo(() => timeGaps(rows), [rows]);
  const showDesc = settings.showDescription !== false;
  const absoluteDates = settings.dateFormat === 'absolute';

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const read = () => {
      setViewH(el.clientHeight || 800);
      setViewW(el.offsetWidth);
      setSbw(el.offsetWidth - el.clientWidth);
    };
    read(); // before the first drawing, so the columns don't start too wide
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const startResize = (id, side) => (e) => {
    e.preventDefault();
    e.stopPropagation();
    const def = COLUMN_DEFS.find((d) => d.id === id);
    const startX = e.clientX;
    const startW = W[id];
    // never squeeze the commit message below MSG_ROOM
    const msgEl = e.currentTarget.closest('.g-header').querySelector('.g-msg-title');
    const maxW = startW + Math.max(0, (msgEl ? msgEl.offsetWidth : 0) - MSG_ROOM);
    const drawn = { ...W };
    let live = { ...cols };
    const move = (ev) => {
      const dx = ev.clientX - startX;
      const w = Math.max(def.min, Math.min(maxW, Math.round(side === 'left' ? startW + dx : startW - dx)));
      live = { ...live, [id]: { ...live[id], width: w } };
      setDragCols({ cols: live, drawn: { ...drawn, [id]: w } });
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing');
      setResizingCol(null);
      setDragCols(null);
      updateSettings({ columns: live });
    };
    // body.resizing only holds the cursor; the highlight follows the `dragging` handle.
    document.body.classList.add('resizing');
    setResizingCol(id);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const resetWidth = (id) => updateSettings({ columns: { ...savedCols, [id]: { ...savedCols[id], width: DEFAULT_COLUMNS[id].width } } });

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scrollTop + viewH) / ROW_H) + OVERSCAN);

  const matches = useMemo(() => {
    const q = query.trim();
    if (!q) return null;
    const out = [];
    rows.forEach((r, i) => {
      if (r.commit && commitMatches(r.commit, q, refMap.get(r.hash))) out.push(i);
    });
    return out;
  }, [query, rows, refMap]);
  const matchSet = useMemo(() => (matches ? new Set(matches) : null), [matches]);

  // Everything highlighted (one commit, several, or a compared pair) and the row the keyboard moves from.
  const selKey = selection ? JSON.stringify(selection) : '';
  const selectedSet = useMemo(() => {
    const set = new Set();
    if (!selection) return set;
    if (selection.type === 'commit') set.add(selection.hash);
    else if (selection.type === 'wip') set.add(WIP_HASH);
    else if (selection.type === 'commits') selection.hashes.forEach((h) => set.add(h));
    else if (selection.type === 'compare') {
      set.add(selection.a);
      set.add(selection.b || WIP_HASH);
    }
    return set;
  }, [selKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const multi = selection?.type === 'commits' ? selectedSet : null;
  const marks = useMemo(() => {
    const b = snap.bisect;
    if (!b) return null;
    const m = new Map([...b.skipped.map((h) => [h, 'skip']), ...b.good.map((h) => [h, 'good'])]);
    if (b.bad) m.set(b.bad, 'bad');
    if (b.firstBad) m.set(b.firstBad, 'first');
    return m;
  }, [snap.bisect]);
  const selectedHash =
    selection?.type === 'commit' ? selection.hash
    : selection?.type === 'wip' ? WIP_HASH
    : selection?.type === 'commits' ? selection.focus
    : selection?.type === 'compare' ? selection.b || WIP_HASH
    : null;
  const anchorHash = selection?.type === 'commits' ? selection.anchor : selection?.type === 'commit' ? selection.hash : null;
  const avatarVersion = useAvatarVersion();
  const tv = useSyncExternalStore(onThemeChange, themeVersion);

  // The Branch / Tag pop-up: opens a moment after the pointer rests on a row's
  // cell, follows it from row to row at once, and stays while the pointer is on it.
  const [refPop, setRefPop] = useState(null); // { hash, rect, color }
  const popTimer = useRef(0);
  const popOpen = useRef(null);
  popOpen.current = refPop;
  const closeRefPop = useCallback(() => {
    clearTimeout(popTimer.current);
    setRefPop(null);
  }, []);
  const holdRefPop = () => clearTimeout(popTimer.current);
  const leaveRefPop = () => {
    clearTimeout(popTimer.current);
    popTimer.current = setTimeout(() => setRefPop(null), 180);
  };
  const enterRefs = (r, color, e) => {
    const pills = refMap.get(r.hash);
    const cell = e.currentTarget;
    clearTimeout(popTimer.current);
    if (!pills || document.body.classList.contains('drag-active')) return leaveRefPop();
    // one ref that shows whole needs no pop-up
    const name = cell.querySelector('.mid-head') || cell.querySelector('.ref-name');
    if (pills.length < 2 && name && name.scrollWidth <= name.clientWidth) return leaveRefPop();
    const open = () => setRefPop({ hash: r.hash, rect: cell.getBoundingClientRect(), color });
    if (popOpen.current) open();
    else popTimer.current = setTimeout(open, 140);
  };
  useEffect(() => () => clearTimeout(popTimer.current), []);
  useEffect(() => {
    if (!refPop) return undefined;
    // a drag that starts from the pop-up (or anywhere) closes it
    const mo = new MutationObserver(() => document.body.classList.contains('drag-active') && closeRefPop());
    mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    window.addEventListener('blur', closeRefPop);
    window.addEventListener('resize', closeRefPop);
    return () => {
      mo.disconnect();
      window.removeEventListener('blur', closeRefPop);
      window.removeEventListener('resize', closeRefPop);
    };
  }, [refPop, closeRefPop]);
  useEffect(() => {
    if (hidden) closeRefPop();
  }, [hidden, closeRefPop]);

  useLayoutEffect(() => {
    if (canvasRef.current && !hidden && W.graph > 0) drawGraph(canvasRef.current, rows, first, last, W.graph, { selectedSet, matchSet, refMap, geo });
  }, [rows, first, last, W.graph, geo, selectedSet, matchSet, refMap, hidden, avatarVersion, tv]); // eslint-disable-line react-hooks/exhaustive-deps

  const ensureVisible = useCallback((i, center = false) => {
    const el = scrollRef.current;
    if (!el) return;
    const top = i * ROW_H;
    const h = el.clientHeight;
    if (center) {
      if (top < el.scrollTop || top + ROW_H > el.scrollTop + h) el.scrollTop = Math.max(0, top - h / 3);
    } else if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_H > el.scrollTop + h) el.scrollTop = top + ROW_H - h;
  }, []);

  useEffect(() => {
    if (!scrollTarget) return;
    const i = layout.index.get(scrollTarget.hash);
    if (i == null) {
      if (!snap.stashes.some((s) => s.hash === scrollTarget.hash)) ui.toast('That commit is further back than the loaded history. Scroll down to load more.');
      return;
    }
    ensureVisible(i, true);
  }, [scrollTarget]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectRow = useCallback(
    (r) => {
      if (r.isWip) onSelectWip();
      else onSelectCommit(r.hash, false);
    },
    [onSelectCommit, onSelectWip],
  );

  /** Commits between the anchor and row i (inclusive), newest first. */
  const rangeTo = (i) => {
    const a = anchorHash != null ? layout.index.get(anchorHash) : null;
    if (a == null) return null;
    const out = [];
    for (let k = Math.min(a, i); k <= Math.max(a, i); k++) if (rows[k] && !rows[k].isWip) out.push(rows[k].hash);
    return out;
  };

  const pickMany = (hashes, focus, anchor) => {
    if (hashes.length === 0) return;
    if (hashes.length === 1) return onSelectCommit(hashes[0], false);
    onSelectCommits(hashes, focus, anchor);
  };

  // ⌘-click (Ctrl-click on Windows and Linux) adds/removes a commit, ⇧-click selects a range (⌘⇧ adds a range).
  const clickRow = (r, i, e) => {
    if (r.isWip || !e || (!isMod(e) && !e.shiftKey)) return selectRow(r);
    const current = selection?.type === 'commits' ? selection.hashes : selection?.type === 'commit' ? [selection.hash] : [];
    if (e.shiftKey) {
      const range = rangeTo(i);
      if (!range) return selectRow(r);
      const hashes = isMod(e) ? [...new Set([...current, ...range])] : range;
      return pickMany(hashes, r.hash, anchorHash);
    }
    const has = current.includes(r.hash);
    const hashes = has ? current.filter((h) => h !== r.hash) : [...current, r.hash];
    pickMany(hashes, has ? hashes[hashes.length - 1] : r.hash, has ? hashes[hashes.length - 1] : r.hash);
  };

  const onKeyDown = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target !== scrollRef.current) return;
    const cur = (selectedHash ? layout.index.get(selectedHash) : -1) ?? -1;
    const row = rows[cur];
    if (row && (e.key === 'Enter' || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) {
      e.preventDefault();
      scrollRef.current.dataset.keys = '';
      if (e.key === 'Enter') return onOpenDetails();
      ensureVisible(cur);
      const r = scrollRef.current.querySelector(`#${CSS.escape(rowId(row.hash))}`)?.getBoundingClientRect();
      if (r) scrollRef.current.querySelector(`#${CSS.escape(rowId(row.hash))}`).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + W.refs + W.graph + 20, clientY: r.bottom - 6, button: 2 }));
      return;
    }
    const next = moveTo(e.key, cur, rows.length, { page: Math.max(1, Math.floor(viewH / ROW_H) - 1) });
    if (next == null || !rows[next]) return;
    e.preventDefault();
    scrollRef.current.dataset.keys = '';
    if (e.shiftKey && !rows[next].isWip && anchorHash) {
      const range = rangeTo(next);
      if (range) pickMany(range, rows[next].hash, anchorHash);
    } else selectRow(rows[next]);
    ensureVisible(next);
  };

  const onScroll = (e) => {
    const el = e.currentTarget;
    if (popOpen.current) closeRefPop();
    setScrollTop(el.scrollTop);
    if (scrollKey) scrollMemory.set(scrollKey, el.scrollTop);
    if (el.scrollTop + el.clientHeight > rows.length * ROW_H - 40 * ROW_H) onLoadMore();
  };

  const jump = (dir) => {
    if (!matches || !matches.length) return;
    const pos = (matchPos + dir + matches.length) % matches.length;
    setMatchPos(pos);
    const i = matches[pos];
    selectRow(rows[i]);
    ensureVisible(i, true);
  };

  // from Settings, which leaves the columns to this menu
  useEffect(() => bus.on('graph-columns', () => gearRef.current && setGearAnchor(gearRef.current.getBoundingClientRect())), []);

  useEffect(
    () =>
      bus.on('focus-search', () => {
        searchRef.current?.focus();
        searchRef.current?.select();
      }),
    [],
  );

  const rowPad = Math.max(0, GEAR_W - sbw);
  const msgW = Math.max(0, viewW - Math.max(GEAR_W, sbw) - W.refs - W.graph - W.author - W.date - W.sha);
  const visible = [];
  for (let i = first; i < last; i++) {
    const r = rows[i];
    const color = laneColor(r.color);
    const isSel = selectedSet.has(r.hash);
    const dim = matchSet && !r.isWip && !matchSet.has(i);
    const c = r.commit;
    visible.push(
      <div
        key={r.hash}
        id={rowId(r.hash)}
        role="option"
        aria-selected={isSel}
        aria-label={c ? [c.subject, c.author, relativeTime(c.time), ...(refMap.get(r.hash) || []).map((p) => p.name)].join(', ') : 'Uncommitted changes'}
        className={`g-row${isSel ? ' selected' : ''}${dim ? ' dim' : ''}${r.isWip ? ' wip' : ''}${r.hash === snap.head ? ' is-head' : ''}`}
        style={{ top: i * ROW_H, height: ROW_H, paddingRight: rowPad, '--lane': color, '--lane-bg': hexToRgba(color, 0.16) }}
        data-drop={r.isWip ? undefined : `commit:${r.hash}`}
        onMouseDown={(e) => {
          if (e.button === 2) {
            // right-clicking inside a multi-selection keeps it
            if (!(multi && multi.has(r.hash))) selectRow(r);
            return;
          }
          if (e.button !== 0) return;
          if (isMod(e) || e.shiftKey) {
            e.preventDefault();
            scrollRef.current?.focus();
          }
          clickRow(r, i, e);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          if (multi && multi.has(r.hash)) actions.multiMenu(selection.hashes);
          else if (c) actions.commitMenu(c);
        }}
      >
        {fresh && fresh.has(r.hash) && <FreshTint at={fresh.get(r.hash)} />}
        {W.refs > 0 && (
          <div
            className={`g-refs${refsFolded ? ' folded' : ''}${refPop?.hash === r.hash ? ' popped' : ''}`}
            style={{ width: W.refs }}
            onMouseEnter={(e) => enterRefs(r, color, e)}
            onMouseLeave={leaveRefPop}
          >
            <RefPills pills={refMap.get(r.hash)} color={color} actions={actions} folded={refsFolded} />
          </div>
        )}
        {W.graph > 0 && <div className="g-graph" style={{ width: W.graph }} />}
        <div className="g-msg" title={c ? `${c.subject}\n${c.author} · ${formatDate(c.time)}` : undefined}>
          {r.isWip ? (
            <WipSummary snap={snap} />
          ) : (
            <>
              {marks && marks.has(r.hash) && <BisectMark kind={marks.get(r.hash)} />}
              <span className="g-subject">{c.subject}</span>
              {showDesc && c.body && <span className="g-desc">{c.body}</span>}
            </>
          )}
        </div>
        {W.author > 0 && (
          <div className="g-author" style={{ width: W.author }}>
            {c ? c.author : ''}
          </div>
        )}
        {W.date > 0 && (
          <div className={`g-date${W.shortDate ? ' short' : ''}`} style={{ width: W.date }} title={c ? formatDate(c.time) : ''}>
            {c ? (W.shortDate ? shortTime(c.time, absoluteDates) : absoluteDates ? formatDate(c.time) : relativeTime(c.time)) : ''}
          </div>
        )}
        {W.sha > 0 && (
          <div className="g-sha" style={{ width: W.sha }}>
            {c ? shortHash(r.hash) : ''}
          </div>
        )}
      </div>,
    );
    if (gaps.has(i)) {
      visible.push(
        <div key={`gap:${r.hash}`} className="g-gap" style={{ top: i * ROW_H }}>
          <span style={{ left: W.refs + W.graph + msgW / 2 }}>{gapLabel(gaps.get(i))}</span>
        </div>,
      );
    }
  }

  // a column too narrow for its name shows an icon, like the folded cells under it
  const narrowIcon = { refs: refsFolded && 'branch', graph: W.graph < 64 && 'commit' };
  const headCell = (id, label, side) => (
    <div key={id} className={`g-col-title g-${id}-title${narrowIcon[id] ? ' narrow' : ''}`} style={{ width: W[id] }} title={narrowIcon[id] ? label : undefined}>
      {narrowIcon[id] ? <Icon name={narrowIcon[id]} size={13} className="g-col-icon" /> : <span className="g-col-label">{label}</span>}
      <div
        className={`col-resize ${side}${resizingCol === id ? ' dragging' : ''}`}
        onMouseDown={startResize(id, side)}
        onDoubleClick={() => resetWidth(id)}
        title="Drag to resize · double-click to reset"
      />
    </div>
  );

  return (
    <div className="graph" style={hidden ? { visibility: 'hidden' } : undefined}>
      <div className={`g-header${msgW < SEARCH_ROOM ? ' tight' : ''}`} style={{ paddingRight: GEAR_W, '--after-message': `${GEAR_W + W.author + W.date + W.sha + 2}px` }}>
        {W.refs > 0 && headCell('refs', 'Branch / Tag', 'left')}
        {W.graph > 0 && headCell('graph', 'Graph', 'left')}
        <div className="g-col-title g-msg-title">
          <span className="g-col-label">Commit message</span>
          <div className={`g-search${query ? ' has-q' : ''}`} title={query ? undefined : `Search the commits${inBrackets('⌘F')}`} onMouseDown={(e) => e.target.tagName !== 'INPUT' && !e.target.closest('button') && (e.preventDefault(), searchRef.current?.focus())}>
            <Icon name="search" size={12} />
            <input
              ref={searchRef}
              aria-label="Search the commits"
              value={query}
              placeholder={`Search${keys('⌘F') ? `  ${keys('⌘F')}` : ''}`}
              spellCheck={false}
              onChange={(e) => {
                setQuery(e.target.value);
                setMatchPos(-1);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (matches && !matches.length) actions.searchHistory(query);
                  else jump(e.shiftKey ? -1 : 1);
                }
                if (e.key === 'Escape') {
                  setQuery('');
                  scrollRef.current?.focus();
                }
              }}
            />
            {matches && <span className="g-search-count">{matches.length ? `${Math.max(0, matchPos) + 1} of ${matches.length}` : 'none'}</span>}
            {matches && matches.length > 0 && (
              <>
                <button className="icon-btn" onClick={() => jump(-1)} title={`Previous (${keys('⇧↩')})`}>
                  <Icon name="chevronUp" size={12} />
                </button>
                <button className="icon-btn" onClick={() => jump(1)} title="Next (↩)">
                  <Icon name="chevronDown" size={12} />
                </button>
              </>
            )}
          </div>
        </div>
        {W.author > 0 && headCell('author', 'Author', 'right')}
        {W.date > 0 && headCell('date', 'Date', 'right')}
        {W.sha > 0 && headCell('sha', 'SHA', 'right')}
        <button
          ref={gearRef}
          className={`icon-btn g-gear${gearAnchor ? ' on' : ''}`}
          title="Choose columns"
          onClick={() => setGearAnchor(gearAnchor ? null : gearRef.current.getBoundingClientRect())}
        >
          <Icon name="gear" size={14} />
        </button>
        {gearAnchor && (
          <Popover anchor={gearAnchor} align="end" onClose={() => setGearAnchor(null)} ignore={gearRef.current} className="menu-pop" minWidth={250}>
            <ColumnsMenu cols={savedCols} settings={settings} updateSettings={updateSettings} />
          </Popover>
        )}
      </div>
      {matches && (
        <div className="g-found" role="status">
          <span>
            {matches.length ? `${matches.length.toLocaleString()} found` : 'Nothing found'} in {snap.commits.length.toLocaleString()} {snap.commits.length >= snap.limit ? 'loaded commits' : 'commits'}.
          </span>
          <button className="link-btn inline" onClick={() => actions.searchHistory(query)}>
            Search all history{matches.length ? '' : ` ${keys('↩')}`}
          </button>
        </div>
      )}
      <div className="g-scroll" ref={scrollRef} onScroll={onScroll} tabIndex={0} onKeyDown={onKeyDown} onMouseDown={() => delete scrollRef.current.dataset.keys} onFocus={(e) => e.target === scrollRef.current && scrollRef.current.matches(':focus-visible') && (scrollRef.current.dataset.keys = '')} role="listbox" aria-label="Commits" aria-multiselectable="true" data-list="" aria-activedescendant={selectedHash ? rowId(selectedHash) : undefined}>
        {rows.length === 0 ? (
          <div className="center-message small">
            <Icon name="commit" size={26} />
            <h2>No commits yet</h2>
            {snap.status.unstaged.length + snap.status.staged.length ? (
              <p>Stage some files on the right and make your first commit.</p>
            ) : (
              <>
                <p>Add a file to this folder to begin.</p>
                <button className="btn" onClick={() => app.reveal(snap.root)}>
                  {revealLabel()}
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="g-inner" style={{ height: rows.length * ROW_H }}>
            {visible}
            {W.graph > 0 && <canvas ref={canvasRef} className="g-canvas" style={{ top: first * ROW_H, left: W.refs }} />}
          </div>
        )}
        {snap.commits.length >= snap.limit && <div className="g-more">Loading more history…</div>}
      </div>
      {refPop && refMap.get(refPop.hash) && (
        <RefPopover
          pop={refPop}
          pills={refMap.get(refPop.hash)}
          actions={actions}
          onSelect={() => {
            const i = layout.index.get(refPop.hash);
            if (i != null && rows[i]) selectRow(rows[i]);
          }}
          onEnter={holdRefPop}
          onLeave={leaveRefPop}
        />
      )}
    </div>
  );
}
