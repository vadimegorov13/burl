// The rules for dragging branches (docs/DRAG_AND_DROP.md, section 6): every
// pair, each of the four ahead/behind cases, refusals, blocked states and keys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sourceFromKey,
  targetFromKey,
  keyFor,
  canDrop,
  dropHint,
  needsRelation,
  relationTarget,
  relationRefs,
  dropMenu,
  menuInfo,
  menuIds,
  shellQuote,
  textFor,
} from '../../ui/src/lib/refDrop.js';
import { hostFor } from '../../ui/src/lib/hosting.js';

const hx = (s) => s.padEnd(40, '0');
const C = {
  main: hx('a1'),
  login: hx('b2'),
  loginOld: hx('b1'),
  menu: hx('c3'),
  wt: hx('d4'),
  wtOld: hx('d3'),
  top: hx('e5'),
  v1: hx('f6'),
  tagMain: hx('f7'),
  x: hx('99'),
  old: hx('0123abc'),
};

function makeSnap(extra = {}) {
  return {
    branch: 'main',
    head: C.main,
    state: null,
    bisect: null,
    remotes: ['origin', 'team/a'],
    refs: {
      local: [
        { name: 'main', hash: C.main, upstream: 'origin/main', isHead: true },
        { name: 'feature/login', hash: C.login, upstream: null, isHead: false },
        { name: 'feature/ui/menu', hash: C.menu, upstream: 'origin/feature/ui/menu', isHead: false },
        { name: 'same', hash: C.main, upstream: null, isHead: false },
        { name: 'wt', hash: C.wt, upstream: null, isHead: false },
        { name: 'top', hash: C.top, upstream: 'origin/top', gone: true, isHead: false },
        ...(extra.local || []),
      ],
      remote: [
        { name: 'origin/main', remote: 'origin', short: 'main', hash: C.main },
        { name: 'origin/feature/login', remote: 'origin', short: 'feature/login', hash: C.loginOld },
        { name: 'origin/feature/ui/menu', remote: 'origin', short: 'feature/ui/menu', hash: C.menu },
        { name: 'origin/wt', remote: 'origin', short: 'wt', hash: C.wtOld },
        { name: 'team/a/feature/x', remote: 'team/a', short: 'feature/x', hash: C.x },
        { name: 'team/a/main', remote: 'team/a', short: 'main', hash: C.main },
      ],
      tags: [
        { name: 'v1.0', hash: C.v1 },
        { name: 'main', hash: C.tagMain },
      ],
    },
    commits: Object.values(C).map((hash) => ({ hash, parents: [] })),
    worktrees: [{ path: '/repos/app-wt', branch: 'wt', current: false, head: C.wt }],
    ...(extra.snap || {}),
  };
}

const snap = makeSnap();
const hosts = { origin: hostFor('git@github.com:me/app.git') };
const S = (key, s = snap) => sourceFromKey(key, s);
const T = (key, s = snap) => targetFromKey(key, s);
const info = (a, b, s = snap) => menuInfo(s, { ahead: a, behind: b }, hosts);
const menu = (sk, tk, a = 0, b = 0, s = snap) => dropMenu(S(sk, s), T(tk, s), info(a, b, s));
// Each item as `id`, `id (hint)` or `id ✗ reason`; '|' for a separator.
const show = (m) => m.items.map((it) => (it.type === 'separator' ? '|' : !it.enabled ? `${it.id} ✗ ${it.hint}` : it.hint ? `${it.id} (${it.hint})` : it.id));
const CASES = { ahead: [3, 0], behind: [0, 2], diverged: [2, 3], equal: [0, 0] };

// ------------------------------------------------------------ keys

test('keys round-trip, with slashes in branch and remote names', () => {
  for (const k of ['local:main', 'local:feature/ui/menu', 'remote:origin/feature/login', 'remote:team/a/feature/x', 'tag:v1.0', 'tag:main']) {
    assert.equal(keyFor(S(k)), k, k);
    assert.equal(keyFor(T(k)), k, k);
  }
  const x = S('remote:team/a/feature/x');
  assert.equal(x.remote, 'team/a');
  assert.equal(x.short, 'feature/x');
  assert.equal(x.full, 'refs/remotes/team/a/feature/x');
  // A branch and a tag with the same name stay apart (git gets full names).
  assert.equal(S('local:main').full, 'refs/heads/main');
  assert.equal(S('tag:main').full, 'refs/tags/main');
  assert.equal(S('tag:main').hash, C.tagMain);
  for (const k of [`commit:${C.old}`, 'remote-host:origin', 'remote-host:team/a', 'section:local', 'section:tags', 'section:worktrees', 'folder:feature/ui']) {
    assert.equal(keyFor(T(k)), k, k);
  }
  assert.equal(T('folder:feature/ui').name, 'feature/ui/');
  assert.equal(T(`commit:${C.old}`).name, 'this commit (0123abc)');
  // Gone, unknown or malformed: nothing.
  for (const k of ['local:nope', 'remote:origin/nope', 'tag:nope', `commit:${hx('77')}`, 'remote-host:nope', 'section:stashes', 'folder:', 'local:', 'nonsense', '', null, undefined]) {
    assert.equal(T(k), null, String(k));
  }
  assert.equal(S('commit:' + C.old), null, 'commits are not dragged');
  assert.equal(S('section:local'), null);
});

