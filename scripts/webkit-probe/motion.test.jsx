// Motion as the app has it (docs/DESIGN.md, "Motion"): the real RepoView, UiHost,
// menus and palette in a hidden WebKit view. A hidden page doesn't advance
// animations, so this reads which ones start (getAnimations) and where they start
// from; how they feel needs the real window.

import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import RepoView from '../../ui/src/components/RepoView.jsx';
import UiHost from '../../ui/src/components/UiHost.jsx';
import Palette from '../../ui/src/components/Palette.jsx';
import { ui, closeMenu, dismissToast, subscribe } from '../../ui/src/ui.js';
import { installTooltips } from '../../ui/src/tooltips.js';

const lines = [];
let ok = true;
function check(name, pass, detail) {
  ok = ok && !!pass;
  lines.push(`${pass ? 'ok  ' : 'FAIL'}  ${name}${detail != null && detail !== '' ? `  [${detail}]` : ''}`);
}
const settle = async (n = 6) => {
  for (let i = 0; i < n; i++) {
    await new Promise((r) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => r();
      ch.port2.postMessage(0);
    });
  }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const names = (el) => (el ? el.getAnimations().map((a) => a.animationName || a.transitionProperty || 'slide') : ['(missing)']);

const sha = (n) => String(n).padStart(40, '0');
const commit = (n) => ({ hash: sha(n), parents: n > 1 ? [sha(n - 1)] : [], subject: `commit ${n}`, body: '', author: 'A', email: 'a@example.com', time: 1700000000 + n * 60 });
const snapOf = (from, to, extra = {}) => {
  const commits = [];
  for (let n = to; n >= from; n--) commits.push(commit(n));
  return {
    root: '/r', head: sha(to), branch: 'main', limit: 1500, commits, state: null, bisect: null, filtered: false, lfs: null, rebase: null,
    refs: { local: [{ name: 'main', hash: sha(to), isHead: true, upstream: 'origin/main', ahead: 0, behind: 0 }], remote: [], tags: [] },
    remotes: ['origin'], remoteUrls: {}, stashes: [], worktrees: [], submodules: [], ahead: 0, behind: 0,
    status: { staged: [], unstaged: [], conflicted: [] },
    ...extra,
  };
};
const show = async (s) => {
  window.shown = s;
  window.emit('repo:changed');
  await settle();
};
const tinted = () => $$('.g-row').filter((r) => r.querySelector('.g-fresh')).map((r) => r.querySelector('.g-subject').textContent.slice(7)).join();
const root = createRoot(document.getElementById('root'));
const settings = { groups: [], favorites: [], recent: [], library: [] };
const render = (extra = {}, palette = false, key = 'r') =>
  flushSync(() =>
    root.render(
      <>
        <RepoView key={key} root="/r" settings={{ ...settings, ...extra }} updateSettings={() => {}} onCloseTab={() => {}} onOpenPath={() => {}} />
        {palette && <Palette settings={settings} nav={{}} onClose={() => {}} />}
        <UiHost />
      </>,
    ),
  );

