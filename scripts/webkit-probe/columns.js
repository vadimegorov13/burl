// Which borders light up while one is dragged, and where each column handle
// can be grabbed, measured in a hidden WebKit view (probe.swift) against the
// real stylesheet. docs/COLUMN_RESIZE_HIGHLIGHT.md, "Done when".
//
// Not covered here: :hover needs a real pointer, which a hidden view can't
// have, so "hover lights one handle" and "hover is silent during a drag" are
// left to the stylesheet's selectors.

const HEADER_Y = 17; // a row of pixels through the header titles
const BODY_Y = 100; // a row through the graph body, below the header
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const lines = [];
let ok = true;
function check(name, pass, detail) {
  ok = ok && !!pass;
  lines.push(`${pass ? 'ok  ' : 'FAIL'}  ${name}${detail ? `  [${detail}]` : ''}`);
}

const handle = (col) => document.querySelector(`.col-resize[data-col="${col}"]`);
const COLS = ['refs', 'graph', 'author', 'date', 'sha'];

// The border each handle straddles: a left-side column's right edge, a right-side column's left edge.
function border(col) {
  const h = handle(col);
  const t = h.parentElement.getBoundingClientRect();
  return h.classList.contains('left') ? t.right : t.left;
}

// Where elementFromPoint finds each handle along the header, in 0.5 px steps.
function hitRanges() {
  const out = {};
  for (let x = 0; x < 1000; x += 0.5) {
    const e = document.elementFromPoint(x, HEADER_Y);
    if (e && e.classList.contains('col-resize')) {
      const k = e.dataset.col;
      (out[k] = out[k] || [x, x])[1] = x;
    }
  }
  return out;
}

function clear() {
  document.body.className = '';
  document.querySelectorAll('.dragging').forEach((e) => e.classList.remove('dragging'));
}

function* steps() {
  const accent = css('--accent');
  const sep = css('--border-strong');
  const rows = (extra = []) => ({
    kind: 'snap',
    rows: [{ name: 'header', y: HEADER_Y, color: accent, tol: 40 }, { name: 'body', y: BODY_Y, color: accent, tol: 40 }, ...extra],
  });
  const borders = Object.fromEntries(COLS.map((c) => [c, border(c)]));
  lines.push(`borders at x = ${COLS.map((c) => borders[c]).join(', ')} (${COLS.join(', ')}); accent ${accent}`);

  // Each handle can be grabbed across 9 px centred on its border: its box is
  // 9 px wide around the border, and elementFromPoint finds it everywhere in
  // that box (before the fix only the 4 px inside its own column could be grabbed).
  const hits = hitRanges();
  for (const c of COLS) {
    const r = hits[c];
    const box = handle(c).getBoundingClientRect();
    const centre = (box.left + box.right) / 2;
    let everywhere = true;
    for (let x = box.left; x < box.right; x += 0.5) {
      const e = document.elementFromPoint(x, HEADER_Y);
      if (!(e && e.dataset.col === c)) everywhere = false;
    }
    check(
      `${c} handle can be grabbed across 9 px centred on its border`,
      r && box.width === 9 && everywhere && Math.abs(centre - borders[c]) <= 1,
      r ? `box ${box.left}–${box.right}, elementFromPoint hits ${r[0]}–${r[1]}, border ${borders[c]}` : 'never hit',
    );
  }

  let r = yield rows();
  check('at rest nothing is lit', r.runs.header === 'none' && r.runs.body === 'none', `header ${r.runs.header}; body ${r.runs.body}`);

  // The faint resting separators now show, one on each border (they were clipped).
  // A 1 px line comes back blended in the snapshot, so a dark grey can't be
  // matched closely: paint them a colour nothing else has for this one look.
  const MARK = '#ff00ff';
  document.documentElement.style.setProperty('--border-strong', MARK);
  r = yield { kind: 'snap', rows: [{ name: 'separators', y: HEADER_Y, color: MARK, tol: 120 }] };
  document.documentElement.style.removeProperty('--border-strong');
  const lines4 = COLS.map((c) => Math.floor(handle(c).getBoundingClientRect().left + 4)).join(', ');
  check('the resting separators show, one on each border', r.runs.separators === lines4, `expected at ${lines4}; found at ${r.runs.separators} (painted ${MARK} instead of ${sep})`);

  document.body.classList.add('resizing');
  r = yield rows();
  check('body.resizing alone lights nothing', r.runs.header === 'none' && r.runs.body === 'none', `header ${r.runs.header}; body ${r.runs.body}`);

  // Dragging each column border lights that border only, on the border itself.
  for (const c of COLS) {
    clear();
    document.body.classList.add('resizing');
    handle(c).classList.add('dragging');
    r = yield rows();
    const runs = r.runs.header.split(', ');
    const [a, b] = (runs[0] || '').split('-').map(Number);
    const single = runs.length === 1 && a <= borders[c] && b >= borders[c] - 1 && b - a <= 2;
    check(`dragging ${c} lights its border only`, single && r.runs.body === 'none', `header ${r.runs.header}; body ${r.runs.body}; border ${borders[c]}`);
  }
  clear();
  document.body.classList.add('resizing');
  handle('refs').classList.add('dragging');
  r = yield rows();
  check('dragging Branch / Tag: accent at 384–385 only', r.runs.header === '384-385' && r.runs.body === 'none', `header ${r.runs.header}; body ${r.runs.body}`);

  // Dragging a panel divider lights that divider only; no column border.
  clear();
  document.body.classList.add('resizing');
  document.querySelector('.resizer.left').classList.add('dragging');
  r = yield rows();
  check('dragging the sidebar divider: accent at 199–201 only', r.runs.header === '199-201' && r.runs.body === '199-201', `header ${r.runs.header}; body ${r.runs.body}`);

  clear();
  document.body.classList.add('resizing');
  document.querySelector('.resizer.right').classList.add('dragging');
  r = yield rows();
  check('dragging the details divider: accent at 738–740 only', r.runs.header === '738-740' && r.runs.body === '738-740', `header ${r.runs.header}; body ${r.runs.body}`);

  // A branch being dragged lights no handle either.
  clear();
  document.body.classList.add('ref-dragging');
  r = yield rows();
  check('body.ref-dragging lights nothing', r.runs.header === 'none' && r.runs.body === 'none', `header ${r.runs.header}; body ${r.runs.body}`);
  clear();

  // A column at its minimum width cuts its label with an ellipsis, inside the cell.
  const title = document.querySelector('.g-refs-title');
  const label = title.querySelector('.g-col-label');
  title.style.width = '60px';
  const t = title.getBoundingClientRect();
  const l = label.getBoundingClientRect();
  const padRight = parseFloat(getComputedStyle(title).paddingRight);
  const borderRight = parseFloat(getComputedStyle(title).borderRightWidth);
  check(
    'a narrow column cuts its label inside the cell',
    l.right <= t.right - padRight - borderRight + 0.5 && label.scrollWidth > label.clientWidth && getComputedStyle(label).textOverflow === 'ellipsis',
    `label ${l.left}–${l.right} in cell ${t.left}–${t.right}; text ${label.scrollWidth} px in ${label.clientWidth} px`,
  );
  title.style.width = '184px';

  return { kind: 'done', ok, text: lines.join('\n') };
}

const run = steps();
window.probe = { next: (input) => run.next(input).value };
