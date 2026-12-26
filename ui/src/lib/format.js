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

/** Where the repository is, in words: a branch, what git is in the middle of, or a commit. */
export function whereAt(s) {
  if (!s) return null;
  if (s.branch) return s.branch;
  if (s.state === 'rebase') return s.rebase?.branch && s.rebase.branch !== 'detached HEAD' ? `Rebasing ${s.rebase.branch}` : 'Rebasing';
  if (s.bisect) return s.bisect.startedFrom && !/^[0-9a-f]{40}$/.test(s.bisect.startedFrom) ? `Bisecting ${s.bisect.startedFrom}` : 'Bisecting';
  return s.head ? `detached at ${shortHash(s.head)}` : 'no commits yet';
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

/** The same in a few characters, for a narrow column: "8m", "3d", "Nov 2", "2024". */
export function shortTime(sec, absolute = false, now = Date.now() / 1000) {
  if (!sec) return '';
  const diff = now - sec;
  if (!absolute) {
    if (diff < 60) return 'now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
    if (diff < 86400 * 30) return `${Math.floor(diff / 86400)}d`;
  }
  const d = new Date(sec * 1000);
  if (d.getFullYear() !== new Date(now * 1000).getFullYear()) return String(d.getFullYear());
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric' });
}

/** "3 days ago · " to go before a full date, or nothing once the relative time is itself a date. */
export function timeAgo(sec) {
  const r = relativeTime(sec);
  return !r || r === formatDate(sec, false) ? '' : `${r} · `;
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
  // C:\work\api and \\server\share too; elsewhere a backslash is part of a name
  const windows = /^([a-z]:[\\/]|\\\\)/i.test(p);
  return p.replace(windows ? /[\\/]+$/ : /\/+$/, '').split(windows ? /[\\/]/ : '/').pop();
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
