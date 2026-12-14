// Dragging branches: what can be dragged, where it can be dropped, and what a
// drop offers. The rules of docs/DRAG_AND_DROP.md (sections 3, 4 and 6) and
// nothing else: no DOM and no React, so `node --test` loads it as it is.
//
// Keys (the data-drag / data-drop attributes):
//   local:<name>  remote:<remote>/<branch>  tag:<name>  commit:<hash>
//   remote-host:<name>  section:local|tags|worktrees  folder:<path>
// Text fields and the terminal are found by element and have no key.

const REF_KINDS = ['local', 'remote', 'tag'];
const SECTIONS = { local: 'Local', tags: 'Tags', worktrees: 'Worktrees' };
const MAX_EDIT = 150; // the interactive rebase dialog's limit

const shortHash = (h) => (h || '').slice(0, 7);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const commits = (n) => plural(n, 'commit');
export const parentOf = (name) => (name.includes('/') ? name.slice(0, name.lastIndexOf('/')) : '');
export const leafOf = (name) => name.slice(name.lastIndexOf('/') + 1);

// ------------------------------------------------------------ lookups

// Maps over a snapshot's refs and commits, built once per snapshot: the drag
// asks about the element under the pointer on every move.
const cache = new WeakMap();
function index(snap) {
  const refs = snap && snap.refs;
  if (!refs) return { local: new Map(), remote: new Map(), tags: new Map(), commits: new Set(), worktrees: new Map(), remotes: [] };
  let idx = cache.get(refs);
  if (idx && idx.commitsOf === snap.commits && idx.worktreesOf === snap.worktrees) return idx;
  idx = {
    local: new Map(refs.local.map((b) => [b.name, b])),
    remote: new Map(refs.remote.map((r) => [r.name, r])),
    tags: new Map(refs.tags.map((t) => [t.name, t])),
    commits: new Set((snap.commits || []).map((c) => c.hash)),
    // other worktrees (snap.worktrees never lists this one): branch → folder name
    worktrees: new Map((snap.worktrees || []).filter((w) => w.branch && !w.current).map((w) => [w.branch, (w.path || '').split(/[\\/]/).filter(Boolean).pop() || w.path])),
    remotes: snap.remotes || [],
    commitsOf: snap.commits,
    worktreesOf: snap.worktrees,
  };
  cache.set(refs, idx);
  return idx;
}

function split(key) {
  const i = typeof key === 'string' ? key.indexOf(':') : -1;
  return i < 0 ? [null, ''] : [key.slice(0, i), key.slice(i + 1)];
}

function refDescriptor(kind, name, idx) {
  if (!name) return null;
  if (kind === 'local') {
    const b = idx.local.get(name);
    return b ? { kind, key: `local:${name}`, name, full: `refs/heads/${name}`, hash: b.hash, upstream: b.upstream || null, gone: !!b.gone, isHead: !!b.isHead } : null;
  }
  if (kind === 'remote') {
    const r = idx.remote.get(name);
    return r ? { kind, key: `remote:${name}`, name, full: `refs/remotes/${name}`, hash: r.hash, remote: r.remote, short: r.short } : null;
  }
  if (kind === 'tag') {
    const t = idx.tags.get(name);
    return t ? { kind, key: `tag:${name}`, name, full: `refs/tags/${name}`, hash: t.hash } : null;
  }
  return null;
}

/** The key a descriptor came from (round-trips with sourceFromKey / targetFromKey). */
export function keyFor(d) {
  if (!d) return null;
  if (REF_KINDS.includes(d.kind)) return `${d.kind}:${d.name}`;
  if (d.kind === 'commit') return `commit:${d.hash}`;
  if (d.kind === 'remote-host') return `remote-host:${d.name}`;
  if (d.kind === 'section') return `section:${d.section}`;
  if (d.kind === 'folder') return `folder:${d.path}`;
  return null;
}

/** What is being dragged, from its key, as it is in `snap`; null when it isn't there (any more). */
export function sourceFromKey(key, snap) {
  const [type, rest] = split(key);
  return REF_KINDS.includes(type) ? refDescriptor(type, rest, index(snap)) : null;
}

