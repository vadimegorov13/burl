import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConflicts } from '../../ui/src/lib/conflicts.js';
import { hostFor, parseRemote } from '../../ui/src/lib/hosting.js';

test('conflict markers split into text and conflicts (with and without the original)', () => {
  const text = ['a', '<<<<<<< HEAD', 'ours 1', 'ours 2', '=======', 'theirs', '>>>>>>> topic', 'b', '<<<<<<< HEAD', 'x', '||||||| base', 'o', '=======', 'y', '>>>>>>> topic', ''].join('\n');
  const p = parseConflicts(text);
  assert.equal(p.trailingNewline, true);
  assert.deepEqual(p.parts.map((x) => x.type), ['text', 'conflict', 'text', 'conflict']);
  assert.deepEqual(p.parts[1].ours, ['ours 1', 'ours 2']);
  assert.deepEqual(p.parts[1].theirs, ['theirs']);
  assert.equal(p.parts[1].base, null);
  assert.equal(p.parts[1].theirsLabel, 'topic');
  assert.deepEqual(p.parts[3].base, ['o']);
  // An unfinished marker is kept as text, nothing lost.
  const broken = parseConflicts('a\n<<<<<<< HEAD\nx\n=======\ny\n');
  assert.deepEqual(broken.parts.map((x) => x.type), ['text']);
  assert.ok(broken.parts[0].lines.includes('y'));
});

test('web links for each host', () => {
  assert.deepEqual(parseRemote('git@github.com:me/repo.git'), { host: 'github.com', path: 'me/repo' });
  assert.deepEqual(parseRemote('ssh://git@gitlab.example.com:2222/group/sub/repo.git'), { host: 'gitlab.example.com', path: 'group/sub/repo' });
  const gh = hostFor('https://github.com/me/repo.git');
  assert.equal(gh.prUrl('feature/x'), 'https://github.com/me/repo/compare/feature/x?expand=1');
  assert.equal(gh.commitUrl('abc'), 'https://github.com/me/repo/commit/abc');
  const gl = hostFor('git@gitlab.com:group/sub/repo.git');
  assert.equal(gl.kind, 'gitlab');
  assert.equal(gl.prLabel, 'merge request');
  assert.match(gl.prUrl('fix'), /^https:\/\/gitlab\.com\/group\/sub\/repo\/-\/merge_requests\/new\?merge_request%5Bsource_branch%5D=fix$/);
  const bb = hostFor('git@bitbucket.org:team/repo.git');
  assert.equal(bb.branchUrl('main'), 'https://bitbucket.org/team/repo/branch/main');
  const az = hostFor('git@ssh.dev.azure.com:v3/org/proj/repo');
  assert.equal(az.web, 'https://dev.azure.com/org/proj/_git/repo');
  const az2 = hostFor('https://org@dev.azure.com/org/proj/_git/repo');
  assert.equal(az2.web, 'https://dev.azure.com/org/proj/_git/repo');
  assert.equal(hostFor('https://codeberg.org/me/repo.git').name, 'Codeberg');
  assert.equal(hostFor('/Users/me/bare.git'), null);
});