// ------------------------------------------------------------ 6.8 refusals and canDrop

test('canDrop: every refusal of 6.8', () => {
  const yes = (s, t, sn = snap) => assert.equal(canDrop(S(s, sn), T(t, sn), sn), true, `${s} → ${t}`);
  const no = (s, t, sn = snap) => assert.equal(canDrop(S(s, sn), T(t, sn), sn), false, `${s} → ${t}`);
  // onto itself, its own pill or row (same key)
  no('local:feature/login', 'local:feature/login');
  no('remote:origin/main', 'remote:origin/main');
  no('tag:v1.0', 'tag:v1.0');
  // a branch or tag target at the same commit, unless track would be offered
  no('local:same', 'local:main');
  no('remote:origin/main', 'local:main'); // main already tracks origin/main
  yes('remote:origin/main', 'local:same'); // "Make same track origin/main"
  no('local:main', 'remote:origin/main'); // already its upstream
  yes('local:same', 'remote:origin/main'); // "Make same track origin/main"
  no('remote:team/a/main', 'remote:origin/main'); // compare only, and nothing to compare
  const tagged = makeSnap();
  tagged.refs.tags = [{ name: 'main', hash: C.main }];
  no('local:main', 'tag:main', tagged); // a tag at the same commit
  // commit rows take local branches only, and not the commit S is at
  no('remote:origin/main', `commit:${C.old}`);
  no('tag:v1.0', `commit:${C.old}`);
  no('local:main', `commit:${C.main}`);
  yes('local:main', `commit:${C.old}`);
  // anything not in 6.2–6.7
  no('remote:origin/feature/login', 'remote-host:origin');
  no('remote:origin/feature/login', 'folder:feature');
  no('tag:v1.0', 'folder:feature');
  no('tag:v1.0', 'section:tags');
  no('remote:origin/main', 'section:worktrees');
  no('tag:v1.0', 'section:worktrees');
  no('local:main', 'section:worktrees'); // the current branch
  no('local:wt', 'section:worktrees'); // already in a worktree
  yes('local:feature/login', 'section:worktrees');
  no('local:feature/login', 'folder:feature'); // already directly in it
  yes('local:feature/ui/menu', 'folder:feature'); // in a subfolder: moves up into it
  yes('local:top', 'folder:feature/ui');
  no('local:main', 'remote-host:origin'); // origin/main is at the same commit and is its upstream
  yes('local:feature/login', 'remote-host:origin');
  yes('local:same', 'remote-host:origin'); // publish
  yes('tag:v1.0', 'remote-host:team/a');
  // the rest of 6.2–6.7
  for (const t of ['local:main', 'remote:origin/feature/login', 'tag:v1.0', 'section:local']) yes('remote:team/a/feature/x', t);
  for (const t of ['local:main', 'section:local']) yes('tag:v1.0', t);
  yes('local:feature/login', 'section:tags');
  yes('remote:origin/main', 'section:tags');
  for (const s of ['local:main', 'remote:origin/main', 'tag:v1.0']) assert.equal(canDrop(S(s), { kind: 'text' }, snap), true);
  assert.equal(canDrop(null, T('local:main'), snap), false);
  assert.equal(canDrop(S('local:main'), null, snap), false);
});

test('drag hints (6.1)', () => {
  const hint = (s, t) => dropHint(S(s), t.kind ? t : T(t)).join('');
  assert.equal(hint('local:feature/login', 'local:main'), 'Merge into main · hold ⌥ to merge at once');
  assert.equal(hint('local:feature/login', 'remote:origin/main'), 'Push to origin/main…');
  assert.equal(hint('tag:v1.0', 'remote:origin/main'), 'Compare with origin/main…');
  assert.equal(hint('remote:team/a/feature/x', 'remote:origin/main'), 'Compare with origin/main…');
  assert.equal(hint('local:feature/login', 'tag:v1.0'), 'Rebase onto v1.0…');
  assert.equal(hint('remote:origin/main', 'tag:v1.0'), 'Compare with v1.0…');
  assert.equal(hint('local:feature/login', `commit:${C.old}`), 'Move feature/login here…');
  assert.equal(hint('local:feature/login', 'remote-host:origin'), 'Push to origin…');
  assert.equal(hint('local:feature/login', 'section:local'), 'New branch…');
  assert.equal(hint('local:top', 'folder:feature/ui'), 'Move into feature/ui/');
  assert.equal(hint('local:top', 'section:tags'), 'New tag…');
  assert.equal(hint('local:top', 'section:worktrees'), 'New worktree…');
  assert.equal(hint('local:top', { kind: 'text' }), 'Type the name');
  // names are the odd parts (bold)
  assert.deepEqual(dropHint(S('local:feature/login'), T('local:main')), ['Merge into ', 'main', ' · hold ⌥ to merge at once']);
  assert.deepEqual(dropHint(S('local:feature/login'), T('local:main'), { alt: 'Alt' }), ['Merge into ', 'main', ' · hold Alt to merge at once']);
});

