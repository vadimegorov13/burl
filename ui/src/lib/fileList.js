// The changed files as a list: which are selected, which match the filter, and as folders.

/**
 * What's selected after a click on `path`, in a list in this order.
 * `sel` is { paths, anchor } or null; ⌘ adds or removes one, ⇧ selects up to the anchor.
 */
export function selectFile(sel, order, path, { toggle = false, range = false } = {}) {
  const at = order.indexOf(path);
  if (at < 0) return sel;
  if (range && sel && order.includes(sel.anchor)) {
    const from = order.indexOf(sel.anchor);
    return { paths: order.slice(Math.min(from, at), Math.max(from, at) + 1), anchor: sel.anchor };
  }
  if (toggle) {
    const had = sel ? sel.paths : [];
    const paths = had.includes(path) ? had.filter((p) => p !== path) : [...had, path];
    return paths.length ? { paths, anchor: path } : null;
  }
  return { paths: [path], anchor: path };
}

/** The selection without files that left the list; null when none is left. */
export function keepSelected(sel, order) {
  if (!sel) return null;
  const here = new Set(order);
  const paths = sel.paths.filter((p) => here.has(p));
  if (paths.length === sel.paths.length) return sel;
  return paths.length ? { paths, anchor: here.has(sel.anchor) ? sel.anchor : paths[0] } : null;
}

/** Every word has to be somewhere in the path. */
export function filterFiles(files, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return files;
  return files.filter((f) => {
    const p = f.path.toLowerCase();
    return words.every((w) => p.includes(w));
  });
}

/** The file to go on to when `path` left the list: the next one that's still there, or the last before it. */
export function nextFile(before, after, path) {
  const still = new Set(after);
  const at = before.indexOf(path);
  if (at < 0) return null;
  return before.slice(at + 1).find((p) => still.has(p)) || before.slice(0, at).reverse().find((p) => still.has(p)) || null;
}

/**
 * Files as folders: rows { dir, name, depth, files } and { file, depth } in the
 * order they show. A folder with nothing but one folder in it shares its row.
 */
export function folderRows(files, folded = new Set()) {
  const root = { dirs: new Map(), files: [], all: [] };
  for (const f of files) {
    const parts = f.path.replace(/\/$/, '').split('/');
    let node = root;
    let dir = '';
    for (const part of parts.slice(0, -1)) {
      dir = dir ? `${dir}/${part}` : part;
      if (!node.dirs.has(part)) node.dirs.set(part, { dir, dirs: new Map(), files: [], all: [] });
      node = node.dirs.get(part);
      node.all.push(f);
    }
    node.files.push(f);
  }
  const rows = [];
  const walk = (node, depth) => {
    for (let [name, d] of [...node.dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
      while (!d.files.length && d.dirs.size === 1) {
        const [[n, only]] = d.dirs;
        name = `${name}/${n}`;
        d = only;
      }
      rows.push({ dir: d.dir, name, depth, files: d.all });
      if (!folded.has(d.dir)) walk(d, depth + 1);
    }
    for (const file of node.files) rows.push({ file, depth });
  };
  walk(root, 0);
  return rows;
}
