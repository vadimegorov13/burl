// Graph table columns: which are shown and how wide. The commit message column
// always shows and takes whatever width is left.

export const COLUMN_DEFS = [
  { id: 'refs', label: 'Branch / Tag', side: 'left', min: 40 }, // below 92 px it folds to one tile a row
  { id: 'graph', label: 'Graph', side: 'left', min: 32 }, // narrow lanes squeeze, then fold to one column
  { id: 'message', label: 'Commit message', flex: true },
  { id: 'author', label: 'Author', side: 'right', min: 60 },
  { id: 'date', label: 'Date', side: 'right', min: 60 },
  { id: 'sha', label: 'SHA', side: 'right', min: 50 },
];

export const DEFAULT_COLUMNS = {
  refs: { show: true, width: 184 },
  graph: { show: true, width: null }, // null = fit the lanes
  author: { show: false, width: 140 },
  date: { show: true, width: 112 },
  sha: { show: false, width: 76 },
};

export function resolveColumns(saved) {
  const out = {};
  for (const id of Object.keys(DEFAULT_COLUMNS)) {
    const s = (saved && saved[id]) || {};
    out[id] = {
      show: s.show != null ? !!s.show : DEFAULT_COLUMNS[id].show,
      width: s.width !== undefined ? s.width : DEFAULT_COLUMNS[id].width,
    };
  }
  return out;
}