test('which drops count commits first, and against what', () => {
  assert.equal(needsRelation(S('local:feature/login'), T('local:main'), snap), true);
  assert.equal(needsRelation(S('local:feature/login'), T('remote:origin/main'), snap), true);
  assert.equal(needsRelation(S('local:feature/login'), T('tag:v1.0'), snap), true);
  assert.equal(needsRelation(S('local:feature/login'), T(`commit:${C.old}`), snap), true);
  assert.equal(needsRelation(S('local:feature/login'), T('remote-host:origin'), snap), true);
  assert.equal(relationTarget(S('local:feature/login'), T('remote-host:origin'), snap).name, 'origin/feature/login');
  assert.equal(needsRelation(S('local:same'), T('remote-host:origin'), snap), false, 'publish');
  assert.equal(needsRelation(S('tag:v1.0'), T('remote-host:origin'), snap), false);
  for (const t of ['section:local', 'section:tags', 'section:worktrees', 'folder:feature']) assert.equal(needsRelation(S('local:top'), T(t), snap), false, t);
  assert.deepEqual(relationRefs(S('local:feature/login'), T('tag:main')), ['refs/heads/feature/login', 'refs/tags/main']);
  assert.deepEqual(relationRefs(S('local:feature/login'), T(`commit:${C.old}`)), ['refs/heads/feature/login', C.old]);
});

// ------------------------------------------------------------ 6.2 onto a local branch

test('6.2 a local branch onto the current branch: header, note and items in all four cases', () => {
  const m = (a, b) => menu('local:feature/login', 'local:main', a, b);
  assert.equal(m(3, 0).title, 'feature/login → main');
  assert.equal(m(3, 0).note, 'main is 3 commits behind feature/login.');
  assert.equal(m(0, 2).note, 'main already has everything from feature/login.');
  assert.equal(m(2, 3).note, 'feature/login has 2 commits that main doesn’t; main has 3 that feature/login doesn’t.');
  assert.equal(m(0, 0).note, 'feature/login and main are at the same commit.');
  assert.equal(m(1, 0).note, 'main is 1 commit behind feature/login.');
  assert.deepEqual(show(m(...CASES.ahead)), ['merge (fast-forward, 3 commits)', 'merge-options', '|', 'compare', 'pr']);
  assert.deepEqual(show(m(...CASES.behind)), ['merge ✗ main already has everything from feature/login', '|', 'ff-source (2 commits)', '|', 'reset-target (main loses 2 commits)', '|', 'compare', 'pr']);
  assert.deepEqual(show(m(...CASES.diverged)), [
    'merge',
    'merge-options',
    'rebase-target (replays 3 commits)',
    '|',
    'rebase-source (switches to feature/login)',
    'irebase-source (switches to feature/login)',
    '|',
    'reset-target (main loses 3 commits)',
    '|',
    'compare',
    'pr',
  ]);
  assert.deepEqual(show(m(...CASES.equal)), ['merge ✗ main already has everything from feature/login', '|', 'pr']);
  // merge options, labels, the pull request link
  const d = m(...CASES.diverged);
  assert.deepEqual(menuIds(d), ['merge', 'merge-options', 'merge-noff', 'merge-squash', 'rebase-target', 'rebase-source', 'irebase-source', 'reset-target', 'compare', 'pr']);
  const byId = Object.fromEntries(d.items.filter((i) => i.id).map((i) => [i.id, i]));
  assert.equal(byId.merge.label, 'Merge feature/login into main');
  assert.equal(byId['merge-options'].submenu[0].label, 'Always make a merge commit');
  assert.equal(byId['merge-options'].submenu[1].label, 'Squash: stage all of feature/login’s changes on main as one commit to make');
  assert.equal(byId['rebase-target'].label, 'Rebase main onto feature/login');
  assert.equal(byId['irebase-source'].label, 'Rebase feature/login onto main and edit its commits…');
  assert.equal(byId['reset-target'].label, 'Reset main to feature/login…');
  assert.equal(byId['reset-target'].danger, true);
  assert.equal(byId['reset-target'].x, 'main');
  assert.equal(byId['rebase-source'].x, 'feature/login');
  assert.equal(byId.compare.label, 'Compare feature/login with main');
  assert.equal(byId.pr.label, 'Open pull request on GitHub: feature/login into main');
  assert.equal(byId.pr.url, 'https://github.com/me/app/compare/main...feature/login?expand=1');
  assert.equal(m(...CASES.ahead).items[0].label, 'Merge feature/login into main');
  assert.equal(m(...CASES.behind).items[2].label, 'Fast-forward feature/login to main');
});