async function run() {
  // ---- commits that just arrived
  window.shown = snapOf(5, 20, { state: 'merge' });
  render();
  await settle();
  check('the repository is drawn', $$('.g-row').length >= 16, $$('.g-row').length);
  check('nothing is tinted on the first look', tinted() === '', tinted());
  check('a banner already there when the view opens stays still', names($('.op-banner')).length === 0, names($('.op-banner')));
  await show(snapOf(5, 23));
  check('a pull tints exactly the three new rows', tinted() === '23,22,21', tinted());
  check('the tint is running', names($('.g-fresh')).join() === 'fresh', names($('.g-fresh')));
  await show(snapOf(1, 23));
  check('older history below is not tinted', tinted() === '23,22,21', tinted());
  await wait(1900);
  check('the tint is gone afterwards', tinted() === '', tinted());
  window.shown = snapOf(1, 26);
  render({ graphFilters: { '/r': { hide: ['refs/heads/x'], solo: [] } } });
  await settle();
  check('branches shown or hidden: nothing is tinted', $$('.g-row').length > 23 && tinted() === '', tinted());
  render();
  await settle();

  // ---- banners
  await show(snapOf(1, 26, { state: 'rebase' }));
  check('a banner that comes up while you look slides in', names($('.op-banner')).join() === 'arrive', names($('.op-banner')));
  await show(snapOf(1, 26, { bisect: { good: [], bad: null, skipped: [], firstBad: null, startedFrom: 'main', left: 6, steps: 3 } }));
  const looking = $('.op-banner.bisect');
  await show(snapOf(1, 26, { bisect: { good: [], bad: sha(9), skipped: [], firstBad: sha(9), startedFrom: 'main', left: null, steps: null } }));
  check('bisect’s “Found it.” comes in anew', $('.op-banner.found') && $('.op-banner.found') !== looking && names($('.op-banner.found')).join() === 'arrive', names($('.op-banner.found')));
  await show(snapOf(1, 26));

  // ---- arrows
  const arrow = $('.sb-head .fold-arrow');
  const down = new DOMMatrix(getComputedStyle(arrow).transform);
  check('an open section’s arrow points down', Math.abs(down.b - 1) < 0.01, getComputedStyle(arrow).transform);
  flushSync(() => arrow.closest('.sb-head').click());
  check('folding turns the same arrow', $('.sb-head .fold-arrow') === arrow && !arrow.classList.contains('open') && names(arrow).join() === 'transform', names(arrow));
  flushSync(() => arrow.closest('.sb-head').click());

  // ---- palette, search, buttons
  render({}, true);
  check('the palette is simply there', $('.palette') && !names($('.palette')).length && !names($('.palette-backdrop')).length);
  render();
  const search = $('.g-search');
  const before = search.offsetWidth;
  // a hidden page never has the focus, but text in the field widens it by the same rule
  const input = search.querySelector('input');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'commit');
  flushSync(() => input.dispatchEvent(new Event('input', { bubbles: true })));
  check('search widens at once', search.offsetWidth > before && !names(search).length, `${before} → ${search.offsetWidth}`);

  // ---- menus
  const fromTop = { left: 400, right: 440, top: 100, bottom: 120 };
  ui.menu([{ id: 'a', label: 'One' }, { id: 'b', label: 'More', submenu: [{ id: 'c', label: 'Two' }] }], fromTop);
  await settle();
  let pop = $('.popover');
  check('a menu grows from its button', names(pop).join() === 'menu-in' && getComputedStyle(pop).transformOrigin.startsWith('20px 0px') && pop.offsetLeft === 400 && pop.offsetTop === 124, `${names(pop)} ${getComputedStyle(pop).transformOrigin} at ${pop.offsetLeft},${pop.offsetTop}`);
  const more = $$('.mn-item')[1];
  more.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
  await settle();
  if (!$('.popover.sub')) flushSync(() => more.click());
  await settle();
  const sub = $('.popover.sub');
  check('a submenu opens at once', sub && !names(sub).length, names(sub));
  // measured from its item in the menu's first, smallest frame, so up to 6 px (3% of 200) further in than at rest
  check('and beside its menu, even in the first frame of that growing', sub && !names(pop).length && Math.abs(sub.getBoundingClientRect().left - pop.getBoundingClientRect().right) < 14, sub && `${sub.getBoundingClientRect().left} by ${pop.getBoundingClientRect().right}`);
  closeMenu(null);
  await settle();
  ui.menu([{ id: 'a', label: 'One' }, { id: 'b', label: 'Two' }], { left: 960, right: 990, top: 660, bottom: 680 });
  await settle();
  pop = $('.popover');
  const [ox, oy] = getComputedStyle(pop).transformOrigin.split(' ').map(parseFloat);
  check('near the bottom right it opens upwards, still inside the window', pop.offsetTop + pop.offsetHeight === 656 && pop.offsetLeft + pop.offsetWidth === 992, `${pop.offsetLeft + pop.offsetWidth}, ${pop.offsetTop + pop.offsetHeight}`);
  check('and grows from the button below it', Math.abs(pop.offsetLeft + ox - 975) < 1 && Math.abs(oy - pop.offsetHeight) < 1, `${ox} ${oy}`);
  closeMenu(null);
  await settle();

  // ---- tooltips
  installTooltips();
  const over = (el) => el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  const [b1, b2] = $$('.sb-extra .icon-btn');
  const [said, saidNext] = [b1.title, b2.title];
  over(b1);
  check('a tooltip waits a moment, and the system’s own stays away', !$('.tip') && !b1.hasAttribute('title') && b1.getAttribute('aria-label') === said, b1.getAttribute('aria-label'));
  await wait(520);
  let tip = $('.tip');
  const br = b1.getBoundingClientRect();
  check('then it grows from its button, just below it', tip && said.startsWith(tip.firstChild.textContent) && names(tip).join() === 'menu-in' && tip.offsetTop - br.bottom > 3 && tip.offsetTop - br.bottom < 9, tip && `${tip.textContent} at ${tip.offsetLeft},${tip.offsetTop} by ${br.bottom}`);
  over(b2);
  tip = $('.tip');
  check('the next button’s is there at once', $$('.tip').length === 1 && saidNext.startsWith(tip.firstChild.textContent) && !names(tip).length, tip && tip.textContent);
  check('and the first button has its title back', b1.title === said && !b1.hasAttribute('aria-label'));
  b2.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  check('pressing puts it away', !$('.tip') && b2.title === saidNext);
  over(document.body);
  over($('.g-row'));
  await wait(520);
  check('a row keeps the system’s tooltip', !$('.tip'));

  // ---- dialogs
  const dim = $('.modal-dim');
  check('no dialog: no dimming, and nothing in the way of a click', getComputedStyle(dim).opacity === '0' && getComputedStyle(dim).pointerEvents === 'none' && !$('.modal-backdrop'));
  const first = ui.confirm({ title: 'First' });
  await settle();
  check('a dialog brings the dimming in', dim.classList.contains('on') && names(dim).join() === 'opacity' && names($('.modal')).join() === 'pop', names(dim));
  dim.getAnimations().forEach((a) => a.finish());
  let lowest = 1;
  const watch = new MutationObserver(() => (lowest = Math.min(lowest, Number(getComputedStyle(dim).opacity))));
  watch.observe(document.body, { subtree: true, childList: true, attributes: true });
  first.then(() => ui.confirm({ title: 'Second' }));
  $$('.modal-footer .btn')[0].click();
  await settle();
  watch.disconnect();
  check('the next dialog follows on the same dimming', $('.modal-title').textContent === 'Second' && $('.modal-dim') === dim && lowest > 0.95, `lowest ${lowest}`);
  $$('.modal-footer .btn')[0].click();
  await settle();
  check('closing leaves nothing over the page', !$('.modal-backdrop') && !dim.classList.contains('on'));

  // ---- messages
  let toasts = [];
  subscribe((s) => (toasts = s.toasts));
  ui.toast('one', { timeout: 0 });
  await settle();
  check('a message rises in', names($('.toast')).join() === 'rise', names($('.toast')));
  $$('.toast').forEach((t) => t.getAnimations().forEach((a) => a.finish()));
  {
    const [m, c] = [$('.toast').getBoundingClientRect(), $('.main-card').getBoundingClientRect()];
    check('in the middle of the main card, so nothing covers the commit button or the status bar', m.left >= c.left && m.right <= c.right && m.bottom <= c.bottom && Math.abs(m.left + m.right - c.left - c.right) < 2, `${m.left}–${m.right} in ${c.left}–${c.right}`);
  }
  const y0 = $$('.toast')[0].getBoundingClientRect().top;
  ui.toast('two', { timeout: 0 });
  await settle();
  check('the one above starts its slide from where it was', names($$('.toast')[0]).includes('slide') && Math.abs($$('.toast')[0].getBoundingClientRect().top - y0) < 1.5, `${y0} → ${$$('.toast')[0].getBoundingClientRect().top}`);
  $$('.toast').forEach((t) => t.getAnimations().forEach((a) => a.finish()));
  const [a, b] = $$('.toast');
  const yb = b.getBoundingClientRect().top;
  const ya = a.getBoundingClientRect().top;
  dismissToast(toasts[1].id);
  await settle();
  check('one that leaves fades in place', b.classList.contains('leaving') && names(b).includes('opacity') && Math.abs(b.getBoundingClientRect().top - yb) < 1, names(b));
  check('while the other starts down from where it was', names(a).includes('slide') && Math.abs(a.getBoundingClientRect().top - ya) < 1.5, `${ya} → ${a.getBoundingClientRect().top}`);
  await wait(400);
  check('then it’s gone', $$('.toast').length === 1);
  const p = ui.progress('Pull…');
  await settle();
  const pull = $$('.toast')[1];
  p.done('Pulled');
  await settle();
  check('“Pull…” turns into “Pulled” in place', $$('.toast')[1] === pull && pull.textContent === 'Pulled' && !pull.classList.contains('leaving') && names(pull.querySelector('.icon')).join() === 'settle', pull.textContent);
}

let started = null;
window.probe = {
  next: async () => {
    started = started || run().catch((e) => check(`stopped: ${e.message}`, false, String(e.stack).slice(0, 400)));
    await started;
    return { kind: 'done', ok, text: lines.join('\n') };
  },
};
