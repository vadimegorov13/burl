import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keys, setPlatform, setHintMap, inBrackets, plainKeys } from '../../ui/src/platform.js';
import { keyCaps, showKeys, canonical, hintMap, readShortcut, reservedFor, conflictWith, overridesOf, installMenuShortcuts } from '../../ui/src/shortcuts.js';

const OSES = ['macos', 'windows', 'linux'];

test('a shortcut shows as its key caps on each system', () => {
  assert.deepEqual(keyCaps('CmdOrCtrl+Shift+F', 'macos'), ['⇧', '⌘', 'F']);
  assert.deepEqual(keyCaps('CmdOrCtrl+Shift+F', 'windows'), ['Ctrl', 'Shift', 'F']);
  assert.deepEqual(keyCaps('CmdOrCtrl+Shift+Alt+S', 'macos'), ['⌥', '⇧', '⌘', 'S']);
  assert.deepEqual(keyCaps('Cmd+Ctrl+1', 'macos'), ['⌃', '⌘', '1']);
  assert.deepEqual(keyCaps('CmdOrCtrl+Enter', 'linux'), ['Ctrl', 'Enter']);
  assert.deepEqual(keyCaps('CmdOrCtrl+Up', 'macos'), ['⌘', '↑']);
  assert.deepEqual(keyCaps('F11', 'windows'), ['F11']);
  assert.deepEqual(keyCaps(null, 'macos'), []);
});

// Hints in the code are written as these defaults; the swap in keys() only finds
// them if a shortcut prints exactly like its hint, on every system.
test('every kind of built-in shortcut prints like its hint', () => {
  const pairs = [
    ['CmdOrCtrl+Shift+F', '⇧⌘F'],
    ['CmdOrCtrl+Alt+N', '⌥⌘N'],
    ['CmdOrCtrl+Enter', '⌘↩'],
    ['Ctrl+`', '⌃`'],
    ['Ctrl+Shift+`', '⌃⇧`'],
    ['CmdOrCtrl+Shift+Alt+S', '⌥⇧⌘S'],
    ['CmdOrCtrl+=', '⌘='],
    ['CmdOrCtrl+-', '⌘-'],
    ['Ctrl+Tab', '⌃Tab'],
    ['Ctrl+Shift+Tab', '⌃⇧Tab'],
    ['CmdOrCtrl+P', '⌘P'],
  ];
  for (const os of OSES) for (const [accel, hint] of pairs) assert.equal(showKeys(accel, os), keys(hint, os), `${accel} on ${os}`);
  // Settings and the favorites differ by system in menu.rs, and still match the hint
  assert.equal(showKeys('CmdOrCtrl+,', 'macos'), keys('⌘,', 'macos'));
  assert.equal(showKeys('Ctrl+,', 'windows'), keys('⌘,', 'windows'));
  assert.equal(showKeys('Cmd+Ctrl+1', 'macos'), keys('⌃⌘1', 'macos'));
  assert.equal(showKeys('Ctrl+Shift+1', 'linux'), keys('⌃⌘1', 'linux'));
});

test('hints show the shortcut chosen in Settings, or nothing when it was removed', () => {
  setPlatform('macos');
  const list = [
    { id: 'fetch', default: 'CmdOrCtrl+Shift+F', accel: 'CmdOrCtrl+K' },
    { id: 'push', default: 'CmdOrCtrl+Shift+P', accel: null },
    { id: 'pull', default: 'CmdOrCtrl+Shift+L', accel: 'CmdOrCtrl+Shift+L' },
    { id: 'stash-message', default: null, accel: 'CmdOrCtrl+Alt+M' },
  ];
  setHintMap(hintMap(list, 'macos'));
  try {
    assert.equal(keys('⇧⌘F'), '⌘K');
    assert.equal(keys('⇧⌘P'), '');
    assert.equal(keys('⇧⌘L'), '⇧⌘L');
    assert.equal(keys('⇧⌘F · ⇧⌘L · ⇧⌘P'), '⌘K · ⇧⌘L');
    assert.equal(inBrackets('⇧⌘F'), ' (⌘K)');
    assert.equal(inBrackets('⇧⌘P'), '');
    assert.equal(keys('⌘-click to add'), '⌘-click to add');
    // keys that can't be changed are never swapped
    assert.equal(plainKeys('⇧⌘F'), '⇧⌘F');
  } finally {
    setHintMap(null);
  }
  setPlatform('windows');
  setHintMap(hintMap(list, 'windows'));
  try {
    assert.equal(keys('⇧⌘F'), 'Ctrl+K');
    assert.equal(inBrackets('⇧⌘P'), '');
  } finally {
    setHintMap(null);
    setPlatform('macos');
  }
});

const ev = (o) => ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key: '', code: '', ...o });

