import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THEMES, ACCENTS, derive, luminance, mix } from '../../ui/src/theme.js';

const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test('every built-in theme is readable (WCAG contrast)', () => {
  for (const seed of THEMES) {
    const t = derive(seed);
    const v = t.vars;
    for (const bg of [v['--bg'], v['--bg-elev']]) {
      assert.ok(ratio(v['--text'], bg) >= 7, `${seed.name}: body text ${ratio(v['--text'], bg).toFixed(2)}`);
      assert.ok(ratio(v['--text-dim'], bg) >= 4, `${seed.name}: secondary text ${ratio(v['--text-dim'], bg).toFixed(2)}`);
    }
    // dates, column titles, line numbers and explanations are faint text, so it has to read too
    for (const k of ['--bg', '--bg-deep', '--bg-elev', '--bg-elev2', '--bg-pop']) {
      assert.ok(ratio(v['--text-faint'], v[k]) >= 4.5, `${seed.name}: faint text on ${k} ${ratio(v['--text-faint'], v[k]).toFixed(2)}`);
    }
    for (const s of ['warn', 'add', 'del', 'mod', 'ren', 'danger']) {
      const c = v[s === 'danger' ? '--error-text' : `--${s}-text`];
      for (const bg of [v['--bg'], v['--bg-elev'], mix(v['--bg-elev'], v[`--${s}`], 0.18)]) assert.ok(ratio(c, bg) >= 4.5, `${seed.name}: ${s} text ${ratio(c, bg).toFixed(2)}`);
    }
    assert.ok(ratio(v['--accent-text'], v['--accent']) >= 3, `${seed.name}: button text on accent`);
    assert.equal(t.lanes.length, 10);
    for (const lane of t.lanes) assert.ok(ratio(lane, v['--bg']) >= 2.2, `${seed.name}: lane ${lane} vs background ${ratio(lane, v['--bg']).toFixed(2)}`);
  }
});

test('any accent keeps readable button text', () => {
  for (const seed of THEMES) {
    for (const accent of [...ACCENTS, '#ffffff', '#000000', '#777777']) {
      const v = derive(seed, accent).vars;
      assert.ok(ratio(v['--accent-text'], v['--accent']) >= 3, `${seed.name} + ${accent}`);
    }
  }
});

test('custom themes derive a full palette from four colors', () => {
  const t = derive({ id: 'custom', mode: 'light', bg: '#fdf6e3', surface: '#fffdf5', text: '#2a2a2a', accent: '#268bd2' });
  assert.equal(t.dark, false);
  for (const k of ['--border', '--bg-hover', '--bg-pop', '--text-dim', '--syn-keyword', '--term-bg']) assert.ok(t.vars[k], k);
  assert.equal(t.terminal.background, t.vars['--term-bg']);
});