test('Merge is the primary item of a drop on a local branch whenever it can run', () => {
  const m = (a, b) => menu('local:feature/login', 'local:main', a, b);
  // ahead: merging is a fast-forward; diverged: a real merge; both offered first and pre-selected
  for (const [a, b, ff] of [[3, 0, true], [2, 3, false]]) {
    const r = m(a, b);
    assert.equal(r.primary, 'merge');
    assert.equal(r.fastForward, ff);
    assert.equal(r.items[0].id, 'merge');
    assert.equal(r.items[0].primary, true);
    assert.equal(r.items.filter((it) => it.primary).length, 1);
  }
  // nothing to merge: no primary, so an ⌥-drop just shows the menu
  assert.equal(m(0, 2).primary, null);
  assert.equal(m(0, 2).items.some((it) => it.primary), false);
  // pushing and publishing are the obvious drops on a remote; losing commits never is
  assert.equal(menu('local:feature/login', 'remote:origin/feature/login', 2, 0).primary, 'push');
  assert.equal(menu('local:feature/login', 'remote:origin/feature/login', 2, 1).primary, null);
  assert.equal(menu('local:feature/login', `commit:${C.old}`, 2, 0).primary, null);
});

test('6.2 the current branch onto another local branch: what switches, and the edit limit', () => {
  const m = (a, b) => menu('local:main', 'local:feature/login', a, b);
  assert.deepEqual(show(m(...CASES.diverged)), [
    'merge (switches to feature/login)',
    'merge-options (switches to feature/login)',
    'rebase-target (switches to feature/login)',
    '|',
    'rebase-source (replays 2 commits)',
    'irebase-source',
    '|',
    'reset-target (feature/login loses 3 commits)',
    '|',
    'compare',
    'pr',
  ]);
  assert.deepEqual(show(m(...CASES.ahead)), ['merge (fast-forward, 3 commits)', 'merge-options (switches to feature/login)', '|', 'compare', 'pr']);
  assert.deepEqual(show(m(...CASES.behind)), ['merge ✗ feature/login already has everything from main', '|', 'ff-source (2 commits)', '|', 'reset-target (feature/login loses 2 commits)', '|', 'compare', 'pr']);
  assert.ok(menuIds(m(150, 3)).includes('irebase-source'));
  assert.ok(!menuIds(m(151, 3)).includes('irebase-source'), 'more than 150 commits: no editing');
  // pull request from main (upstream origin/main) into feature/login (no upstream)
  assert.equal(m(2, 3).items.find((i) => i.id === 'pr').url, 'https://github.com/me/app/compare/feature/login...main?expand=1');
});

test('6.2 a remote branch onto a local branch', () => {
  const m = (a, b) => menu('remote:origin/feature/login', 'local:feature/login', a, b);
  assert.deepEqual(show(m(...CASES.ahead)), ['merge (fast-forward, 3 commits)', 'merge-options (switches to feature/login)', '|', 'track', '|', 'compare', 'pr']);
  assert.deepEqual(show(m(...CASES.behind)), [
    'merge ✗ feature/login already has everything from origin/feature/login',
    '|',
    'push-target (2 commits)',
    '|',
    'reset-target (feature/login loses 2 commits)',
    'track',
    '|',
    'compare',
    'pr',
  ]);
  assert.deepEqual(show(m(...CASES.diverged)), [
    'merge (switches to feature/login)',
    'merge-options (switches to feature/login)',
    'rebase-target (switches to feature/login)',
    '|',
    'reset-target (feature/login loses 3 commits)',
    'track',
    '|',
    'compare',
    'pr',
  ]);
  assert.deepEqual(show(m(...CASES.equal)), ['merge ✗ feature/login already has everything from origin/feature/login', '|', 'track', '|', 'pr']);
  const b = m(...CASES.behind);
  assert.equal(b.items.find((i) => i.id === 'push-target').label, 'Push feature/login to origin/feature/login');
  assert.equal(b.items.find((i) => i.id === 'track').label, 'Make feature/login track origin/feature/login');
  // already tracking it: no track item
  assert.ok(!menuIds(menu('remote:origin/main', 'local:main', 2, 3)).includes('track'));
  // a remote branch on a remote without a host: its pull request item can't work
  assert.deepEqual(show(menu('remote:team/a/feature/x', 'local:main', 2, 3)).slice(-1), ['pr ✗ Not on origin']);
});