/** What it is dropped on, from its key, as it is in `snap`; null when it isn't there. */
export function targetFromKey(key, snap) {
  const [type, rest] = split(key);
  const idx = index(snap);
  if (REF_KINDS.includes(type)) return refDescriptor(type, rest, idx);
  if (!rest) return null;
  if (type === 'commit') return idx.commits.has(rest) ? { kind: 'commit', key, hash: rest, name: `this commit (${shortHash(rest)})` } : null;
  if (type === 'remote-host') return idx.remotes.includes(rest) ? { kind: 'remote-host', key, name: rest } : null;
  if (type === 'section') return SECTIONS[rest] ? { kind: 'section', key, section: rest, name: SECTIONS[rest] } : null;
  if (type === 'folder') return { kind: 'folder', key, path: rest, name: `${rest}/` };
  return null;
}

function remoteTwin(S, T, idx) {
  return T.kind === 'remote-host' && S.kind === 'local' ? refDescriptor('remote', `${T.name}/${S.name}`, idx) : null;
}

/**
 * The branch, tag or commit a drop compares S with (for a remote: S's
 * namesake there), or null when the menu needs no commit counts.
 */
export function relationTarget(S, T, snap) {
  if (!S || !T) return null;
  if (['local', 'remote', 'tag', 'commit'].includes(T.kind)) return T;
  return remoteTwin(S, T, index(snap));
}

/** Whether a drop needs `git.relation` before its menu can be built. */
export function needsRelation(S, T, snap) {
  return !!relationTarget(S, T, snap);
}

/** The two revisions to count between: [S, T]; ahead = only in S, behind = only in T. */
export function relationRefs(S, T) {
  return [S.full || S.hash, T.full || T.hash];
}

// ------------------------------------------------------------ while dragging

/**
 * Whether T lights up for S (section 6.8). Uses the snapshot only, so it can
 * run on every pointer move; the menu is built after the drop.
 */
export function canDrop(S, T, snap) {
  if (!S || !T || !REF_KINDS.includes(S.kind)) return false;
  if (T.kind === 'text') return true;
  if (T.key && T.key === S.key) return false;
  const idx = index(snap);
  switch (T.kind) {
    case 'local':
      // at the same commit only "Make T track S" would be left
      return S.hash !== T.hash || (S.kind === 'remote' && T.upstream !== S.name);
    case 'remote':
      if (S.kind === 'local') return S.hash !== T.hash || S.upstream !== T.name;
      return S.hash !== T.hash;
    case 'tag':
      return S.hash !== T.hash;
    case 'commit':
      return S.kind === 'local' && S.hash !== T.hash;
    case 'remote-host': {
      if (S.kind === 'tag') return true;
      if (S.kind !== 'local') return false;
      const twin = remoteTwin(S, T, idx);
      return !twin || canDrop(S, twin, snap);
    }
    case 'section':
      if (T.section === 'local') return true;
      if (T.section === 'tags') return S.kind === 'local' || S.kind === 'remote';
      if (T.section === 'worktrees') return S.kind === 'local' && !S.isHead && !idx.worktrees.has(S.name);
      return false;
    case 'folder':
      return S.kind === 'local' && parentOf(S.name) !== T.path;
    default:
      return false;
  }
}

/**
 * The line under the drag image (section 6.1), as parts: the odd ones are
 * names, shown in bold. `dropHint(S, T).join('')` is the plain text.
 */
export function dropHint(S, T, opt = {}) {
  switch (T.kind) {
    case 'local':
      return ['Merge into ', T.name, ` · hold ${opt.alt || '⌥'} to merge at once`];
    case 'remote':
      return S.kind === 'local' ? ['Push to ', T.name, '…'] : ['Compare with ', T.name, '…'];
    case 'tag':
      return S.kind === 'local' ? ['Rebase onto ', T.name, '…'] : ['Compare with ', T.name, '…'];
    case 'commit':
      return ['Move ', S.name, ' here…'];
    case 'remote-host':
      return ['Push to ', T.name, '…'];
    case 'section':
      return [{ local: 'New branch…', tags: 'New tag…', worktrees: 'New worktree…' }[T.section] || ''];
    case 'folder':
      return ['Move into ', `${T.path}/`];
    case 'text':
      return ['Type the name'];
    default:
      return [''];
  }
}

