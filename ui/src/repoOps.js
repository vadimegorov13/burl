// Fetch or pull many repositories at once (a group, favorites, a selection),
// with per-repository status the Repositories screen shows inline.
import { git } from './api.js';
import { ui } from './ui.js';
import { basename } from './lib/format.js';
import { startJob } from './jobs.js';

let ops = {}; // path -> { state: 'queued'|'running'|'ok'|'error', kind, msg }
const listeners = new Set();

function set(path, value) {
  ops = { ...ops, [path]: value };
  listeners.forEach((l) => l(ops));
}

export function getOps() {
  return ops;
}

export function subscribeOps(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function reason(e) {
  const s = `${e.message || ''}\n${e.stderr || ''}`;
  if (/askpass|could not read (Username|Password)|Authentication failed|Permission denied \(publickey/i.test(s)) {
    return 'Needs sign-in. Open the repository and pull once to log in.';
  }
  if (/no tracking information/i.test(s)) return 'The current branch has no upstream branch.';
  if (/Not possible to fast-forward|divergent/i.test(s)) return 'Branch has diverged from the remote. Open it to merge or rebase.';
  if (/does not appear to be a git repository|No such remote|no remote/i.test(s)) return 'No remote to fetch from.';
  return e.message || 'Failed';
}

/**
 * kind: 'fetch' | 'pull'. Runs four at a time in the background (never shows
 * password prompts) and calls onEach(path) after each finishes.
 */
export async function runOnRepos(paths, kind, { pullMode = 'ff', label = '', onEach = () => {} } = {}) {
  const list = [...new Set(paths)];
  if (!list.length) return { ok: 0, failed: 0 };
  list.forEach((p) => set(p, { state: 'queued', kind }));
  let i = 0;
  let failed = 0;
  const verb = kind === 'fetch' ? 'Fetching' : 'Pulling';
  const prog = ui.progress(`${verb} ${label || `${list.length} repositories`}…`);
  const job = startJob(`${verb} ${list.length} repositor${list.length === 1 ? 'y' : 'ies'}`);
  let done = 0;
  const worker = async () => {
    while (i < list.length) {
      const p = list[i++];
      set(p, { state: 'running', kind });
      try {
        if (kind === 'fetch') {
          await git.fetch(p, { background: true });
        } else {
          const r = await git.pull(p, pullMode, { background: true });
          if (r && r.conflicts) throw new Error('Stopped with conflicts. Open the repository to resolve them.');
        }
        set(p, { state: 'ok', kind });
      } catch (e) {
        failed++;
        set(p, { state: 'error', kind, msg: reason(e) });
      }
      done++;
      prog.update(`${basename(p)} · ${done}/${list.length}`);
      job.update(`${verb} repositories · ${done} of ${list.length}`);
      onEach(p);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, list.length) }, worker));
  job.done();
  const what = `${list.length} repositor${list.length === 1 ? 'y' : 'ies'}`;
  if (failed) {
    prog.close();
    ui.toast(`${kind === 'fetch' ? 'Fetched' : 'Pulled'} ${what}; ${failed} failed (hover the ✗ to see why).`, { kind: 'warn', timeout: 7000 });
  } else {
    prog.done(`${kind === 'fetch' ? 'Fetched' : 'Pulled'} ${what}`);
  }
  // clear the green ticks after a while; keep errors until the next run
  setTimeout(() => list.forEach((p) => ops[p] && ops[p].state === 'ok' && set(p, undefined)), 6000);
  return { ok: list.length - failed, failed };
}
