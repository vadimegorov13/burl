// The drag wiring as the app has it: the real Sidebar and Graph (their
// data-drag / data-drop / data-spring keys), the drag hook RepoView installs,
// and the real rules (ui/src/lib/refDrop.js), on a made-up repository in a
// hidden WebKit view. Drops are recorded instead of run: there is no git here,
// so the menus and what they run are covered by tests/ui/refdrop.test.mjs and
// src-tauri/tests/git.rs. docs/DRAG_AND_DROP.md.

import React, { useCallback, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import Sidebar from '../../ui/src/components/Sidebar.jsx';
import Graph from '../../ui/src/components/Graph.jsx';
import { useRefDrag } from '../../ui/src/components/RepoView.jsx';
import { MenuList } from '../../ui/src/components/Dropdown.jsx';
import { computeLayout } from '../../ui/src/lib/graphLayout.js';
import { buildRefMap } from '../../ui/src/lib/refs.js';
import { sourceFromKey, targetFromKey, dropMenu, menuInfo } from '../../ui/src/lib/refDrop.js';
import { hostFor } from '../../ui/src/lib/hosting.js';

const lines = [];
let ok = true;
function check(name, pass, detail) {
  ok = ok && !!pass;
  lines.push(`${pass ? 'ok  ' : 'FAIL'}  ${name}${detail != null && detail !== '' ? `  [${detail}]` : ''}`);
}
// A turn of the event loop that a hidden page doesn't throttle (unlike chained timers).
const settle = async (n = 3) => {
  for (let i = 0; i < n; i++) {
    await new Promise((r) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => r();
      ch.port2.postMessage(0);
    });
  }
};
const $ = (s) => document.querySelector(s);
const at = (el) => {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
};
function fire(type, p, opts = {}) {
  const target = document.elementFromPoint(p.x, p.y) || document.body;
  const down = type === 'mousedown' || type === 'mousemove' ? 1 : 0;
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: p.x, clientY: p.y, button: 0, buttons: down, detail: 1, ...opts });
  target.dispatchEvent(e);
  return e;
}
function release(p) {
  fire('mouseup', p);
  fire('click', p);
}
function startDrag(el) {
  const p = at(el);
  fire('mousedown', p);
  fire('mousemove', { x: p.x + 8, y: p.y + 2 });
}
const key = (k) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const lit = () => [...document.querySelectorAll('.drop-here')];
const hint = () => ($('.drag-image-hint') ? $('.drag-image-hint').textContent : null);
// Moves over `el`; `one`: exactly `expect` (by default el itself) is lit.
const over = (el, expect = el) => {
  fire('mousemove', at(el));
  const l = lit();
  return { one: l.length === 1 && l[0] === expect, hint: hint(), lit: l.map((e) => e.getAttribute('data-drop') || e.tagName.toLowerCase()).join(',') || 'nothing' };
};
// React-controlled fields change through their input event.
function setField(el, value) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

const hx = (s) => s.padEnd(40, '0');
const C = { main: hx('a1'), login: hx('b2'), base: hx('c3'), top: hx('d4'), first: hx('e5') };
const commit = (hash, parents, subject) => ({ hash, parents, subject, author: 'Test', email: 't@example.com', time: 1700000000, body: '' });
const local = (name, hash, upstream = null, isHead = false) => ({ name, hash, upstream, isHead, ahead: 0, behind: 0, gone: false });
const snap = {
  root: '/repo',
  head: C.main,
  branch: 'main',
  upstream: 'origin/main',
  ahead: 0,
  behind: 0,
  commits: [commit(C.main, [C.base], 'on main'), commit(C.login, [C.base], 'log in'), commit(C.base, [C.first], 'base'), commit(C.top, [C.first], 'top'), commit(C.first, [], 'first')],
  refs: {
    local: [local('main', C.main, 'origin/main', true), local('feature/login', C.login), local('top', C.top)],
    remote: [
      { name: 'origin/main', remote: 'origin', short: 'main', hash: C.main },
      { name: 'origin/feature/login', remote: 'origin', short: 'feature/login', hash: C.base },
    ],
    tags: [{ name: 'v1.0', hash: C.base, annotated: false }],
  },
  remotes: ['origin'],
  remoteUrls: { origin: 'git@github.com:me/app.git' },
  status: { staged: [], unstaged: [], conflicted: [] },
  stashes: [],
  worktrees: [],
  submodules: [],
  lfs: { used: false, patterns: [] },
  bisect: null,
  state: null,
  rebase: null,
  limit: 1500,
  more: false,
  filtered: false,
};

const dropped = [];
const actions = new Proxy(
  { graphFilter: () => ({ hide: [], solo: [] }), dropRef: (S, T, point) => dropped.push({ S, T, point }) },
  { get: (t, k) => (k in t ? t[k] : () => null) },
);