test('6.2 a tag onto a local branch', () => {
  const m = (a, b) => menu('tag:v1.0', 'local:main', a, b);
  assert.deepEqual(show(m(...CASES.ahead)), ['merge (fast-forward, 3 commits)', 'merge-options', '|', 'compare']);
  assert.deepEqual(show(m(...CASES.behind)), ['merge ✗ main already has everything from v1.0', '|', 'reset-target (main loses 2 commits)', '|', 'compare']);
  assert.deepEqual(show(m(...CASES.diverged)), ['merge', 'merge-options', 'rebase-target (replays 3 commits)', '|', 'reset-target (main loses 3 commits)', '|', 'compare']);
  assert.deepEqual(show(m(...CASES.equal)), ['merge ✗ main already has everything from v1.0']);
});

test('6.2 the pull request item needs the branch on the remote', () => {
  // top's upstream is gone and origin has no "top"
  const m = menu('local:top', 'local:main', 2, 3);
  assert.deepEqual(show(m).slice(-1), ['pr ✗ Push top first']);
  // no host known: no pull request item
  const none = dropMenu(S('local:feature/login'), T('local:main'), menuInfo(snap, { ahead: 2, behind: 3 }, {}));
  assert.ok(!menuIds(none).includes('pr'));
});

// ------------------------------------------------------------ 6.3 onto a remote branch

test('6.3 a local branch onto a remote branch', () => {
  const m = (a, b) => menu('local:feature/login', 'remote:origin/feature/login', a, b);
  assert.deepEqual(show(m(...CASES.ahead)), ['push', 'track', '|', 'reset-source (feature/login loses 3 commits)', '|', 'compare', 'pr']);
  assert.deepEqual(show(m(...CASES.behind)), [
    'push ✗ origin/feature/login already has everything from feature/login',
    'push-force',
    'track',
    '|',
    'ff-source (2 commits)',
    '|',
    'compare',
    'pr',
  ]);
  assert.deepEqual(show(m(...CASES.diverged)), [
    'push ✗ origin/feature/login has 3 commits feature/login doesn’t. Update feature/login first, or force push',
    'push-force',
    'track',
    '|',
    'merge-into-source (switches to feature/login)',
    'rebase-source (switches to feature/login)',
    'irebase-source (switches to feature/login)',
    'reset-source (feature/login loses 2 commits)',
    '|',
    'compare',
    'pr',
  ]);
  assert.deepEqual(show(m(...CASES.equal)), ['push ✗ origin/feature/login already has everything from feature/login', 'track', '|', 'pr']);
  const d = m(...CASES.diverged);
  const byId = Object.fromEntries(d.items.filter((i) => i.id).map((i) => [i.id, i]));
  assert.equal(byId.push.label, 'Push feature/login to origin/feature/login');
  assert.equal(byId['push-force'].label, 'Force push feature/login to origin/feature/login…');
  assert.equal(byId['push-force'].danger, true);
  assert.equal(byId.track.label, 'Make feature/login track origin/feature/login');
  assert.equal(byId['merge-into-source'].label, 'Merge origin/feature/login into feature/login');
  assert.equal(byId['reset-source'].label, 'Reset feature/login to origin/feature/login…');
  assert.equal(byId.pr.label, 'Open pull request on GitHub: feature/login into feature/login');
  assert.equal(m(2, 3).note, 'feature/login has 2 commits that origin/feature/login doesn’t; origin/feature/login has 3 that feature/login doesn’t.');
  // its own upstream: no track; not on the remote: Push first
  assert.ok(!menuIds(menu('local:main', 'remote:origin/main', 2, 3)).includes('track'));
  assert.ok(menuIds(menu('local:main', 'remote:origin/feature/login', 2, 3)).includes('track'));
  assert.deepEqual(show(menu('local:top', 'remote:origin/main', 2, 0)).slice(-1), ['pr ✗ Push top first']);
  assert.equal(menu('local:top', 'remote:origin/main', 2, 0).items.slice(-1)[0].label, 'Open pull request on GitHub: top into main');
  // a remote without a host: no pull request
  assert.ok(!menuIds(menu('local:feature/login', 'remote:team/a/feature/x', 2, 3)).includes('pr'));
});

test('6.3 a remote branch or a tag onto a remote branch: compare, and a pull request on the same remote', () => {
  for (const [a, b] of Object.values(CASES)) {
    const same = menu('remote:origin/feature/login', 'remote:origin/main', a, b);
    assert.deepEqual(show(same), a + b > 0 ? ['compare', 'pr'] : ['pr']);
    assert.deepEqual(show(menu('remote:team/a/feature/x', 'remote:origin/main', a, b)), a + b > 0 ? ['compare'] : []);
    assert.deepEqual(show(menu('tag:v1.0', 'remote:origin/main', a, b)), a + b > 0 ? ['compare'] : []);
  }
  const pr = menu('remote:origin/feature/login', 'remote:origin/main', 2, 3).items[1];
  assert.equal(pr.label, 'Open pull request on GitHub: feature/login into main');
  assert.equal(pr.url, 'https://github.com/me/app/compare/main...feature/login?expand=1');
});

// ------------------------------------------------------------ 6.4 onto a tag or a commit

