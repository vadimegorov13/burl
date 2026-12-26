// What changed within a line: pairs the removed lines of a change with the added
// ones and compares them word by word.

const LONG_LINE = 1000;
const LONG_HUNK = 400;
const ALIKE = 0.4;
const AHEAD = 4;

// words (with their accents), runs of space, and everything else one character at a time
const words = (s) => s.match(/[\p{L}\p{N}_]\p{M}*(?:[\p{L}\p{N}_]\p{M}*)*|\s+|\P{M}\p{M}*|\p{M}/gu) || [];

/** Where two lines differ: { a, b, alike }, with a and b as [from, to] in characters. */
export function wordRanges(oldText, newText) {
  const a = words(oldText);
  const b = words(newText);
  const same = [new Array(a.length).fill(false), new Array(b.length).fill(false)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    same[0][start] = true;
    same[1][start] = true;
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
    same[0][endA] = true;
    same[1][endB] = true;
  }
  // the longest run of words both have, in order, in what's left between
  const h = endA - start;
  const w = endB - start;
  if (h && w) {
    const len = Array.from({ length: h + 1 }, () => new Uint16Array(w + 1));
    for (let i = h - 1; i >= 0; i--) {
      for (let j = w - 1; j >= 0; j--) len[i][j] = a[start + i] === b[start + j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
    }
    for (let i = 0, j = 0; i < h && j < w; ) {
      if (a[start + i] === b[start + j]) {
        same[0][start + i++] = true;
        same[1][start + j++] = true;
      } else if (len[i + 1][j] >= len[i][j + 1]) i++;
      else j++;
    }
  }
  const ranges = (list, ok) => {
    const out = [];
    let at = 0;
    list.forEach((t, i) => {
      if (!ok[i]) {
        const last = out[out.length - 1];
        if (last && last[1] === at) last[1] = at + t.length;
        else out.push([at, at + t.length]);
      }
      at += t.length;
    });
    return out;
  };
  const kept = a.reduce((n, t, i) => n + (same[0][i] && t.trim() ? t.length : 0), 0);
  const size = (list) => list.reduce((n, t) => n + (t.trim() ? t.length : 0), 0);
  const total = Math.max(size(a), size(b));
  return { a: ranges(a, same[0]), b: ranges(b, same[1]), alike: total ? kept / total : 1 };
}

/** For a hunk's lines: line number in the hunk → the parts to mark. */
export function hunkMarks(lines) {
  const marks = new Map();
  if (lines.length > LONG_HUNK) return marks;
  let del = [];
  let add = [];
  const flush = () => {
    // each removed line goes with the first added one like it, a few lines on at most
    let from = 0;
    for (const d of del) {
      for (let j = from; j < Math.min(from + AHEAD, add.length); j++) {
        const [x, y] = [lines[d].text, lines[add[j]].text];
        if (x.length > LONG_LINE || y.length > LONG_LINE) continue;
        const r = wordRanges(x, y);
        if (r.alike < ALIKE) continue;
        if (r.a.length) marks.set(d, r.a);
        if (r.b.length) marks.set(add[j], r.b);
        from = j + 1;
        break;
      }
    }
    del = [];
    add = [];
  };
  lines.forEach((l, i) => {
    if (l.type === '-') {
      if (add.length) flush();
      del.push(i);
    } else if (l.type === '+') add.push(i);
    else if (l.type !== '\\') flush();
  });
  flush();
  return marks;
}

/** Puts <mark> around those parts of coloured code, whose tags and entities don't count as text. */
export function markHtml(html, ranges) {
  if (!ranges || !ranges.length) return html;
  let out = '';
  let at = 0; // in the text
  let r = 0;
  let on = false;
  for (const [piece] of html.matchAll(/<[^>]*>|&[#\w]+;|[^<&]+|[<&]/g)) {
    if (piece[0] === '<' && piece.length > 1) {
      // a mark never crosses a tag
      out += on ? `</mark>${piece}<mark>` : piece;
      continue;
    }
    const entity = piece[0] === '&' && piece.length > 1;
    const size = entity ? 1 : piece.length;
    let i = 0;
    while (i < size) {
      while (r < ranges.length && ranges[r][1] <= at) r++;
      const inside = r < ranges.length && ranges[r][0] <= at;
      if (inside !== on) {
        out += inside ? '<mark>' : '</mark>';
        on = inside;
      }
      const stop = r < ranges.length ? (inside ? ranges[r][1] : ranges[r][0]) : Infinity;
      const n = Math.min(size - i, stop - at);
      out += entity ? piece : piece.slice(i, i + n);
      i += n;
      at += n;
    }
  }
  if (on) out += '</mark>';
  return out.replaceAll('<mark></mark>', '');
}
