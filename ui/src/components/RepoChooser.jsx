import React, { useMemo } from 'react';
import { basename, laneColor } from '../lib/format.js';
import { SearchList } from './Dropdown.jsx';

// Searchable list of every repository Burl knows: favorites, your groups,
// recently opened, then everything else.
export function repoGroups(settings, current) {
  const favs = settings.favorites || [];
  const recent = (settings.recent || []).map((r) => r.path).filter((p) => !favs.includes(p)).slice(0, 12);
  const open = new Set(settings.tabs || []);
  const item = (p, key) => ({
    id: `${key}:${p}`,
    path: p,
    label: basename(p),
    current: p === current,
    title: p,
    keywords: p,
    detail: open.has(p) && p !== current ? 'open' : null,
  });
  const out = [];
  if (favs.length) {
    out.push({
      id: 'fav',
      label: 'Favorites',
      icon: 'star',
      items: favs.map((p, i) => ({ ...item(p, 'fav'), hint: i < 9 ? `⌃⌘${i + 1}` : null })),
    });
  }
  for (const g of settings.groups || []) {
    if (!g.paths.length) continue;
    out.push({ id: `g:${g.id}`, label: g.name, swatch: laneColor(g.color), items: g.paths.map((p) => item(p, g.id)) });
  }
  if (recent.length) out.push({ id: 'recent', label: 'Recently opened', icon: 'clock', items: recent.map((p) => item(p, 'recent')) });
  const shown = new Set([...favs, ...recent, ...(settings.groups || []).flatMap((g) => g.paths)]);
  const library = [...(settings.library || [])].sort((a, b) => basename(a).localeCompare(basename(b)));
  out.push({
    id: 'all',
    label: 'All repositories',
    icon: 'list',
    limit: 60,
    // when searching, search everything; otherwise list the ones not shown above
    items: (q) => (q ? library : library.filter((p) => !shown.has(p))).map((p) => item(p, 'all')),
  });
  return out;
}

export default function RepoChooser({ settings, current, onPick, footer, placeholder = 'Search repositories' }) {
  const groups = useMemo(
    () => repoGroups(settings, current),
    [settings.favorites, settings.recent, settings.groups, settings.library, settings.tabs, current], // eslint-disable-line react-hooks/exhaustive-deps
  );
  return (
    <SearchList
      groups={groups}
      placeholder={placeholder}
      emptyText="No repositories match"
      maxHeight={440}
      onPick={(it) => onPick(it.path)}
      footer={footer}
    />
  );
}
