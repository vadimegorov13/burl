import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitCards, MAIN_MIN, SIDE_MIN, DETAIL_MIN } from '../../ui/src/lib/frameWidths.js';
import { fitColumns, autoGraphWidth, MSG_ROOM, REFS_FOLD, REFS_TILE, SHORT_DATE } from '../../ui/src/lib/graphGeometry.js';
import { shortTime } from '../../ui/src/lib/format.js';

const main = (win, f) => win - 6 * (f.detail == null ? 3 : 4) - f.side - (f.detail || 0);
const DEFAULTS = { refs: 184, author: 0, date: 112, sha: 0 };
const used = (w) => w.refs + w.graph + w.author + w.date + w.sha;

test('the main card keeps its room down to the smallest window', () => {
  for (const win of [960, 1100, 1200, 1440, 1728]) {
    for (const [side, detail] of [[250, 380], [520, 900], [180, 280], [250, null]]) {
      const f = fitCards(win, side, detail);
      assert.ok(main(win, f) >= MAIN_MIN, `${win}px with ${side} and ${detail}: ${main(win, f)}`);
      assert.ok(f.side >= SIDE_MIN && (f.detail == null || f.detail >= DETAIL_MIN));
    }
  }
});

test('a window with room draws the saved widths; the details shrink before the side bar', () => {
  assert.deepEqual([fitCards(1728, 250, 380).side, fitCards(1728, 250, 380).detail], [250, 380]);
  const f = fitCards(1000, 250, 380);
  assert.equal(f.side, 250);
  assert.ok(f.detail < 380 && f.detail >= DETAIL_MIN);
  assert.ok(fitCards(960, 250, 380).side < 250);
});

test('a card drags no further than what is left', () => {
  const f = fitCards(1200, 250, 380);
  assert.equal(main(1200, { side: f.side, detail: f.detailMax }), MAIN_MIN);
  assert.equal(main(1200, { side: f.sideMax, detail: DETAIL_MIN }), MAIN_MIN);
});

test('the message has room wherever the main card has', () => {
  for (const win of [960, 1100, 1200, 1440, 1728]) {
    for (const lanes of [1, 6, 30]) {
      for (const cols of [DEFAULTS, { refs: 300, author: 140, date: 160, sha: 76 }]) {
        const room = main(win, fitCards(win, 250, 380)) - 2 - 30;
        const w = fitColumns({ ...cols, graph: autoGraphWidth(lanes) }, room, lanes);
        assert.ok(room - used(w) >= MSG_ROOM, `${win}px, ${lanes} lanes: ${room - used(w)}`);
      }
    }
  }
});

test('columns stay as they were when they fit, and give way in order', () => {
  const want = { refs: 184, graph: 136, author: 140, date: 112, sha: 76 };
  assert.deepEqual(fitColumns(want, 1200, 6), { ...want, shortDate: false });
  let w = fitColumns(want, 860, 6);
  assert.deepEqual([w.sha, w.author, w.refs], [0, 140, 184]);
  w = fitColumns(want, 660, 6);
  assert.deepEqual([w.author, w.date, w.shortDate], [0, 112, false]);
  assert.ok(w.refs < 184 && w.refs >= REFS_FOLD);
  w = fitColumns(want, 520, 6);
  assert.deepEqual([w.date, w.shortDate, w.refs >= REFS_FOLD], [SHORT_DATE, true, true]);
  w = fitColumns(want, 400, 6);
  assert.equal(w.refs, REFS_TILE);
});

test('a narrower window never gives the message less than a wider one asked of it', () => {
  const want = { refs: 184, graph: 260, author: 140, date: 112, sha: 76 };
  for (let a = 1400; a >= 316; a--) assert.ok(a - used(fitColumns(want, a, 30)) >= MSG_ROOM, String(a));
});

test('short dates', () => {
  const now = new Date(2026, 5, 15, 12).getTime() / 1000;
  assert.equal(shortTime(now - 20, false, now), 'now');
  assert.equal(shortTime(now - 8 * 60, false, now), '8m');
  assert.equal(shortTime(now - 5 * 3600, false, now), '5h');
  assert.equal(shortTime(now - 3 * 86400, false, now), '3d');
  assert.match(shortTime(now - 60 * 86400, false, now), /16/);
  assert.equal(shortTime(now - 800 * 86400, false, now), '2024');
  assert.match(shortTime(now - 3 * 86400, true, now), /12/);
});
