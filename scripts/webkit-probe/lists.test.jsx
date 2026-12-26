// Repositories and Radar as the app has them (docs/DESIGN.md, "Repositories and
// Radar"): nothing runs past its card at any width, one click opens a row, its menus
// open, and an empty Burl starts from the keyboard. The counting and the wording are
// tested in tests/ui/library.test.mjs.

import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import Home from '../../ui/src/components/Home.jsx';
import Launchpad from '../../ui/src/components/Launchpad.jsx';
import UiHost from '../../ui/src/components/UiHost.jsx';

const lines = [];
let ok = true;
function check(name, pass, detail) {
  ok = ok && !!pass;
  lines.push(`${pass ? 'ok  ' : 'FAIL'}  ${name}${detail != null && detail !== '' ? `  [${detail}]` : ''}`);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const shown = (el) => el.offsetWidth > 0;
const press = async (el, type = 'click', o = {}) => {
  const b = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: b.x + 20, clientY: b.y + 10, ...o }));
  await wait(150);
};
const key = async (k, o = {}) => {
  (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
  await wait(120);
};
// what sticks out of its card, and text cut without an …
const past = () => {
  const card = $('.card.main-card').getBoundingClientRect();
  return $$('.main-card *')
    .filter((e) => shown(e) && !e.closest('svg') && e.getBoundingClientRect().right > card.right + 1)
    .map((e) => e.className || e.tagName);
};
const cut = (sel) =>
  $$(sel)
    .filter((e) => shown(e) && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis')
    .map((e) => e.className);

const LIBRARY = ['/work/a-very-long-repository-name-for-one-line', '/work/api', '/play/api', '/play/site'];
const pr = (id, o) => ({
  id,
  kind: 'pr',
  number: 7,
  title: 'Short',
  repo: 'org/web',
  author: 'someone',
  branch: 'fix',
  base: 'main',
  url: `https://example.com/${id}`,
  roles: ['author'],
  status: { label: 'Open', tone: 'info' },
  updatedAt: new Date().toISOString(),
  additions: 1,
  deletions: 1,
  ...o,
});
const DATA = {
  fetchedAt: Date.now(),
  issues: [],
  prs: [
    pr('long', {
      title: 'A long title that says a good deal more than fits on one line of a narrow window, and then some more',
      repo: 'an-organisation-with-a-long-name/a-repository-with-a-long-name',
      author: 'a-person-with-quite-a-long-name',
      branch: 'feature/a-branch-with-a-rather-long-name',
      additions: 12345,
      deletions: 6789,
      comments: 12,
      roles: ['author', 'assignee'],
      labels: [{ name: 'needs a decision', color: '#888' }],
      status: { label: 'Approved · checks running', tone: 'ok' },
    }),
    pr('short'),
    pr('theirs', { roles: ['reviewer'] }),
  ],
};

const did = [];
let api;
function App() {
  const [settings, setSettings] = useState({ library: LIBRARY, favorites: [LIBRARY[1]], groups: [], recent: [], tabs: [], launchpad: {} });
  const [view, setView] = useState('home');
  api = { setView, set: (p) => setSettings((s) => ({ ...s, ...p })) };
  const common = { settings, update: api.set, sideWidth: 240, onSideWidth: () => {}, onOpenPath: (p) => did.push(`open ${p}`) };
  const first = { onScan: () => did.push('scan'), onOpenDialog: () => did.push('folder'), onClone: () => did.push('clone'), onInit: () => did.push('init'), onSignIn: () => did.push('sign in') };
  return (
    <div className="app vs mac">
      {view === 'home' ? <Home {...common} {...first} home="/home" /> : <Launchpad {...common} accounts={{ accounts: [{ id: '1', kind: 'github', host: 'github.com', login: 'me' }] }} lp={{ data: DATA }} />}
      <UiHost />
    </div>
  );
}

async function run() {
  createRoot($('#root')).render(<App />);
  await wait(300);
  const heads = () =>
    $$('.hm-colhead > span')
      .filter((e) => shown(e) && e.textContent)
      .map((e) => e.textContent)
      .join();
  check('no repository runs past the card', !past().length, past().slice(0, 4).join());
  // (the name ends in …, and its star's click area is wider than what's drawn)
  const chips = cut('.hm-row > :not(.hm-name), .rs');
  check('and none of its cells is cut off', !chips.length, chips.join());
  check('and an empty column isn’t shown', heads() && !heads().includes('Group'), heads());
  await press($('.hm-newgroup'));
  await press($$('.pick-row')[1]);
  check('a new group can be given its repositories', $$('.pick-row[aria-selected="true"]').length === 1 && $$('.pick-row').length === 4);
  await key('Escape');

  api.set({ library: [], favorites: [] });
  await wait(150);
  check('an empty Burl has three ways in and no search', $$('.first-tile').length === 3 && !$('.hm-search') && !$('.hs-add'));
  for (const k of ['1', '2', '3']) await key(k);
  check('1, 2 and 3 press them', did.join() === 'scan,folder,clone', did.join());
  check('and they fit', !past().length, past().join());

  api.setView('radar');
  await wait(300);
  const rows = () => $$('.lp-row:not(.lp-header)');
  check('Radar’s first list leaves out what others wrote', rows().length === 2, rows().length);
  check('no pull request runs past the card', !past().length, past().slice(0, 4).join());
  const cuts = cut('.lp-title > span, .lp-meta, .lp-meta span');
  check('and what’s too long ends in …', !cuts.length, cuts.join());
  window.opened.length = 0;
  await press(rows()[1]);
  check('one click opens it in the browser', window.opened.join() === 'openExternal,https://example.com/short', window.opened.join());
  await press(rows()[1], 'contextmenu');
  check('a right-click shows its menu', /Pin to top/.test($('.menu-pop')?.textContent || ''));
  await key('Escape');
  await press(rows()[1].querySelector('.lp-actions [title="Pin to top"]'));
  check('Pin moves it to the top and marks it', rows()[0].dataset.key === 'short' && !!rows()[0].querySelector('.lp-pinned') && window.opened.length === 1);
}

let started = null;
window.probe = {
  next: async () => {
    started = started || run().catch((e) => check(`stopped: ${e.message}`, false, String(e.stack).slice(0, 400)));
    await started;
    return { kind: 'done', ok, text: lines.join('\n') };
  },
};
