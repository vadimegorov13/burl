import React, { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, MidName, Picture } from './common.jsx';
import { keys } from '../platform.js';
import { canPick, menuKey } from '../lib/listKeys.js';
import { rankGroups } from '../lib/rank.js';

/** The id of the text that names the control inside it: Settings' rows set it. */
export const LabelledBy = createContext(undefined);

// ------------------------------------------------------------------ Popover
// anchor is either a rect ({left, top, right, bottom}) to drop below, or a
// point ({x, y}) for context menus. Closes on outside click, Escape, blur.

export function Popover({ anchor, onClose, children, className = '', width, minWidth, align = 'start', ignore, inline = false }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // the laid-out size: on screen it's still growing (menu-in)
    const r = { width: el.offsetWidth, height: el.offsetHeight };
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
    // it grows from what opened it
    const from = point ? anchor.x : (anchor.left + anchor.right) / 2;
    const origin = `${Math.round(Math.max(0, Math.min(r.width, from - left)))}px ${top < (point ? anchor.y : anchor.top) ? '100%' : '0'}`;
    setPos({ left, top, origin });
  }, [anchor, align]);

  // Closing gives the keyboard back to what had it, unless it has gone elsewhere since.
  useEffect(() => {
    if (inline) return undefined;
    const before = document.activeElement;
    return () => {
      const now = document.activeElement;
      if (before && before.isConnected && before !== document.body && (!now || now === document.body)) before.focus({ preventScroll: true });
    };
  }, [inline]);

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
      style={{ left: pos ? pos.left : -9999, top: pos ? pos.top : -9999, width, minWidth, transformOrigin: pos ? pos.origin : undefined, visibility: pos ? 'visible' : 'hidden' }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </div>
  );
  return inline ? node : createPortal(node, document.body);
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

/** The ranges that fall in a part of the text: `size` characters from `at`. */
const within = (ranges, at, size) => (ranges || []).map(([a, b]) => [Math.max(0, a - at), Math.min(size, b - at)]).filter(([a, b]) => b > a);

// ------------------------------------------------------------------ SearchList
// groups: [{ id, label?, icon?, items: [...] | (query) => [...], onlyWhenQuery?, onlyBefore? (typing), limit? }]
// item:   { id, label, icon?, iconClass?, detail?, hint?, current?, disabled?, keywords?, place? (a path), static? }
// What comes first is in lib/rank.js.

