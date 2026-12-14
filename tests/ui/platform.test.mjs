import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keys, setPlatform, revealLabel, isMod, remembersIt } from '../../ui/src/platform.js';
import { parseAccelerator, matches, shellKeeps, installMenuShortcuts } from '../../ui/src/shortcuts.js';

test('shortcut hints stay Mac-style on macOS and become Ctrl+… elsewhere', () => {
  assert.equal(keys('⇧⌘P', 'macos'), '⇧⌘P');
  assert.equal(keys('⇧⌘P', 'windows'), 'Ctrl+Shift+P');
  assert.equal(keys('⌥⌘1 · ⌥⌘2 · ⌥⌘3', 'linux'), 'Ctrl+Alt+1 · Ctrl+Alt+2 · Ctrl+Alt+3');
  assert.equal(keys('⌘↩', 'windows'), 'Ctrl+Enter');
  assert.equal(keys('⇧↩', 'windows'), 'Shift+Enter');
  assert.equal(keys('⌘-click · ⇧-click · ⇧↑↓', 'windows'), 'Ctrl+click · Shift+click · Shift+↑↓');
  assert.equal(keys('⌃Tab · ⌃⇧Tab', 'linux'), 'Ctrl+Tab · Ctrl+Shift+Tab');
  assert.equal(keys('⌃` · ⌃⇧`', 'linux'), 'Ctrl+` · Ctrl+Shift+`');
  assert.equal(keys('⌥⇧⌘S', 'windows'), 'Ctrl+Alt+Shift+S');
  // The favorites: ⌃⌘ on a Mac, Ctrl+Shift elsewhere (as in menu.rs)
  assert.equal(keys('⌃⌘1 … ⌃⌘9', 'windows'), 'Ctrl+Shift+1 … Ctrl+Shift+9');
  assert.equal(keys('⌘0 · ⌘= · ⌘-', 'windows'), 'Ctrl+0 · Ctrl+= · Ctrl+-');
  assert.equal(keys('Esc', 'windows'), 'Esc');
  assert.equal(keys(null, 'windows'), null);
});

test('words follow the platform', () => {
  setPlatform('windows');
  assert.equal(revealLabel(), 'Show in Explorer');
  assert.equal(keys('⌘B'), 'Ctrl+B');
  assert.equal(isMod({ metaKey: true, ctrlKey: false }), false, 'the Windows key is not Ctrl');
  assert.equal(isMod({ metaKey: false, ctrlKey: true }), true);
  assert.match(remembersIt(), /Windows Credential Manager/);
  setPlatform('linux');
  assert.equal(revealLabel(), 'Show in Files');
  assert.match(remembersIt(), /credential helper/);
  setPlatform('darwin');
  assert.equal(revealLabel(), 'Show in Finder');
  assert.equal(keys('⌘B'), '⌘B');
  assert.equal(isMod({ metaKey: true, ctrlKey: false }), true);
});

const key = (k, code, mods = {}) => ({ key: k, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

test('menu accelerators match the keys pressed on Windows and Linux', () => {
  const push = parseAccelerator('CmdOrCtrl+Shift+P');
  assert.ok(matches(push, key('P', 'KeyP', { ctrlKey: true, shiftKey: true })));
  assert.ok(!matches(push, key('p', 'KeyP', { ctrlKey: true })), 'Shift is part of it');
  assert.ok(!matches(push, key('P', 'KeyP', { metaKey: true, shiftKey: true })), 'the Windows key is not Ctrl');
  // Letters follow the layout, like the menu bar: on AZERTY Ctrl+A is the key labelled A.
  const refresh = parseAccelerator('CmdOrCtrl+R');
  assert.ok(matches(refresh, key('r', 'KeyR', { ctrlKey: true })));
  // Digits by position, so Ctrl+Shift+1 still matches when the key says "!".
  assert.ok(matches(parseAccelerator('Ctrl+Shift+1'), key('!', 'Digit1', { ctrlKey: true, shiftKey: true })));
  assert.ok(matches(parseAccelerator('Ctrl+`'), key('`', 'Backquote', { ctrlKey: true })));
  assert.ok(matches(parseAccelerator('CmdOrCtrl+,'), key(',', 'Comma', { ctrlKey: true })));
  assert.ok(matches(parseAccelerator('CmdOrCtrl+='), key('=', 'Equal', { ctrlKey: true })));
  assert.ok(matches(parseAccelerator('CmdOrCtrl+-'), key('-', 'Minus', { ctrlKey: true })));
  assert.ok(matches(parseAccelerator('CmdOrCtrl+Enter'), key('Enter', 'Enter', { ctrlKey: true })));
  assert.ok(matches(parseAccelerator('Ctrl+Shift+Tab'), key('Tab', 'Tab', { ctrlKey: true, shiftKey: true })));
  assert.ok(matches(parseAccelerator('F11'), key('F11', 'F11')));
});

test('AltGr typing is never taken for a Ctrl+Alt shortcut', () => {
  // Polish AltGr+Z types ż, German AltGr+2 types ²: both arrive with Ctrl and Alt held.
  assert.ok(!matches(parseAccelerator('CmdOrCtrl+Alt+Z'), key('ż', 'KeyZ', { ctrlKey: true, altKey: true })));
  assert.ok(!matches(parseAccelerator('CmdOrCtrl+Alt+2'), key('²', 'Digit2', { ctrlKey: true, altKey: true })));
  assert.ok(matches(parseAccelerator('CmdOrCtrl+Alt+Z'), key('z', 'KeyZ', { ctrlKey: true, altKey: true })));
  assert.ok(matches(parseAccelerator('CmdOrCtrl+Alt+2'), key('2', 'Digit2', { ctrlKey: true, altKey: true })));
});

test('the built-in terminal keeps Ctrl and a letter; the rest still reach the menu', () => {
  const target = new EventTarget();
  const ran = [];
  installMenuShortcuts(
    [
      { id: 'refresh', accel: 'CmdOrCtrl+R' },
      { id: 'push', accel: 'CmdOrCtrl+Shift+P' },
      { id: 'toggle-terminal', accel: 'Ctrl+`' },
    ],
    (id) => ran.push(id),
    target,
  );
  const press = (k, code, mods, inTerminal) => {
    const e = new Event('keydown', { cancelable: true });
    Object.assign(e, key(k, code, mods));
    Object.defineProperty(e, 'target', { value: { closest: (sel) => (inTerminal && sel === '.xterm' ? {} : null) } });
    target.dispatchEvent(e);
    return e.defaultPrevented;
  };
  assert.equal(press('r', 'KeyR', { ctrlKey: true }, false), true);
  assert.equal(press('r', 'KeyR', { ctrlKey: true }, true), false, 'Ctrl+R searches the shell’s history');
  assert.equal(press('P', 'KeyP', { ctrlKey: true, shiftKey: true }, true), true);
  assert.equal(press('`', 'Backquote', { ctrlKey: true }, true), true);
  assert.equal(press('F5', 'F5', {}, false), true, 'F5 would reload the page');
  assert.equal(press('a', 'KeyA', {}, false), false);
  assert.deepEqual(ran, ['refresh', 'push', 'toggle-terminal']);
  assert.ok(shellKeeps(parseAccelerator('CmdOrCtrl+W')));
  assert.ok(!shellKeeps(parseAccelerator('CmdOrCtrl+Shift+W')));
});
