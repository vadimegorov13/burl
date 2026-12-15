// The menu bar's shortcuts, matched by the interface itself on Windows and Linux.
//
// On Windows the web view (WebView2) gets the keys before the menu bar does and
// never passes them on, so Ctrl+R would reload the page instead of refreshing the
// repository. Here every shortcut in the menu (the list comes from menu.rs) is
// matched on keydown and the menu item is sent back to the Rust side, which runs
// it exactly as a click would. Where the menu bar does see the keys (Linux, or
// Windows with the focus outside the web view) it handles them first and this
// never runs; Rust drops a second copy of the same item.
//
// In the built-in terminal, Ctrl and a letter belong to the shell (Ctrl+R
// searches history, Ctrl+W deletes a word), so those aren't taken from it.

const CODES = {
  '`': 'Backquote',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  '\\': 'Backslash',
  '=': 'Equal',
  '-': 'Minus',
  ';': 'Semicolon',
  "'": 'Quote',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  Enter: 'Enter',
  Return: 'Enter',
  Tab: 'Tab',
  Space: 'Space',
  Esc: 'Escape',
  Escape: 'Escape',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
};

/** A Tauri accelerator ("CmdOrCtrl+Shift+P") as the keys to look for, on Windows or Linux. */
export function parseAccelerator(accel) {
  const parts = String(accel).split('+');
  let key = parts.pop();
  if (key === '' && parts.length) {
    parts.pop();
    key = '+';
  }
  const sc = { ctrl: false, alt: false, shift: false, meta: false, letter: null, code: null };
  for (const m of parts.map((p) => p.toLowerCase())) {
    if (['cmdorctrl', 'commandorcontrol', 'ctrl', 'control'].includes(m)) sc.ctrl = true;
    else if (['alt', 'option'].includes(m)) sc.alt = true;
    else if (m === 'shift') sc.shift = true;
    else if (['cmd', 'command', 'super', 'meta'].includes(m)) sc.meta = true;
  }
  if (/^[a-z]$/i.test(key)) sc.letter = key.toUpperCase();
  else if (/^[0-9]$/.test(key)) sc.code = `Digit${key}`;
  else if (/^f\d{1,2}$/i.test(key)) sc.code = key.toUpperCase();
  else sc.code = CODES[key] || key;
  return sc;
}

/** Whether a keydown event is this shortcut. */
export function matches(sc, e) {
  if (!!e.ctrlKey !== sc.ctrl || !!e.altKey !== sc.alt || !!e.shiftKey !== sc.shift || !!e.metaKey !== sc.meta) return false;
  const key = e.key || '';
  // Ctrl+Alt is AltGr on many keyboards: when it types a character (ż, {, ²), it's typing.
  if (e.ctrlKey && e.altKey && key.length === 1 && !/^[a-z0-9]$/i.test(key)) return false;
  // Letters by what the key says (so they follow the keyboard layout, like the menu bar does).
  if (sc.letter) return key.length === 1 ? key.toUpperCase() === sc.letter : e.code === `Key${sc.letter}`;
  return e.code === sc.code;
}

/** Keys the shell in the built-in terminal keeps: Ctrl and a letter, nothing else held. */
export function shellKeeps(sc) {
  return !!sc.letter && sc.ctrl && !sc.alt && !sc.shift && !sc.meta;
}

// Reloading the page (WebView2's F5 and Ctrl+R) would throw away whatever is open.
const RELOAD = (e) => e.code === 'F5' || (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === 'R' || e.key === 'r'));

/**
 * Listens for the menu's shortcuts. `list` is [{id, accel}] (app.menuShortcuts()),
 * or a function giving it now, so changed shortcuts work at once. `run(id)` sends
 * the item to the Rust side (app.menuCommand). Nothing runs while `paused()`
 * (Settings is listening for new keys).
 */
export function installMenuShortcuts(list, run, target = window, paused = () => false) {
  const parsed = new Map();
  const current = () =>
    (typeof list === 'function' ? list() : list || [])
      .filter((s) => s.accel)
      .map((s) => {
        if (!parsed.has(s.accel)) parsed.set(s.accel, parseAccelerator(s.accel));
        return { id: s.id, sc: parsed.get(s.accel) };
      });
  const onKey = (e) => {
    if (e.defaultPrevented || e.isComposing || paused()) return;
    const shortcuts = current();
    const inTerminal = e.target && e.target.closest && e.target.closest('.xterm');
    const hit = shortcuts.find((s) => matches(s.sc, e));
    if (hit) {
      if (inTerminal && shellKeeps(hit.sc)) return;
      e.preventDefault();
      e.stopPropagation();
      run(hit.id);
      return;
    }
    if (RELOAD(e)) e.preventDefault();
  };
  target.addEventListener('keydown', onKey, true);
  return () => target.removeEventListener('keydown', onKey, true);
}

