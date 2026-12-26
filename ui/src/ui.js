// Global store for modals and toasts so any action can ask a question or
// report a result without threading callbacks through components.

import { LEAVE_MS } from './lib/motion.js';
import { hostInError } from './lib/signin.js';

let state = { modals: [], toasts: [], menu: null };
const listeners = new Set();
let seq = 0;

function set(patch) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l(state));
}

export function subscribe(fn) {
  listeners.add(fn);
  fn(state);
  return () => listeners.delete(fn);
}

function openModal(spec) {
  return new Promise((resolve) => {
    const id = ++seq;
    set({ modals: [...state.modals, { ...spec, id, resolve }] });
  });
}

/** Show an in-app menu at anchor ({x, y} point or a DOMRect). Resolves with the picked id or null. */
function openMenu(items, anchor) {
  if (state.menu) state.menu.resolve(null);
  return new Promise((resolve) => {
    set({ menu: { id: ++seq, items, anchor, resolve } });
  });
}

export function closeMenu(value) {
  const m = state.menu;
  if (!m) return;
  set({ menu: null });
  m.resolve(value == null ? null : value);
}

export function closeModal(id, value) {
  const m = state.modals.find((x) => x.id === id);
  if (!m) return;
  set({ modals: state.modals.filter((x) => x.id !== id) });
  m.resolve(value);
}

// A message leaves by itself, but not while you're reading it: the pointer or the
// keyboard on it holds it, and it starts its time again when they leave.
const leaving = new Map(); // id -> { ms, timer }
function leaveIn(id, ms) {
  clearTimeout(leaving.get(id)?.timer);
  leaving.set(id, { ms, timer: setTimeout(() => dismissToast(id), ms) });
}
export const holdToast = (id) => clearTimeout(leaving.get(id)?.timer);
export const releaseToast = (id) => leaving.has(id) && leaveIn(id, leaving.get(id).ms);

function addToast(t) {
  const id = ++seq;
  set({ toasts: [...state.toasts, { ...t, id }] });
  if (t.timeout) leaveIn(id, t.timeout);
  return id;
}

function updateToast(id, patch) {
  set({ toasts: state.toasts.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
}

/** Fades a message out, then drops it. */
export function dismissToast(id) {
  const t = state.toasts.find((x) => x.id === id);
  if (!t || t.leaving) return;
  clearTimeout(leaving.get(id)?.timer);
  leaving.delete(id);
  updateToast(id, { leaving: true });
  setTimeout(() => set({ toasts: state.toasts.filter((x) => x.id !== id) }), LEAVE_MS);
}

const CANCELLED_AUTH = /unable to read askpass response|could not read (Username|Password)/i;

function friendlyMessage(err) {
  const message = err?.message || String(err);
  if (CANCELLED_AUTH.test(`${message}\n${err?.stderr || ''}`)) {
    return 'The server asked for a username and password (or access token), and none was given.';
  }
  return message;
}

function helpFor(err) {
  const s = `${err.message || ''}\n${err.stderr || ''}`;
  if (CANCELLED_AUTH.test(s) || /Authentication failed|Invalid username or password|terminal prompts disabled|returned error: 403/i.test(s)) {
    return 'auth-https';
  }
  if (/Permission denied \(publickey|Host key verification failed|Could not read from remote repository/i.test(s)) {
    return 'auth-ssh';
  }
  return null;
}

export const ui = {
  menu: openMenu,
  /** fields as in PromptModal (UiHost.jsx) → values object or null */
  prompt: (spec) => openModal({ type: 'prompt', ...spec }),
  /** undoable: Return may confirm it although it's red; list: [{ text, note } | { more }] under the message */
  confirm: (spec) => openModal({ type: 'confirm', ...spec }).then(Boolean),
  /** choices: [{ id, label, primary?, danger? }] → id or null. noCancel: one of them is already the way out. */
  choose: (spec) => openModal({ type: 'choose', ...spec }),
  clone: (spec) => openModal({ type: 'clone', ...spec }),
  /** accounts: when several accounts could answer, they're offered first (reply "@account:<id>"). context: { repo, doing }. */
  askpass: (prompt, accounts, context) => openModal({ type: 'askpass', prompt, accounts, context }),
  /** A dialog of your own: Component gets props plus close(value); resolves with that value. */
  custom: (Component, props = {}) => openModal({ type: 'custom', Component, props }),
  /** retry: runs again on "Try again"; remote: the address it was about, for sign-in help that fits the server. */
  error: (title, err, { retry, remote } = {}) =>
    openModal({
      type: 'error',
      title,
      message: friendlyMessage(err),
      details: [err?.stderr, err?.stdout].filter(Boolean).join('\n').trim(),
      help: err ? helpFor(err) : null,
      host: hostInError(`${err?.message || ''}\n${err?.stderr || ''}`, remote),
      canRetry: !!retry,
    }).then((v) => (v === 'retry' ? retry() : null)),
  toast: (message, opts = {}) => addToast({ message, kind: opts.kind || 'info', timeout: opts.timeout ?? 3500, action: opts.action || null }),
  progress(label) {
    const id = addToast({ message: label, kind: 'progress', detail: '', timeout: 0 });
    let over = false;
    return {
      update: (detail) => over || updateToast(id, { detail }),
      // the same message turns into its result, in place
      done: (message) => {
        over = true; // git's last lines can arrive after its result
        if (!message) return dismissToast(id);
        updateToast(id, { message, detail: '', kind: 'success', settled: true });
        leaveIn(id, 3000);
      },
      close: () => dismissToast(id),
    };
  },
};
