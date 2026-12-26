// Motion (docs/DESIGN.md): which commits count as new, how messages come and
// go, and that the stylesheet keeps to the shared timings.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TINT_MS, addFresh, newCommits } from '../../ui/src/lib/newCommits.js';
import { LEAVE_MS, SLOW_MS, EASE_OUT, scrollBehavior } from '../../ui/src/lib/motion.js';
import { subscribe, dismissToast, ui } from '../../ui/src/ui.js';

const css = fs.readFileSync(new URL('../../ui/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const commits = (s) => [...s].map((hash) => ({ hash }));

test('new commits: what arrived above or among the known ones, not older history', () => {
  assert.deepEqual(newCommits(commits('cba'), commits('edcba')), ['e', 'd'], 'a pull');
  assert.deepEqual(newCommits(commits('cba'), commits('cxba')), ['x'], 'another branch, in between');
  assert.deepEqual(newCommits(commits('cba'), commits('cba')), [], 'nothing changed');
  assert.deepEqual(newCommits(commits('cba'), commits('cbazy')), [], 'more history below');
  assert.deepEqual(newCommits(commits('cba'), commits('dbazy')), ['d'], 'one amended, more history below');
  assert.deepEqual(newCommits(commits('cba'), commits('ba')), [], 'one undone');
  assert.deepEqual(newCommits([], commits('cba')), [], 'a first load');
  assert.deepEqual(newCommits(commits('cba'), commits('zyx')), [], 'nothing shared');
});

test('commits from a moment ago keep their own time; finished ones are dropped', () => {
  const a = addFresh(new Map(), ['a'], 1000);
  const b = addFresh(a, ['b'], 1500);
  assert.deepEqual([...b], [['a', 1000], ['b', 1500]]);
  assert.deepEqual([...addFresh(b, ['c'], 1000 + TINT_MS)], [['b', 1500], ['c', 1000 + TINT_MS]]);
});

test('messages: work turns into its result in place, and leaving takes a moment', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let toasts = [];
  const off = subscribe((s) => (toasts = s.toasts));
  const p = ui.progress('Pull…');
  p.update('Receiving objects');
  const { id } = toasts[0];
  p.done('Pulled');
  p.update('a late line');
  assert.equal(toasts.length, 1);
  assert.deepEqual({ ...toasts[0] }, { message: 'Pulled', kind: 'success', detail: '', timeout: 0, settled: true, id });
  t.mock.timers.tick(3000);
  assert.equal(toasts[0].leaving, true, 'fading');
  dismissToast(id); // clicking × while it fades changes nothing
  t.mock.timers.tick(LEAVE_MS);
  assert.equal(toasts.length, 0);
  off();
});

test('without a browser saying otherwise, scrolling is smooth', () => {
  assert.equal(scrollBehavior(), 'smooth');
  globalThis.matchMedia = () => ({ matches: true });
  assert.equal(scrollBehavior(), 'auto');
  delete globalThis.matchMedia;
});

test('the stylesheet and the script use the same timings', () => {
  assert.ok(css.includes(`--ease-out: ${EASE_OUT};`));
  assert.ok(css.includes(`--t-base: ${LEAVE_MS}ms;`));
  assert.ok(css.includes(`--t-slow: ${SLOW_MS}ms;`));
  assert.ok(css.includes(`animation: fresh ${TINT_MS / 1000}s`));
});

test('no slow starts, no "all", and shared durations for every transition', () => {
  for (const [, v] of css.matchAll(/\btransition:\s*([^;]+);/g)) {
    assert.doesNotMatch(v, /\ball\b|ease-in\b/, v);
    if (v !== 'none') assert.match(v, /var\(--t-/, `use a --t-* duration: ${v}`);
  }
  for (const [, v] of css.matchAll(/\banimation:\s*([^;]+);/g)) assert.doesNotMatch(v, /ease-in\b/, v);
});

test('“reduce motion” turns every entrance that moves into a fade, and stops moving transitions', () => {
  const at = css.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(at > 0);
  const less = css.slice(at);
  const rest = css.slice(0, at);
  const listed = less.match(/^([^{]*\{)([^{]*)\{\s*animation-name: fade;/)[2].split(',').map((s) => s.trim());
  const moves = new Set([...rest.matchAll(/@keyframes ([\w-]+) \{([^@]*?)\n\}/g)].filter(([, n, body]) => n !== 'spin' && /transform/.test(body)).map(([, n]) => n));
  assert.deepEqual([...moves].sort(), ['arrive', 'menu-in', 'pop', 'rise', 'settle']);
  for (const [, sel, body] of rest.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const anim = (body.match(/\banimation:\s*([\w-]+)/) || [])[1];
    if (moves.has(anim)) assert.ok(listed.includes(sel.trim()), `${sel.trim()} still moves`);
    if (/transition:[^;]*\btransform\b/.test(body)) {
      for (const one of sel.split(',')) assert.ok(less.includes(one.trim()), `${one.trim()} still moves`);
    }
  }
});
