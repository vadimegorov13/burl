// The keyboard as the app has it (docs/DESIGN.md, "From the keyboard"): the real
// list, menu and dialogs in a hidden WebKit view. What each key means is tested in
// tests/ui/keyboard.test.mjs; this checks where the focus is.

import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import KeyList from '../../ui/src/components/KeyList.jsx';
import UiHost from '../../ui/src/components/UiHost.jsx';
import Preferences from '../../ui/src/components/Preferences.jsx';
import { RebaseDialog } from '../../ui/src/components/Dialogs.jsx';
import { ui, subscribe } from '../../ui/src/ui.js';

const lines = [];
let ok = true;
function check(name, pass, detail) {
  ok = ok && !!pass;
  lines.push(`${pass ? 'ok  ' : 'FAIL'}  ${name}${detail != null && detail !== '' ? `  [${detail}]` : ''}`);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const key = async (k, o = {}) => {
  (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
  await wait(120);
};
const at = () => {
  const el = document.getElementById(document.activeElement.getAttribute('aria-activedescendant'));
  return el ? el.dataset.key || el.textContent : null;
};
const nameOf = (el) => el.getAttribute('aria-label') || document.getElementById((el.getAttribute('aria-labelledby') || '').split(' ')[0])?.textContent.trim();

const did = [];
let api;
function App() {
  const [names, setNames] = useState(['a.js', 'b.js', 'c.js']);
  const [prefs, setPrefs] = useState(false);
  api = { setPrefs };
  return (
    <>
      <KeyList label="Files" onExtend={(from, to) => did.push(`extend ${from} ${to}`)}>
        {names.map((n) => (
          <div key={n} role="option" data-key={n} onClick={() => did.push(`open ${n}`)} onContextMenu={() => did.push(`menu ${n}`)}>
            {n}
            <button
              data-space=""
              onClick={(e) => {
                e.stopPropagation();
                did.push(`stage ${n}`);
                setNames((l) => l.filter((x) => x !== n));
              }}
            >
              Stage
            </button>
          </div>
        ))}
      </KeyList>
      {prefs && <Preferences settings={{}} update={() => {}} accounts={[]} initialSection="general" onClose={() => setPrefs(false)} />}
      <UiHost />
    </>
  );
}

async function run() {
  createRoot($('#root')).render(<App />);
  await wait(150);
  const list = $('[data-list]');
  const buttons = () => $$('[data-list] button').map((b) => b.tabIndex).join();
  check('a list is one Tab stop', list.tabIndex === 0 && buttons() === '-1,-1,-1', buttons());
  list.focus();
  await wait(50);
  await key('ArrowDown');
  check('arrows move, and only that row’s buttons are Tab stops', at() === 'b.js' && buttons() === '-1,0,-1', `${at()} ${buttons()}`);
  await key('Enter');
  await key('F10', { shiftKey: true });
  check('Return opens and ⇧F10 shows the menu', did.join() === 'open b.js,menu b.js', did.join());
  await key(' ');
  check('Space stages, and the next file takes its place', did.at(-1) === 'stage b.js' && at() === 'c.js', `${did.at(-1)}, then ${at()}`);

  let picked = null;
  ui.menu([{ label: 'One', id: 'one' }, { label: 'More', submenu: [{ label: 'In', id: 'in' }, { label: 'Deep', id: 'deep' }] }], { x: 40, y: 40 }).then((id) => (picked = id));
  await wait(120);
  check('a menu takes the keyboard', document.activeElement.getAttribute('role') === 'menu');
  for (const k of ['ArrowDown', 'ArrowDown', 'ArrowRight', 'ArrowDown', 'Enter']) await key(k);
  check('a submenu’s item can be picked', picked === 'deep', picked);
  check('and the list has the keyboard back', document.activeElement === list && at() === 'c.js');

  api.setPrefs(true);
  await wait(200);
  const dialogs = () => $$('[role="dialog"]').map(nameOf).join();
  check('Settings has a name and takes the keyboard', dialogs() === 'Settings' && $('.prefs').contains(document.activeElement), dialogs());
  check('and nothing behind it can be reached', !!list.closest('[inert]'));
  const unnamed = $$('.prefs [role="switch"], .prefs [aria-haspopup="menu"]').filter((el) => !nameOf(el));
  check('every switch and dropdown in it has a name', $$('.prefs [role="switch"]').length > 0 && !unnamed.length, unnamed.length || '');

  let answer = 'none';
  ui.confirm({ title: 'Take it off the list?', message: 'Sure?', confirmLabel: 'Take off', danger: true }).then((a) => (answer = a));
  await wait(150);
  check('a question over it is on top', dialogs() === 'Settings,Take it off the list?' && !!$('.prefs').closest('[inert]') && $('.modal').contains(document.activeElement), dialogs());
  await key('Escape');
  await wait(100);
  check('one Esc closes only the top one', answer === false && dialogs() === 'Settings' && !$('.prefs').closest('[inert]'), dialogs());
  await key('Escape');
  await wait(100);
  check('the next closes Settings, and the list has the keyboard back', !dialogs() && !$('[inert]') && document.activeElement === list, document.activeElement.className);

  // ---- the rebase dialog: rows move with the pointer, and with the keyboard
  let steps = null;
  const words = ['one', 'two', 'three', 'four'];
  const commits = words.map((n, i) => ({ hash: String(i + 1).repeat(40), subject: n, body: '', message: n }));
  ui.custom(RebaseDialog, { commits, branch: 'main', pushedCount: 0 }).then((v) => (steps = v));
  await wait(150);
  const wordOf = (r) => words.find((n) => r.dataset.drag === commits[words.indexOf(n)].hash);
  const row = (n) => $$('.rb-row').find((r) => wordOf(r) === n);
  const order = () => $$('.rb-row').map(wordOf).join();
  const point = (el, part) => {
    const b = el.getBoundingClientRect();
    return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height * part) };
  };
  const mouse = (type, p) =>
    (document.elementFromPoint(p.x, p.y) || document.body).dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: p.x, clientY: p.y, button: 0, buttons: type === 'mouseup' ? 0 : 1, detail: 1 }),
    );
  const drag = async (from, to, part, letGo = true) => {
    const p = point(from, 0.5);
    mouse('mousedown', p);
    mouse('mousemove', { x: p.x + 8, y: p.y + 2 });
    mouse('mousemove', point(to, part));
    await wait(60);
    const line = $$('.drop-above, .drop-below').map((r) => `${r.classList.contains('drop-above') ? 'above' : 'below'} ${wordOf(r)}`).join();
    if (letGo) mouse('mouseup', point(to, part));
    else await key('Escape');
    await wait(120);
    return line;
  };
  const startButton = () => $('.modal .btn.primary');
  check('nothing to rebase until something changes', startButton().disabled && order() === 'one,two,three,four', order());
  let line = await drag(row('four'), row('one'), 0.2);
  check('a row dragged to the top lands there, and the line said so', order() === 'four,one,two,three' && line === 'above one', `${order()} ${line}`);
  line = await drag(row('four'), row('two'), 0.8);
  check('and down, below the row it was dropped on', order() === 'one,two,four,three' && line === 'below two', `${order()} ${line}`);
  await drag(row('one'), row('three'), 0.8, false);
  check('Esc while dragging moves nothing and keeps the dialog', order() === 'one,two,four,three' && !$('.drop-above, .drop-below'), order());
  row('three').click();
  await wait(60);
  await key('d');
  check('a letter picks what to do with the row', row('three').classList.contains('a-drop'));
  startButton().click();
  await wait(120);
  const said = (steps || []).map((s) => `${s.action} ${words[commits.findIndex((c) => c.hash === s.hash)]}`).join();
  check('and the steps start in that order', said === 'pick one,pick two,pick four,drop three', said);

  let toasts = [];
  subscribe((s) => (toasts = s.toasts));
  ui.toast('Kept while you read it', { timeout: 1500 });
  await wait(60);
  const t = $('.toast');
  check('messages are read out, and can be closed by name', $('.toasts').getAttribute('role') === 'status' && nameOf(t.querySelector('.icon-btn')) === 'Dismiss');
  t.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  await wait(2200);
  check('a message stays while the pointer is on it', toasts.length === 1 && !toasts[0].leaving);
  t.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
  await wait(3000);
  check('and leaves after', toasts.length === 0, toasts.length);
}

let started = null;
window.probe = {
  next: async () => {
    started = started || run().catch((e) => check(`stopped: ${e.message}`, false, String(e.stack).slice(0, 400)));
    await started;
    return { kind: 'done', ok, text: lines.join('\n') };
  },
};
