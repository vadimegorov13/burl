// Which system Burl runs on, for the words and shortcuts that differ between
// them. The Rust side says (appInfo().platform, read once at start by
// initPlatform); until then, and in tests, the web view's own report is used.
//
// Shortcuts are written the Mac way in the code ('⇧⌘P') and shown with keys(),
// which on Windows and Linux turns them into 'Ctrl+Shift+P'. Keyboard handlers
// use isMod(e) for "⌘ on a Mac, Ctrl elsewhere".

function guess() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const p = String((nav && ((nav.userAgentData && nav.userAgentData.platform) || nav.platform)) || '');
  if (/^win/i.test(p)) return 'windows';
  if (/mac|iphone|ipad/i.test(p)) return 'macos';
  if (/linux|x11|bsd/i.test(p)) return 'linux';
  return 'macos';
}

let os = guess();

/** 'macos', 'windows' or 'linux'. */
export const platform = () => os;
export let isMac = os === 'macos';
export let isWindows = os === 'windows';
export let isLinux = !isMac && !isWindows;

export function setPlatform(p) {
  if (!p) return;
  os = p === 'darwin' ? 'macos' : p === 'win32' ? 'windows' : p;
  isMac = os === 'macos';
  isWindows = os === 'windows';
  isLinux = !isMac && !isWindows;
}

/** Asks the Rust side once; call before the first render. */
export async function initPlatform(appInfo) {
  try {
    const info = await appInfo();
    if (info && info.platform) setPlatform(info.platform);
  } catch (e) {
    // keep the web view's guess
  }
  return os;
}

/** ⌘ on a Mac, Ctrl on Windows and Linux (where metaKey is the Windows/Super key). */
export const isMod = (e) => (isMac ? e.metaKey : e.ctrlKey);

const NAMES = { '↩': 'Enter', '⌫': 'Backspace', '⌦': 'Delete', '⎋': 'Esc', '⇥': 'Tab' };

/**
 * A shortcut hint as people on this system write it: '⇧⌘P' stays as it is on a
 * Mac and becomes 'Ctrl+Shift+P' elsewhere. Text around the keys is kept, so
 * '⌥⌘1 · ⌥⌘2' and '⌘-click' work too. ⌘ and ⌃ are both Ctrl there; when a
 * shortcut uses both (the favorites, ⌃⌘1–9), the ⌃ becomes Shift, as in the menus.
 * A hint that is one of Burl's shortcuts shows the one chosen in Settings instead
 * (nothing, if it was removed).
 */
export function keys(s, on = os) {
  const out = toSystem(s, on);
  return hints && on === os && out ? remap(String(out)) : out;
}

// The shortcuts changed in Settings: the hint for a shortcut Burl ships with,
// as this system writes it, to the one chosen now ('' for none). Set by shortcutStore.js.
let hints = null;
export function setHintMap(map) {
  hints = map && map.size ? map : null;
}

function remap(s) {
  if (hints.has(s)) return hints.get(s);
  if (!s.includes(' · ')) return s;
  return s
    .split(' · ')
    .map((t) => (hints.has(t) ? hints.get(t) : t))
    .filter(Boolean)
    .join(' · ');
}

/** Next and previous file: Ctrl+Alt+arrows belong to the desktop on Linux, so it's Alt+Shift there (menu.rs). */
export const fileKeys = (arrow) => (isMac ? '⌥⌘' : '⌥⇧') + arrow;

/** A hint for keys that can't be changed: this system's way, never remapped. */
export const plainKeys = (s) => toSystem(s, os);

/** A hint in brackets after a label, or nothing when the shortcut was removed: ` (⇧⌘J)`. */
export const inBrackets = (hint) => {
  const k = keys(hint);
  return k ? ` (${k})` : '';
};

function toSystem(s, on) {
  if (!s || on === 'macos') return s;
  return String(s).replace(/([⌃⌥⇧⌘]+)(-(?=[a-z]))?(↩|⌫|⌦|⎋|⇥)?/g, (_, mods, dash, special) => {
    const has = (m) => mods.includes(m);
    const ctrl = has('⌘') || has('⌃');
    const shift = has('⇧') || (has('⌘') && has('⌃'));
    const parts = [ctrl && 'Ctrl', has('⌥') && 'Alt', shift && 'Shift'].filter(Boolean);
    return parts.join('+') + '+' + (special ? NAMES[special] : '');
  }).replace(/(^|[\s(·])(↩|⌫|⌦|⎋|⇥)(?=$|[\s)·])/g, (_, pre, k) => pre + NAMES[k]);
}

/** What the system's file manager is called, in "Show in …". */
export const fileManager = () => (isMac ? 'Finder' : isWindows ? 'Explorer' : 'Files');
export const revealLabel = () => `Show in ${fileManager()}`;

/** The external terminal Burl opens. */
export const terminalLabel = () => (isMac ? 'Open in Terminal.app' : 'Open in a terminal window');

/** Where git (and Burl's own account sign-ins) keep passwords and tokens. */
export const keychainName = () => (isMac ? 'macOS Keychain' : isWindows ? 'Windows Credential Manager' : 'your system keyring');

/** Who keeps a password or token git was given, as a sentence. */
export const remembersIt = () =>
  isLinux ? 'git remembers it if it has a credential helper (for example libsecret).' : `${keychainName()} will remember it.`;

/** The system, in sentences like "Match the system's light / dark". */
export const systemName = () => (isMac ? 'macOS' : isWindows ? 'Windows' : 'the system');
