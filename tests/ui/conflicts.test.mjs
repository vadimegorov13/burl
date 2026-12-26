import test from 'node:test';
import assert from 'node:assert/strict';
import { parseConflicts, buildResult } from '../../ui/src/lib/conflicts.js';
import { keepWork, recallWork, forgetWork, pruneWork, workNote, workVersion } from '../../ui/src/lib/conflictwork.js';
import { whereAt } from '../../ui/src/lib/format.js';

const TWO = 'top\n<<<<<<< main\na\n=======\nb\n>>>>>>> topic\nmid\n<<<<<<< main\nc\n=======\nd\n>>>>>>> topic\n';
const entry = (choices, x = {}) => ({ working: TWO, choices, customs: {}, manual: null, total: 2, ...x });

test('choices survive opening another file, and only for the file they were made in', () => {
  keepWork('/r', 'a.txt', entry({ 1: 'ours' }));
  assert.deepEqual(recallWork('/r', 'a.txt', TWO).choices, { 1: 'ours' });
  assert.equal(recallWork('/r', 'b.txt', TWO), null);
  assert.equal(recallWork('/other', 'a.txt', TWO), null);
  assert.equal(workNote('/r', 'a.txt'), '1 of 2 chosen');
  assert.equal(recallWork('/r', 'a.txt', `${TWO}more\n`), null, 'the file changed on disk: start again');
  assert.equal(workNote('/r', 'a.txt'), null);
});

test('choices go when the file is saved, un-chosen, or no longer conflicted', () => {
  keepWork('/r', 'a.txt', entry({ 1: 'ours' }));
  keepWork('/r', 'b.txt', entry({}, { manual: 'text' }));
  keepWork('/r2', 'a.txt', entry({ 1: 'theirs' }));
  assert.equal(workNote('/r', 'b.txt'), 'edited by hand');
  pruneWork('/r', ['b.txt']);
  assert.equal(workNote('/r', 'a.txt'), null);
  assert.equal(workNote('/r', 'b.txt'), 'edited by hand');
  assert.ok(workNote('/r2', 'a.txt'), 'another repository’s are left alone');
  forgetWork('/r', 'b.txt');
  assert.equal(workNote('/r', 'b.txt'), null);
  keepWork('/r2', 'a.txt', entry({ 1: undefined }));
  assert.equal(workNote('/r2', 'a.txt'), null);
  const v = workVersion();
  pruneWork('/r', []);
  assert.equal(workVersion(), v, 'nothing to drop: nobody is told');
});

test('the merged text follows the choices', () => {
  const p = parseConflicts(TWO);
  assert.equal(buildResult(p, { 1: 'ours', 3: 'theirs-ours' }, {}).text, 'top\na\nmid\nd\nc\n');
  assert.equal(buildResult(p, { 1: 'ours' }, {}).unresolved, 1);
});

test('where you are is said in words during a rebase or a bisect', () => {
  const head = 'a'.repeat(40);
  assert.equal(whereAt({ branch: 'main', head }), 'main');
  assert.equal(whereAt({ branch: null, head, state: 'rebase', rebase: { branch: 'feature/search' } }), 'Rebasing feature/search');
  assert.equal(whereAt({ branch: null, head, bisect: { startedFrom: 'main' } }), 'Bisecting main');
  assert.equal(whereAt({ branch: null, head, bisect: { startedFrom: head } }), 'Bisecting');
  assert.equal(whereAt({ branch: null, head }), 'detached at aaaaaaa');
  assert.equal(whereAt({ branch: null, head: null }), 'no commits yet');
});
