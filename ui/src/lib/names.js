// What git accepts as a name (git help check-ref-format), said in plain words while you
// type. Each check returns the reason a name can't be used, or null.

export const cleanName = (s) => (s || '').trim().replace(/\s+/g, '-');

function refProblem(n, what) {
  if (n.startsWith('-')) return `A ${what} name can’t start with a dash`;
  if (n === '@' || n === 'HEAD') return `Git keeps the name ${n} for itself`;
  const bad = /[~^:?*[\]\\\x00-\x1f\x7f]/.exec(n);
  if (bad && bad[0] !== ']') return `A ${what} name can’t contain ${bad[0] < ' ' || bad[0] === '\x7f' ? 'control characters' : bad[0]}`;
  if (n.includes('..')) return `A ${what} name can’t contain two dots in a row`;
  if (n.includes('@{')) return `A ${what} name can’t contain @{`;
  if (n.startsWith('/') || n.endsWith('/') || n.includes('//')) return `Put a word on both sides of each /`;
  if (n.endsWith('.')) return `A ${what} name can’t end with a dot`;
  const parts = n.split('/');
  if (parts.some((p) => p.startsWith('.'))) return `No part of a ${what} name can start with a dot`;
  if (parts.some((p) => p.endsWith('.lock'))) return `No part of a ${what} name can end with .lock`;
  return null;
}

/** taken: the names in use; self: the one being renamed, which may keep its name. */
export function branchProblem(raw, taken = [], self = null) {
  const n = cleanName(raw);
  if (!n) return null; // empty is "required", not wrong
  const p = refProblem(n, 'branch');
  if (p) return p;
  const others = taken.filter((t) => t !== self);
  if (others.includes(n)) return `${n} already exists`;
  if (others.some((t) => t.startsWith(`${n}/`))) return `There’s already a folder of branches called ${n}`;
  const parts = n.split('/');
  for (let i = 1; i < parts.length; i++) {
    const folder = parts.slice(0, i).join('/');
    if (others.includes(folder)) return `${folder} is a branch, so it can’t be a folder too`;
  }
  return null;
}

export function tagProblem(raw, taken = []) {
  const n = (raw || '').trim();
  if (!n) return null;
  if (/\s/.test(n)) return 'A tag name can’t contain spaces';
  return refProblem(n, 'tag') || (taken.includes(n) ? `${n} already exists` : null);
}

export function remoteProblem(raw, taken = [], self = null) {
  const n = (raw || '').trim();
  if (!n) return null;
  if (/\s/.test(n)) return 'A remote name can’t contain spaces';
  return refProblem(n, 'remote') || (taken.some((t) => t === n && t !== self) ? `${n} already exists` : null);
}

export const emailProblem = (raw) => {
  const s = (raw || '').trim();
  return s && !/^[^\s@<>]+@[^\s@<>]+$/.test(s) ? 'That doesn’t look like an email address' : null;
};

/** Text that could be cloned: an address with a repository in it, not any web page. */
export function looksLikeRepo(raw) {
  const s = (raw || '').trim();
  if (!s || s.length > 500 || /\s/.test(s)) return false;
  if (/^[\w.+-]+@[\w.-]+:[^/].*$/.test(s) || /^(ssh|git):\/\/[^/]+\/.+/.test(s)) return true;
  if (!/^https?:\/\//.test(s)) return false;
  if (/^https?:\/\/[^/]+\/.+\.git\/?$/.test(s)) return true;
  return /^https?:\/\/(github\.com|gitlab\.com|bitbucket\.org|codeberg\.org)\/[^/?#]+\/[^/?#]+\/?$/.test(s);
}

/** The folder git would make for an address. */
export function repoNameOf(url) {
  const m = /([^/:\\]+?)(\.git)?[/\\]?$/.exec((url || '').trim());
  return m ? m[1] : '';
}
