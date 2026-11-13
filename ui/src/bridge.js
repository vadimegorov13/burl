// The bridge to Burl's Rust side. It answers in the shape the interface was
// written against ({ ok, data } or { ok: false, error }), so components call
// git.* and app.* (api.js) without knowing how the call travels.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

const wrap = (p) =>
  p.then(
    (data) => ({ ok: true, data: data === undefined ? null : data }),
    (error) => ({ ok: false, error: error && typeof error === 'object' ? error : { message: String(error) } }),
  );

// Keystrokes must reach the shell in order: writes go one after another, and
// whatever is typed while one is on its way goes out together in the next.
const termQueues = new Map();
function termWrite(id, data) {
  let q = termQueues.get(id);
  if (!q) {
    q = { buf: '', busy: false };
    termQueues.set(id, q);
  }
  q.buf += data;
  if (q.busy) return;
  const pump = () => {
    if (!q.buf) {
      q.busy = false;
      return;
    }
    q.busy = true;
    const chunk = q.buf;
    q.buf = '';
    invoke('term_write', { id, data: chunk }).catch(() => {}).finally(pump);
  };
  pump();
}

window.burl = {
  git: (op, ...args) => wrap(invoke('git_call', { op, args })),
  app: (op, ...args) => wrap(invoke('app_call', { op, args })),
  askpassReply: (id, value) => invoke('askpass_reply', { id, value: value == null ? null : String(value) }).catch(() => {}),
  term: {
    create: (cwd, cols, rows) => wrap(invoke('term_call', { op: 'create', args: [cwd, cols, rows] })),
    kill: (id) => {
      termQueues.delete(id);
      return wrap(invoke('term_call', { op: 'kill', args: [id] }));
    },
    titles: (ids) => wrap(invoke('term_call', { op: 'titles', args: [ids] })),
    write: termWrite,
    resize: (id, cols, rows) => invoke('term_resize', { id, cols, rows }).catch(() => {}),
  },
  on: (channel, cb) => {
    let off = null;
    let gone = false;
    listen(channel, (e) => cb(e.payload)).then((u) => {
      if (gone) u();
      else off = u;
    });
    return () => {
      gone = true;
      if (off) off();
    };
  },
};

// The title bar and the left rail move the window, like a native title bar;
// double-clicking them zooms it. Buttons, tabs and fields keep their clicks.
const DRAG = '.titlebar, .rail';
const NO_DRAG = '.tab, .tab-new, .wc, .rail-btn, .tabs-arrow, button, input, textarea, select, a, [role="button"], [data-no-drag]';
window.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !(e.target instanceof Element)) return;
  if (!e.target.closest(DRAG) || e.target.closest(NO_DRAG)) return;
  if (e.detail === 2) {
    window.burl.app('windowAction', 'zoom');
    return;
  }
  window.burl.app('windowAction', 'drag');
});

// No browser context menu (Reload, Inspect…) except in text fields, where Cut/Copy/Paste are useful.
window.addEventListener('contextmenu', (e) => {
  if (e.defaultPrevented) return;
  const t = e.target;
  if (t instanceof Element && t.closest('input, textarea, [contenteditable="true"], .xterm')) return;
  e.preventDefault();
});
