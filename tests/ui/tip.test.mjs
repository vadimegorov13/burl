import test from 'node:test';
import assert from 'node:assert/strict';
import { placeTip, splitHint } from '../../ui/src/lib/tip.js';

test('a tooltip’s shortcut is told apart from its words', () => {
  assert.deepEqual(splitHint('Fetch (⇧⌘F)'), { text: 'Fetch', hint: '⇧⌘F' });
  assert.deepEqual(splitHint('New branch (Ctrl+B)'), { text: 'New branch', hint: 'Ctrl+B' });
  assert.deepEqual(splitHint('Hide details (⇧⌘J) · click any commit to bring them back'), { text: 'Hide details · click any commit to bring them back', hint: '⇧⌘J' });
  for (const plain of ['Hide in the graph (right-click for Solo)', 'More', 'main → origin/main\nDouble-click']) assert.deepEqual(splitHint(plain), { text: plain, hint: '' });
});

test('a tooltip stays in the window and grows from its button', () => {
  const win = { w: 1000, h: 600 };
  const box = (left, top, width = 24, height = 24) => ({ left, top, width, height, right: left + width, bottom: top + height });
  assert.deepEqual(placeTip(box(500, 100), 100, 26, win), { left: 462, top: 130, origin: '50px 0' });
  assert.deepEqual(placeTip(box(970, 100), 100, 26, win), { left: 892, top: 130, origin: '90px 0' });
  assert.deepEqual(placeTip(box(2, 100), 100, 26, win), { left: 8, top: 130, origin: '6px 0' });
  assert.deepEqual(placeTip(box(500, 570), 100, 26, win), { left: 462, top: 538, origin: '50px 100%' }, 'no room below');
});
