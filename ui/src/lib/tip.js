// The words and the place of a button's tooltip (tooltips.js shows it).

const KEYS = /^(?:[⌘⇧⌥⌃]|(?:Ctrl|Alt|Shift|Win|Super)\+)/;

/** "Fetch (⇧⌘F)" -> the words and the keys, so the keys can be drawn as keys. */
export function splitHint(title) {
  const m = /^([\s\S]*?) \(([^()\n]{1,24})\)([\s\S]*)$/.exec(title);
  if (!m || !KEYS.test(m[2])) return { text: title, hint: '' };
  return { text: m[1] + m[3], hint: m[2] };
}

const GAP = 6;
const EDGE = 8;

/**
 * Where a tooltip `w` by `h` goes for the button at `r`: under its middle, above it when
 * there's no room, and always inside the window. `origin` is the point it grows from.
 */
export function placeTip(r, w, h, win) {
  const middle = r.left + r.width / 2;
  const left = Math.round(Math.max(EDGE, Math.min(win.w - w - EDGE, middle - w / 2)));
  const above = r.bottom + GAP + h > win.h - EDGE && r.top - GAP - h >= EDGE;
  return { left, top: Math.round(above ? r.top - GAP - h : r.bottom + GAP), origin: `${Math.round(middle - left)}px ${above ? '100%' : '0'}` };
}
