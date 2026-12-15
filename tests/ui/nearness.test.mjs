import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nearness, trackNearness, NEAR, FAR } from '../../ui/src/lib/nearness.js';

// the details' hide button: 18 × 36 on the panel's edge
const box = { left: 491, right: 509, top: 382, bottom: 418 };

test('the button shows only near the pointer', () => {
  assert.equal(nearness(500, 400, box), 1, 'on it');
  assert.equal(nearness(509 + NEAR, 400, box), 1, 'just beside it');
  assert.equal(nearness(491 - FAR, 400, box), 0, 'from the graph side, far');
  assert.equal(nearness(700, 400, box), 0, 'elsewhere on the panel');
  assert.equal(nearness(500, 100, box), 0, 'on the panel edge, far above');
  const half = nearness(509 + (NEAR + FAR) / 2, 400, box);
  assert.ok(half > 0.4 && half < 0.6, `fades on the way (${half})`);
  assert.ok(nearness(560, 400, box) < nearness(540, 400, box), 'closer is clearer');
  // diagonal distance counts, not only across
  assert.equal(nearness(509 + 55, 418 + 55, box), 0, "77 px away diagonally");
  assert.ok(nearness(509 + 30, 418 + 30, box) > 0, "42 px away diagonally");
});

test('it follows the pointer once a frame and hides when the pointer leaves the window', () => {
  const handlers = {};
  const target = { addEventListener: (t, f) => (handlers[t] = f), removeEventListener: (t) => delete handlers[t] };
  const props = {};
  const classes = new Set();
  const el = {
    style: { setProperty: (k, v) => (props[k] = v) },
    classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    getBoundingClientRect: () => box,
  };
  const frames = [];
  globalThis.requestAnimationFrame = (f) => frames.push(f);
  globalThis.cancelAnimationFrame = () => {};
  const stop = trackNearness(el, { target });
  assert.equal(props['--near'], '0');
  handlers.pointermove({ clientX: 900, clientY: 400 });
  handlers.pointermove({ clientX: 505, clientY: 400 });
  assert.equal(frames.length, 1, 'one measure for both moves');
  frames.shift()();
  assert.equal(props['--near'], '1');
  assert.ok(classes.has('near'));
  handlers.mouseout({ relatedTarget: {} });
  assert.equal(props['--near'], '1', 'moving between elements changes nothing');
  handlers.mouseout({ relatedTarget: null });
  assert.equal(props['--near'], '0');
  assert.ok(!classes.has('near'));
  stop();
  assert.deepEqual(Object.keys(handlers), []);
});
