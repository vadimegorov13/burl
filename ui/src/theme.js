// Themes. Each theme is a few seed colors (mode, background, surface, text,
// accent) plus optional overrides; everything else (borders, hovers, dimmed
// text, popovers, status tints, terminal and syntax colors) is derived so any
// combination stays readable. Applying a theme sets CSS variables on <html>
// and updates the graph lane palette in place.
import { LANE_COLORS } from './lib/format.js';

// ---------------------------------------------------------------- color math

function parse(c) {
  const h = c.replace('#', '');
  const v = h.length === 3 ? h.split('').map((x) => x + x).join('') : h.slice(0, 6);
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}
const toHex = (rgb) => `#${rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
export function mix(a, b, t) {
  const A = parse(a);
  const B = parse(b);
  return toHex(A.map((v, i) => v + (B[i] - v) * t));
}
export function luminance(c) {
  const [r, g, b] = parse(c).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const isLightColor = (c) => (luminance(c) + 0.05) / 0.0538 >= 1.05 / (luminance(c) + 0.05);
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
// Dark or white text, whichever reads better on c.
const contrastText = (c) => (ratio('#0b0d12', c) >= ratio('#ffffff', c) ? '#0b0d12' : '#ffffff');

// c moved toward `to` just until it reads on every one of the backgrounds (4.5:1 is
// WCAG AA; a little more leaves room for rounding).
function readable(c, to, grounds, target = 4.6) {
  for (let t = 0; t < 1; t += 0.02) {
    const m = mix(c, to, t);
    if (grounds.every((g) => ratio(m, g) >= target)) return m;
  }
  return to;
}

// ---------------------------------------------------------------- palettes

const DARK_LANES = ['#3aa8f0', '#a77bf3', '#ec6a9e', '#f39a4c', '#e8c547', '#5cc97f', '#3cc9c9', '#ef6767', '#7d8ef7', '#bcd453'];
const LIGHT_LANES = ['#1f7fd1', '#7b4fd6', '#d1477f', '#d9772a', '#b38f0a', '#2f9e57', '#13929b', '#d64545', '#5163d6', '#77921a'];
const NEON_LANES = ['#22d3ff', '#b36bff', '#ff3d8b', '#ff8a3d', '#ffe03d', '#3dff8f', '#3dffe5', '#ff4d4d', '#6b7dff', '#c6ff3d'];

const DARK_STATUS = { blue: '#4c9df3', danger: '#ef6464', warn: '#f2b45a', add: '#5fd38d', del: '#f07a7a', mod: '#f2b45a', ren: '#6aa9f5', violet: '#a77bf3' };
const LIGHT_STATUS = { blue: '#2266cc', danger: '#d23c3c', warn: '#b7740b', add: '#1f8a4c', del: '#cc3b3b', mod: '#b7740b', ren: '#2f6fd6', violet: '#7a4bd1' };

const DARK_SYNTAX = { keyword: '#c792ea', string: '#a5d48a', number: '#f5a76c', title: '#7fb6f5', class: '#f2cf6b', comment: '#6b7383', attr: '#79d2d9', tag: '#ef8a8a', meta: '#c3c9d4' };
const LIGHT_SYNTAX = { keyword: '#a626a4', string: '#3f8a3a', number: '#a86400', title: '#3366cc', class: '#9a6b00', comment: '#8a909c', attr: '#0e7f9e', tag: '#c8353f', meta: '#4b5263' };

// ---------------------------------------------------------------- built-in themes

// Dark Modern and Light Modern follow VS Code's current look (colours sampled
// from VS Code 1.150): the window, title bar and status bar share one colour
// (deep), the main view is a card of the same colour, side cards are a step lighter.
const VS_DARK_STATUS = { blue: '#4daafc', danger: '#f85149', warn: '#cca700', add: '#73c991', del: '#f14c4c', mod: '#e2c08d', ren: '#4daafc', violet: '#b180d7' };
const VS_DARK_SYNTAX = { keyword: '#569cd6', string: '#ce9178', number: '#b5cea8', title: '#dcdcaa', class: '#4ec9b0', comment: '#6a9955', attr: '#9cdcfe', tag: '#569cd6', meta: '#c586c0' };
const VS_LIGHT_STATUS = { blue: '#005fb8', danger: '#e51400', warn: '#bf8803', add: '#388a34', del: '#ad0707', mod: '#895503', ren: '#005fb8', violet: '#8250df' };
const VS_LIGHT_SYNTAX = { keyword: '#0000ff', string: '#a31515', number: '#098658', title: '#795e26', class: '#267f99', comment: '#008000', attr: '#0451a5', tag: '#800000', meta: '#af00db' };

export const THEMES = [
  {
    id: 'dark-modern',
    name: 'Dark Modern',
    mode: 'dark',
    bg: '#121314',
    surface: '#191a1b',
    text: '#cccccc',
    accent: '#0078d4',
    status: VS_DARK_STATUS,
    syntax: VS_DARK_SYNTAX,
    over: {
      deep: '#121314', surface2: '#202122', hover: '#232425', active: '#2c2d2e', border: '#2a2b2c', borderStrong: '#3c3d3e',
      dim: '#9d9d9d', faint: '#6e7071', pop: '#1f2021', popBorder: '#3a3b3c', input: '#121314', chip: '#2c2d2e',
    },
  },
  {
    id: 'light-modern',
    name: 'Light Modern',
    mode: 'light',
    bg: '#ffffff',
    surface: '#f8f8f8',
    text: '#3b3b3b',
    accent: '#005fb8',
    status: VS_LIGHT_STATUS,
    syntax: VS_LIGHT_SYNTAX,
    over: {
      deep: '#f3f3f3', surface2: '#ececec', hover: '#efefef', active: '#e4e6f1', border: '#e0e0e0', borderStrong: '#cecece',
      dim: '#616161', faint: '#8b8b8b', pop: '#ffffff', popBorder: '#d4d4d4', input: '#ffffff', chip: '#e8e8e8',
    },
  },
  {
    id: 'burl-dark',
    name: 'Burl Dark',
    mode: 'dark',
    bg: '#17191f',
    surface: '#1d2027',
    text: '#dde1e8',
    accent: '#35c4a6',
    over: {
      deep: '#121419', surface2: '#242832', hover: '#262a34', active: '#2c3240', border: '#2a2e38', borderStrong: '#363b47',
      dim: '#9aa1ae', faint: '#646b78', pop: '#2a2f3a', popBorder: '#3b4250',
    },
  },
  { id: 'midnight', name: 'Midnight', mode: 'dark', bg: '#0e1320', surface: '#141a2a', text: '#d9dfec', accent: '#5b9cff' },
  { id: 'graphite', name: 'Graphite', mode: 'dark', bg: '#1c1c1e', surface: '#242426', text: '#e3e3e6', accent: '#3794ff' },
  { id: 'forest', name: 'Forest', mode: 'dark', bg: '#111a15', surface: '#17221c', text: '#dbe8de', accent: '#6fd08c' },
  { id: 'plum', name: 'Plum', mode: 'dark', bg: '#18131f', surface: '#201a29', text: '#e7def0', accent: '#c792ea' },
  { id: 'ember', name: 'Ember', mode: 'dark', bg: '#1b1613', surface: '#241d19', text: '#eee3d8', accent: '#ff9f43' },
  { id: 'neon', name: 'Neon', mode: 'dark', bg: '#09090d', surface: '#111117', text: '#ece9f4', accent: '#ff3d8b', lanes: NEON_LANES },
  {
    id: 'contrast',
    name: 'High Contrast',
    mode: 'dark',
    bg: '#000000',
    surface: '#0b0b0b',
    text: '#ffffff',
    accent: '#00e5b4',
    over: { border: '#5a5a5a', borderStrong: '#8a8a8a', dim: '#d0d0d0', faint: '#a0a0a0' },
  },
  { id: 'burl-light', name: 'Burl Light', mode: 'light', bg: '#f4f5f8', surface: '#ffffff', text: '#1d2230', accent: '#0f9a80' },
  { id: 'paper', name: 'Paper', mode: 'light', bg: '#f5f0e7', surface: '#fffcf6', text: '#2b261f', accent: '#c25e28' },
  { id: 'sky', name: 'Sky', mode: 'light', bg: '#eef3fa', surface: '#ffffff', text: '#18222f', accent: '#2f6fec' },
];

export const ACCENTS = ['#0078d4', '#35c4a6', '#3aa8f0', '#5b9cff', '#7d8ef7', '#a77bf3', '#c792ea', '#ec6a9e', '#ff3d8b', '#ef6767', '#f39a4c', '#e8c547', '#5cc97f'];

export function findTheme(id, settings) {
  if (id === 'custom' && settings && settings.customTheme) return { id: 'custom', name: 'Custom', ...settings.customTheme };
  return THEMES.find((t) => t.id === id) || THEMES[0];
}

// ---------------------------------------------------------------- derive

export function derive(seed, accentOverride) {
  const dark = seed.mode !== 'light';
  const o = seed.over || {};
  const bg = seed.bg;
  const surface = seed.surface;
  const text = seed.text;
  const accent = accentOverride || seed.accent;
  const toward = dark ? '#ffffff' : '#000000';
  const status = { ...(dark ? DARK_STATUS : LIGHT_STATUS), ...(seed.status || {}) };
  const syntax = { ...(dark ? DARK_SYNTAX : LIGHT_SYNTAX), ...(seed.syntax || {}) };
  const lanes = seed.lanes || (dark ? DARK_LANES : LIGHT_LANES);
  const deep = o.deep || (dark ? mix(bg, '#000000', 0.24) : mix(bg, '#000000', 0.04));

  const raised = o.surface2 || mix(surface, toward, dark ? 0.045 : 0.035);
  const pop = o.pop || (dark ? mix(surface, '#ffffff', 0.07) : '#ffffff');
  const grounds = [bg, deep, surface, raised, pop];
  // A status colour as words: the colour itself is for dots, borders and tints. Labels sit on a tint of it.
  const words = (c) => readable(c, toward, [bg, surface, raised, mix(surface, c, 0.18)]);

  const v = {
    '--bg': bg,
    '--bg-deep': deep,
    '--bg-elev': surface,
    '--bg-elev2': raised,
    '--bg-hover': o.hover || mix(surface, toward, dark ? 0.06 : 0.045),
    '--bg-active': o.active || mix(mix(surface, toward, dark ? 0.09 : 0.06), accent, 0.08),
    '--bg-chip': o.chip || mix(surface, toward, dark ? 0.1 : 0.07),
    '--bg-input': o.input || (dark ? mix(bg, '#000000', 0.12) : '#ffffff'),
    '--bg-pop': pop,
    '--border-pop': o.popBorder || (dark ? mix(surface, '#ffffff', 0.16) : mix(surface, '#000000', 0.14)),
    '--border': o.border || mix(bg, toward, dark ? 0.075 : 0.1),
    '--border-strong': o.borderStrong || mix(bg, toward, dark ? 0.14 : 0.18),
    '--text': text,
    '--text-dim': o.dim || mix(text, bg, dark ? 0.33 : 0.3),
    '--text-faint': readable(o.faint || mix(text, bg, dark ? 0.58 : 0.52), text, grounds),
    '--accent': accent,
    '--accent-strong': mix(accent, dark ? '#000000' : '#000000', 0.12),
    '--accent-text': contrastText(accent),
    '--blue': status.blue,
    '--danger': status.danger,
    '--error-text': words(status.danger),
    '--warn-text': words(status.warn),
    '--add-text': words(status.add),
    '--del-text': words(status.del),
    '--mod-text': words(status.mod),
    '--ren-text': words(status.ren),
    '--danger-text': contrastText(status.danger),
    '--warn': status.warn,
    '--add': status.add,
    '--del': status.del,
    '--mod': status.mod,
    '--ren': status.ren,
    '--violet': status.violet,
    '--add-bg': `color-mix(in srgb, ${status.add} ${dark ? 13 : 14}%, transparent)`,
    '--add-bg-strong': `color-mix(in srgb, ${status.add} ${dark ? 30 : 28}%, transparent)`,
    '--del-bg': `color-mix(in srgb, ${status.del} ${dark ? 13 : 12}%, transparent)`,
    '--del-bg-strong': `color-mix(in srgb, ${status.del} ${dark ? 30 : 26}%, transparent)`,
    '--overlay': dark ? '#ffffff' : '#000000',
    '--shadow': dark ? '#000000' : 'rgba(22, 28, 45, 0.5)',
    '--backdrop': dark ? '#06080c' : 'rgba(30, 36, 52, 0.6)',
    '--scroll-thumb': mix(bg, toward, dark ? 0.16 : 0.2),
    '--scroll-thumb-hover': mix(bg, toward, dark ? 0.24 : 0.3),
    '--wc-blur': dark ? mix(bg, '#ffffff', 0.18) : mix(bg, '#000000', 0.16),
    '--term-bg': dark ? deep : surface,
    '--graph-bg': bg,
    '--syn-keyword': syntax.keyword,
    '--syn-string': syntax.string,
    '--syn-number': syntax.number,
    '--syn-title': syntax.title,
    '--syn-class': syntax.class,
    '--syn-comment': syntax.comment,
    '--syn-attr': syntax.attr,
    '--syn-tag': syntax.tag,
    '--syn-meta': syntax.meta,
  };

  const terminal = {
    background: v['--term-bg'],
    foreground: text,
    cursor: accent,
    cursorAccent: v['--term-bg'],
    selectionBackground: dark ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.14)',
    black: dark ? mix(bg, '#ffffff', 0.12) : '#3b4252',
    red: status.del,
    green: status.add,
    yellow: dark ? '#e8c547' : '#a37b00',
    blue: status.blue,
    magenta: status.violet,
    cyan: dark ? '#3cc9c9' : '#0f8a96',
    white: dark ? mix(text, bg, 0.12) : '#5c6370',
    brightBlack: v['--text-faint'],
    brightRed: mix(status.del, toward, 0.2),
    brightGreen: mix(status.add, toward, 0.2),
    brightYellow: dark ? '#f5d76e' : '#8a6700',
    brightBlue: mix(status.blue, toward, 0.2),
    brightMagenta: mix(status.violet, toward, 0.2),
    brightCyan: dark ? '#6fdcdc' : '#0b6f79',
    brightWhite: dark ? '#ffffff' : '#1d2230',
  };

  return { id: seed.id, name: seed.name, dark, vars: v, lanes, terminal, accent, bg, surface, text };
}

// ---------------------------------------------------------------- apply

let current = derive(THEMES[0]);
const listeners = new Set();
let version = 0;

export function currentTheme() {
  return current;
}
export function themeVersion() {
  return version;
}
export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function applyTheme(seed, accentOverride) {
  const t = derive(seed, accentOverride);
  const root = document.documentElement;
  for (const [k, val] of Object.entries(t.vars)) root.style.setProperty(k, val);
  root.style.colorScheme = t.dark ? 'dark' : 'light';
  root.dataset.mode = t.dark ? 'dark' : 'light';
  LANE_COLORS.splice(0, LANE_COLORS.length, ...t.lanes);
  current = t;
  version++;
  try {
    localStorage.setItem('burl-theme-vars', JSON.stringify({ vars: t.vars, dark: t.dark }));
  } catch {}
  listeners.forEach((l) => l(t));
  return t;
}

/** Which theme to use given settings and the macOS appearance. */
/**
 * The VS Code-style redesign (2026-12): settings still on the old default
 * themes move to Dark Modern / Light Modern once. Returns a settings patch or null.
 */
export function lookMigration(s) {
  if (!s || s.look >= 2) return null;
  const map = { 'burl-dark': 'dark-modern', 'burl-light': 'light-modern' };
  const patch = { look: 2 };
  for (const k of ['theme', 'themeDark', 'themeLight']) if (!s[k] || map[s[k]]) patch[k] = map[s[k]] || (k === 'themeLight' ? 'light-modern' : 'dark-modern');
  return patch;
}

export function resolveTheme(settings, systemDark) {
  const follow = !!settings.themeFollowSystem;
  const id = follow ? (systemDark ? settings.themeDark || 'dark-modern' : settings.themeLight || 'light-modern') : settings.theme || 'dark-modern';
  return findTheme(id, settings);
}
