// Turns the raw ref lists into pills per commit and folder trees for the sidebar.

export function buildRefMap(snap) {
  const map = new Map();
  if (!snap) return map;
  const add = (hash, pill) => {
    if (!map.has(hash)) map.set(hash, []);
    map.get(hash).push(pill);
  };
  const { local, remote, tags } = snap.refs;
  const merged = new Set();
  const byShort = new Map(); // a branch's name -> the remote branches called that
  for (const r of remote) byShort.has(r.short) ? byShort.get(r.short).push(r) : byShort.set(r.short, [r]);
  for (const b of local) {
    const twins = (byShort.get(b.name) || []).filter((r) => r.hash === b.hash);
    twins.forEach((t) => merged.add(t.name));
    add(b.hash, { kind: 'local', name: b.name, isHead: b.isHead, remotes: twins.map((t) => t.name), ref: b });
  }
  for (const r of remote) {
    if (merged.has(r.name)) continue;
    add(r.hash, { kind: 'remote', name: r.name, remote: r.remote, short: r.short, ref: r });
  }
  for (const t of tags) add(t.hash, { kind: 'tag', name: t.name, ref: t });
  if (!snap.branch && snap.head) add(snap.head, { kind: 'head', name: 'HEAD', isHead: true });
  const rank = (p) => (p.isHead ? 0 : p.kind === 'local' ? 1 : p.kind === 'remote' ? 2 : 3);
  for (const list of map.values()) list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return map;
}

// Build a nested tree from slash-separated names: feature/a, feature/b, main
export function buildTree(items, nameOf = (x) => x.name) {
  const root = { folders: new Map(), items: [] };
  for (const it of items) {
    const parts = nameOf(it).split('/');
    let node = root;
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      prefix += (prefix ? '/' : '') + parts[i];
      if (!node.folders.has(parts[i])) node.folders.set(parts[i], { name: parts[i], path: prefix, folders: new Map(), items: [] });
      node = node.folders.get(parts[i]);
    }
    node.items.push({ leaf: parts[parts.length - 1], item: it });
  }
  return root;
}

export function commitMatches(c, q, pills) {
  if (!q) return true;
  const s = q.toLowerCase();
  if (c.subject.toLowerCase().includes(s)) return true;
  if (c.body && c.body.toLowerCase().includes(s)) return true;
  if (c.author.toLowerCase().includes(s)) return true;
  if (c.email && c.email.toLowerCase().includes(s)) return true;
  if (c.hash.startsWith(s)) return true;
  if (pills && pills.some((p) => p.name.toLowerCase().includes(s))) return true;
  return false;
}

/** What a ref is, in words, for the pop-up: "Checked out · origin", "Remote", "Tag". */
export function refKind(p) {
  if (p.kind === 'head') return 'Checked out, no branch';
  if (p.kind === 'tag') return 'Tag';
  if (p.kind === 'remote') return 'Remote';
  const remotes = [...new Set((p.remotes || []).map((r) => r.split('/')[0]))].join(', ');
  const base = p.isHead ? 'Checked out' : 'Local';
  return remotes ? `${base} · ${remotes}` : base;
}
