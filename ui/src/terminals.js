// Integrated terminal sessions, kept per repository. xterm instances live
// here (not in a component) so they survive switching tabs and views: when a
// panel isn't showing them, their elements are parked off-screen and keep
// receiving output.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import { app, on } from './api.js';
import { isMac, isWindows } from './platform.js';
import { currentTheme, onThemeChange } from './theme.js';



const roots = new Map(); // root -> { sessions: [], active, open, counter }
const byId = new Map();
const listeners = new Set();
let version = 0;
let park = null;

// Re-color every open terminal when the theme changes.
onThemeChange((t) => {
  for (const s of byId.values()) {
    try {
      s.term.options.theme = t.terminal;
    } catch {}
  }
});

function emit() {
  version++;
  listeners.forEach((l) => l());
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getVersion() {
  return version;
}

const EMPTY = { sessions: [], active: null, open: false };
export function stateFor(root) {
  return roots.get(root) || EMPTY;
}

function ensure(root) {
  if (!roots.has(root)) roots.set(root, { sessions: [], active: null, open: false, counter: 0 });
  return roots.get(root);
}

export function parkElement(el) {
  if (!park) {
    park = document.createElement('div');
    park.className = 'term-park';
    document.body.appendChild(park);
  }
  if (el.parentElement !== park) park.appendChild(el);
}

on('term:data', ({ id, data }) => {
  const s = byId.get(id);
  if (s) s.term.write(data);
});

on('term:exit', ({ id }) => {
  const s = byId.get(id);
  if (s) remove(s);
});

function remove(s) {
  const r = roots.get(s.root);
  byId.delete(s.id);
  try {
    s.term.dispose();
  } catch {}
  s.el.remove();
  if (!r) return emit();
  r.sessions = r.sessions.filter((x) => x !== s);
  if (r.active === s.id) r.active = r.sessions.length ? r.sessions[r.sessions.length - 1].id : null;
  if (!r.sessions.length) r.open = false;
  emit();
}

const creating = new Set();

/** Start a new shell for `root`. `host` is where to show it (else it's parked). */
export async function createSession(root, host) {
  const r = ensure(root);
  const el = document.createElement('div');
  el.className = 'term-host';
  if (host) host.appendChild(el);
  else parkElement(el);
  const term = new Terminal({
    fontFamily: '"SF Mono", ui-monospace, Menlo, Monaco, monospace',
    fontSize: 12.5,
    lineHeight: 1.18,
    cursorBlink: true,
    scrollback: 10000,
    theme: currentTheme().terminal,
    macOptionClickForcesSelection: true,
    allowTransparency: false,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_e, uri) => app.openExternal(uri)));
  term.open(el);
  try {
    fit.fit();
  } catch {}
  // ⌘K clears, like Terminal.app. On Windows and Linux, copy and paste work as in
  // their own terminals: Ctrl+Shift+C / Ctrl+Shift+V, Ctrl+C copies a selection
  // (otherwise it interrupts), and on Windows Ctrl+V pastes too.
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    const k = (e.key || '').toLowerCase();
    const take = () => (e.preventDefault(), false);
    if (isMac) {
      if (e.metaKey && k === 'k') {
        term.clear();
        return take();
      }
      return true;
    }
    if (!e.ctrlKey || e.altKey || e.metaKey) return true;
    if (k === 'c' && (e.shiftKey || term.hasSelection())) {
      if (term.hasSelection()) app.copy(term.getSelection());
      if (!e.shiftKey) term.clearSelection();
      return take();
    }
    if (k === 'v' && (e.shiftKey || isWindows)) {
      app.readClipboard().then((t) => t && term.paste(t), () => {});
      return take();
    }
    return true;
  });
  const res = await window.burl.term.create(root, term.cols, term.rows);
  if (!res.ok) {
    term.dispose();
    el.remove();
    throw new Error(res.error.message);
  }
  r.counter += 1;
  const s = { id: res.data.id, root, term, fit, el, title: res.data.shell, n: r.counter };
  byId.set(s.id, s);
  term.onData((d) => window.burl.term.write(s.id, d));
  term.onResize(({ cols, rows }) => window.burl.term.resize(s.id, cols, rows));
  r.sessions.push(s);
  r.active = s.id;
  r.open = true;
  emit();
  return s;
}

/** Make sure a visible panel has at least one shell (guards against double-starts). */
export async function ensureSession(root, host) {
  const r = ensure(root);
  if (r.sessions.length || creating.has(root)) return;
  creating.add(root);
  try {
    await createSession(root, host);
  } finally {
    creating.delete(root);
  }
}

export function closeSession(id) {
  const s = byId.get(id);
  if (!s) return;
  window.burl.term.kill(id);
  remove(s);
}

export function setActive(root, id) {
  ensure(root).active = id;
  emit();
}

export function setOpen(root, open) {
  ensure(root).open = open;
  emit();
}

export function toggle(root) {
  setOpen(root, !stateFor(root).open);
}

export function disposeRoot(root) {
  const r = roots.get(root);
  if (!r) return;
  [...r.sessions].forEach((s) => closeSession(s.id));
  roots.delete(root);
  emit();
}

export function activeSession(root) {
  const r = roots.get(root);
  return r ? r.sessions.find((s) => s.id === r.active) || null : null;
}

/** Types text into the shell shown for `root` (as a paste, without Enter) and focuses it. */
export function typeText(root, text) {
  const s = activeSession(root);
  if (!s) return false;
  s.term.paste(text);
  s.term.focus();
  return true;
}

export async function refreshTitles(root) {
  const r = roots.get(root);
  if (!r || !r.sessions.length) return;
  const res = await window.burl.term.titles(r.sessions.map((s) => s.id));
  if (!res.ok) return;
  let changed = false;
  for (const s of r.sessions) {
    const t = res.data[s.id];
    if (t && t !== s.title) {
      s.title = t;
      changed = true;
    }
  }
  if (changed) emit();
}
