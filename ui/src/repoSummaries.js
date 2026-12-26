// What each repository is up to (branch, changes, to pull and push), shared by
// Repositories and Radar. The last answer shows at once and is asked for again
// each time a screen that needs it opens or the window comes back; nothing is
// asked twice at the same time.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { git, on } from './api.js';
import { summaryStore } from './lib/summaryStore.js';

const store = summaryStore((paths) => git.summaries(paths));

export const refreshSummary = (path) => store.ask([path], { again: true });

/** `{ sum: { path: summary }, loading, load }` for these repositories, kept up to date. */
export function useSummaries(paths) {
  const sum = useSyncExternalStore(store.subscribe, store.get);
  const [loading, setLoading] = useState(false);
  const key = paths.join('\n');
  const list = useMemo(() => paths, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const load = useCallback(async () => {
    setLoading(true);
    await store.ask(list);
    setLoading(false);
  }, [list]);
  useEffect(() => {
    load();
    return on('window:focus', load);
  }, [load]);
  return { sum, loading, load };
}
