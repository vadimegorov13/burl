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

export const MSG_ROOM = 240; // the commit message keeps at least this much
export const REFS_FOLD = 92; // a Branch / Tag column narrower than this shows one tile a row
export const REFS_TILE = 44; // wide enough for that tile
export const SHORT_DATE = 60;
const GRAPH_MIN = 32;

/**
 * The widths to draw the graph's columns at when `available` px can't hold them
 * all beside a readable message: `want` is each column's own width, 0 when it's
 * hidden. The least needed goes first: SHA and author, a wide Branch / Tag, the
 * long dates, then the graph's lanes close up, and last both fold.
 */
export function fitColumns(want, available, lanes) {
  const w = { ...want, shortDate: false };
  const spare = () => available - MSG_ROOM - (w.refs + w.graph + w.author + w.date + w.sha);
  const narrow = (id, min) => {
    if (w[id] > min) w[id] = Math.max(min, w[id] + Math.min(0, spare()));
  };
  if (!available || spare() >= 0) return w;
  w.sha = 0;
  if (spare() >= 0) return w;
  w.author = 0;
  narrow('refs', REFS_FOLD);
  if (spare() >= 0) return w;
  if (w.date > SHORT_DATE) {
    w.date = SHORT_DATE;
    w.shortDate = true;
    // the room that frees goes back to the branch names
    if (want.refs > REFS_FOLD) w.refs = Math.min(want.refs, w.refs + Math.max(0, spare()));
  }
  narrow('graph', PAD * 2 + LANE_W + MIN_STEP * (Math.max(1, lanes) - 1));
  if (spare() >= 0) return w;
  if (w.refs > REFS_TILE) w.refs = REFS_TILE;
  w.graph = Math.min(want.graph, w.graph + Math.max(0, spare()));
  narrow('graph', GRAPH_MIN);
  if (spare() < 0) w.date = 0; // only a zoomed-in small window gets this far
  return w;
}
