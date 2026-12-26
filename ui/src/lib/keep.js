// Keeping what hasn't changed: git's answers arrive as new objects every time, and a
// screen that's given the same object as before has nothing to work out or draw again.

/** `next`, with every part that's the same as in `prev` being the part from `prev`. */
export function keepSame(prev, next) {
  if (Object.is(prev, next)) return prev;
  if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object') return next;
  if (Array.isArray(prev) !== Array.isArray(next)) return next;
  if (Array.isArray(next)) {
    let same = prev.length === next.length;
    const out = next.map((x, i) => {
      const kept = keepSame(prev[i], x);
      if (!Object.is(kept, prev[i])) same = false;
      return kept;
    });
    return same ? prev : out;
  }
  const names = Object.keys(next);
  let same = names.length === Object.keys(prev).length;
  const out = {};
  for (const k of names) {
    out[k] = keepSame(prev[k], next[k]);
    if (!(k in prev) || !Object.is(out[k], prev[k])) same = false;
  }
  return same ? prev : out;
}

/**
 * A repository's new snapshot, given the last one. git.snapshot leaves the commits
 * out when they're the ones we said we had (`history` names them).
 */
export function nextSnapshot(prev, next) {
  if (!prev) return next;
  const { commits, ...rest } = next;
  const { commits: had, ...before } = prev;
  const kept = keepSame(before, rest);
  const list = commits || had;
  return kept === before && list === had ? prev : { ...kept, commits: list };
}
