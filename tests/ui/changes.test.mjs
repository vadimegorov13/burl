// Staging and reading changes: selecting files, filtering, folders, and what changed within a line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { filterFiles, folderRows, keepSelected, nextFile, selectFile } from '../../ui/src/lib/fileList.js';
import { hunkMarks, markHtml, wordRanges } from '../../ui/src/lib/wordDiff.js';

const order = ['a', 'b', 'c', 'd', 'e'];

test('a click selects one, ⌘ adds and removes, ⇧ takes everything between', () => {
  let s = selectFile(null, order, 'b');
  assert.deepEqual(s, { paths: ['b'], anchor: 'b' });
  s = selectFile(s, order, 'd', { range: true });
  assert.deepEqual(s.paths, ['b', 'c', 'd']);
  // a second ⇧-click goes from the same place, also the other way
  assert.deepEqual(selectFile(s, order, 'a', { range: true }).paths, ['a', 'b']);
  s = selectFile(s, order, 'c', { toggle: true });
  assert.deepEqual(s.paths, ['b', 'd']);
  assert.equal(selectFile({ paths: ['b'], anchor: 'b' }, order, 'b', { toggle: true }), null);
});

test('with a filter on, a range only takes files that show', () => {
  const shown = filterFiles(order.map((p) => ({ path: `${p === 'c' ? 'docs' : 'src'}/${p}` })), 'SRC').map((f) => f.path);
  assert.deepEqual(selectFile({ paths: ['src/b'], anchor: 'src/b' }, shown, 'src/d', { range: true }).paths, ['src/b', 'src/d']);
});

test('the filter wants every word, in any order', () => {
  const files = [{ path: 'src/api/user.js' }, { path: 'src/user/view.js' }, { path: 'docs/api.md' }];
  assert.deepEqual(filterFiles(files, 'user api').map((f) => f.path), ['src/api/user.js']);
  assert.equal(filterFiles(files, '  '), files);
});

test('staged files leave the selection', () => {
  const s = { paths: ['a', 'b'], anchor: 'a' };
  assert.equal(keepSelected(s, order), s);
  assert.deepEqual(keepSelected(s, ['b', 'c']), { paths: ['b'], anchor: 'b' });
  assert.equal(keepSelected(s, ['c']), null);
});

test('after staging, the next file is up, or the one before at the end', () => {
  assert.equal(nextFile(order, ['a', 'c', 'd', 'e'], 'b'), 'c');
  assert.equal(nextFile(order, ['a', 'e'], 'b'), 'e'); // c and d went too
  assert.equal(nextFile(order, ['a', 'b', 'c', 'd'], 'e'), 'd');
  assert.equal(nextFile(['a'], [], 'a'), null);
});

test('as folders: single folders share a row, and a folded one hides its files', () => {
  const files = ['src/ui/a.js', 'src/ui/b.js', 'src/core/deep/c.js', 'top.md'].map((path) => ({ path }));
  const show = (rows) => rows.map((r) => `${'  '.repeat(r.depth)}${r.file ? r.file.path.split('/').pop() : `${r.name} (${r.files.length})`}`);
  assert.deepEqual(show(folderRows(files)), ['src (3)', '  core/deep (1)', '    c.js', '  ui (2)', '    a.js', '    b.js', 'top.md']);
  assert.deepEqual(show(folderRows(files, new Set(['src/ui']))), ['src (3)', '  core/deep (1)', '    c.js', '  ui (2)', 'top.md']);
});

test('2,000 files are filtered, put in folders and selected in no time', () => {
  const files = Array.from({ length: 2000 }, (_, i) => ({ path: `packages/p${i % 40}/src/file-${i}.js` }));
  const t = performance.now();
  const paths = filterFiles(files, 'p1 file').map((f) => f.path);
  folderRows(files);
  const all = selectFile(selectFile(null, files.map((f) => f.path), files[0].path), files.map((f) => f.path), files[1999].path, { range: true });
  keepSelected(all, paths);
  assert.equal(all.paths.length, 2000);
  assert.ok(performance.now() - t < 100, `${performance.now() - t} ms`);
});

const parts = (text, ranges) => ranges.map(([a, b]) => text.slice(a, b));

test('only the words that changed are marked', () => {
  const [a, b] = ['const limit = 30;', 'const limit = 45;'];
  const r = wordRanges(a, b);
  assert.deepEqual(parts(a, r.a), ['30']);
  assert.deepEqual(parts(b, r.b), ['45']);
  const added = wordRanges('go(a);', 'go(a, b);');
  assert.deepEqual([added.a, parts('go(a, b);', added.b)], [[], [', b']]);
});

test('accents and emoji are never cut in half', () => {
  const [a, b] = ['le café 👍 ok', 'le cafe\u0301s 👎 ok'];
  const r = wordRanges(a, b);
  assert.deepEqual(parts(a, r.a), ['café', '👍']);
  assert.deepEqual(parts(b, r.b), ['cafe\u0301s', '👎']);
});

const L = (type, text) => ({ type, text });

test('lines are paired in order, and left alone when they have little in common', () => {
  const m = hunkMarks([L(' ', 'x'), L('-', 'let a = one(1);'), L('-', 'gone entirely'), L('+', 'let a = one(2);'), L('+', 'return new Map();'), L(' ', 'y')]);
  assert.deepEqual([...m.keys()], [1, 3]);
  // a change that only adds has nothing to compare with
  assert.equal(hunkMarks([L('+', 'a'), L(' ', 'b'), L('-', 'a')]).size, 0);
});

test('a line put in between doesn’t throw the pairing off', () => {
  const m = hunkMarks([L('-', 'q = q.toLowerCase();'), L('-', 'return all.filter(has(q));'), L('+', 'q = q.trim().toLowerCase();'), L('+', 'if (!q) return all;'), L('+', 'return all.filter(has(q) || near(q));')]);
  assert.deepEqual([...m.keys()], [2, 4]);
});

test('very long lines and hunks are skipped', () => {
  const long = 'word '.repeat(300);
  assert.equal(hunkMarks([L('-', long), L('+', `${long}x`)]).size, 0);
  assert.equal(hunkMarks(Array.from({ length: 401 }, (_, i) => L(i % 2 ? '+' : '-', `line ${i}`))).size, 0);
});

test('marks go into coloured code by its text, across tags and entities', () => {
  assert.equal(markHtml('a &lt; <span class="n">30</span>;', [[4, 6]]), 'a &lt; <span class="n"><mark>30</mark></span>;');
  assert.equal(markHtml('<b>ab</b>cd', [[1, 3]]), '<b>a<mark>b</mark></b><mark>c</mark>d');
  assert.equal(markHtml('x &amp;&amp; y', [[2, 4]]), 'x <mark>&amp;&amp;</mark> y');
  assert.equal(markHtml('plain', []), 'plain');
});
