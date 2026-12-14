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
 * `run(id)` sends the item to the Rust side (app.menuCommand).
 */
export function installMenuShortcuts(list, run, target = window) {
  const shortcuts = (list || []).map((s) => ({ id: s.id, sc: parseAccelerator(s.accel) }));
  const onKey = (e) => {
    if (e.defaultPrevented || e.isComposing) return;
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
