// Open dialogs, in order. Only the top one takes Esc and the keyboard: everything
// behind it is inert. When it closes, the focus goes back to where it was.

import { useEffect, useId, useRef } from 'react';

const stack = []; // [{ el, cancel }]
let dimmed = []; // what's inert now

function refresh() {
  dimmed.forEach((el) => el.removeAttribute('inert'));
  dimmed = [];
  const top = stack[stack.length - 1];
  if (!top) return;
  for (let el = top.el; el && el !== document.body && el.parentElement; el = el.parentElement) {
    for (const other of el.parentElement.children) {
      // messages stay readable, and a menu opened from the dialog is outside it
      if (other === el || other.matches('script, style, .toasts, .popover, [inert]')) continue;
      other.setAttribute('inert', '');
      dimmed.push(other);
    }
  }
}

const onKey = (e) => {
  const top = stack[stack.length - 1];
  if (e.key !== 'Escape' || !top || document.querySelector('.popover')) return;
  if (top.busy && top.busy()) return; // Esc means something else in it just now
  if (document.body.classList.contains('drag-active')) return; // it gives up the drag, in lib/pointerDrag.js
  e.preventDefault();
  e.stopImmediatePropagation();
  top.cancel();
};

const FIELD = 'input:not([type="checkbox"]):not([disabled]), textarea, select';

/**
 * Makes an element a dialog: `const d = useDialog(onCancel)`, then
 * `<div {...d.props}>` and `<h1 id={d.titleId}>`. `busy()` true leaves Esc alone.
 */
export function useDialog(onCancel, { busy } = {}) {
  const ref = useRef(null);
  const live = useRef({});
  live.current = { onCancel, busy };
  const titleId = useId();
  useEffect(() => {
    const before = document.activeElement;
    const me = { el: ref.current, cancel: () => live.current.onCancel(), busy: () => live.current.busy && live.current.busy() };
    if (!stack.length) window.addEventListener('keydown', onKey, true);
    stack.push(me);
    refresh();
    // unless the dialog put it somewhere itself: the first field, or the first button below (the safe one)
    const t = setTimeout(() => {
      const el = ref.current;
      if (!el || el.contains(document.activeElement)) return;
      (el.querySelector(FIELD) || el.querySelector('.modal-footer .btn:not([disabled])') || el).focus({ preventScroll: true });
    }, 50);
    return () => {
      clearTimeout(t);
      stack.splice(stack.indexOf(me), 1);
      if (!stack.length) window.removeEventListener('keydown', onKey, true);
      refresh();
      const now = document.activeElement;
      if (before && before.isConnected && before !== document.body && (!now || now === document.body || me.el.contains(now))) before.focus({ preventScroll: true });
    };
  }, []);
  return { titleId, props: { ref, role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId, tabIndex: -1 } };
}