function Harness() {
  const ref = useRef(null);
  const getSnap = useCallback(() => snap, []);
  useRefDrag(ref, true, getSnap, actions, '/repo');
  const noop = () => {};
  const sel = { type: 'commit', hash: C.main };
  return (
    <div className="repo" ref={ref}>
      <div className="repo-main">
        <Sidebar width={240} snap={snap} actions={actions} selection={sel} onSelectCommit={noop} colorOf={() => null} />
        <div className="center">
          <div className="center-main">
            <Graph
              snap={snap}
              layout={computeLayout(snap.commits, { wip: false, head: snap.head })}
              refMap={buildRefMap(snap)}
              selection={sel}
              onSelectCommit={noop}
              onSelectCommits={noop}
              onSelectWip={noop}
              actions={actions}
              scrollTarget={null}
              onLoadMore={noop}
              hidden={false}
              settings={{}}
              updateSettings={noop}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

async function run() {
  flushSync(() => createRoot($('#root')).render(<Harness />));
  await settle();

  const sb = (k) => $(`.sidebar [data-drag="${k}"]`);
  const pill = (k) => $(`.graph .ref-pill[data-drag="${k}"]`);
  const row = (h) => $(`.graph [data-drop="commit:${h}"]`);
  const msg = (h) => row(h).querySelector('.g-msg');
  check('the sidebar and the graph carry their keys', sb('local:feature/login') && sb('local:main') && sb('remote:origin/feature/login') && pill('local:main') && pill('local:top') && row(C.top) && $('[data-drop="section:local"]') && $('[data-drop="section:tags"]') && $('[data-drop="section:worktrees"]') && $('[data-drop="remote-host:origin"]') && $('[data-drop="folder:feature"]'));
  check('a local pill and its remote twin at the same commit drag as the local branch', pill('local:main') && !$('.graph [data-drag="remote:origin/main"]'));
  check('the pill tooltip says what dragging does', /drag onto a branch, a remote or a commit for more$/.test(pill('local:main').title), pill('local:main').title.split('\n').pop());
  check('the collapsed Tags header springs open; the open Local header doesn’t', $('[data-drop="section:tags"]').dataset.spring === 'section:tags' && !$('[data-drop="section:local"]').dataset.spring);

  // ---------------------------------------------------------------- a local branch from the sidebar
  startDrag(sb('local:feature/login'));
  check('dragging a sidebar row starts a drag of that branch', document.body.classList.contains('ref-dragging') && $('.drag-image-label').textContent === 'feature/login');
  check('its row and its graph pill both dim', sb('local:feature/login').classList.contains('drag-source') && pill('local:feature/login').classList.contains('drag-source'));
  let o = over(pill('local:main'));
  check('onto the main pill in the graph', o.one && o.hint === 'Merge into main · hold ⌥ to merge at once', `${o.lit}; “${o.hint}”`);
  o = over(sb('local:main'));
  check('onto the main row in the sidebar', o.one && o.hint === 'Merge into main · hold ⌥ to merge at once', `${o.lit}; “${o.hint}”`);
  o = over($('[data-drop="remote-host:origin"]'));
  check('onto the origin row', o.one && o.hint === 'Push to origin…', `${o.lit}; “${o.hint}”`);
  o = over($('[data-drop="section:local"]'));
  check('onto the Local header', o.one && o.hint === 'New branch…', `${o.lit}; “${o.hint}”`);
  o = over($('[data-drop="folder:feature"]'));
  check('not onto the folder it is already in', o.lit === 'nothing' && $('.drag-image').classList.contains('none'), o.lit);
  o = over(msg(C.top), row(C.top));
  check('onto another commit’s row (outside its pills)', o.one && o.hint === 'Move feature/login here…', `${o.lit}; “${o.hint}”`);
  o = over(msg(C.login));
  check('not onto the commit it already points at', o.lit === 'nothing', o.lit);
  o = over(pill('local:top'));
  check('a pill in a commit row wins over the row', o.one && o.hint === 'Merge into top · hold ⌥ to merge at once', `${o.lit}; “${o.hint}”`);
  o = over(pill('local:main'));
  const target = at(pill('local:main'));
  release(target);
  await settle();
  const d = dropped[0];
  check(
    'a drop hands the branch, the target and the point to actions.dropRef',
    dropped.length === 1 && d.S.key === 'local:feature/login' && d.T.key === 'local:main' && d.point.x === target.x && d.point.y === target.y,
    d ? `${d.S.key} → ${d.T.key} at ${d.point.x},${d.point.y}` : 'not called',
  );
  check('and leaves nothing behind', !$('.drag-image') && lit().length === 0 && !$('.drag-source') && !document.body.classList.contains('ref-dragging'));

  // ---------------------------------------------------------------- a graph pill, onto a sidebar row
  startDrag(pill('local:main'));
  o = over(sb('local:top'));
  check('a graph pill dragged onto a sidebar row', o.one && o.hint === 'Merge into top · hold ⌥ to merge at once', `${o.lit}; “${o.hint}”`);
  release(at(sb('local:top')));
  await settle();
  check('drops as the local branch', dropped.length === 2 && dropped[1].S.key === 'local:main' && dropped[1].T.key === 'local:top');

  // ---------------------------------------------------------------- a remote branch; spring-loading
  startDrag(sb('remote:origin/feature/login'));
  o = over(msg(C.top));
  check('a remote branch isn’t dropped on a commit row', o.lit === 'nothing', o.lit);
  o = over($('[data-drop="section:tags"]'));
  check('a remote branch onto the Tags header', o.one && o.hint === 'New tag…', `${o.lit}; “${o.hint}”`);
  const arrived = performance.now();
  while (!sb('tag:v1.0') && performance.now() - arrived < 3000) await settle(1);
  const opened = Math.round(performance.now() - arrived);
  check('holding it there opens the Tags section', !!sb('tag:v1.0') && opened >= 595, `opened after ${opened} ms`);
  check('the header stays the target once open', lit()[0] === $('[data-drop="section:tags"]'));
  key('Escape');
  release(at(sb('local:top')));
  await settle();
  check('Escape: nothing is dropped', dropped.length === 2 && !$('.drag-image'));

  // ---------------------------------------------------------------- text fields
  const filter = $('.sb-filter input');
  startDrag(sb('local:feature/login'));
  o = over(filter);
  check('onto the sidebar’s filter field', o.one && o.hint === 'Type the name', `${o.lit}; “${o.hint}”`);
  release(at(filter));
  await settle();
  check('the name is typed into the field, which keeps focus', filter.value === 'feature/login' && document.activeElement === filter, `“${filter.value}”`);
  check('and the sidebar filters by it, as if typed', !sb('local:main') && !!sb('local:feature/login'));
  check('no menu for a text drop', dropped.length === 2);
  $('.sb-filter .icon-btn').click();
  await settle();

  const search = $('.g-search input');
  search.focus();
  setField(search, 'xy');
  await settle();
  search.setSelectionRange(1, 1);
  search.blur();
  startDrag(sb('local:top'));
  o = over(search);
  check('onto the graph’s search field', o.one, o.lit);
  release(at(search));
  await settle();
  check('the name goes in at the caret', search.value === 'xtopy' && search.selectionStart === 4 && document.activeElement === search, `“${search.value}”, caret at ${search.selectionStart}`);
  search.setSelectionRange(0, 5);
  search.blur();
  startDrag(sb('local:main'));
  over(search);
  release(at(search));
  await settle();
  check('and replaces a selection', search.value === 'main', `“${search.value}”`);

  // ---------------------------------------------------------------- the menu a drop opens
  // Rendered as the in-app menu renders it (UiHost: a .popover.menu-pop holding a MenuList).
  const S = sourceFromKey('local:feature/login', snap);
  const m = dropMenu(S, targetFromKey('local:main', snap), menuInfo(snap, { ahead: 2, behind: 3 }, { origin: hostFor(snap.remoteUrls.origin) }));
  const longNote = `${m.note} ${m.note} ${m.note}`; // longer than the menu is wide
  const items = (withNote) => [{ header: true, plain: true, label: m.title }, ...(withNote ? [{ note: true, label: longNote }] : []), { type: 'separator' }, ...m.items];
  const host = document.createElement('div');
  document.body.appendChild(host);
  const show = (withNote) => {
    flushSync(() => createRoot(host).render(<div className="popover menu-pop" style={{ left: 10, top: 10, minWidth: 220 }}><MenuList items={items(withNote)} onPick={() => {}} /></div>));
    return host.querySelector('.popover').getBoundingClientRect().width;
  };
  const without = show(false);
  host.textContent = '';
  const withNote = show(true);
  const note = host.querySelector('.mn-note');
  const head = host.querySelector('.mn-header');
  const lineH = parseFloat(getComputedStyle(note).lineHeight);
  check('the note doesn’t widen the menu', Math.abs(withNote - without) < 0.5, `${without} px without it, ${withNote} px with it`);
  const nr = note.getBoundingClientRect();
  check(
    'it wraps to the menu’s width',
    nr.height > lineH * 1.5 && Math.abs(nr.width - host.querySelector('.mn').getBoundingClientRect().width) < 0.5 && note.scrollWidth <= note.clientWidth,
    `${Math.round(nr.width)} px wide, ${Math.round(nr.height / lineH)} lines`,
  );
  check('the header keeps the names’ case', getComputedStyle(head).textTransform === 'none' && head.textContent === 'feature/login → main', head.textContent);
  const hints = [...host.querySelectorAll('.mn-item .mn-hint')].map((e) => e.textContent);
  check('items show their hints', hints.includes('switches to feature/login') && hints.includes('main loses 3 commits'), hints.join(' | '));
  host.remove();

  return { kind: 'done', ok, text: lines.join('\n') };
}

window.probe = { next: () => run().catch((e) => ({ kind: 'done', ok: false, text: `${lines.join('\n')}\nFAIL  threw: ${e && e.stack}` })) };