// ---------------------------------------------------------------- changing them (Settings › Shortcuts)
//
// A shortcut is kept as a Tauri accelerator: "CmdOrCtrl+Shift+F". CmdOrCtrl is ⌘
// on a Mac and Ctrl elsewhere; Ctrl on a Mac is ⌃.

const MOD_ORDER = ['ctrl', 'alt', 'shift', 'cmd'];
const ALIASES = { ESC: 'Escape', ESCAPE: 'Escape', RETURN: 'Enter', ENTER: 'Enter', ARROWUP: 'Up', ARROWDOWN: 'Down', ARROWLEFT: 'Left', ARROWRIGHT: 'Right', UP: 'Up', DOWN: 'Down', LEFT: 'Left', RIGHT: 'Right', SPACE: 'Space', TAB: 'Tab', BACKSPACE: 'Backspace', DELETE: 'Delete', HOME: 'Home', END: 'End', PAGEUP: 'PageUp', PAGEDOWN: 'PageDown', BACKQUOTE: '`' };

/** An accelerator as { mods: Set of ctrl/alt/shift/cmd as pressed on `os`, key }. */
export function parseKeys(accel, os) {
  const parts = String(accel || '').split('+');
  let key = parts.pop();
  if (key === '' && parts.length) {
    parts.pop();
    key = '+';
  }
  const mods = new Set();
  for (const m of parts.map((p) => p.trim().toLowerCase())) {
    if (['cmdorctrl', 'commandorcontrol', 'commandorctrl', 'cmdorcontrol'].includes(m)) mods.add(os === 'macos' ? 'cmd' : 'ctrl');
    else if (['ctrl', 'control'].includes(m)) mods.add('ctrl');
    else if (['alt', 'option'].includes(m)) mods.add('alt');
    else if (m === 'shift') mods.add('shift');
    else if (['cmd', 'command', 'super', 'meta'].includes(m)) mods.add('cmd');
  }
  key = key.trim();
  const up = key.toUpperCase();
  key = ALIASES[up] || (/^[a-z]$/i.test(key) || /^F\d{1,2}$/i.test(key) ? up : key);
  return { mods, key };
}

/** The same keys written the same way, to compare two accelerators. */
export function canonical(accel, os) {
  const { mods, key } = parseKeys(accel, os);
  return [...MOD_ORDER.filter((m) => mods.has(m)), key].join('+');
}

const MAC_MOD = { ctrl: '⌃', alt: '⌥', shift: '⇧', cmd: '⌘' };
const MAC_KEY = { Enter: '↩', Backspace: '⌫', Delete: '⌦', Escape: '⎋', Up: '↑', Down: '↓', Left: '←', Right: '→' };
const PC_MOD = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', cmd: null };
const PC_KEY = { Escape: 'Esc', Up: '↑', Down: '↓', Left: '←', Right: '→' };

/** The keys one by one, as their key caps read on `os`: ['⇧', '⌘', 'F'] or ['Ctrl', 'Shift', 'F']. */
export function keyCaps(accel, os) {
  if (!accel) return [];
  const { mods, key } = parseKeys(accel, os);
  const mac = os === 'macos';
  const winKey = os === 'windows' ? 'Win' : 'Super';
  const caps = MOD_ORDER.filter((m) => mods.has(m)).map((m) => (mac ? MAC_MOD[m] : PC_MOD[m] || winKey));
  caps.push(mac ? MAC_KEY[key] || key : PC_KEY[key] || key);
  return caps;
}

/** A shortcut as people on `os` write it: '⇧⌘F', or 'Ctrl+Shift+F' (what keys() shows for the same hint). */
export function showKeys(accel, os) {
  return keyCaps(accel, os).join(os === 'macos' ? '' : '+');
}

/**
 * Hints in the code are written as Burl's own shortcuts; this maps each one, as
 * `os` shows it, to the shortcut chosen now ('' when it has none), for keys().
 */
export function hintMap(list, os) {
  const map = new Map();
  for (const s of list || []) {
    if (!s.default) continue;
    const from = showKeys(s.default, os);
    const to = s.accel ? showKeys(s.accel, os) : '';
    if (from !== to) map.set(from, to);
  }
  return map;
}

