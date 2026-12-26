// What the status bar shows about each open repository: RepoView publishes a
// small summary whenever its snapshot changes; the status bar (in App) reads it.
import { useSyncExternalStore } from 'react';
import { whereAt } from './lib/format.js';

let byRoot = {};
const subs = new Set();

export function setRepoStatus(root, status) {
  const prev = byRoot[root];
  if (prev && JSON.stringify(prev) === JSON.stringify(status)) return;
  byRoot = { ...byRoot, [root]: status };
  subs.forEach((f) => f());
}

export function clearRepoStatus(root) {
  if (!(root in byRoot)) return;
  const next = { ...byRoot };
  delete next[root];
  byRoot = next;
  subs.forEach((f) => f());
}

const subscribe = (f) => {
  subs.add(f);
  return () => subs.delete(f);
};

export function useRepoStatus(root) {
  return useSyncExternalStore(subscribe, () => (root ? byRoot[root] || null : null));
}

/** The summary of a snapshot that the status bar needs. */
export function summarize(snap, busy) {
  if (!snap) return null;
  const st = snap.status || { staged: [], unstaged: [], conflicted: [] };
  const local = (snap.refs && snap.refs.local) || [];
  const cur = local.find((b) => b.name === snap.branch);
  return {
    branch: snap.branch || null,
    head: snap.head || null,
    upstream: (cur && cur.upstream) || null,
    gone: !!(cur && cur.gone),
    where: whereAt(snap),
    ahead: snap.ahead || 0,
    behind: snap.behind || 0,
    remotes: (snap.remotes || []).length,
    state: snap.state || null,
    bisect: !!snap.bisect,
    conflicts: st.conflicted.length,
    changes: st.staged.length + st.unstaged.length,
    stashes: (snap.stashes || []).length,
    busy: busy || null,
  };
}
