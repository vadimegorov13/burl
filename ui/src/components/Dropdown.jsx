import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './common.jsx';
import { keys } from '../platform.js';

// ------------------------------------------------------------------ Popover
// anchor is either a rect ({left, top, right, bottom}) to drop below, or a
// point ({x, y}) for context menus. Closes on outside click, Escape, blur.

export function Popover({ anchor, onClose, children, className = '', width, minWidth, align = 'start', ignore, inline = false }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const point = anchor.x != null;
    let left = point ? anchor.x + 2 : align === 'end' ? anchor.right - r.width : anchor.left;
    let top = point ? anchor.y + 2 : anchor.bottom + 4;
    if (left + r.width > vw - 8) left = point && anchor.flipX != null ? anchor.flipX - r.width : vw - 8 - r.width;
    if (left < 8) left = 8;
    if (top + r.height > vh - 8) {
      const above = (point ? anchor.y : anchor.top) - r.height - 4;
      top = above >= 8 ? above : Math.max(8, vh - 8 - r.height);
    }
    setPos({ left, top });
  }, [anchor, align]);

  useEffect(() => {
    if (inline) return undefined;
    const onDown = (e) => {
      if (ref.current && ref.current.contains(e.target)) return;
      if (ignore && ignore.contains && ignore.contains(e.target)) return;
      onClose();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    const onBlur = () => onClose();
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
    };
  }, [onClose, ignore, inline]);

  const node = (
    <div
      ref={ref}
      className={`popover ${className}`}
      style={{ left: pos ? pos.left : -9999, top: pos ? pos.top : -9999, width, minWidth, visibility: pos ? 'visible' : 'hidden' }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </div>
  );
  return inline ? node : createPortal(node, document.body);
}

// ------------------------------------------------------------------ fuzzy matching

export function fuzzyMatch(text, query) {
  if (!query) return { score: 0, ranges: [] };
  const t = text.toLowerCase();
  const q = query.toLowerCase().trim();
  if (!q) return { score: 0, ranges: [] };
  const i = t.indexOf(q);
  if (i >= 0) return { score: 1000 - i + (i === 0 || /[\s/_-]/.test(t[i - 1]) ? 300 : 0) - t.length * 0.05, ranges: [[i, i + q.length]] };
  let ti = 0;
  let score = 100;
  const ranges = [];
  for (const ch of q) {
    if (ch === ' ') continue;
    const k = t.indexOf(ch, ti);
    if (k < 0) return null;
    const last = ranges[ranges.length - 1];
    if (last && last[1] === k) last[1] = k + 1;
    else ranges.push([k, k + 1]);
    score -= k - ti;
    ti = k + 1;
  }
  return { score: score - ranges.length * 6, ranges };
}

export function Highlight({ text, ranges }) {
  if (!ranges || !ranges.length) return text;
  const out = [];
  let at = 0;
  ranges.forEach(([a, b], i) => {
    if (a > at) out.push(text.slice(at, a));
    out.push(<mark key={i}>{text.slice(a, b)}</mark>);
    at = b;
  });
  if (at < text.length) out.push(text.slice(at));
  return out;
}

// ------------------------------------------------------------------ SearchList
// groups: [{ id, label?, icon?, items: [...] | (query) => [...], onlyWhenQuery?, limit? }]
// item:   { id, label, icon?, iconClass?, detail?, hint?, current?, disabled?, keywords?, static? }

