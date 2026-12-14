// Work running in the background (auto-fetch, Fetch all and Pull all, Radar
// refreshing), for the status bar's spinner. Work you started and wait for
// shows where you started it instead.
import { useSyncExternalStore } from 'react';

let jobs = []; // { id, label }
let next = 1;
const subs = new Set();
const changed = () => subs.forEach((f) => f());

/** Start a job; call done() when it ends (it's safe to call twice). */
export function startJob(label) {
  const id = next++;
  jobs = [...jobs, { id, label }];
  changed();
  return {
    update(text) {
      if (!jobs.some((j) => j.id === id)) return;
      jobs = jobs.map((j) => (j.id === id ? { ...j, label: text } : j));
      changed();
    },
    done() {
      if (!jobs.some((j) => j.id === id)) return;
      jobs = jobs.filter((j) => j.id !== id);
      changed();
    },
  };
}

const subscribe = (f) => {
  subs.add(f);
  return () => subs.delete(f);
};

export function useJobs() {
  return useSyncExternalStore(subscribe, () => jobs);
}
