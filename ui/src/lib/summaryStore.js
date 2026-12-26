import { keepSame } from './keep.js';

const BATCH = 24; // answers come in groups, so the first rows fill in soon

/** The store behind repoSummaries.js. `fetch(paths)` resolves to their summaries. */
export function summaryStore(fetch) {
  let all = {};
  const asking = new Map(); // path -> the request it's in
  const listeners = new Set();
  const latest = new Map(); // path -> the newest request, so an older answer doesn't replace a newer one
  let n = 0;

  async function request(paths) {
    const id = ++n;
    paths.forEach((p) => latest.set(p, id));
    const list = await fetch(paths).catch(() => []);
    let next = all;
    for (const s of list) {
      if (!s || latest.get(s.path) !== id) continue;
      const kept = keepSame(all[s.path], s);
      if (kept === all[s.path]) continue;
      if (next === all) next = { ...all };
      next[s.path] = kept;
    }
    if (next === all) return;
    all = next;
    listeners.forEach((l) => l());
  }

  /** Asks about `paths`, except those being asked about now. `again` asks even so: something just changed. */
  async function ask(paths, { again = false } = {}) {
    const waits = new Set();
    const need = [];
    for (const p of paths) {
      if (!again && asking.has(p)) waits.add(asking.get(p));
      else need.push(p);
    }
    const run = (async () => {
      for (let i = 0; i < need.length; i += BATCH) await request(need.slice(i, i + BATCH));
    })();
    need.forEach((p) => asking.set(p, run));
    waits.add(run);
    await Promise.all(waits);
    need.forEach((p) => asking.get(p) === run && asking.delete(p));
  }

  return {
    ask,
    get: () => all,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
