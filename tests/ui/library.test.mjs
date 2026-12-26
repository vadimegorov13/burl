// What Repositories, the repository chooser and Radar say about what they list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { columnsFor, countRepos, countWords, folderHints, isMine, radarNeeds, repoGroups, sortFor, sortsFor, stateWords } from '../../ui/src/lib/library.js';

const counts = (o = {}) => ({ modified: 0, added: 0, deleted: 0, conflicted: 0, ...o });
const sum = {
  '/a': { behind: 9, ahead: 0, counts: counts(), owner: 'me' },
  '/b': { behind: 1, ahead: 2, counts: counts({ modified: 3, conflicted: 2 }) },
  '/c': { behind: 0, ahead: 0, counts: counts({ added: 1 }) },
  '/gone': { missing: true },
};

test('the summary counts repositories, not commits', () => {
  const n = countRepos(['/a', '/b', '/c', '/gone', '/not-loaded'], sum);
  assert.deepEqual(n, { pull: 2, push: 1, changed: 2, conflicts: 1, loaded: 3 });
  assert.deepEqual(countWords(n).map((x) => x.text), ['1 repository with conflicts', '2 to pull', '1 to push', '2 with changes']);
  assert.deepEqual(countWords(countRepos(['/a'], sum)).map((x) => x.text), ['1 repository to pull']);
  assert.deepEqual(countWords(countRepos([], sum)), []);
});

test('a repository’s marks have words', () => {
  assert.deepEqual(stateWords(sum['/b']), ['1 commit to pull', '2 commits to push', '2 conflicts', '3 edited files']);
  assert.deepEqual(stateWords(sum['/gone']), ['folder missing']);
  assert.deepEqual(stateWords(undefined), []);
});

test('a column with nothing in it isn’t shown', () => {
  const groups = [{ id: 'g', paths: ['/a'] }];
  assert.deepEqual(columnsFor(['/a', '/b'], sum, groups, false), { group: true, owner: true });
  assert.deepEqual(columnsFor(['/b', '/c'], sum, groups, false), { group: false, owner: false });
  assert.equal(columnsFor(['/a'], sum, groups, true).group, false, 'inside a group its name isn’t repeated');
});

test('a list offers its own order only when it has one', () => {
  const labels = (c, g = true) => sortsFor(c, g).map((s) => s.label);
  assert.deepEqual(labels({ id: 'all' }), ['Name', 'Recently opened', 'Needs attention', 'Group']);
  assert.deepEqual(labels({ id: 'fav', ordered: true }), ['My order', 'Name', 'Recently opened', 'Needs attention']);
  assert.deepEqual(labels({ id: 'recent' }, false), ['Most recent', 'Name', 'Needs attention']);
  assert.equal(sortFor(sortsFor({ id: 'all' }, false), 'manual'), 'name');
  assert.equal(sortFor(sortsFor({ id: 'all' }, false), 'group'), 'name');
  assert.equal(sortFor(sortsFor({ id: 'fav', ordered: true }, true), 'status'), 'status');
});

test('repositories with the same name are told apart by their folders', () => {
  const h = folderHints(['/u/work/api', '/u/play/api', '/u/play/site', '/u/one/x/web', '/u/two/x/web']);
  assert.equal(h.get('/u/work/api'), 'work');
  assert.equal(h.get('/u/play/api'), 'play');
  assert.equal(h.has('/u/play/site'), false);
  assert.equal(h.get('/u/one/x/web'), 'one/x');
  assert.equal(folderHints(['C:\\work\\api', 'C:\\play\\api']).get('C:\\work\\api'), 'work', 'Windows paths too');
});

test('the chooser lists each repository once and marks the current one', () => {
  const groups = repoGroups({ favorites: ['/a'], groups: [{ id: 'g', name: 'Work', color: 0, paths: ['/a', '/b'] }, { id: 'e', name: 'Empty', color: 1, paths: ['/a'] }], recent: [{ path: '/b' }, { path: '/c' }], library: ['/a', '/b', '/c', '/d'], tabs: ['/c', '/d'] }, '/c');
  assert.deepEqual(groups.map((g) => [g.label, g.items.map((i) => i.path)]), [['Favorites', ['/a']], ['Work', ['/b']], ['Recently opened', ['/c']], ['Other repositories', ['/d']]]);
  assert.deepEqual(groups.flatMap((g) => g.items).filter((i) => i.current).map((i) => i.path), ['/c']);
  assert.equal(groups.at(-1).items[0].detail, 'open');
});

test('Radar’s badge says what needs you, each pull request once', () => {
  const pr = (id, roles, tone, label = '') => ({ id, roles, status: { tone, label } });
  const prs = [pr('1', ['reviewer'], 'danger', 'Checks failing'), pr('2', ['author'], 'danger', 'Checks failing'), pr('3', ['author'], 'danger', 'Conflicts'), pr('4', ['author'], 'warn', 'Changes requested'), pr('5', ['author'], 'ok'), pr('6', ['reviewer'], 'info')];
  assert.deepEqual(radarNeeds(prs, {}), { count: 5, text: '5 need you: 2 to review, 1 failing, 1 with conflicts, 1 with changes requested' });
  assert.deepEqual(radarNeeds(prs, { 1: 0, 6: 50, 2: 200, 3: 200, 4: 200 }, 100), { count: 1, text: '1 needs you: 1 to review' });
  assert.deepEqual(radarNeeds([], {}), { count: 0, text: '' });
  assert.equal(isMine({ roles: ['reviewer'] }), false);
  assert.equal(isMine({ roles: ['reviewer', 'assignee'] }), true);
  assert.equal(isMine({ roles: [] }), true);
});