/** What a text drop types: the ref's name. */
export const textFor = (S) => S.name;

/** A name for a shell, quoted only when it has to be (POSIX single quotes). */
export function shellQuote(s) {
  if (/^[A-Za-z0-9._/+-]+$/.test(s) && !s.startsWith('-')) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

// ------------------------------------------------------------ the menu

/**
 * Everything dropMenu needs besides S and T.
 * rel: { ahead, behind } from git.relation (S...T); hosts: { remoteName: host } (hostFor of each URL).
 */
export function menuInfo(snap, rel = {}, hosts = {}) {
  const idx = index(snap);
  const names = ['origin', ...Object.keys(hosts).filter((n) => n !== 'origin')];
  const main = names.find((n) => hosts[n]);
  return {
    ahead: rel.ahead || 0,
    behind: rel.behind || 0,
    state: snap.state || null,
    bisect: !!snap.bisect,
    current: snap.branch || null,
    worktreeOf: (name) => idx.worktrees.get(name) || null,
    hasLocal: (name) => idx.local.has(name),
    localNames: [...idx.local.keys()],
    hasRemoteBranch: (name) => idx.remote.has(name),
    remoteBranch: (name) => refDescriptor('remote', name, idx),
    hostOf: (remote) => hosts[remote] || null,
    mainHost: main ? { host: hosts[main], remote: main } : null,
  };
}

const OP_BLOCK = {
  merge: 'Finish or abort the merge first',
  rebase: 'Finish or abort the rebase first',
  'cherry-pick': 'Finish or abort the cherry-pick first',
  revert: 'Finish or abort the revert first',
  am: 'Finish or abort applying the patches first',
};

// The note under the header (section 6).
function noteFor(Sn, Tn, a, b) {
  if (a > 0 && b === 0) return `${Tn} is ${commits(a)} behind ${Sn}.`;
  if (a === 0 && b > 0) return `${Tn} already has everything from ${Sn}.`;
  if (a > 0 && b > 0) return `${Sn} has ${commits(a)} that ${Tn} doesn’t; ${Tn} has ${b} that ${Sn} doesn’t.`;
  return `${Sn} and ${Tn} are at the same commit.`;
}

// Where S is on `remote`, as the branch name a pull request starts from, or null.
function headOn(S, remote, info) {
  if (S.kind === 'remote') return S.remote === remote ? S.short : null;
  if (S.kind !== 'local') return null;
  if (S.upstream && S.upstream.startsWith(`${remote}/`) && info.hasRemoteBranch(S.upstream)) return S.upstream.slice(remote.length + 1);
  return info.hasRemoteBranch(`${remote}/${S.name}`) ? S.name : null;
}

// The branch a pull request into local T targets on `remote`.
function baseOn(T, remote) {
  return T.upstream && T.upstream.startsWith(`${remote}/`) ? T.upstream.slice(remote.length + 1) : T.name;
}

// A renamed branch must not collide with a branch or a folder of branches.
function nameClash(next, S, info) {
  if (info.hasLocal(next)) return `There’s already a branch called ${next}`;
  if (info.localNames.some((n) => n !== S.name && n.startsWith(`${next}/`))) return `There’s already a folder called ${next}`;
  const parts = next.split('/');
  for (let i = 1; i < parts.length; i++) {
    const p = parts.slice(0, i).join('/');
    if (p !== S.name && info.hasLocal(p)) return `${p} is a branch, so it can’t be a folder`;
  }
  return null;
}

function groups(...gs) {
  const out = [];
  for (const g of gs) {
    if (!g.length) continue;
    if (out.length) out.push({ type: 'separator' });
    out.push(...g);
  }
  return out;
}

/**
 * The menu for S dropped on T (sections 6.2–6.6): { title, note, items, target }.
 * `target` is the branch the items act on (for a remote: S's namesake there, when it exists).
 * Items have the ids of section 6, the shape popupMenu takes, and:
 *   x: the local branch the item moves or switches to (if any), url: for `pr`.
 */
export function dropMenu(S, T0, info) {
  const twin = T0.kind === 'remote-host' && S.kind === 'local' ? info.remoteBranch(`${T0.name}/${S.name}`) : null;
  const T = twin || T0;
  const a = info.ahead;
  const b = info.behind;
  const opBlock = info.state ? OP_BLOCK[info.state] || `Finish or abort the ${info.state} first` : info.bisect ? 'Stop bisecting first' : null;
  const elsewhere = (x) => {
    const f = x ? info.worktreeOf(x) : null;
    return f ? `Checked out in another folder (${f})` : null;
  };

  // An item that moves the local branch `x` or switches to it: blocked while an
  // operation is in progress and when x is checked out in another folder.
  const move = (id, label, x, o = {}) => {
    const reason = o.reason || opBlock || elsewhere(x);
    const switches = o.switches && x && info.current !== x;
    return finish({ id, label, x, icon: o.icon, danger: o.danger, submenu: o.submenu }, reason, switches ? `switches to ${x}` : o.count);
  };
  // An item that neither moves a local branch nor switches (push, track, compare…).
  const plain = (id, label, o = {}) => finish({ id, label, icon: o.icon, danger: o.danger, url: o.url, x: o.x }, o.reason, o.count);
  const finish = (it, reason, hint) => {
    const out = { ...it, enabled: !reason, hint: reason || hint || undefined };
    for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
    return out;
  };

  const rebaseHint = (n) => `replays ${commits(n)}`;
  const counted = ['local', 'remote', 'tag', 'commit'].includes(T.kind);
  const title = `${S.name} → ${T0.name}`;
  const note = counted ? noteFor(S.name, T.name, a, b) : T0.kind === 'remote-host' && S.kind === 'local' ? `${T0.name} doesn’t have ${S.name} yet.` : null;
  let items = [];

  // S local, onto a remote branch, a tag or a commit: the S-side items (6.3, 6.4)
  const sourceSide = () => {
    const g = [];
    if (a === 0 && b > 0) g.push(move('ff-source', `Fast-forward ${S.name} to ${T.name}`, S.name, { count: commits(b), icon: 'arrowUp' }));
    if (a > 0 && b > 0) {
      g.push(move('merge-into-source', `Merge ${T.name} into ${S.name}`, S.name, { switches: true, icon: 'merge' }));
      g.push(move('rebase-source', `Rebase ${S.name} onto ${T.name}`, S.name, { switches: true, count: rebaseHint(a) }));
      if (a <= MAX_EDIT) g.push(move('irebase-source', `Rebase ${S.name} onto ${T.name} and edit its commits…`, S.name, { switches: true, icon: 'list' }));
    }
    if (a > 0) g.push(move('reset-source', `Reset ${S.name} to ${T.name}…`, S.name, { danger: true, count: `${S.name} loses ${commits(a)}` }));
    return g;
  };
  const compare = () => (a + b > 0 ? [plain('compare', `Compare ${S.name} with ${T.name}`, { icon: 'split' })] : []);

  if (T.kind === 'local') {
    // 6.2. Merge always comes first. When T is only behind, merging is a
    // fast-forward (as `git merge` does by default), done without switching.
    const g1 = [];
    const g2 = [];
    const g3 = [];
    const g4 = compare();
    if (a > 0 && b === 0) g1.push(move('merge', `Merge ${S.name} into ${T.name}`, T.name, { count: `fast-forward, ${commits(a)}`, icon: 'merge' }));
    else g1.push(move('merge', `Merge ${S.name} into ${T.name}`, T.name, { switches: true, icon: 'merge', reason: a === 0 ? `${T.name} already has everything from ${S.name}` : null }));
    if (a > 0) {
      g1.push(
        move('merge-options', 'Merge options', T.name, {
          switches: true,
          submenu: [
            { id: 'merge-noff', label: 'Always make a merge commit' },
            { id: 'merge-squash', label: `Squash: stage all of ${S.name}’s changes on ${T.name} as one commit to make` },
          ],
        }),
      );
    }
    if (a > 0 && b > 0) g1.push(move('rebase-target', `Rebase ${T.name} onto ${S.name}`, T.name, { switches: true, count: rebaseHint(b) }));
    if (S.kind === 'local' && a > 0 && b > 0) {
      g2.push(move('rebase-source', `Rebase ${S.name} onto ${T.name}`, S.name, { switches: true, count: rebaseHint(a) }));
      if (a <= MAX_EDIT) g2.push(move('irebase-source', `Rebase ${S.name} onto ${T.name} and edit its commits…`, S.name, { switches: true, icon: 'list' }));
    }
    if (S.kind === 'local' && a === 0 && b > 0) g2.push(move('ff-source', `Fast-forward ${S.name} to ${T.name}`, S.name, { count: commits(b), icon: 'arrowUp' }));
    if (S.kind === 'remote' && a === 0 && b > 0) g2.push(plain('push-target', `Push ${T.name} to ${S.name}`, { count: commits(b), icon: 'push' }));
    if (b > 0) g3.push(move('reset-target', `Reset ${T.name} to ${S.name}…`, T.name, { danger: true, count: `${T.name} loses ${commits(b)}` }));
    if (S.kind === 'remote' && T.upstream !== S.name) g3.push(plain('track', `Make ${T.name} track ${S.name}`, { icon: 'link', x: T.name }));
    if (info.mainHost && S.kind !== 'tag') {
      const { host, remote } = info.mainHost;
      const head = headOn(S, remote, info);
      g4.push(
        plain('pr', `Open ${host.prLabel} on ${host.name}: ${S.name} into ${T.name}`, {
          icon: 'pullRequest',
          reason: head ? null : S.kind === 'local' ? `Push ${S.name} first` : `Not on ${remote}`,
          url: head ? host.prUrl(head, baseOn(T, remote)) : undefined,
        }),
      );
    }
    items = groups(g1, g2, g3, g4);
  } else if (T.kind === 'remote' && S.kind === 'local') {
    // 6.3, and 6.5 when the remote has S's namesake
    const g1 = [];
    g1.push(
      plain('push', `Push ${S.name} to ${T.name}`, {
        icon: 'push',
        reason: a === 0 ? `${T.name} already has everything from ${S.name}` : b > 0 ? `${T.name} has ${commits(b)} ${S.name} doesn’t. Update ${S.name} first, or force push` : null,
      }),
    );
    if (b > 0) g1.push(plain('push-force', `Force push ${S.name} to ${T.name}…`, { danger: true, icon: 'alert' }));
    if (S.upstream !== T.name) g1.push(plain('track', `Make ${S.name} track ${T.name}`, { icon: 'link', x: S.name }));
    const g2 = [];
    if (a === 0 && b > 0) g2.push(move('ff-source', `Fast-forward ${S.name} to ${T.name}`, S.name, { count: commits(b), icon: 'arrowUp' }));
    if (a > 0 && b > 0) {
      g2.push(move('merge-into-source', `Merge ${T.name} into ${S.name}`, S.name, { switches: true, icon: 'merge' }));
      g2.push(move('rebase-source', `Rebase ${S.name} onto ${T.name}`, S.name, { switches: true, count: rebaseHint(a) }));
      if (a <= MAX_EDIT) g2.push(move('irebase-source', `Rebase ${S.name} onto ${T.name} and edit its commits…`, S.name, { switches: true, icon: 'list' }));
    }
    if (a > 0) g2.push(move('reset-source', `Reset ${S.name} to ${T.name}…`, S.name, { danger: true, count: `${S.name} loses ${commits(a)}` }));
    const g3 = compare();
    const host = info.hostOf(T.remote);
    if (host) {
      const head = headOn(S, T.remote, info);
      g3.push(
        plain('pr', `Open ${host.prLabel} on ${host.name}: ${S.name} into ${T.short}`, {
          icon: 'pullRequest',
          reason: head ? null : `Push ${S.name} first`,
          url: head ? host.prUrl(head, T.short) : undefined,
        }),
      );
    }
    items = groups(g1, g2, g3);
  } else if (T.kind === 'remote') {
    // a remote branch or a tag onto a remote branch
    const g = compare();
    const host = S.kind === 'remote' && S.remote === T.remote ? info.hostOf(T.remote) : null;
    if (host) g.push(plain('pr', `Open ${host.prLabel} on ${host.name}: ${S.short} into ${T.short}`, { icon: 'pullRequest', url: host.prUrl(S.short, T.short) }));
    items = g;
  } else if (T.kind === 'tag' || T.kind === 'commit') {
    // 6.4 (commit rows take local branches only; canDrop keeps the rest out)
    items = S.kind === 'local' ? groups(sourceSide(), compare()) : compare();
  } else if (T.kind === 'remote-host') {
    // 6.5 without a namesake on the remote
    if (S.kind === 'tag') items = [plain('push-tag', `Push tag ${S.name} to ${T.name}`, { icon: 'push' })];
    else if (S.kind === 'local') items = [plain('publish', `Publish ${S.name} on ${T.name}`, { icon: 'push', count: S.upstream ? undefined : 'and track it' })];
  } else if (T.kind === 'section' && T.section === 'local') {
    // 6.6
    if (S.kind === 'local') {
      items.push(plain('branch-new', `New branch from ${S.name}…`, { icon: 'branch' }));
      if (S.name.includes('/')) {
        const next = leafOf(S.name);
        items.push(plain('move-root', `Move ${S.name} to the top level (rename to ${next})`, { reason: nameClash(next, S, info), x: S.name }));
      }
    } else if (S.kind === 'remote') {
      const x = S.short;
      const exists = info.hasLocal(x);
      items.push(move('checkout-remote', exists ? `Switch to ${x}` : `Check out ${S.name} as ${x}`, exists ? x : null, { reason: exists && info.current === x ? `Already on ${x}` : null }));
      if (!exists) items.push(plain('branch-here', `Create ${x} here without switching`, { icon: 'branch' }));
      items.push(plain('branch-new', `New branch from ${S.name}…`, { icon: 'branch' }));
    } else if (S.kind === 'tag') {
      items.push(plain('branch-new', `New branch at ${S.name}…`, { icon: 'branch' }));
    }
  } else if (T.kind === 'folder' && S.kind === 'local') {
    const next = `${T.path}/${leafOf(S.name)}`;
    items = [plain('move-folder', `Move ${S.name} into ${T.path}/ (rename to ${next})`, { icon: 'folder', reason: nameClash(next, S, info), x: S.name })];
  } else if (T.kind === 'section' && T.section === 'tags') {
    items = [plain('tag-new', `New tag at ${S.name}…`, { icon: 'tag' })];
  } else if (T.kind === 'section' && T.section === 'worktrees') {
    items = [move('worktree', `Check out ${S.name} in a new worktree…`, null, { icon: 'tree' })];
  }
  const primary = primaryOf(T, S, items);
  if (primary) items = items.map((it) => (it.id === primary ? { ...it, primary: true } : it));
  return { title, note, items, target: T, primary, fastForward: T.kind === 'local' && a > 0 && b === 0 };
}

// The one thing a drop on T most likely means: it's pre-selected in the menu
// (a click or Return runs it), and holding ⌥ (Alt) while dropping runs it at once.
// Never anything that loses commits.
const PRIMARY = {
  local: ['merge'],
  remote: ['push'],
  'remote-host': ['publish', 'push-tag'],
  folder: ['move-folder'],
  section: ['checkout-remote', 'branch-new', 'tag-new', 'worktree'],
};
function primaryOf(T, S, items) {
  const ids = PRIMARY[T.kind];
  if (!ids || (T.kind === 'remote' && S.kind !== 'local')) return null;
  const it = items.find((x) => x.id && ids.includes(x.id));
  return it && it.enabled !== false && !it.danger ? it.id : null;
}

/** Every enabled and disabled item id in a menu, submenus included, in order. */
export function menuIds(menu) {
  const out = [];
  for (const it of menu.items) {
    if (it.type === 'separator') continue;
    out.push(it.id);
    if (it.submenu) out.push(...it.submenu.map((s) => s.id));
  }
  return out;
}
