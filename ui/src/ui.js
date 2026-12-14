// Global store for modals and toasts so any action can ask a question or
// report a result without threading callbacks through components.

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

function addToast(t) {
  const id = ++seq;
  set({ toasts: [...state.toasts, { ...t, id }] });
  if (t.timeout) setTimeout(() => dismissToast(id), t.timeout);
  return id;
}

function updateToast(id, patch) {
  set({ toasts: state.toasts.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
}

export function dismissToast(id) {
  set({ toasts: state.toasts.filter((t) => t.id !== id) });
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
  /** fields: [{ name, label, type?, value?, placeholder?, options? }] → values object or null */
  prompt: (spec) => openModal({ type: 'prompt', ...spec }),
  confirm: (spec) => openModal({ type: 'confirm', ...spec }).then(Boolean),
  /** choices: [{ id, label, primary?, danger? }] → id or null */
  choose: (spec) => openModal({ type: 'choose', ...spec }),
  clone: (spec) => openModal({ type: 'clone', ...spec }),
  /** accounts: when several accounts could answer, they're offered first (reply "@account:<id>"). */
  askpass: (prompt, accounts) => openModal({ type: 'askpass', prompt, accounts }),
  /** A dialog of your own: Component gets props plus close(value); resolves with that value. */
  custom: (Component, props = {}) => openModal({ type: 'custom', Component, props }),
  error: (title, err) =>
    openModal({
      type: 'error',
      title,
      message: friendlyMessage(err),
      details: [err?.stderr, err?.stdout].filter(Boolean).join('\n').trim(),
      help: err ? helpFor(err) : null,
    }),
  toast: (message, opts = {}) => addToast({ message, kind: opts.kind || 'info', timeout: opts.timeout ?? 3500 }),
  progress(label) {
    const id = addToast({ message: label, kind: 'progress', detail: '', timeout: 0 });
    return {
      update: (detail) => updateToast(id, { detail }),
      done: (message) => {
        dismissToast(id);
        if (message) addToast({ message, kind: 'success', timeout: 3000 });
      },
      close: () => dismissToast(id),
    };
  },
};
