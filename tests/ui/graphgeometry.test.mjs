import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laneGeometry, autoGraphWidth, timeGaps, gapLabel, LANE_W, AUTO_MAX } from '../../ui/src/lib/graphGeometry.js';
import { refKind } from '../../ui/src/lib/refs.js';

test('lanes keep their spacing while they fit', () => {
  const g = laneGeometry(200, 4);
  assert.equal(g.folded, false);
  assert.equal(g.step, LANE_W);
  assert.equal(g.x(0), 18);
  assert.equal(g.x(3), 18 + 3 * LANE_W);
});

test('a narrow column squeezes the lanes, and every lane stays inside it', () => {
  for (const [width, lanes] of [[120, 10], [70, 6], [120, 14]]) {
    const g = laneGeometry(width, lanes);
    assert.equal(g.folded, false, `${width}px, ${lanes} lanes`);
    assert.ok(g.step < LANE_W);
    // the outermost commit (radius 10.5) still fits
    assert.ok(g.x(0) - 10.5 >= 0 && g.x(lanes - 1) + 10.5 <= width, `${width}px, ${lanes} lanes`);
  }
});

test('too narrow to tell lanes apart: one column of commits in the middle', () => {
  const g = laneGeometry(40, 8);
  assert.equal(g.folded, true);
  assert.equal(g.x(0), 20);
  assert.equal(g.x(7), 20);
  // a single lane never folds; it sits where it fits
  assert.equal(laneGeometry(32, 1).folded, false);
  assert.equal(laneGeometry(32, 1).x(0), 16);
});

test('fitting the lanes stops growing at AUTO_MAX; more lanes squeeze', () => {
  assert.equal(autoGraphWidth(1), 36);
  assert.equal(autoGraphWidth(3), 76);
  assert.equal(autoGraphWidth(40), AUTO_MAX);
  assert.equal(laneGeometry(AUTO_MAX, 40).folded, false);
});

test('a line marks a long pause, and "long" grows with age', () => {
  const now = 1_000_000_000;
  const h = 3600;
  const d = 24 * h;
  const row = (t) => ({ commit: { time: t } });
  const rows = [
    { isWip: true }, // the WIP row never gets a line
    row(now - 1 * h),
    row(now - 3 * h), // 2 hours: no
    row(now - 13 * h), // 10 hours, last night: yes
    row(now - 400 * d),
    row(now - 407 * d), // a week, over a year ago: no
    row(now - 1200 * d), // two years: yes
  ];
  const gaps = timeGaps(rows, now);
  assert.deepEqual([...gaps.keys()], [3, 4, 6]);
  assert.equal(gaps.get(3), 10 * h);
});

test('the pause is said in plain words', () => {
  assert.equal(gapLabel(13 * 3600), '13 hours apart');
  assert.equal(gapLabel(3 * 86400), '3 days apart');
  assert.equal(gapLabel(25 * 3600), '25 hours apart');
  assert.equal(gapLabel(21 * 86400), '3 weeks apart');
  assert.equal(gapLabel(90 * 86400), '3 months apart');
  assert.equal(gapLabel(365 * 86400 * 6), '6 years apart');
  assert.equal(gapLabel(400 * 86400), '1 year apart');
  assert.equal(gapLabel(300 * 86400), '10 months apart');
  assert.equal(gapLabel(365 * 86400 * 2.2), '2 years apart');
});

test('the pop-up says what each ref is', () => {
  assert.equal(refKind({ kind: 'local', isHead: true, remotes: ['origin/main'] }), 'Checked out · origin');
  assert.equal(refKind({ kind: 'local', remotes: ['origin/x', 'fork/x'] }), 'Local · origin, fork');
  assert.equal(refKind({ kind: 'local', remotes: [] }), 'Local');
  assert.equal(refKind({ kind: 'remote', name: 'origin/x' }), 'Remote');
  assert.equal(refKind({ kind: 'tag', name: 'v1' }), 'Tag');
  assert.equal(refKind({ kind: 'head', name: 'HEAD', isHead: true }), 'Checked out, no branch');
});
