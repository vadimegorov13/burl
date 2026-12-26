// Profile pictures keyed by lower-cased author email. The main process sends
// data: URLs; we decode each into an Image so the graph canvas can draw it.
import { useSyncExternalStore } from 'react';

const urls = new Map();
const images = new Map();
const requested = new Set();
const listeners = new Set();
let version = 0;

function bump() {
  version++;
  listeners.forEach((l) => l());
}

export function setAvatars(map) {
  for (const [email, url] of Object.entries(map || {})) {
    if (!url || urls.get(email) === url) continue;
    urls.set(email, url);
    const img = new Image();
    img.onload = () => {
      images.set(email, img);
      bump();
    };
    img.src = url;
  }
}

export function clearAvatars() {
  urls.clear();
  images.clear();
  requested.clear();
  bump();
}

/** Emails without a picture and not yet asked about for this repo (and marks them asked). */
export function takeUnrequested(root, emails) {
  const out = [];
  for (const raw of emails) {
    const e = String(raw || '').toLowerCase();
    const key = `${root}\0${e}`;
    if (e && !requested.has(key)) {
      requested.add(key);
      if (!urls.has(e)) out.push(e); // another repository's authors may have brought it already
    }
  }
  return out;
}

export function avatarUrl(email) {
  return email && images.has(email.toLowerCase()) ? urls.get(email.toLowerCase()) : null;
}

export function avatarImage(email) {
  return email ? images.get(email.toLowerCase()) || null : null;
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useAvatarVersion() {
  return useSyncExternalStore(subscribe, () => version);
}
