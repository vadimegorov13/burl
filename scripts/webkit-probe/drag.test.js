// The drag engine (ui/src/lib/pointerDrag.js) in a hidden WebKit view, the
// engine Burl's window runs, driven by dispatched mouse and key events.
// docs/DRAG_AND_DROP.md, section 10. Bundled by `make probe`, run by probe.swift.
//
// Dispatched events stand in for the pointer: they reach the same listeners,
// but they aren't an OS-level drag, so the running app is still to be tried by hand.

import { installPointerDrag } from '../../ui/src/lib/pointerDrag.js';

const lines = [];
let ok = true;
function check(name, pass, detail) {
  ok = ok && !!pass;
  lines.push(`${pass ? 'ok  ' : 'FAIL'}  ${name}${detail != null && detail !== '' ? `  [${detail}]` : ''}`);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (s) => document.querySelector(s);
const at = (el, dx = 0, dy = 0) => {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2) + dx, y: Math.round(r.top + r.height / 2) + dy };
};

// An event where the pointer is, as the browser would send it.
function fire(type, p, opts = {}) {
  const target = document.elementFromPoint(p.x, p.y) || document.body;
  const down = type === 'mousedown' || type === 'mousemove' ? 1 : 0;
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: p.x, clientY: p.y, button: 0, buttons: down, detail: 1, ...opts });
  target.dispatchEvent(e);
  return e;
}
// A release: mouseup, then the click the browser sends with it.
function release(p, opts = {}) {
  const up = fire('mouseup', p, opts);
  const click = fire('click', p, opts);
  return { up, click };
}
function press(el, p = at(el)) {
  fire('mousedown', p);
  fire('mousemove', { x: p.x + 20, y: p.y });
}
const key = (k) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
  (document.activeElement || document.body).dispatchEvent(e);
  return e;
};

