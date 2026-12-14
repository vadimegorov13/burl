// Graph geometry that needs no React: where lanes sit in a column of a given
// width, and which rows follow a long pause.

export const LANE_W = 20; // px between lanes when they fit
export const PAD = 8; // px at each side of the graph column
export const MIN_STEP = 5; // lanes closer than this fold into one column of commits
export const AUTO_MAX = 260; // the widest "fit the lanes" gets: more lanes squeeze instead

/**
 * Where each lane sits in a graph column `width` px wide. Lanes keep 20 px
 * apart while they fit, squeeze closer when the column is narrower, and below
 * MIN_STEP fold into a single column of commits. Commits keep their size and
 * colour all the way, so the authors and branches stay readable at any width.
 */
export function laneGeometry(width, lanes) {
  const lo = Math.min(PAD + LANE_W / 2, width / 2);
  const hi = width - PAD - LANE_W / 2;
  const step = lanes > 1 ? Math.min(LANE_W, (hi - lo) / (lanes - 1)) : LANE_W;
  const folded = lanes > 1 && step < MIN_STEP;
  return { folded, step, x: folded ? () => width / 2 : (k) => lo + k * step };
}

/** The width that fits every lane, up to AUTO_MAX. */
export const autoGraphWidth = (lanes) => Math.min(AUTO_MAX, PAD * 2 + Math.max(1, lanes) * LANE_W);

/** Seconds between two commits shown as words: "13 hours apart". */
export function gapLabel(sec) {
  const n = (v, unit) => `${v} ${unit}${v === 1 ? '' : 's'} apart`;
  const h = sec / 3600;
  if (h < 36) return n(Math.max(1, Math.round(h)), 'hour');
  const d = h / 24;
  if (d < 14) return n(Math.round(d), 'day');
  if (d < 60) return n(Math.round(d / 7), 'week');
  if (d < 350) return n(Math.round(d / 30.4), 'month');
  return n(Math.max(1, Math.round(d / 365)), 'year');
}

/**
 * Rows that start after a long pause: a line goes above them. "Long" grows
 * with age, so yesterday's 8-hour night shows and a quiet week three years
 * back doesn't: at least 6 hours, and at least a fifth of the newer commit's age.
 */
export function timeGaps(rows, now = Date.now() / 1000) {
  const out = new Map();
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1].commit;
    const b = rows[i].commit;
    if (!a || !b || !a.time || !b.time) continue;
    const gap = a.time - b.time;
    if (gap >= Math.max(6 * 3600, 0.2 * (now - a.time))) out.set(i, gap);
  }
  return out;
}
