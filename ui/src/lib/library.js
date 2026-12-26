// What Repositories, the repository chooser and Radar say about what they list:
// the counts, the words for a repository's state, which columns are worth
// showing, and what in Radar needs you.

import { basename, laneColor } from './format.js';

const some = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function hasChanges(s) {
  const c = s && s.counts;
  return !!c && c.modified + c.added + c.deleted + c.conflicted > 0;
}

/** A repository's state in words, for a tooltip and a screen reader: ["3 commits to pull", "2 conflicts"]. */
export function stateWords(s) {
  if (!s) return [];
  if (s.missing) return ['folder missing'];
  if (s.error) return ['not a git repository'];
  const c = s.counts || {};
  return [
    s.behind > 0 && `${some(s.behind, 'commit')} to pull`,
    s.ahead > 0 && `${some(s.ahead, 'commit')} to push`,
    c.conflicted > 0 && some(c.conflicted, 'conflict'),
    c.modified > 0 && some(c.modified, 'edited file'),
    c.added > 0 && some(c.added, 'new file'),
    c.deleted > 0 && some(c.deleted, 'deleted file'),
  ].filter(Boolean);
}

/** How many of these repositories have something to pull, to push, changes or conflicts. Repositories, never commits. */
export function countRepos(paths, sum) {
  const n = { pull: 0, push: 0, changed: 0, conflicts: 0, loaded: 0 };
  for (const p of paths) {
    const s = sum[p];
    if (!s || !s.counts) continue;
    n.loaded++;
    if (s.behind > 0) n.pull++;
    if (s.ahead > 0) n.push++;
    if (hasChanges(s)) n.changed++;
    if (s.counts.conflicted > 0) n.conflicts++;
  }
  return n;
}

/** The same, in words; the first one names what's counted: ["3 repositories to pull", "5 with changes"]. */
export function countWords(n) {
  const parts = [
    { id: 'conflicts', n: n.conflicts, text: 'with conflicts' },
    { id: 'pull', n: n.pull, text: 'to pull' },
    { id: 'push', n: n.push, text: 'to push' },
    { id: 'changed', n: n.changed, text: 'with changes' },
  ].filter((x) => x.n > 0);
  return parts.map((x, i) => ({ id: x.id, text: i ? `${x.n} ${x.text}` : `${some(x.n, 'repository', 'repositories')} ${x.text}` }));
}

/** Columns with something in them for these repositories. */
export function columnsFor(paths, sum, groups, inGroup) {
  const here = new Set(paths);
  return {
    group: !inGroup && groups.some((g) => g.paths.some((p) => here.has(p))),
    owner: paths.some((p) => sum[p] && sum[p].owner),
  };
}

/** The orders a list can have. Its own order comes first, where it has one. */
export function sortsFor(coll, hasGroups) {
  const own = coll.ordered ? 'My order' : coll.id === 'recent' ? 'Most recent' : coll.id === 'open' ? 'Tab order' : null;
  return [
    ...(own ? [{ value: 'manual', label: own }] : []),
    { value: 'name', label: 'Name' },
    ...(coll.id === 'recent' ? [] : [{ value: 'recent', label: 'Recently opened' }]),
    { value: 'status', label: 'Needs attention' },
    ...(hasGroups && !coll.ordered ? [{ value: 'group', label: 'Group' }] : []),
  ];
}

/** The chosen order, or the first one this list has. */
export const sortFor = (sorts, chosen) => (sorts.some((s) => s.value === chosen) ? chosen : sorts[0].value);

const partsOf = (p) => p.split(/[\\/]+/).filter(Boolean);

/** For repositories that share a name, the folders that tell them apart: Map(path → "work/clients"). */
export function folderHints(paths) {
  const out = new Map();
  const byName = new Map();
  for (const p of new Set(paths)) {
    const n = basename(p).toLowerCase();
    byName.set(n, [...(byName.get(n) || []), p]);
  }
  for (const same of byName.values()) {
    if (same.length < 2) continue;
    const dirs = same.map((p) => partsOf(p).slice(0, -1));
    same.forEach((p, i) => {
      const d = dirs[i];
      let n = 1;
      const tail = (x) => x.slice(-n).join('/');
      while (n < d.length && dirs.some((o, j) => j !== i && tail(o) === tail(d))) n++;
      out.set(p, tail(d) || p);
    });
  }
  return out;
}

/** The repository chooser's groups: each repository once, in the first place it belongs. */
export function repoGroups(settings, current) {
  const favs = settings.favorites || [];
  const groups = settings.groups || [];
  const recent = (settings.recent || []).map((r) => r.path);
  const library = [...(settings.library || [])].sort((a, b) => basename(a).localeCompare(basename(b)));
  const open = new Set(settings.tabs || []);
  const hints = folderHints([...favs, ...groups.flatMap((g) => g.paths), ...recent, ...library, ...open]);
  const seen = new Set();
  const take = (list, limit = Infinity) => {
    const out = [];
    for (const p of list) {
      if (out.length >= limit) break;
      if (seen.has(p)) continue;
      seen.add(p);
      out.push({
        id: p,
        path: p,
        label: basename(p),
        current: p === current,
        title: p,
        place: p,
        detail: [hints.get(p), p === current ? 'current' : open.has(p) && 'open'].filter(Boolean).join(' · ') || null,
      });
    }
    return out;
  };
  return [
    { id: 'fav', label: 'Favorites', icon: 'star', items: take(favs).map((it, i) => ({ ...it, hint: i < 9 ? `⌃⌘${i + 1}` : null })) },
    ...groups.map((g) => ({ id: `g:${g.id}`, label: g.name, swatch: laneColor(g.color), items: take(g.paths) })),
    { id: 'recent', label: 'Recently opened', icon: 'clock', items: take(recent, 12) },
    { id: 'all', label: 'Other repositories', icon: 'list', limit: 60, items: take([...library, ...recent, ...open]) },
  ].filter((g) => g.items.length);
}

// ------------------------------------------------------------------ Radar

export const isSnoozed = (snoozed, id, now = Date.now()) => !!snoozed && Object.prototype.hasOwnProperty.call(snoozed, id) && (snoozed[id] === 0 || snoozed[id] > now);

export const toReview = (it) => (it.roles || []).includes('reviewer');
/** Yours: you opened it or it's assigned to you. A request for your review alone isn't. */
export const isMine = (it) => !toReview(it) || it.roles.some((r) => r !== 'reviewer');

/** The pull requests that need you, and why, each counted once: { count, text }. */
export function radarNeeds(prs, snoozed, now = Date.now()) {
  const why = { review: 0, failing: 0, conflicts: 0, changes: 0 };
  for (const p of prs || []) {
    if (isSnoozed(snoozed, p.id, now)) continue;
    const st = p.status || {};
    if (toReview(p)) why.review++;
    else if (st.tone === 'danger') why[/conflict/i.test(st.label || '') ? 'conflicts' : 'failing']++;
    else if (st.tone === 'warn') why.changes++;
  }
  const count = why.review + why.failing + why.conflicts + why.changes;
  if (!count) return { count, text: '' };
  const parts = [why.review && `${why.review} to review`, why.failing && `${why.failing} failing`, why.conflicts && `${why.conflicts} with conflicts`, why.changes && `${why.changes} with changes requested`].filter(Boolean);
  return { count, text: `${count} ${count === 1 ? 'needs' : 'need'} you: ${parts.join(', ')}` };
}
