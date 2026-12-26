import test from 'node:test';
import assert from 'node:assert/strict';
import { keepSame, nextSnapshot } from '../../ui/src/lib/keep.js';
import { summaryStore } from '../../ui/src/lib/summaryStore.js';
import { sizedPicture } from '../../ui/src/lib/pictures.js';
import { buildRefMap } from '../../ui/src/lib/refs.js';

test('what hasn’t changed stays the same object', () => {
  const a = { refs: { local: [{ name: 'main', hash: '1' }, { name: 'dev', hash: '2' }] }, status: { staged: [] }, head: '1' };
  assert.equal(keepSame(a, structuredClone(a)), a);
  const b = structuredClone(a);
  b.refs.local[1].hash = '3';
  const c = keepSame(a, b);
  assert.deepEqual(c, b);
  assert.notEqual(c.refs, a.refs);
  assert.equal(c.refs.local[0], a.refs.local[0]);
  assert.equal(c.status, a.status);
  assert.deepEqual(keepSame([1, 2, 3], [1, 2]), [1, 2]);
  assert.deepEqual(keepSame({ a: 1, b: 2 }, { a: 1 }), { a: 1 });
  assert.deepEqual(keepSame({ a: undefined }, { b: undefined }), { b: undefined });
  assert.deepEqual(keepSame([], {}), {});
  assert.equal(keepSame({ a: 1 }, null), null);
});

test('a snapshot without commits keeps the ones from before', () => {
  const first = { history: 'x', commits: [{ hash: '1' }], status: { unstaged: [] } };
  assert.equal(nextSnapshot(null, first), first);
  assert.equal(nextSnapshot(first, { history: 'x', commits: null, status: { unstaged: [] } }), first, 'nothing changed: nothing to draw');
  const saved = nextSnapshot(first, { history: 'x', commits: null, status: { unstaged: [{ path: 'a' }] } });
  assert.equal(saved.commits, first.commits);
  assert.equal(saved.status.unstaged.length, 1);
  const moved = nextSnapshot(saved, { history: 'y', commits: [{ hash: '2' }, { hash: '1' }], status: { unstaged: [] } });
  assert.deepEqual(moved.commits.map((c) => c.hash), ['2', '1']);
  assert.equal(moved.history, 'y');
});

test('summaries are asked for once at a time, and an older answer never replaces a newer one', async () => {
  const calls = [];
  const store = summaryStore((paths) => new Promise((done) => calls.push({ paths, done: (n) => done(paths.map((path) => ({ path, n }))) })));
  let told = 0;
  store.subscribe(() => told++);
  const one = store.ask(['/a', '/b']);
  const two = store.ask(['/b', '/c']);
  assert.deepEqual(calls.map((c) => c.paths), [['/a', '/b'], ['/c']]);
  const again = store.ask(['/a'], { again: true });
  calls[2].done(2);
  await again;
  calls[0].done(1);
  calls[1].done(1);
  await Promise.all([one, two]);
  assert.deepEqual(Object.values(store.get()).map((s) => [s.path, s.n]).sort(), [['/a', 2], ['/b', 1], ['/c', 1]]);
  const before = store.get();
  const count = told;
  const same = store.ask(['/b']);
  calls[3].done(1);
  await same;
  assert.equal(store.get(), before, 'the same answer changes nothing');
  assert.equal(told, count);
});

test('a failed question can be asked again', async () => {
  let n = 0;
  const store = summaryStore(async (paths) => {
    if (!n++) throw new Error('no');
    return paths.map((path) => ({ path }));
  });
  await store.ask(['/a']);
  assert.deepEqual(store.get(), {});
  await store.ask(['/a']);
  assert.deepEqual(store.get(), { '/a': { path: '/a' } });
});

test('pictures are asked for at the size they’re drawn', () => {
  assert.equal(sizedPicture('https://avatars.githubusercontent.com/u/1?v=4', 18, 2), 'https://avatars.githubusercontent.com/u/1?v=4&s=36');
  assert.equal(sizedPicture('https://secure.gravatar.com/avatar/ab?s=80&d=identicon', 18, 1), 'https://secure.gravatar.com/avatar/ab?s=18&d=identicon');
  assert.equal(sizedPicture('https://git.example.com/uploads/-/system/user/avatar/1/a.png', 18, 2), 'https://git.example.com/uploads/-/system/user/avatar/1/a.png?width=48');
  for (const as of ['data:image/png;base64,AA', 'https://bitbucket.org/account/x/avatar/', 'https://notgravatar.com/a']) assert.equal(sizedPicture(as, 18, 2), as);
  assert.equal(sizedPicture(null, 18), null);
});

test('a branch and its remote twin still share a label', () => {
  const m = buildRefMap({
    head: '1', branch: 'main',
    refs: {
      local: [{ name: 'main', hash: '1', isHead: true }, { name: 'dev', hash: '2' }],
      remote: [{ name: 'origin/main', short: 'main', remote: 'origin', hash: '1' }, { name: 'fork/main', short: 'main', remote: 'fork', hash: '1' }, { name: 'origin/dev', short: 'dev', remote: 'origin', hash: '9' }],
      tags: [],
    },
  });
  assert.deepEqual(m.get('1').map((p) => [p.name, p.remotes]), [['main', ['origin/main', 'fork/main']]]);
  assert.deepEqual([m.get('2')[0].remotes, m.get('9')[0].name], [[], 'origin/dev']);
});