export function SearchList({ groups, placeholder = 'Search', onPick, footer, emptyText = 'No matches', maxHeight = 380, autoFocus = true }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(-1);
  const listRef = useRef(null);
  const inputRef = useRef(null);

  const rows = useMemo(() => {
    const out = [];
    for (const g of groups) {
      if (g.onlyWhenQuery && !q.trim()) continue;
      const items = typeof g.items === 'function' ? g.items(q.trim()) : g.items;
      let scored = items
        .map((it) => ({ it, m: it.static ? { score: 0, ranges: [] } : fuzzyMatch(`${it.label}${it.keywords ? ` ${it.keywords}` : ''}`, q) }))
        .filter((x) => x.m);
      if (q.trim()) scored.sort((a, b) => b.m.score - a.m.score);
      if (g.limit) scored = scored.slice(0, g.limit);
      if (!scored.length) continue;
      if (g.label) out.push({ header: g });
      for (const s of scored) out.push({ item: s.it, ranges: s.m.ranges.filter(([, b]) => b <= s.it.label.length) });
    }
    return out;
  }, [groups, q]);

  useEffect(() => {
    const cur = q ? -1 : rows.findIndex((r) => r.item && r.item.current);
    setActive(cur >= 0 ? cur : rows.findIndex((r) => r.item && !r.item.disabled));
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (autoFocus) setTimeout(() => inputRef.current && inputRef.current.focus(), 0);
  }, [autoFocus]);

  useEffect(() => {
    const el = listRef.current && listRef.current.querySelector(`[data-row="${active}"]`);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const move = (dir) => {
    if (!rows.length) return;
    let i = active;
    for (let n = 0; n < rows.length; n++) {
      i = (i + dir + rows.length) % rows.length;
      if (rows[i].item && !rows[i].item.disabled) break;
    }
    setActive(i);
  };

  const onKey = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(-1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const r = rows[active];
      if (r && r.item && !r.item.disabled) onPick(r.item, q.trim());
    }
  };

  return (
    <div className="sl" onKeyDown={onKey}>
      <div className="sl-search">
        <Icon name="search" size={14} />
        <input ref={inputRef} value={q} placeholder={placeholder} spellCheck={false} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="sl-list" ref={listRef} style={{ maxHeight }}>
        {rows.length === 0 && <div className="sl-empty">{emptyText}</div>}
        {rows.map((r, i) =>
          r.header ? (
            <div key={`h:${r.header.id}`} className="sl-head">
              {r.header.swatch ? <span className="sl-swatch" style={{ background: r.header.swatch }} /> : r.header.icon && <Icon name={r.header.icon} size={12} />}
              {r.header.label}
            </div>
          ) : (
            <div
              key={`${r.item.id}`}
              data-row={i}
              className={`sl-item${i === active ? ' active' : ''}${r.item.current ? ' current' : ''}${r.item.disabled ? ' disabled' : ''}`}
              onMouseMove={() => i !== active && setActive(i)}
              onClick={() => !r.item.disabled && onPick(r.item, q.trim())}
              title={r.item.title || r.item.label}
            >
              {r.item.icon && <Icon name={r.item.icon} size={14} className={`sl-icon ${r.item.iconClass || ''}`} />}
              <span className="sl-label">
                <Highlight text={r.item.label} ranges={r.ranges} />
              </span>
              {r.item.detail && <span className="sl-detail">{r.item.detail}</span>}
              {r.item.hint && <span className="sl-hint">{keys(r.item.hint)}</span>}
            </div>
          ),
        )}
      </div>
      {footer && footer.length > 0 && (
        <div className="sl-footer">
          {footer.map((f) => (
            <button key={f.label} className="sl-footer-btn" onClick={f.onClick}>
              {f.icon && <Icon name={f.icon} size={13} />}
              {f.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ MenuList (context menus)
// items: [{ id, label, icon?, hint?, checked?, disabled?/enabled?, danger?, submenu? } | { type: 'separator' }
//         | { header: true, label, plain? } (plain keeps the label's case: names) | { note: true, label } (a dim line that wraps)]

export function MenuList({ items, onPick, keyboard = true }) {
  // An item marked primary (a drop's obvious action) starts selected, so Return runs it.
  const [active, setActive] = useState(() => items.findIndex((it) => it && it.primary && it.enabled !== false));
  const [sub, setSub] = useState(null);
  const rowRefs = useRef([]);
  const enabled = (it) => it && it.type !== 'separator' && !it.header && !it.note && it.enabled !== false && !it.disabled;

  const openSub = (i) => {
    const el = rowRefs.current[i];
    if (!el) return;
    const r = el.getBoundingClientRect();
    setSub({ i, anchor: { x: r.right - 4, y: r.top - 6, flipX: r.left + 4 } });
  };

  useEffect(() => {
    if (!keyboard) return undefined;
    const onKey = (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        let i = active;
        for (let n = 0; n < items.length; n++) {
          i = (i + dir + items.length) % items.length;
          if (enabled(items[i])) break;
        }
        setActive(i);
        setSub(null);
      } else if (e.key === 'ArrowRight' && items[active] && items[active].submenu) {
        e.preventDefault();
        openSub(active);
      } else if (e.key === 'ArrowLeft') {
        setSub(null);
      } else if (e.key === 'Enter' && enabled(items[active]) && !items[active].submenu) {
        e.preventDefault();
        onPick(items[active].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }); // re-bind each render so the handler sees current state

  return (
    <div className="mn" role="menu">
      {items.map((it, i) => {
        if (it.type === 'separator') return <div key={`s${i}`} className="mn-sep" />;
        if (it.header) {
          return (
            <div key={`hd${i}`} className={`mn-header${it.plain ? ' plain' : ''}`}>
              {it.label}
            </div>
          );
        }
        if (it.note) {
          return (
            <div key={`nt${i}`} className="mn-note">
              {it.label}
            </div>
          );
        }
        const ok = enabled(it);
        return (
          <div
            key={it.id || `${it.label}${i}`}
            ref={(el) => (rowRefs.current[i] = el)}
            role="menuitem"
            className={`mn-item${i === active ? ' active' : ''}${ok ? '' : ' disabled'}${it.danger ? ' danger' : ''}${it.primary && ok ? ' primary' : ''}`}
            onMouseEnter={() => {
              setActive(i);
              if (it.submenu && ok) openSub(i);
              else setSub(null);
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (!ok) return;
              if (it.submenu) openSub(i);
              else onPick(it.id);
            }}
          >
            <span className="mn-check">
              {it.img ? (
                <img className="mn-img" src={it.img} alt="" />
              ) : it.swatch ? (
                <span className="mn-swatch" style={{ background: it.swatch, boxShadow: it.checked ? '0 0 0 2px #fff' : 'none' }} />
              ) : it.checked ? (
                <Icon name="check" size={12} strokeWidth={2.6} />
              ) : it.icon ? (
                <Icon name={it.icon} size={13} />
              ) : null}
            </span>
            <span className="mn-label">{it.label}</span>
            {it.hint && <span className="mn-hint">{keys(it.hint)}</span>}
            {it.primary && ok && <kbd className="mn-key" title="Press Return">↩</kbd>}
            {it.submenu && <Icon name="chevronRight" size={12} className="mn-arrow" />}
            {sub && sub.i === i && (
              <Popover inline anchor={sub.anchor} onClose={() => setSub(null)} className="menu-pop sub" minWidth={200}>
                <MenuList items={it.submenu} onPick={onPick} keyboard={false} />
              </Popover>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ Select (styled replacement for <select>)

export function Select({ value, options, onChange, width = 220 }) {
  const [anchor, setAnchor] = useState(null);
  const btn = useRef(null);
  const cur = options.find((o) => o.value === value) || options[0];
  return (
    <>
      <button
        ref={btn}
        className="select-btn"
        style={{ width }}
        onClick={() => setAnchor(anchor ? null : btn.current.getBoundingClientRect())}
      >
        {cur && cur.icon && <Icon name={cur.icon} size={13} />}
        <span>{cur ? cur.label : ''}</span>
        <Icon name="chevronDown" size={12} />
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} className="menu-pop" minWidth={width} ignore={btn.current}>
          <MenuList
            items={options.map((o) => ({ id: String(o.value), label: o.label, checked: o.value === value, icon: o.icon, img: o.img }))}
            onPick={(id) => {
              setAnchor(null);
              const o = options.find((x) => String(x.value) === id);
              if (o) onChange(o.value);
            }}
          />
        </Popover>
      )}
    </>
  );
}

export function Toggle({ checked, onChange, disabled }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={!!checked}
      className={`toggle${checked ? ' on' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-knob" />
    </button>
  );
}