test('6.4 a local branch onto a tag or a commit', () => {
  for (const t of ['tag:v1.0', `commit:${C.old}`]) {
    const m = (a, b) => menu('local:feature/login', t, a, b);
    assert.deepEqual(show(m(...CASES.ahead)), ['reset-source (feature/login loses 3 commits)', '|', 'compare'], t);
    assert.deepEqual(show(m(...CASES.behind)), ['ff-source (2 commits)', '|', 'compare'], t);
    assert.deepEqual(
      show(m(...CASES.diverged)),
      ['merge-into-source (switches to feature/login)', 'rebase-source (switches to feature/login)', 'irebase-source (switches to feature/login)', 'reset-source (feature/login loses 2 commits)', '|', 'compare'],
      t,
    );
    assert.deepEqual(show(m(...CASES.equal)), [], t);
  }
  const c = menu('local:feature/login', `commit:${C.old}`, 2, 3);
  assert.equal(c.title, 'feature/login → this commit (0123abc)');
  assert.equal(c.items[0].label, 'Merge this commit (0123abc) into feature/login');
  assert.equal(c.items[3].label, 'Reset feature/login to this commit (0123abc)…');
  assert.equal(menu('local:feature/login', 'tag:v1.0', 0, 2).items[0].label, 'Fast-forward feature/login to v1.0');
  // the current branch: nothing switches, the count shows
  assert.deepEqual(show(menu('local:main', 'tag:v1.0', 2, 3)).slice(0, 2), ['merge-into-source', 'rebase-source (replays 2 commits)']);
});

test('6.4 a remote branch or a tag onto a tag: compare only', () => {
  for (const s of ['remote:origin/main', 'tag:main']) {
    for (const [a, b] of Object.values(CASES)) assert.deepEqual(show(menu(s, 'tag:v1.0', a, b)), a + b > 0 ? ['compare'] : [], `${s} ${a} ${b}`);
  }
});

// ------------------------------------------------------------ 6.5 onto a remote

test('6.5 a local branch onto a remote: its namesake there, or publish', () => {
  const S1 = S('local:feature/login');
  const host = T('remote-host:origin');
  const twin = relationTarget(S1, host, snap);
  for (const [a, b] of Object.values(CASES)) {
    const m = dropMenu(S1, host, info(a, b));
    assert.equal(m.title, 'feature/login → origin');
    assert.equal(m.target.name, 'origin/feature/login');
    assert.deepEqual(show(m), show(dropMenu(S1, twin, info(a, b))), `same as 6.3 for ${a}, ${b}`);
  }
  const pub = menu('local:same', 'remote-host:origin');
  assert.equal(pub.title, 'same → origin');
  assert.equal(pub.note, 'origin doesn’t have same yet.');
  assert.deepEqual(show(pub), ['publish (and track it)']);
  assert.equal(pub.items[0].label, 'Publish same on origin');
  assert.deepEqual(show(menu('local:top', 'remote-host:origin')), ['publish'], 'already has an upstream: published, not tracked');
  const tag = menu('tag:v1.0', 'remote-host:team/a');
  assert.deepEqual(show(tag), ['push-tag']);
  assert.equal(tag.items[0].label, 'Push tag v1.0 to team/a');
  assert.equal(tag.note, null);
});

// ------------------------------------------------------------ 6.6 headers and folders

test('6.6 the Local header', () => {
  const ui = menu('local:feature/ui/menu', 'section:local');
  assert.deepEqual(show(ui), ['branch-new', 'move-root']);
  assert.equal(ui.title, 'feature/ui/menu → Local');
  assert.equal(ui.note, null);
  assert.equal(ui.items[0].label, 'New branch from feature/ui/menu…');
  assert.equal(ui.items[1].label, 'Move feature/ui/menu to the top level (rename to menu)');
  assert.deepEqual(show(menu('local:top', 'section:local')), ['branch-new'], 'not in a folder');
  const clash = makeSnap({ local: [{ name: 'menu', hash: C.old, upstream: null }] });
  assert.deepEqual(show(menu('local:feature/ui/menu', 'section:local', 0, 0, clash)), ['branch-new', 'move-root ✗ There’s already a branch called menu']);
  // remote branches: switch to the local one, or check it out / create it
  const sw = menu('remote:origin/feature/login', 'section:local');
  assert.deepEqual(show(sw), ['checkout-remote', 'branch-new']);
  assert.equal(sw.items[0].label, 'Switch to feature/login');
  assert.equal(sw.items[1].label, 'New branch from origin/feature/login…');
  const co = menu('remote:team/a/feature/x', 'section:local');
  assert.deepEqual(show(co), ['checkout-remote', 'branch-here', 'branch-new']);
  assert.equal(co.items[0].label, 'Check out team/a/feature/x as feature/x');
  assert.equal(co.items[1].label, 'Create feature/x here without switching');
  assert.deepEqual(show(menu('remote:origin/main', 'section:local')), ['checkout-remote ✗ Already on main', 'branch-new']);
  assert.deepEqual(show(menu('remote:origin/wt', 'section:local')), ['checkout-remote ✗ Checked out in another folder (app-wt)', 'branch-new']);
  const tag = menu('tag:v1.0', 'section:local');
  assert.deepEqual(show(tag), ['branch-new']);
  assert.equal(tag.items[0].label, 'New branch at v1.0…');
});