export function SearchList({ groups, placeholder = 'Search', onPick, footer, emptyText = 'No matches', maxHeight = 380, autoFocus = true }) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(-1);
  const id = useId();
  const listRef = useRef(null);
  const inputRef = useRef(null);

  const rows = useMemo(() => {
    const query = q.trim();
    const asked = groups.filter((g) => (g.onlyWhenQuery ? query : g.onlyBefore ? !query : true)).map((g) => ({ ...g, items: typeof g.items === 'function' ? g.items(query) : g.items }));
    const out = [];
    for (const { g, found } of rankGroups(asked, query)) {
      if (g.label) out.push({ header: g });
      for (const { it, m } of g.limit ? found.slice(0, g.limit) : found) out.push({ item: it, ranges: m.ranges });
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
        <input
          ref={inputRef}
          value={q}
          placeholder={placeholder}
          aria-label={placeholder}
          role="combobox"
          aria-expanded="true"
          aria-controls={id}
          aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
          spellCheck={false}
          onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="sl-list" ref={listRef} id={id} role="listbox" aria-label={placeholder} style={{ maxHeight }}>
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
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              aria-disabled={r.item.disabled || undefined}
              className={`sl-item${i === active ? ' active' : ''}${r.item.current ? ' current' : ''}${r.item.disabled ? ' disabled' : ''}`}
              onMouseMove={() => i !== active && setActive(i)}
              onClick={() => !r.item.disabled && onPick(r.item, q.trim())}
              title={r.item.title || r.item.label}
            >
              {r.item.icon && <Icon name={r.item.icon} size={14} className={`sl-icon ${r.item.iconClass || ''}`} />}
              <span className="sl-label">
                {r.item.ref ? <MidName text={r.item.label} paint={(s, at) => <Highlight text={s} ranges={within(r.ranges, at, s.length)} />} /> : <Highlight text={r.item.label} ranges={r.ranges} />}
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

export function MenuList({ items, onPick }) {
  // What's selected and open: [3, 0] is item 3's submenu with its first item selected.
  // An item marked primary (a drop's obvious action) starts selected, so Return runs it.
  const [path, setPath] = useState(() => [items.findIndex((it) => it && it.primary && it.enabled !== false)]);
  const ref = useRef(null);
  const live = useRef({});
  live.current = { items, path, onPick };
  const id = useId();

  useEffect(() => {
    // Before the pop-up's own Esc, so it backs out of a submenu first.
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const { items: list, path: at, onPick: pick } = live.current;
      const r = menuKey(list, at, e.key);
      if (!r) {
        if (e.key === 'Tab') e.preventDefault(); // Esc leaves a menu, not Tab
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      if ('pick' in r) pick(r.pick);
      else setPath(r.path);
    };
    window.addEventListener('keydown', onKey, true);
    const t = setTimeout(() => ref.current && ref.current.focus({ preventScroll: true }), 0);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);

  const last = path[path.length - 1];
  return (
    <div ref={ref} className="mn" role="menu" tabIndex={-1} aria-activedescendant={last >= 0 ? `${id}-${path.join('-')}` : undefined}>
      <MenuItems items={items} path={path} depth={0} setPath={setPath} onPick={onPick} id={id} />
    </div>
  );
}

function MenuItems({ items, path, depth, setPath, onPick, id }) {
  const rowRefs = useRef([]);
  const here = path.slice(0, depth);
  const active = path[depth];
  const openAt = path.length > depth + 1 ? active : -1; // whose submenu is open
  const anchor = useMemo(() => {
    const el = openAt >= 0 && rowRefs.current[openAt];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.right - 4, y: r.top - 6, flipX: r.left + 4 };
  }, [openAt]);
  useEffect(() => {
    const el = path.length === depth + 1 && rowRefs.current[active];
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [active, path.length, depth]);

  return items.map((it, i) => {
    if (it.type === 'separator') return <div key={`s${i}`} className="mn-sep" role="separator" />;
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
    const ok = canPick(it);
    const open = openAt === i && !!it.submenu;
    return (
      <div
        key={it.id || `${it.label}${i}`}
        ref={(el) => (rowRefs.current[i] = el)}
        id={`${id}-${[...here, i].join('-')}`}
        role={it.checked == null ? 'menuitem' : 'menuitemcheckbox'}
        aria-checked={it.checked == null ? undefined : !!it.checked}
        aria-disabled={ok ? undefined : true}
        aria-haspopup={it.submenu ? 'menu' : undefined}
        aria-expanded={it.submenu ? open : undefined}
        className={`mn-item${i === active ? ' active' : ''}${ok ? '' : ' disabled'}${it.danger ? ' danger' : ''}${it.primary && ok ? ' primary' : ''}`}
        onMouseEnter={() => !open && setPath(it.submenu && ok ? [...here, i, -1] : [...here, i])}
        onClick={(e) => {
          e.stopPropagation();
          if (!ok) return;
          if (it.submenu) setPath([...here, i, -1]);
          else onPick(it.id);
        }}
      >
        <span className="mn-check">
          {it.img ? (
            <Picture className="mn-img" src={it.img} size={16} />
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
        {open && anchor && (
          <Popover inline anchor={anchor} onClose={() => setPath([...here, i])} className="menu-pop sub" minWidth={200}>
            <div role="menu" aria-label={it.label}>
              <MenuItems items={it.submenu} path={path} depth={depth + 1} setPath={setPath} onPick={onPick} id={id} />
            </div>
          </Popover>
        )}
      </div>
    );
  });
}

// ------------------------------------------------------------------ Select (styled replacement for <select>)

// options: [{ value, label, icon?, img?, hint?, key?, danger?, menuLabel? }]: menuLabel says more in the menu, key is a letter that picks it.
export function Select({ value, options, onChange, width = 220, label, className = '' }) {
  const [anchor, setAnchor] = useState(null);
  const btn = useRef(null);
  const labelId = useContext(LabelledBy);
  const id = useId();
  const cur = options.find((o) => o.value === value) || options[0];
  return (
    <>
      <button
        ref={btn}
        id={id}
        type="button"
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        aria-label={label && cur ? `${label}: ${cur.label}` : label}
        aria-labelledby={labelId ? `${labelId} ${id}` : undefined}
        className={`select-btn ${className}`}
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
            items={options.map((o) => ({ id: String(o.value), label: o.menuLabel || o.label, checked: o.value === value, icon: o.icon, img: o.img, hint: o.hint, key: o.key, danger: o.danger }))}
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

export function Toggle({ checked, onChange, disabled, label }) {
  const labelId = useContext(LabelledBy);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={!!checked}
      aria-label={label}
      aria-labelledby={label ? undefined : labelId}
      className={`toggle${checked ? ' on' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-knob" />
    </button>
  );
}
