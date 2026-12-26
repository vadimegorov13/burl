// Search as you type, for the palette and the pickers. Whole words in a name come first,
// then the start of a word, then anywhere in it, then the words that describe it, then
// where it is. Letters in order but apart (`cob` for "Create branch") only count when
// nothing matches properly.

const WHOLE = 5000;
const START = 4000;
const INSIDE = 3000;
const WORDS = 2000;
const PLACE = 1000;
/** Below this, the letters are only scattered through the name. */
export const PROPER = PLACE;

const isEdge = (c) => c === undefined || !/[\p{L}\p{N}]/u.test(c);

/** Where q is in t, at the best place: { at, tier } or null. */
function find(t, q) {
  let best = null;
  for (let i = t.indexOf(q); i >= 0; i = t.indexOf(q, i + 1)) {
    const tier = !isEdge(t[i - 1]) ? INSIDE : isEdge(t[i + q.length]) ? WHOLE : START;
    if (!best || tier > best.tier) best = { at: i, tier };
  }
  return best;
}

/** { score, ranges } for text on its own, or null. */
export function matchName(text, query) {
  const q = (query || '').toLowerCase().trim();
  if (!q) return { score: 0, ranges: [] };
  const t = text.toLowerCase();
  const near = (at) => -Math.min(at, 200) - Math.min(t.length, 200) * 0.1;
  const f = find(t, q);
  if (f) return { score: f.tier + near(f.at), ranges: [[f.at, f.at + q.length]] };
  const words = q.split(/\s+/);
  if (words.length > 1) {
    const each = words.map((w) => find(t, w));
    if (each.every(Boolean)) {
      const ranges = each.map((x, i) => [x.at, x.at + words[i].length]).sort((a, b) => a[0] - b[0]);
      const apart = ranges.every((r, i) => !i || r[0] >= ranges[i - 1][1]);
      if (apart) return { score: INSIDE - 200 + near(ranges[0][0]), ranges };
    }
  }
  let ti = 0;
  let score = 500;
  const ranges = [];
  for (const ch of q) {
    if (ch === ' ') continue;
    const k = t.indexOf(ch, ti);
    if (k < 0) return null;
    const last = ranges[ranges.length - 1];
    if (last && last[1] === k) last[1] = k + 1;
    else ranges.push([k, k + 1]);
    score -= k - ti;
    ti = k + 1;
  }
  return { score: Math.max(1, score - ranges.length * 6), ranges };
}

/** For a row: its label, then `keywords`, then `place` (a path), which only match as unbroken text. */
export function rank({ label, keywords, place }, query) {
  const q = (query || '').toLowerCase().trim();
  const m = matchName(label, q);
  if (!q || (m && m.score >= PROPER)) return m;
  const k = keywords && find(keywords.toLowerCase(), q);
  if (k) return { score: WORDS + (k.tier - INSIDE) / 10, ranges: [] };
  // "stash pop" and "github radar" find what the name and its words say between them
  const words = q.split(/\s+/);
  if (words.length > 1 && keywords && words.every((w) => find(label.toLowerCase(), w) || find(keywords.toLowerCase(), w))) return { score: WORDS - 100, ranges: [] };
  if (place && place.toLowerCase().includes(q)) return { score: PLACE, ranges: [] };
  return m;
}

/**
 * groups of { items } → the same groups with `found: [{ it, m }]`, best first. With a
 * query, groups go by their best row, and scattered letters give way to real matches.
 * A `static` item always shows and never moves its group up.
 */
export function rankGroups(groups, query) {
  const q = (query || '').trim();
  let out = groups.map((g) => ({ g, found: g.items.map((it) => ({ it, m: it.static ? { score: 0, ranges: [] } : rank(it, q) })).filter((x) => x.m) }));
  if (q) {
    const proper = out.some((x) => x.found.some((f) => f.m.score >= PROPER));
    if (proper) out = out.map((x) => ({ ...x, found: x.found.filter((f) => f.it.static || f.m.score >= PROPER) }));
    for (const x of out) x.found.sort((a, b) => b.m.score - a.m.score);
    const best = (x) => (x.found.length ? Math.floor(x.found[0].m.score / 1000) : -1);
    out.sort((a, b) => best(b) - best(a));
  }
  return out.filter((x) => x.found.length);
}