test('6.6 folders, the Tags header and the Worktrees header', () => {
  const f = menu('local:top', 'folder:feature/ui');
  assert.deepEqual(show(f), ['move-folder']);
  assert.equal(f.items[0].label, 'Move top into feature/ui/ (rename to feature/ui/top)');
  assert.equal(f.title, 'top → feature/ui/');
  assert.equal(menu('local:feature/ui/menu', 'folder:feature').items[0].label, 'Move feature/ui/menu into feature/ (rename to feature/menu)');
  const clash = makeSnap({ local: [{ name: 'feature/top', hash: C.old, upstream: null }, { name: 'feature/x/y', hash: C.old, upstream: null }, { name: 'x', hash: C.old, upstream: null }] });
  assert.deepEqual(show(menu('local:top', 'folder:feature', 0, 0, clash)), ['move-folder ✗ There’s already a branch called feature/top']);
  assert.deepEqual(show(menu('local:x', 'folder:feature', 0, 0, clash)), ['move-folder ✗ There’s already a folder called feature/x']);
  assert.deepEqual(show(menu('local:top', 'folder:x', 0, 0, clash)), ['move-folder ✗ x is a branch, so it can’t be a folder']);
  for (const s of ['local:feature/login', 'remote:origin/main']) {
    const t = menu(s, 'section:tags');
    assert.deepEqual(show(t), ['tag-new']);
    assert.equal(t.items[0].label, `New tag at ${S(s).name}…`);
  }
  const w = menu('local:feature/login', 'section:worktrees');
  assert.deepEqual(show(w), ['worktree']);
  assert.equal(w.items[0].label, 'Check out feature/login in a new worktree…');
});

// ------------------------------------------------------------ blocked right now

test('an operation in progress blocks every item that moves a branch or switches', () => {
  const merging = makeSnap({ snap: { state: 'merge' } });
  const F = 'Finish or abort the merge first';
  assert.deepEqual(show(menu('local:feature/login', 'local:main', 2, 3, merging)), [
    `merge ✗ ${F}`,
    `merge-options ✗ ${F}`,
    `rebase-target ✗ ${F}`,
    '|',
    `rebase-source ✗ ${F}`,
    `irebase-source ✗ ${F}`,
    '|',
    `reset-target ✗ ${F}`,
    '|',
    'compare',
    'pr',
  ]);
  // the item's own reason comes first
  assert.deepEqual(show(menu('local:feature/login', 'local:main', 0, 2, merging)).slice(0, 3), ['merge ✗ main already has everything from feature/login', '|', `ff-source ✗ ${F}`]);
  assert.deepEqual(show(menu('local:feature/login', 'local:main', 3, 0, merging)).slice(0, 2), [`merge ✗ ${F}`, `merge-options ✗ ${F}`]);
  // pushes, track, compare and pull requests stay
  assert.deepEqual(show(menu('local:feature/login', 'remote:origin/feature/login', 2, 3, merging)), [
    'push ✗ origin/feature/login has 3 commits feature/login doesn’t. Update feature/login first, or force push',
    'push-force',
    'track',
    '|',
    `merge-into-source ✗ ${F}`,
    `rebase-source ✗ ${F}`,
    `irebase-source ✗ ${F}`,
    `reset-source ✗ ${F}`,
    '|',
    'compare',
    'pr',
  ]);
  assert.deepEqual(show(menu('local:feature/login', 'remote:origin/feature/login', 3, 0, merging)).slice(0, 2), ['push', 'track']);
  assert.deepEqual(show(menu('remote:origin/feature/login', 'local:feature/login', 0, 2, merging)), [
    'merge ✗ feature/login already has everything from origin/feature/login',
    '|',
    'push-target (2 commits)',
    '|',
    `reset-target ✗ ${F}`,
    'track',
    '|',
    'compare',
    'pr',
  ]);
  assert.deepEqual(show(menu('local:same', 'remote-host:origin', 0, 0, merging)), ['publish (and track it)']);
  assert.deepEqual(show(menu('tag:v1.0', 'remote-host:origin', 0, 0, merging)), ['push-tag']);
  // 6.6: all stay but checking out and new worktrees
  assert.deepEqual(show(menu('local:feature/ui/menu', 'section:local', 0, 0, merging)), ['branch-new', 'move-root']);
  assert.deepEqual(show(menu('remote:team/a/feature/x', 'section:local', 0, 0, merging)), [`checkout-remote ✗ ${F}`, 'branch-here', 'branch-new']);
  assert.deepEqual(show(menu('local:top', 'folder:feature', 0, 0, merging)), ['move-folder']);
  assert.deepEqual(show(menu('local:top', 'section:tags', 0, 0, merging)), ['tag-new']);
  assert.deepEqual(show(menu('local:top', 'section:worktrees', 0, 0, merging)), [`worktree ✗ ${F}`]);
  // other operations and bisect
  assert.deepEqual(show(menu('local:feature/login', 'tag:v1.0', 0, 2, makeSnap({ snap: { state: 'rebase' } }))), ['ff-source ✗ Finish or abort the rebase first', '|', 'compare']);
  assert.deepEqual(show(menu('local:feature/login', 'tag:v1.0', 0, 2, makeSnap({ snap: { state: 'am' } }))), ['ff-source ✗ Finish or abort applying the patches first', '|', 'compare']);
  assert.deepEqual(show(menu('local:feature/login', 'tag:v1.0', 0, 2, makeSnap({ snap: { state: 'cherry-pick' } }))), ['ff-source ✗ Finish or abort the cherry-pick first', '|', 'compare']);
  assert.deepEqual(show(menu('local:feature/login', 'tag:v1.0', 0, 2, makeSnap({ snap: { bisect: { active: true } } }))), ['ff-source ✗ Stop bisecting first', '|', 'compare']);
});

