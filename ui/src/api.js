import { ui } from './ui.js';

// Promise wrappers around the preload bridge. Failures become Error objects
// that carry git's stderr so dialogs can show the full output.

async function call(kind, op, args) {
  const r = await window.burl[kind](op, ...args);
  if (!r.ok) {
    const e = new Error(r.error.message);
    Object.assign(e, r.error, { isGit: kind === 'git' });
    throw e;
  }
  return r.data;
}

export const git = new Proxy({}, { get: (_, op) => (...args) => call('git', op, args) });
export const app = new Proxy({}, { get: (_, op) => (...args) => call('app', op, args) });

export function on(channel, cb) {
  return window.burl.on(channel, cb);
}

// Menus open where the user last clicked unless an anchor rect is passed.
let lastPointer = { x: 200, y: 200 };
window.addEventListener('mousedown', (e) => (lastPointer = { x: e.clientX, y: e.clientY }), true);
window.addEventListener('contextmenu', (e) => (lastPointer = { x: e.clientX, y: e.clientY }), true);

/** Where a menu would open now: remember it before waiting for something, in case the pointer moves on. */
export const pointer = () => ({ ...lastPointer });

export function popupMenu(items, anchor) {
  const a = anchor && anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor;
  return ui.menu(items, a || { ...lastPointer });
}

// Tiny event bus for menu commands routed to the active repository view.
const busListeners = new Map();
export const bus = {
  on(evt, fn) {
    if (!busListeners.has(evt)) busListeners.set(evt, new Set());
    busListeners.get(evt).add(fn);
    return () => busListeners.get(evt).delete(fn);
  },
  emit(evt, payload) {
    (busListeners.get(evt) || []).forEach((fn) => fn(payload));
  },
};
