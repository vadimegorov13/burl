// Splits a file with conflict markers into plain runs and conflicts.
export function parseConflicts(text) {
  const lines = text.split('\n');
  const trailingNewline = lines.length > 0 && lines[lines.length - 1] === '';
  if (trailingNewline) lines.pop();
  const parts = [];
  let plain = [];
  let cur = null;
  let where = null;
  for (const line of lines) {
    if (!cur && line.startsWith('<<<<<<<')) {
      if (plain.length) parts.push({ type: 'text', lines: plain });
      plain = [];
      cur = { type: 'conflict', ours: [], base: null, theirs: [], oursLabel: line.slice(7).trim(), theirsLabel: '' };
      where = 'ours';
    } else if (cur && where === 'ours' && line.startsWith('|||||||')) {
      cur.base = [];
      where = 'base';
    } else if (cur && (where === 'ours' || where === 'base') && line.startsWith('=======')) {
      where = 'theirs';
    } else if (cur && where === 'theirs' && line.startsWith('>>>>>>>')) {
      cur.theirsLabel = line.slice(7).trim();
      parts.push(cur);
      cur = null;
      where = null;
    } else if (cur) {
      cur[where].push(line);
    } else {
      plain.push(line);
    }
  }
  if (cur) {
    // An unfinished marker: keep it as text so nothing is lost.
    plain = [...plain, `<<<<<<< ${cur.oursLabel}`, ...cur.ours, ...(cur.base ? ['|||||||', ...cur.base] : []), '=======', ...cur.theirs];
  }
  if (plain.length) {
    const last = parts[parts.length - 1];
    if (last && last.type === 'text') last.lines.push(...plain);
    else parts.push({ type: 'text', lines: plain });
  }
  return { parts, trailingNewline };
}

export function resolvedLines(c, choice, custom) {
  switch (choice) {
    case 'ours': return c.ours;
    case 'theirs': return c.theirs;
    case 'ours-theirs': return [...c.ours, ...c.theirs];
    case 'theirs-ours': return [...c.theirs, ...c.ours];
    case 'base': return c.base || [];
    case 'custom': return (custom || '').split('\n');
    default: return null;
  }
}

export function buildResult(parsed, choices, customs) {
  const out = [];
  let unresolved = 0;
  parsed.parts.forEach((p, i) => {
    if (p.type === 'text') out.push(...p.lines);
    else {
      const r = resolvedLines(p, choices[i], customs[i]);
      if (r) out.push(...r);
      else {
        unresolved++;
        out.push(`<<<<<<< ${p.oursLabel}`, ...p.ours, '=======', ...p.theirs, `>>>>>>> ${p.theirsLabel}`);
      }
    }
  });
  return { text: out.join('\n') + (parsed.trailingNewline ? '\n' : ''), unresolved };
}
