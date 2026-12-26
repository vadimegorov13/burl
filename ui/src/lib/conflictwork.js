// What has been chosen so far in each conflicted file, so opening another file loses nothing.
// Kept until the file is saved, stops being conflicted, or changes on disk.
const work = new Map(); // root + path -> { working, choices, customs, manual, total }
const subs = new Set();
let version = 0;

const keyOf = (root, path) => `${root}\0${path}`;
const changed = () => {
  version++;
  for (const f of subs) f();
};

export const subscribeWork = (f) => {
  subs.add(f);
  return () => subs.delete(f);
};
export const workVersion = () => version;

export function keepWork(root, path, entry) {
  const started = entry.manual != null || Object.values(entry.choices).some(Boolean);
  if (!started) return forgetWork(root, path);
  work.set(keyOf(root, path), entry);
  changed();
}

/** What was chosen for this file, if the file is still the one it was chosen for. */
export function recallWork(root, path, working) {
  const e = work.get(keyOf(root, path));
  if (!e) return null;
  if (e.working === working) return e;
  forgetWork(root, path);
  return null;
}

export function forgetWork(root, path) {
  if (work.delete(keyOf(root, path))) changed();
}

/** Drops what was kept for files that aren't conflicted any more (or all of it, when nothing is). */
export function pruneWork(root, conflicted) {
  const live = new Set(conflicted.map((p) => keyOf(root, p)));
  let gone = false;
  for (const k of [...work.keys()]) if (k.startsWith(`${root}\0`) && !live.has(k)) gone = work.delete(k) || gone;
  if (gone) changed();
}

/** "1 of 3 chosen", for the file's row. */
export function workNote(root, path) {
  const e = work.get(keyOf(root, path));
  if (!e) return null;
  if (e.manual != null) return 'edited by hand';
  return `${Object.values(e.choices).filter(Boolean).length} of ${e.total} chosen`;
}