async function run() {
  const list = $('#list');
  for (let i = 0; i < 20; i++) {
    const d = document.createElement('div');
    d.id = `f${i}`;
    d.dataset.drop = `t:f${i}`;
    d.textContent = `filler ${i}`;
    list.appendChild(d);
  }
  const drops = [];
  let cancels = 0;
  let springs = 0;
  let springAt = 0;
  const clicks = {};
  let keysSeen = 0;
  document.addEventListener('click', (e) => {
    for (let el = e.target; el; el = el.parentElement) if (el.id) clicks[el.id] = (clicks[el.id] || 0) + 1;
  });
  document.addEventListener('keydown', () => keysSeen++);
  $('#spring').addEventListener('click', () => {
    springs++;
    springAt = performance.now();
    $('#spring').removeAttribute('data-spring'); // opened: nothing more to spring
  });

  // A hidden page gets no animation frames, so the test steps them itself.
  let frames = new Map();
  let frameId = 0;
  const step = (n) => {
    for (let i = 0; i < n; i++) {
      const due = frames;
      frames = new Map();
      due.forEach((fn) => fn());
    }
  };

  const off = installPointerDrag($('#app'), {
    bodyClass: 'ref-dragging',
    scrollers: '.t-list',
    frame: (fn) => (frames.set(++frameId, fn), frameId),
    cancelFrame: (id) => frames.delete(id),
    source: (el) => ({ data: { id: el.getAttribute('data-drag').slice(4) }, label: el.firstChild.textContent.trim() }),
    target: (el, s) => {
      const k = el.getAttribute('data-drop');
      if (!k || k === 't:bad' || k === `t:${s.id}`) return null;
      if (k.startsWith('pill:') && s.id === 'b') return null; // the pill takes A, not B
      return { data: { key: k }, hint: ['Drop on ', k, '…'] };
    },
    drop: (s, t, p, el) => drops.push({ s, t, p, el }),
    cancel: () => cancels++,
  });

  const img = () => $('.drag-image');
  const hint = () => $('.drag-image-hint');
  const lit = () => [...document.querySelectorAll('.drop-here')].map((e) => e.id).join(',');
  const dim = () => [...document.querySelectorAll('.drag-source')].map((e) => e.id).sort().join(',');
  const dragging = () => off.dragging();
  const body = () => document.body.classList.contains('ref-dragging');

  // ---------------------------------------------------------------- 5 px before a drag starts
  const pa = at($('#a'), -40);
  fire('mousedown', pa);
  fire('mousemove', { x: pa.x + 3, y: pa.y + 3 });
  check('no drag before the pointer has moved 5 px', !dragging() && !img() && !body(), 'moved 4.2 px');
  fire('mousemove', { x: pa.x + 5, y: pa.y });
  check('a drag starts at 5 px', dragging() && img() && body(), 'moved 5 px');
  check('the source, and the same ref elsewhere, dim to half opacity', dim() === 'a,twin' && getComputedStyle($('#a')).opacity === '0.5', `dimmed: ${dim()}`);
  check('the cursor is "grabbing" everywhere', getComputedStyle($('#c')).cursor === 'grabbing', getComputedStyle($('#c')).cursor);
  check('the drag image shows the name and ignores the mouse', img().textContent.startsWith('A') && getComputedStyle(img()).pointerEvents === 'none' && getComputedStyle(img()).position === 'fixed');
  check('over itself: no target; the image fades and loses its hint', lit() === '' && img().classList.contains('none') && hint().textContent === '');

  // ---------------------------------------------------------------- the right target
  const pc = at($('#c'));
  fire('mousemove', pc);
  check('the target under the pointer is highlighted, and only it', lit() === 'c' && !img().classList.contains('none'), `lit: ${lit()}`);
  check('the hint says what a drop there offers, the name in bold', hint().textContent === 'Drop on t:c…' && hint().querySelector('b').textContent === 't:c', hint().textContent);
  check('the image follows the pointer, offset so it doesn’t cover the target', img().style.transform === `translate(${pc.x + 14}px, ${pc.y + 16}px)`, img().style.transform);
  fire('mousemove', at($('#bad')));
  check('no valid target: nothing is lit and the image fades', lit() === '' && img().classList.contains('none'));
  fire('mousemove', pc);
  const old = $('#c');
  const fresh = old.cloneNode(true);
  fresh.classList.remove('drop-here');
  old.replaceWith(fresh); // as when React re-renders the row
  fire('mousemove', { x: pc.x + 1, y: pc.y });
  check('a re-rendered row is lit again on the next move', lit() === 'c' && fresh.classList.contains('drop-here'));

  // ---------------------------------------------------------------- the drop
  const cBefore = clicks.c || 0;
  const r1 = release({ x: pc.x + 1, y: pc.y });
  const d = drops[0];
  check(
    'a drop calls back with the source, the target and the point',
    drops.length === 1 && d.s.id === 'a' && d.t.key === 't:c' && d.p.x === pc.x + 1 && d.p.y === pc.y && d.el === fresh,
    d ? `source ${d.s.id}, target ${d.t.key}, point ${d.p.x},${d.p.y}` : 'no drop',
  );
  check('afterwards nothing is lit, dimmed or left behind', !dragging() && !img() && lit() === '' && dim() === '' && !body());
  check('the click that comes with the release is swallowed', (clicks.c || 0) === cBefore && r1.click.defaultPrevented);
  await wait(5);
  fire('mousedown', pc);
  release(pc);
  check('the next click is an ordinary click', clicks.c === cBefore + 1 && drops.length === 1);
  await wait(5);

  // ---------------------------------------------------------------- Escape
  press($('#a'), pa);
  fire('mousemove', pc);
  const seen = keysSeen;
  const esc = key('Escape');
  check('Escape cancels the drag', !dragging() && !img() && lit() === '' && !body() && cancels === 1);
  check('the Escape key press goes no further', esc.defaultPrevented && keysSeen === seen);
  fire('mousemove', at($('#b')));
  check('moving on with the button still down starts nothing', !dragging() && lit() === '');
  const r2 = release(pc);
  check('the following click is swallowed and nothing is dropped', (clicks.c || 0) === cBefore + 1 && drops.length === 1 && r2.click.defaultPrevented);
  await wait(5);

  // ---------------------------------------------------------------- pill inside a row
  press($('#a'), pa);
  fire('mousemove', at($('#pill')));
  check('a pill inside a row wins when it takes the drop', lit() === 'pill', `lit: ${lit()}`);
  release(at($('#pill')));
  check('…and is what the drop goes to', drops.length === 2 && drops[1].t.key === 'pill:1');
  await wait(5);
  press($('#b'));
  fire('mousemove', at($('#pill')));
  check('the row wins when the pill refuses it', lit() === 'row', `lit: ${lit()}`);
  release(at($('#pill')));
  check('…and is what the drop goes to', drops.length === 3 && drops[2].t.key === 'row:1' && drops[2].s.id === 'b');
  await wait(5);

  // ---------------------------------------------------------------- what never starts a drag
  const pe = at($('#eye'));
  fire('mousedown', pe);
  fire('mousemove', { x: pe.x - 40, y: pe.y });
  check('pressing a button inside a row never starts a drag', !dragging());
  release({ x: pe.x - 40, y: pe.y });
  await wait(5);
  fire('mousedown', pc);
  fire('mousemove', { x: pc.x + 30, y: pc.y });
  check('pressing something that isn’t a source starts nothing', !dragging());
  release({ x: pc.x + 30, y: pc.y });
  await wait(5);
  fire('mousedown', pa);
  const ds = new Event('dragstart', { bubbles: true, cancelable: true });
  $('#a').dispatchEvent(ds);
  check('the browser’s own drag can’t start from a source', ds.defaultPrevented);
  release(pa);
  await wait(5);

  // ---------------------------------------------------------------- other ways a drag ends without a drop
  press($('#a'), pa);
  fire('mousemove', pc);
  const rd = fire('mousedown', pc, { button: 2, buttons: 3 });
  const cm = fire('contextmenu', pc, { button: 2, buttons: 3 });
  fire('mouseup', pc, { button: 2, buttons: 1 });
  check('the right mouse button cancels, and its menu stays shut', !dragging() && rd.defaultPrevented && cm.defaultPrevented && cancels === 2);
  const r3 = release(pc);
  check('…and the left release after it does nothing', drops.length === 3 && r3.click.defaultPrevented);
  await wait(5);

  press($('#a'), pa);
  fire('mousemove', pc);
  release({ x: -10, y: pc.y });
  check('releasing outside the window cancels', !dragging() && drops.length === 3 && cancels === 3);
  await wait(5);

  press($('#a'), pa);
  window.dispatchEvent(new Event('blur'));
  check('the window losing focus cancels', !dragging() && !img() && cancels === 4);
  release(pc);
  await wait(5);

  press($('#a'), pa);
  fire('mousemove', pc, { buttons: 0 });
  check('a button released where the page couldn’t hear it cancels', !dragging() && cancels === 5);
  await wait(5);

  // ---------------------------------------------------------------- spring-loading
  // A hidden page's timers can run late but never early, so this times the opening itself.
  press($('#a'), pa);
  fire('mousemove', at($('#spring')));
  const arrived = performance.now();
  const right = springs;
  fire('mousemove', at($('#spring'), 3)); // moving about over it doesn't restart the wait
  while (!springs && performance.now() - arrived < 5000) await wait(25);
  const after = Math.round(springAt - arrived);
  check(
    'holding over a collapsed header opens it after 600 ms, not before',
    right === 0 && springs === 1 && after >= 595 && !$('#spring').hasAttribute('data-spring') && lit() === 'spring',
    `opened ${after} ms after the pointer got there`,
  );
  key('Escape');
  release(pc);
  await wait(5);

  // ---------------------------------------------------------------- scrolling
  press($('#a'), pa);
  const lr = list.getBoundingClientRect();
  const still = { x: Math.round(lr.left + 100), y: Math.round(lr.top + 120) };
  fire('mousemove', still);
  const under = () => document.elementFromPoint(still.x, still.y).closest('[data-drop]').id;
  const litBefore = lit();
  list.scrollTop = 95;
  list.dispatchEvent(new Event('scroll'));
  check('scrolling under a still pointer moves the highlight to the row now there', lit() === under() && lit() !== litBefore, `${litBefore} → ${lit()}`);
  list.scrollTop = 0;
  fire('mousemove', { x: still.x, y: Math.round(lr.bottom - 30) }); // 30 px from the bottom: slow
  step(10);
  const slow = list.scrollTop;
  list.scrollTop = 0;
  fire('mousemove', { x: still.x, y: Math.round(lr.bottom - 3) }); // 3 px from it: fast
  step(10);
  const fast = list.scrollTop;
  const bottomRow = document.elementFromPoint(still.x, Math.round(lr.bottom - 3)).closest('[data-drop]').id;
  // 18 px a frame at the edge, scaled by closeness: 3 px a frame at 30 px from it, 17 at 3 px
  check('near a list’s bottom edge it scrolls, faster nearer the edge', slow === 30 && fast === 170, `in 10 frames: ${slow} px at 30 px from the edge, ${fast} px at 3 px`);
  check('the highlight follows the rows scrolling under the pointer', lit() === bottomRow, `lit ${lit()}, under the pointer ${bottomRow}`);
  list.scrollTop = 200;
  fire('mousemove', { x: still.x, y: Math.round(lr.top + 3) });
  step(10);
  check('near its top edge it scrolls back up', list.scrollTop < 200, `200 → ${list.scrollTop} in 10 frames`);
  fire('mousemove', still);
  const resting = list.scrollTop;
  step(10);
  check('away from the edges it stays put', list.scrollTop === resting);
  fire('mousemove', { x: still.x, y: Math.round(lr.bottom - 3) });
  key('Escape');
  const ended = list.scrollTop;
  step(10);
  check('once the drag ends, its frames do nothing', list.scrollTop === ended && frames.size === 0);
  release(still);
  await wait(5);

  // ---------------------------------------------------------------- uninstalling
  off();
  fire('mousedown', pa);
  fire('mousemove', { x: pa.x + 30, y: pa.y });
  check('after uninstalling nothing drags', !img() && !body());
  release({ x: pa.x + 30, y: pa.y });

  return { kind: 'done', ok, text: lines.join('\n') };
}

window.probe = { next: () => run().catch((e) => ({ kind: 'done', ok: false, text: `${lines.join('\n')}\nFAIL  threw: ${e && e.stack}` })) };
