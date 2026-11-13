import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { computeLayout, WIP_HASH } from '../../ui/src/lib/graphLayout.js';
import { parseDiff, buildHunkPatch, buildLinesPatch, splitRows } from '../../ui/src/lib/diffParse.js';

const c = (hash, ...parents) => ({ hash, parents });

test('linear history stays in one lane', () => {
  const { rows, width } = computeLayout([c('c', 'b'), c('b', 'a'), c('a')]);
  assert.equal(width, 1);
  assert.deepEqual(rows.map((r) => r.col), [0, 0, 0]);
  assert.deepEqual(rows[2].parentEdges, []);
});

test('branch and merge use a second lane and converge', () => {
  // m merges f into b; f and b both come from a
  const { rows, width } = computeLayout([c('m', 'b', 'f'), c('f', 'a'), c('b', 'a'), c('a')]);
  assert.equal(width, 2);
  const [m, f, b, a] = rows;
  assert.equal(m.col, 0);
  assert.deepEqual(m.parentEdges.map((e) => e.to), [0, 1]);
  assert.equal(f.col, 1);
  assert.equal(b.col, 0);
  assert.equal(a.col, 0);
  // at `a`, lane 1 (from f) converges into lane 0
  assert.equal(a.before[1].hash, 'a');
  assert.equal(a.before[0].hash, 'a');
  assert.equal(m.isMerge, true);
});

test('two branch tips get separate lanes and colors', () => {
  const { rows } = computeLayout([c('x', 'a'), c('y', 'a'), c('a')]);
  assert.equal(rows[0].col, 0);
  assert.equal(rows[1].col, 1);
  assert.notEqual(rows[0].color, rows[1].color);
  assert.equal(rows[2].col, 0);
});

test('WIP row sits on top and connects dashed to HEAD', () => {
  const { rows, index } = computeLayout([c('other', 'a'), c('h', 'a'), c('a')], { wip: true, head: 'h' });
  assert.equal(rows[0].hash, WIP_HASH);
  assert.equal(rows[0].isWip, true);
  const h = rows[index.get('h')];
  assert.equal(h.col, rows[0].col);
  assert.equal(h.before[h.col].dashed, true);
});

const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const shIn = (cwd, input, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', input });

test('line-level staging and unstaging produce valid patches', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arbor-lines-'));
  try {
    sh(dir, 'init', '-q');
    sh(dir, 'config', 'user.name', 'T');
    sh(dir, 'config', 'user.email', 't@e.com');
    const orig = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
    fs.writeFileSync(path.join(dir, 'f.txt'), orig.join('\n') + '\n');
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-q', '-m', 'init');
    const mod = orig.slice();
    mod[2] = 'line 3 CHANGED';
    mod.splice(7, 0, 'inserted');
    fs.writeFileSync(path.join(dir, 'f.txt'), mod.join('\n') + '\n');

    const parsed = parseDiff(sh(dir, 'diff', '--', 'f.txt'));
    assert.equal(parsed.hunks.length, 1);
    assert.equal(parsed.adds, 2);
    assert.equal(parsed.dels, 1);
    const h = parsed.hunks[0];
    const insertedIdx = h.lines.findIndex((l) => l.type === '+' && l.text === 'inserted');
    shIn(dir, buildLinesPatch(parsed, 0, new Set([insertedIdx]), false), 'apply', '--cached', '-');
    const cached = sh(dir, 'diff', '--cached');
    assert.match(cached, /\+inserted/);
    assert.doesNotMatch(cached, /CHANGED/);

    // unstage just that line again
    const sp = parseDiff(cached);
    const idx = sp.hunks[0].lines.findIndex((l) => l.type === '+');
    shIn(dir, buildLinesPatch(sp, 0, new Set([idx]), true), 'apply', '--cached', '--reverse', '-');
    assert.equal(sh(dir, 'diff', '--cached'), '');

    // stage the "change" pair only (the - and + of line 3)
    const sel = new Set(h.lines.map((l, i) => (/line 3/.test(l.text) && l.type !== ' ' ? i : -1)).filter((i) => i >= 0));
    shIn(dir, buildLinesPatch(parsed, 0, sel, false), 'apply', '--cached', '-');
    const cached2 = sh(dir, 'diff', '--cached');
    assert.match(cached2, /\+line 3 CHANGED/);
    assert.doesNotMatch(cached2, /inserted/);

    // whole hunk discard from the working tree (reverse, not cached)
    const wt = parseDiff(sh(dir, 'diff', '--', 'f.txt'));
    shIn(dir, buildHunkPatch(wt, 0), 'apply', '--reverse', '-');
    assert.equal(sh(dir, 'diff'), '');

    const rows = splitRows(h);
    assert.ok(rows.some((r) => r.left && r.right && r.left.type === '-' && r.right.type === '+'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