// Keys taken by the system or by Burl itself in ways that can't be changed.
const RESERVED = {
  macos: [
    ['CmdOrCtrl+Q', 'Quit Burl'],
    ['CmdOrCtrl+H', 'Hide Burl'],
    ['CmdOrCtrl+Alt+H', 'Hide Others'],
    ['CmdOrCtrl+M', 'Minimize'],
    ['CmdOrCtrl+Z', 'Undo'],
    ['CmdOrCtrl+Shift+Z', 'Redo'],
    ['CmdOrCtrl+X', 'Cut'],
    ['CmdOrCtrl+C', 'Copy'],
    ['CmdOrCtrl+V', 'Paste'],
    ['CmdOrCtrl+A', 'Select All'],
    ['Ctrl+CmdOrCtrl+F', 'Enter Full Screen'],
    ['CmdOrCtrl+[', 'Back'],
    ['CmdOrCtrl+]', 'Forward'],
  ],
  other: [
    ['CmdOrCtrl+Z', 'Undo'],
    ['CmdOrCtrl+Y', 'Redo'],
    ['CmdOrCtrl+Shift+Z', 'Redo'],
    ['CmdOrCtrl+X', 'Cut'],
    ['CmdOrCtrl+C', 'Copy'],
    ['CmdOrCtrl+V', 'Paste'],
    ['CmdOrCtrl+A', 'Select All'],
    ['Alt+F4', 'Close the window'],
    ['Alt+Left', 'Back'],
    ['Alt+Right', 'Forward'],
  ],
};

/** What a shortcut already does that can't be changed ('Copy'), or null. */
export function reservedFor(accel, os) {
  const c = canonical(accel, os);
  const hit = RESERVED[os === 'macos' ? 'macos' : 'other'].find(([a]) => canonical(a, os) === c);
  return hit ? hit[1] : null;
}

/** The other item that already has this shortcut, or null. */
export function conflictWith(list, id, accel, os) {
  const c = canonical(accel, os);
  return (list || []).find((s) => s.id !== id && s.accel && canonical(s.accel, os) === c) || null;
}

const MODIFIER_KEYS = ['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS', 'Super', 'Hyper', 'Fn', 'CapsLock'];
const PUNCT = { Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/' };
const NAMED = { Enter: 'Enter', NumpadEnter: 'Enter', Space: 'Space', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', Escape: 'Escape', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown' };

/**
 * What a key press means while Settings listens for a new shortcut:
 *   { held }         only modifiers so far, 'CmdOrCtrl+Shift' (shown as they're held)
 *   { accel }        a shortcut
 *   { cancel: true } Esc on its own
 *   { remove: true } Backspace or Delete on its own: no shortcut
 *   { error }        why these keys can't be one
 */
export function readShortcut(e, os) {
  const mac = os === 'macos';
  const mods = [];
  if (mac ? e.metaKey : e.ctrlKey) mods.push('CmdOrCtrl');
  if (mac && e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (MODIFIER_KEYS.includes(e.key)) return { held: mods.join('+') };
  if (!mac && e.metaKey) return { error: `The ${os === 'windows' ? 'Windows' : 'Super'} key belongs to the system. Use Ctrl or Alt.` };
  const code = e.code || '';
  let key = null;
  let m;
  if ((m = /^Key([A-Z])$/.exec(code))) key = e.key && e.key.length === 1 && /[a-z]/i.test(e.key) ? e.key.toUpperCase() : m[1];
  else if ((m = /^Digit(\d)$/.exec(code))) key = m[1];
  else if (/^F\d{1,2}$/.test(code)) key = code;
  else if (PUNCT[code]) key = PUNCT[code];
  else if (NAMED[code]) key = NAMED[code];
  if (!key) return { error: 'That key can’t be part of a shortcut.' };
  const strong = mods.some((x) => x !== 'Shift');
  if (!mods.length && key === 'Escape') return { cancel: true };
  if (!mods.length && (key === 'Backspace' || key === 'Delete')) return { remove: true };
  if (!strong && !/^F\d/.test(key)) {
    const hold = mac ? '⌘, ⌃ or ⌥' : 'Ctrl or Alt';
    return { error: `Hold ${hold} too: without one, these keys type or move in text.` };
  }
  return { accel: [...mods, key].join('+') };
}

/** The `shortcuts` setting for a list: only what differs from Burl's own ("" for none). */
export function overridesOf(list) {
  const out = {};
  for (const s of list || []) if ((s.accel || null) !== (s.default || null)) out[s.id] = s.accel || '';
  return out;
}