test('pressing keys in Settings gives a shortcut, or says why not', () => {
  assert.deepEqual(readShortcut(ev({ metaKey: true, shiftKey: true, key: 'K', code: 'KeyK' }), 'macos'), { accel: 'CmdOrCtrl+Shift+K' });
  // ⌥ changes the character a Mac types; the key is still A
  assert.deepEqual(readShortcut(ev({ metaKey: true, altKey: true, key: 'å', code: 'KeyA' }), 'macos'), { accel: 'CmdOrCtrl+Alt+A' });
  // letters follow the keyboard layout (an AZERTY A is KeyQ)
  assert.deepEqual(readShortcut(ev({ metaKey: true, key: 'a', code: 'KeyQ' }), 'macos'), { accel: 'CmdOrCtrl+A' });
  assert.deepEqual(readShortcut(ev({ ctrlKey: true, key: '`', code: 'Backquote' }), 'macos'), { accel: 'Ctrl+`' });
  assert.deepEqual(readShortcut(ev({ ctrlKey: true, shiftKey: true, key: 'K', code: 'KeyK' }), 'windows'), { accel: 'CmdOrCtrl+Shift+K' });
  assert.deepEqual(readShortcut(ev({ metaKey: true, key: 'ArrowUp', code: 'ArrowUp' }), 'macos'), { accel: 'CmdOrCtrl+Up' });
  assert.deepEqual(readShortcut(ev({ key: 'F5', code: 'F5' }), 'linux'), { accel: 'F5' });
  assert.deepEqual(readShortcut(ev({ metaKey: true, key: 'Backspace', code: 'Backspace' }), 'macos'), { accel: 'CmdOrCtrl+Backspace' });
  // held modifiers show while they're held
  assert.deepEqual(readShortcut(ev({ metaKey: true, shiftKey: true, key: 'Shift', code: 'ShiftLeft' }), 'macos'), { held: 'CmdOrCtrl+Shift' });
  assert.deepEqual(readShortcut(ev({ key: 'Meta', code: 'MetaLeft' }), 'macos'), { held: '' });
  // on their own: Esc cancels, Backspace or Delete removes the shortcut
  assert.deepEqual(readShortcut(ev({ key: 'Escape', code: 'Escape' }), 'macos'), { cancel: true });
  assert.deepEqual(readShortcut(ev({ key: 'Delete', code: 'Delete' }), 'windows'), { remove: true });
  // keys that would type, or belong to the system
  assert.match(readShortcut(ev({ key: 'k', code: 'KeyK' }), 'macos').error, /Hold ⌘, ⌃ or ⌥ too/);
  assert.match(readShortcut(ev({ shiftKey: true, key: 'K', code: 'KeyK' }), 'windows').error, /Hold Ctrl or Alt too/);
  assert.match(readShortcut(ev({ metaKey: true, key: 'k', code: 'KeyK' }), 'windows').error, /Windows key/);
  assert.match(readShortcut(ev({ metaKey: true, key: 'k', code: 'KeyK' }), 'linux').error, /Super key/);
  assert.match(readShortcut(ev({ metaKey: true, key: '1', code: 'Numpad1' }), 'macos').error, /can’t be part/);
});

test('the system’s own keys can’t be taken, and a clash names the other item', () => {
  assert.equal(reservedFor('CmdOrCtrl+C', 'macos'), 'Copy');
  assert.equal(reservedFor('Cmd+C', 'macos'), 'Copy');
  assert.equal(reservedFor('CmdOrCtrl+Q', 'macos'), 'Quit Burl');
  assert.equal(reservedFor('CmdOrCtrl+Y', 'macos'), null);
  assert.equal(reservedFor('CmdOrCtrl+Y', 'windows'), 'Redo');
  assert.equal(reservedFor('Alt+Left', 'linux'), 'Back');
  const list = [
    { id: 'fetch', label: 'Fetch All', accel: 'CmdOrCtrl+Shift+F' },
    { id: 'push', label: 'Push', accel: null },
  ];
  assert.equal(conflictWith(list, 'push', 'Shift+CmdOrCtrl+F', 'macos').id, 'fetch');
  assert.equal(conflictWith(list, 'fetch', 'CmdOrCtrl+Shift+F', 'macos'), null);
  assert.equal(conflictWith(list, 'push', 'CmdOrCtrl+F', 'macos'), null);
  // ⌘ and ⌃ are different keys on a Mac, the same Ctrl elsewhere
  assert.notEqual(canonical('Ctrl+K', 'macos'), canonical('CmdOrCtrl+K', 'macos'));
  assert.equal(canonical('Ctrl+K', 'windows'), canonical('CmdOrCtrl+K', 'windows'));
});

test('only what differs from Burl’s own is saved', () => {
  const list = [
    { id: 'a', default: 'CmdOrCtrl+A', accel: 'CmdOrCtrl+A' },
    { id: 'b', default: 'CmdOrCtrl+B', accel: 'CmdOrCtrl+K' },
    { id: 'c', default: 'CmdOrCtrl+C', accel: null },
    { id: 'd', default: null, accel: 'F6' },
    { id: 'e', default: null, accel: null },
  ];
  assert.deepEqual(overridesOf(list), { b: 'CmdOrCtrl+K', c: '', d: 'F6' });
});

test('the interface’s matcher follows changed shortcuts, and waits while Settings listens', () => {
  const ran = [];
  const handlers = [];
  const target = { addEventListener: (t, f) => handlers.push(f), removeEventListener() {} };
  let list = [{ id: 'fetch', accel: 'CmdOrCtrl+Shift+F' }];
  let paused = false;
  installMenuShortcuts(() => list, (id) => ran.push(id), target, () => paused);
  const press = (o) => handlers[0]({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, preventDefault() {}, stopPropagation() {}, target: null, ...o });
  press({ ctrlKey: true, shiftKey: true, key: 'F', code: 'KeyF' });
  list = [{ id: 'fetch', accel: 'CmdOrCtrl+K' }];
  press({ ctrlKey: true, shiftKey: true, key: 'F', code: 'KeyF' });
  press({ ctrlKey: true, key: 'k', code: 'KeyK' });
  paused = true;
  press({ ctrlKey: true, key: 'k', code: 'KeyK' });
  assert.deepEqual(ran, ['fetch', 'fetch']);
});
