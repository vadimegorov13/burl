import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { moveTo, typeTo } from '../lib/listKeys.js';

const ROW = '[role="option"], [role="treeitem"], [role="tab"], [role="menuitemcheckbox"]';
let ids = 0;

/**
 * A list you can use from the keyboard: one Tab stop, arrows inside it. Rows are
 * whatever has the role of one (option, treeitem, tab), with their usual click
 * and right-click handlers, which the keys call:
 *
 *   ↑ ↓ Home End Page Up and Down, or typing a name, move
 *   Return   clicks the row, or what's marked data-enter in it;
 *            data-enter="dbl" on the row itself double-clicks it
 *   Space    clicks what's marked data-space in it (stage, tick), or the row
 *   ⇧F10     and the Menu key open its menu
 *   ← →      fold and unfold in a tree
 *
 * With `onExtend(from, to)`, ⇧↑ and ⇧↓ go one row on and give both rows' data-key,
 * for the list to select what's between.
 *
 * Give rows a data-key when they can come and go. Buttons in a row are Tab stops
 * only while it's the row you're on. `follow` clicks each row as you reach it.
 */
export default function KeyList({ as: Tag = 'div', role = 'listbox', label, follow = false, onExtend, horizontal = false, windowed = false, autoFocus = false, innerRef, onMouseDown, children, ...rest }) {
  const own = useRef(null);
  const ref = innerRef || own;
  const s = useRef({ el: null, key: null, index: 0, typed: '', typedAt: 0, acted: false }).current;

  const rows = () => [...ref.current.querySelectorAll(ROW)].filter((r) => r.closest('[data-list]') === ref.current && r.getClientRects().length);

  const activate = (el, list, scroll) => {
    if (s.el && s.el !== el) {
      s.el.removeAttribute('data-active');
      s.el.querySelectorAll('button, input').forEach((b) => (b.tabIndex = -1));
    }
    s.el = el;
    if (!el) return ref.current.removeAttribute('aria-activedescendant');
    s.key = el.dataset.key ?? null;
    s.index = list ? list.indexOf(el) : s.index;
    if (!el.id) el.id = `row-${++ids}`;
    el.setAttribute('data-active', '');
    el.querySelectorAll('button, input').forEach((b) => (b.tabIndex = 0));
    ref.current.setAttribute('aria-activedescendant', el.id);
    if (scroll) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return undefined;
  };

  // Rows are drawn anew all the time: keep the place, or the nearest one when its row went.
  useLayoutEffect(() => {
    ref.current.querySelectorAll(ROW).forEach((r) => r !== s.el && r.querySelectorAll('button, input').forEach((b) => (b.tabIndex = -1)));
    if (!s.el || (s.el.isConnected && (s.el.dataset.key ?? null) === s.key)) return;
    const list = rows();
    const same = s.key != null && list.find((r) => r.dataset.key === s.key);
    if (same) activate(same, list);
    else if (windowed && !s.acted) activate(null); // scrolled out of the part that's drawn
    else activate(list[Math.min(s.index, list.length - 1)] || null, list);
    s.acted = false;
  });

  useEffect(() => {
    if (!autoFocus) return undefined;
    const t = setTimeout(() => {
      if (!ref.current) return;
      ref.current.dataset.keys = '';
      ref.current.focus({ preventScroll: true });
    }, 0);
    return () => clearTimeout(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onFocus = (e) => {
    if (e.target !== ref.current) return;
    if (ref.current.matches(':focus-visible')) ref.current.dataset.keys = '';
    if (s.el && s.el.isConnected) return;
    const list = rows();
    activate(list.find((r) => r.getAttribute('aria-selected') === 'true') || list[0] || null, list);
  };

  const press = (el, type) => {
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: r.left + Math.min(28, r.width / 2), clientY: r.bottom - 4, button: type === 'contextmenu' ? 2 : 0 }));
  };

  const onKeyDown = (e) => {
    if (e.defaultPrevented || e.target !== ref.current || e.metaKey || e.ctrlKey || e.altKey) return;
    const list = rows();
    if (!list.length) return;
    const i = s.el ? list.indexOf(s.el) : -1;
    const go = (n) => {
      activate(list[n], list, true);
      if (follow && n !== i) list[n].click();
    };
    const done = () => {
      ref.current.dataset.keys = '';
      e.preventDefault();
      e.stopPropagation();
    };
    if ((e.key === 'Home' || e.key === 'End') && windowed) {
      done();
      ref.current.scrollTop = e.key === 'Home' ? 0 : ref.current.scrollHeight;
      // once the rows there are drawn
      return void setTimeout(() => {
        const all = ref.current ? rows() : [];
        if (all.length) activate(e.key === 'Home' ? all[0] : all[all.length - 1], all, true);
      }, 60);
    }
    const rowH = list[Math.max(0, i)].offsetHeight || 28;
    if (onExtend && e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const n = i + (e.key === 'ArrowUp' ? -1 : 1);
      if (!list[n]) return;
      done();
      activate(list[n], list, true);
      return void onExtend(list[Math.max(i, 0)].dataset.key, list[n].dataset.key);
    }
    const to = moveTo(e.key, i, list.length, { page: Math.max(1, Math.floor(ref.current.clientHeight / rowH) - 1), horizontal });
    if (to != null && !(e.shiftKey && e.key !== 'Home' && e.key !== 'End')) {
      done();
      return void go(to);
    }
    const el = list[i];
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      if (!el) return;
      done();
      return void press(el, 'contextmenu');
    }
    if (role === 'tree' && el && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      done();
      const open = el.getAttribute('aria-expanded');
      if (e.key === 'ArrowRight') return void (open === 'false' ? el.click() : open === 'true' && i + 1 < list.length && go(i + 1));
      if (open === 'true') return void el.click();
      const level = Number(el.getAttribute('aria-level'));
      for (let n = i - 1; n >= 0; n--) if (Number(list[n].getAttribute('aria-level')) < level) return void go(n);
      return;
    }
    if (e.key === 'Enter' && el) {
      done();
      if (el.dataset.enter === 'dbl') return void press(el, 'dblclick');
      return void (el.querySelector('[data-enter]') || el).click();
    }
    if (e.key === ' ' && el) {
      done();
      s.acted = true;
      return void (el.querySelector('[data-space]') || el).click();
    }
    if (e.key.length === 1) {
      const now = Date.now();
      s.typed = now - s.typedAt < 700 ? s.typed + e.key : e.key;
      s.typedAt = now;
      const n = typeTo(list.map((r) => r.dataset.name || r.textContent.trim()), i, s.typed);
      if (n >= 0) {
        done();
        go(n);
      }
    }
  };

  return (
    <Tag
      ref={ref}
      role={role}
      aria-label={label}
      aria-multiselectable={onExtend ? true : undefined}
      aria-orientation={horizontal ? 'horizontal' : undefined}
      tabIndex={0}
      data-list=""
      {...rest}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      onMouseDown={(e) => {
        delete ref.current.dataset.keys;
        const row = e.target.closest(ROW);
        if (row && row.closest('[data-list]') === ref.current) activate(row, rows());
        onMouseDown && onMouseDown(e);
      }}
    >
      {children}
    </Tag>
  );
}
