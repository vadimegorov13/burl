import React, { useMemo } from 'react';
import { repoGroups } from '../lib/library.js';
import { SearchList } from './Dropdown.jsx';

// Searchable list of every repository Burl knows, each once: favorites, your
// groups, recently opened, then everything else (lib/library.js).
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
