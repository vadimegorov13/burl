// The menu's shortcuts, as the Rust side built them (menu.rs): every item, its
// shortcut now and Burl's own. Settings › Shortcuts changes them here; the menu
// is built again, every hint written as Burl's shortcut shows the new one (keys()),
// and on Windows and Linux the interface's own matcher follows at once.

import { useSyncExternalStore } from 'react';
import { app, on } from './api.js';
import { platform, setHintMap } from './platform.js';
import { hintMap, overridesOf } from './shortcuts.js';

let list = [];
let version = 0;
let paused = false;
const subs = new Set();

// The menu is built again on each call; one at a time, in order, so a pause
// can't land after the save that follows it.
let chain = Promise.resolve();
const inTurn = (f) => (chain = chain.then(f, f));

function set(next) {
  if (!Array.isArray(next)) return;
  list = next;
  setHintMap(hintMap(list, platform()));
  version++;
  subs.forEach((f) => f());
}

let started = false;
/** Reads the list, and keeps it current. */
export function loadShortcuts() {
  if (!started) {
    started = true;
    on('shortcuts', set);
  }
  return app.menuShortcuts().then(set, () => {});
}

export const getShortcuts = () => list;
export const shortcutsPaused = () => paused;

const subscribe = (f) => {
  subs.add(f);
  return () => subs.delete(f);
};

/** The list, re-rendering when a shortcut changes. */
export function useShortcuts() {
  useSyncExternalStore(subscribe, () => version);
  return list;
}

/** Gives item `id` the shortcut `accel` (null: none); `also` changes others in the same go. */
export async function setShortcut(id, accel, also = {}) {
  const changes = { ...also, [id]: accel };
  const next = list.map((s) => (s.id in changes ? { ...s, accel: changes[s.id] || null } : s));
  set(next); // at once; the menu follows
  set(await inTurn(() => app.setShortcuts(overridesOf(next))));
}

/** Every shortcut back to Burl's own. */
export async function resetShortcuts() {
  set(list.map((s) => ({ ...s, accel: s.default || null })));
  set(await inTurn(() => app.setShortcuts({})));
}

/** While Settings listens for new keys, the menu's shortcuts don't run. */
export function pauseShortcuts(on) {
  if (paused === on) return Promise.resolve();
  paused = on;
  return inTurn(() => app.pauseShortcuts(on).catch(() => {}));
}
