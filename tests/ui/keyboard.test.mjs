// What the arrow keys do in lists and menus (ui/src/lib/listKeys.js). The parts
// that need a page (focus, dialogs) are in scripts/webkit-probe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { menuKey, moveTo, typeTo } from '../../ui/src/lib/listKeys.js';

test('arrows, Home, End and pages stay inside the list', () => {
  assert.equal(moveTo('ArrowDown', -1, 5), 0);
  assert.equal(moveTo('ArrowUp', -1, 5), 4);
  assert.equal(moveTo('ArrowDown', 4, 5), 4);
  assert.equal(moveTo('ArrowUp', 0, 5), 0);
  assert.equal(moveTo('Home', 3, 5), 0);
  assert.equal(moveTo('End', 1, 5), 4);
  assert.equal(moveTo('PageDown', 1, 50, { page: 10 }), 11);
  assert.equal(moveTo('PageUp', 3, 50, { page: 10 }), 0);
  assert.equal(moveTo('ArrowDown', 0, 0), null);
  assert.equal(moveTo('x', 0, 5), null);
});

test('tabs move with left and right, not up and down', () => {
  assert.equal(moveTo('ArrowRight', 0, 3, { horizontal: true }), 1);
  assert.equal(moveTo('ArrowDown', 0, 3, { horizontal: true }), null);
});

test('typing finds a name, and the same letter again finds the next one', () => {
  const names = ['main', 'fix/date', 'feature/a', 'Fix/zoom'];
  assert.equal(typeTo(names, 0, 'f'), 1);
  assert.equal(typeTo(names, 1, 'f'), 2);
  assert.equal(typeTo(names, 2, 'ff'), 3);
  assert.equal(typeTo(names, 1, 'fix/z'), 3);
  assert.equal(typeTo(names, 0, 'q'), -1);
});

const MENU = [
  { label: 'Check out', id: 'co' },
  { type: 'separator' },
  { label: 'Reset', submenu: [{ label: 'Keep changes', id: 'soft' }, { label: 'Off', enabled: false }, { label: 'Discard', id: 'hard' }] },
  { label: 'Gone', id: 'gone', enabled: false },
  { label: 'Copy', id: 'copy' },
];

test('a menu skips lines and items that are off, and goes round', () => {
  assert.deepEqual(menuKey(MENU, [0], 'ArrowDown'), { path: [2] });
  assert.deepEqual(menuKey(MENU, [2], 'ArrowDown'), { path: [4] });
  assert.deepEqual(menuKey(MENU, [4], 'ArrowDown'), { path: [0] });
  assert.deepEqual(menuKey(MENU, [-1], 'ArrowUp'), { path: [4] });
  assert.deepEqual(menuKey(MENU, [2], 'Home'), { path: [0] });
  assert.deepEqual(menuKey(MENU, [0], 'End'), { path: [4] });
  assert.deepEqual(menuKey(MENU, [0], 'c'), { path: [4] });
});

test('a submenu can be entered, walked, used and left', () => {
  assert.deepEqual(menuKey(MENU, [2], 'ArrowRight'), { path: [2, 0] });
  assert.deepEqual(menuKey(MENU, [2], 'Enter'), { path: [2, 0] });
  assert.deepEqual(menuKey(MENU, [2, 0], 'ArrowDown'), { path: [2, 2] });
  assert.deepEqual(menuKey(MENU, [2, 2], 'Enter'), { pick: 'hard' });
  assert.deepEqual(menuKey(MENU, [2, 2], 'ArrowLeft'), { path: [2] });
  assert.deepEqual(menuKey(MENU, [2, 2], 'Escape'), { path: [2] });
  assert.equal(menuKey(MENU, [2], 'Escape'), null); // the pop-up closes itself
  assert.equal(menuKey(MENU, [3], 'Enter'), null);
});

const dir = new URL('../../ui/src/components/', import.meta.url);
const sources = readdirSync(dir).filter((f) => f.endsWith('.jsx')).map((f) => [f, readFileSync(new URL(f, dir), 'utf8')]);

test('every field that only has a placeholder also has a name', () => {
  for (const [file, src] of sources) {
    // one opening tag at a time; => inside a handler isn't its end
    for (const m of src.matchAll(/<(input|textarea)\b(?:=>|[^>])*>/g)) {
      if (!/placeholder=/.test(m[0]) || /aria-label|\bid=/.test(m[0])) continue;
      const before = src.slice(Math.max(0, m.index - 700), m.index);
      const inLabel = before.lastIndexOf('<label') > before.lastIndexOf('</label>');
      assert.ok(inLabel, `${file}: ${m[0].slice(0, 120)}`);
    }
  }
});

test('shortcuts in tooltips follow the system and the user’s own keys', () => {
  // (⌥-click is on the Mac's own window buttons)
  for (const [file, src] of sources) assert.doesNotMatch(src, /title="[^"]*[⌘⌃⌥⇧][^\s"-][^"]*"/, file);
});

test('every component a file draws is imported or defined in it (the bundler doesn’t say)', () => {
  for (const [file, src] of sources) {
    const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    for (const [, name] of code.matchAll(/<([A-Z]\w*)[\s/>]/g)) {
      const known = new RegExp(`(function|const|let|class)\\s+${name}\\b|import[^;]*\\b${name}\\b[^;]*from|[{,]\\s*(\\w+:\\s*)?${name}\\s*[,}=]`);
      assert.match(code, known, `${file} draws <${name}> without importing it`);
    }
  }
});
