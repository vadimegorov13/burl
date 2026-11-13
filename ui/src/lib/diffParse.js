// Parses a single-file unified diff and builds patches for staging,
// unstaging or discarding individual hunks or lines with `git apply`.

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export function parseDiff(text) {
  const result = { header: [], hunks: [], binary: false, isNew: false, isDeleted: false, adds: 0, dels: 0 };
  if (!text) return result;
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;
  for (const line of lines) {
    const m = HUNK_RE.exec(line);
    if (m) {
      hunk = {
        header: line,
        oldStart: Number(m[1]),
        oldLines: m[2] == null ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newLines: m[4] == null ? 1 : Number(m[4]),
        context: m[5].trim(),
        lines: [],
      };
      oldNo = hunk.oldStart;
      newNo = hunk.newStart;
      result.hunks.push(hunk);
      continue;
    }
    if (!hunk) {
      if (line.startsWith('diff --git') && result.header.length) break; // only first file
      result.header.push(line);
      if (/^Binary files .* differ$/.test(line) || line.startsWith('GIT binary patch')) result.binary = true;
      if (line.startsWith('new file mode')) result.isNew = true;
      if (line.startsWith('deleted file mode')) result.isDeleted = true;
      continue;
    }
    if (line.startsWith('diff --git')) break;
    const type = line[0];
    const text = line.slice(1);
    if (type === '+') {
      hunk.lines.push({ type, text, oldNo: null, newNo: newNo++ });
      result.adds++;
    } else if (type === '-') {
      hunk.lines.push({ type, text, oldNo: oldNo++, newNo: null });
      result.dels++;
    } else if (type === '\\') {
      hunk.lines.push({ type, text: line, oldNo: null, newNo: null });
    } else {
      hunk.lines.push({ type: ' ', text, oldNo: oldNo++, newNo: newNo++ });
    }
  }
  return result;
}

function fileHeader(parsed) {
  // Keep only the lines git apply needs (diff --git … through +++).
  return parsed.header.filter((l) => !/^Binary files/.test(l));
}

function hunkHeader(oldStart, oldCount, newStart, newCount, ctx) {
  return `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@${ctx ? ' ' + ctx : ''}`;
}

function rawLine(l) {
  return l.type === '\\' ? l.text : l.type + l.text;
}

export function buildHunkPatch(parsed, hunkIndex) {
  const h = parsed.hunks[hunkIndex];
  return [...fileHeader(parsed), h.header, ...h.lines.map(rawLine)].join('\n') + '\n';
}

/**
 * Build a patch containing only the selected +/- lines of one hunk.
 * reverse=false: patch will be applied forward (staging from the working tree).
 * reverse=true:  patch will be applied with --reverse (unstaging from the index,
 *                or discarding from the working tree).
 */
export function buildLinesPatch(parsed, hunkIndex, selected, reverse = false) {
  const h = parsed.hunks[hunkIndex];
  const out = [];
  let oldCount = 0;
  let newCount = 0;
  let lastKept = true;
  h.lines.forEach((l, i) => {
    const isSel = selected.has(i);
    if (l.type === '\\') {
      if (lastKept) out.push(l.text);
      return;
    }
    if (l.type === ' ') {
      out.push(' ' + l.text);
      oldCount++;
      newCount++;
      lastKept = true;
      return;
    }
    const keepAsChange = isSel;
    // Unselected lines: in forward mode '+' is dropped and '-' becomes context;
    // in reverse mode '+' becomes context and '-' is dropped.
    if (keepAsChange) {
      out.push(l.type + l.text);
      if (l.type === '+') newCount++;
      else oldCount++;
      lastKept = true;
    } else if ((l.type === '-' && !reverse) || (l.type === '+' && reverse)) {
      out.push(' ' + l.text);
      oldCount++;
      newCount++;
      lastKept = true;
    } else {
      lastKept = false;
    }
  });
  const header = hunkHeader(h.oldStart, oldCount, h.newStart, newCount, h.context);
  return [...fileHeader(parsed), header, ...out].join('\n') + '\n';
}

// Pair up removed/added lines inside a hunk for side-by-side display.
export function splitRows(hunk) {
  const rows = [];
  const lines = hunk.lines.filter((l) => l.type !== '\\');
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.type === ' ') {
      rows.push({ left: l, right: l });
      i++;
      continue;
    }
    const dels = [];
    const adds = [];
    while (i < lines.length && lines[i].type === '-') dels.push(lines[i++]);
    while (i < lines.length && lines[i].type === '+') adds.push(lines[i++]);
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) rows.push({ left: dels[k] || null, right: adds[k] || null });
  }
  return rows;
}
