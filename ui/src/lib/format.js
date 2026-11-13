export const LANE_COLORS = [
  '#3aa8f0', // blue
  '#a77bf3', // violet
  '#ec6a9e', // pink
  '#f39a4c', // orange
  '#e8c547', // yellow
  '#5cc97f', // green
  '#3cc9c9', // cyan
  '#ef6767', // red
  '#7d8ef7', // indigo
  '#bcd453', // lime
];

export function laneColor(i) {
  return LANE_COLORS[((i % LANE_COLORS.length) + LANE_COLORS.length) % LANE_COLORS.length];
}

export function hexToRgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

export function shortHash(h) {
  return h ? h.slice(0, 7) : '';
}

export function initials(name) {
  const parts = String(name || '?').trim().split(/[\s._-]+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function colorFor(str) {
  let h = 0;
  for (const ch of String(str || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return LANE_COLORS[h % LANE_COLORS.length];
}

export function relativeTime(sec) {
  if (!sec) return '';
  const diff = Date.now() / 1000 - sec;
  if (diff < 45) return 'just now';
  if (diff < 90) return '1 minute ago';
  if (diff < 3600) return `${Math.round(diff / 60)} minutes ago`;
  if (diff < 5400) return '1 hour ago';
  if (diff < 86400) return `${Math.round(diff / 3600)} hours ago`;
  if (diff < 172800) return 'yesterday';
  if (diff < 86400 * 30) return `${Math.round(diff / 86400)} days ago`;
  return formatDate(sec, false);
}

export function formatDate(sec, withTime = true) {
  if (!sec) return '';
  const d = new Date(sec * 1000);
  const opts = { year: 'numeric', month: 'short', day: 'numeric' };
  if (withTime) Object.assign(opts, { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleString(undefined, opts);
}

export function splitPath(p) {
  const i = p.lastIndexOf('/');
  return i === -1 ? { dir: '', name: p } : { dir: p.slice(0, i + 1), name: p.slice(i + 1) };
}

export function basename(p) {
  return p.replace(/\/+$/, '').split('/').pop();
}

export const STATUS_INFO = {
  M: { label: 'Modified', cls: 'mod', glyph: 'M' },
  A: { label: 'Added', cls: 'add', glyph: 'A' },
  D: { label: 'Deleted', cls: 'del', glyph: 'D' },
  R: { label: 'Renamed', cls: 'ren', glyph: 'R' },
  C: { label: 'Copied', cls: 'ren', glyph: 'C' },
  T: { label: 'Type changed', cls: 'mod', glyph: 'T' },
  U: { label: 'Conflicted', cls: 'del', glyph: '!' },
  '?': { label: 'New file', cls: 'add', glyph: '+' },
};
