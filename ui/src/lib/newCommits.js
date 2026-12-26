// Which commits just arrived (a pull, a fetch, a commit), so the graph can point them out.

export const TINT_MS = 1600; // the g-fresh animation in styles.css

/**
 * Hashes in `next` that weren't in `prev`, both newest first. Commits below the last
 * one already known are older history coming into view, not news, and when nothing is
 * shared (a first load) nothing is.
 */
export function newCommits(prev, next) {
  const known = new Set(prev.map((c) => c.hash));
  let end = next.length - 1;
  while (end >= 0 && !known.has(next[end].hash)) end--;
  const out = [];
  for (let i = 0; i < end; i++) if (!known.has(next[i].hash)) out.push(next[i].hash);
  return out;
}

/** hash -> when it arrived, with the ones whose tint is over left out. */
export function addFresh(fresh, hashes, now) {
  const out = new Map([...fresh].filter(([, at]) => now - at < TINT_MS));
  for (const h of hashes) out.set(h, now);
  return out;
}