test('a branch checked out in another folder can’t be moved or switched to', () => {
  const W = 'Checked out in another folder (app-wt)';
  assert.deepEqual(show(menu('local:feature/login', 'local:wt', 2, 3)), [
    `merge ✗ ${W}`,
    `merge-options ✗ ${W}`,
    `rebase-target ✗ ${W}`,
    '|',
    'rebase-source (switches to feature/login)',
    'irebase-source (switches to feature/login)',
    '|',
    `reset-target ✗ ${W}`,
    '|',
    'compare',
    'pr',
  ]);
  assert.deepEqual(show(menu('local:feature/login', 'local:wt', 3, 0)).slice(0, 1), [`merge ✗ ${W}`]);
  assert.deepEqual(show(menu('local:wt', 'remote:origin/wt', 2, 3)), [
    'push ✗ origin/wt has 3 commits wt doesn’t. Update wt first, or force push',
    'push-force',
    'track',
    '|',
    `merge-into-source ✗ ${W}`,
    `rebase-source ✗ ${W}`,
    `irebase-source ✗ ${W}`,
    `reset-source ✗ ${W}`,
    '|',
    'compare',
    'pr',
  ]);
  assert.deepEqual(show(menu('local:wt', 'tag:v1.0', 0, 2)), [`ff-source ✗ ${W}`, '|', 'compare']);
  // the operation's reason comes before the folder's
  assert.deepEqual(show(menu('local:wt', 'tag:v1.0', 0, 2, { ...snap, state: 'revert' })), ['ff-source ✗ Finish or abort the revert first', '|', 'compare']);
});

test('menus have the shape popupMenu takes', () => {
  const pairs = [
    ['local:feature/login', 'local:main'],
    ['remote:origin/feature/login', 'local:feature/login'],
    ['tag:v1.0', 'local:main'],
    ['local:feature/login', 'remote:origin/feature/login'],
    ['remote:origin/feature/login', 'remote:origin/main'],
    ['local:feature/login', 'tag:v1.0'],
    ['local:feature/login', `commit:${C.old}`],
    ['local:feature/login', 'remote-host:origin'],
    ['local:same', 'remote-host:origin'],
    ['remote:team/a/feature/x', 'section:local'],
    ['local:top', 'folder:feature'],
  ];
  for (const [s, t] of pairs) {
    for (const [a, b] of Object.values(CASES)) {
      const m = menu(s, t, a, b);
      assert.equal(typeof m.title, 'string');
      m.items.forEach((it, i) => {
        if (it.type === 'separator') {
          assert.ok(i > 0 && i < m.items.length - 1 && m.items[i + 1].type !== 'separator', `${s} → ${t}: separators only between groups`);
          return;
        }
        assert.equal(typeof it.id, 'string');
        assert.equal(typeof it.label, 'string');
        assert.equal(typeof it.enabled, 'boolean');
        if (!it.enabled) assert.ok(it.hint, `${it.id} says why it's disabled`);
      });
    }
  }
});

test('text drops type the name; the terminal gets it quoted', () => {
  assert.equal(textFor(S('remote:origin/feature/login')), 'origin/feature/login');
  assert.equal(shellQuote('feature/login'), 'feature/login');
  assert.equal(shellQuote('v1.0+build-2'), 'v1.0+build-2');
  assert.equal(shellQuote('fix(ui)'), "'fix(ui)'");
  assert.equal(shellQuote("it's"), "'it'\\''s'");
  assert.equal(shellQuote('a$b'), "'a$b'");
});
