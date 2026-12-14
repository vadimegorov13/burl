// The stylesheet must parse as whole rules: one unclosed brace swallows every
// rule after it without any error (a merge once lost the `}` of `.pref-sub`
// and switched off all of Settings › Accounts' styles).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../../ui/styles.css', import.meta.url), 'utf8');

test('styles.css has balanced braces and no merge markers', () => {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0;
  let line = 1;
  for (const c of text) {
    if (c === '\n') line++;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      assert.ok(depth >= 0, `a } with nothing to close, near line ${line} (comments removed)`);
    }
  }
  assert.equal(depth, 0, 'a { is never closed');
  assert.doesNotMatch(css, /^(<{7}|={7}|>{7})( |$)/m, 'merge conflict markers left in the stylesheet');
});

test('no top-level rule starts inside another rule', () => {
  // A selector at the start of a line while a plain rule is open means a } went missing.
  const lines = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).split('\n');
  let depth = 0;
  let inAt = 0;
  lines.forEach((l, i) => {
    if (depth === 1 && !inAt && /^[.#a-z*:[]/i.test(l) && l.includes('{')) assert.fail(`rule at line ${i + 1} starts inside another rule`);
    for (const c of l) {
      if (c === '{') {
        if (depth === 0 && /^\s*@/.test(l)) inAt = 1;
        depth++;
      } else if (c === '}') {
        depth--;
        if (depth === 0) inAt = 0;
      }
    }
  });
});
