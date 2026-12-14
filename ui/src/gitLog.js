// What Burl asked git to do (src-tauri/src/git/log.rs): each action with the git
// commands it ran and what they printed. The status bar shows the last one and
// Git Output lists them. Kept in memory only.
import { useSyncExternalStore } from 'react';
import { app, on } from './api.js';

const KEEP = 200;
let entries = []; // oldest first
const subs = new Set();
let started = false;

function add(list) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  for (const e of list) if (e && e.id != null) byId.set(e.id, e);
  entries = [...byId.values()].sort((a, b) => a.id - b.id).slice(-KEEP);
  subs.forEach((f) => f());
}

function start() {
  if (started) return;
  started = true;
  on('git:log', (e) => add([e]));
  app
    .gitLog()
    .then((list) => Array.isArray(list) && list.length && add(list))
    .catch(() => {});
}

const subscribe = (f) => {
  subs.add(f);
  return () => subs.delete(f);
};

export function useGitLog() {
  start();
  return useSyncExternalStore(subscribe, () => entries);
}

export function clearGitLog() {
  entries = [];
  subs.forEach((f) => f());
  app.clearGitLog().catch(() => {});
}

export { subcommand, mainCommand, commandLine, lastAction } from './lib/gitCommands.js';
