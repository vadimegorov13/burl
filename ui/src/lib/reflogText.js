// Undo history in plain words: git's reflog says "reset: moving to HEAD~1", this says
// "Moved main to 7ea240d". What it doesn't know keeps git's own text.
import { shortHash } from './format.js';

const q = (s) => `“${s}”`;
const name = (s) => (/^[0-9a-f]{40,64}$/.test(s) ? shortHash(s) : s.replace(/^refs\/(heads|remotes|tags)\//, ''));

/** What one entry did: { icon, text }. `branch` is the one that was checked out then, or null. */
export function describeStep(action, { hash = '', branch = null } = {}) {
  const a = action || '';
  const here = branch || 'HEAD';
  let m;
  if ((m = /^commit(?: \(([^)]*)\))?: (.*)$/.exec(a))) {
    if (m[1] === 'amend') return { icon: 'edit', text: `Changed the last commit to ${q(m[2])}` };
    if (m[1] === 'initial') return { icon: 'commit', text: `Made the first commit, ${q(m[2])}` };
    if (m[1] === 'merge') return { icon: 'merge', text: `Committed the merge ${q(m[2])}` };
    if (m[1] === 'cherry-pick') return { icon: 'commit', text: `Cherry-picked ${q(m[2])}` };
    return { icon: 'commit', text: `Committed ${q(m[2])}` };
  }
  if ((m = /^checkout: moving from (\S+) to (\S+)$/.exec(a))) return { icon: 'branch', text: m[1] === m[2] ? `Checked out ${name(m[2])} again` : `Switched from ${name(m[1])} to ${name(m[2])}` };
  if (/^reset: moving to /.test(a)) return { icon: 'undo', text: `Moved ${here} to ${shortHash(hash)}` };
  if ((m = /^merge (.+?): /.exec(a))) return { icon: 'merge', text: `Merged ${name(m[1])}` };
  if (/^pull\b[^:]*\((?:start|pick)\): /.test(a)) return { icon: 'pull', text: 'Pulling, with your commits replayed on top' };
  if (/^pull\b[^:]*: /.test(a)) return { icon: 'pull', text: 'Pulled' };
  if ((m = /^rebase\b[^:(]*\(([^)]*)\): (.*)$/.exec(a))) {
    const [, step, rest] = m;
    const to = /returning to (\S+)/.exec(rest);
    if (step === 'finish') return { icon: 'swap', text: `Rebased ${to ? name(to[1]) : here}` };
    if (step === 'abort') return { icon: 'undo', text: `Stopped the rebase${to ? ` of ${name(to[1])}` : ''}` };
    if (step === 'start') return { icon: 'swap', text: 'Started a rebase' };
    if (step === 'pick' || step === 'continue') return { icon: 'swap', text: `Rebase: replayed ${q(rest)}` };
    if (step === 'reword') return { icon: 'swap', text: `Rebase: reworded ${q(rest)}` };
    if (step === 'squash' || step === 'fixup') return { icon: 'swap', text: `Rebase: combined into ${q(rest)}` };
  }
  if ((m = /^cherry-pick: (.*)$/.exec(a))) return { icon: 'commit', text: `Cherry-picked ${q(m[1])}` };
  if ((m = /^revert: (.*)$/.exec(a))) return { icon: 'undo', text: `Committed ${q(m[1])}` };
  if (/^clone: /.test(a)) return { icon: 'download', text: 'Cloned the repository' };
  if ((m = /^Branch: renamed (\S+) to (\S+)$/.exec(a))) return { icon: 'edit', text: `Renamed ${name(m[1])} to ${name(m[2])}` };
  return { icon: 'clock', text: a };
}

/**
 * The entries of `git reflog` (newest first) worth showing, each with `icon` and `text`.
 * A reset that went nowhere (unstaging everything is one) is left out, except the newest:
 * that's where you are. `branch` is the one checked out now.
 */
export function describeHistory(list, branch) {
  const out = [];
  let on = branch || null;
  list.forEach((e, i) => {
    const before = list[i + 1];
    const stayed = before && before.hash === e.hash && /^reset: /.test(e.action);
    if (i === 0 || !stayed) out.push({ ...e, at: i, ...describeStep(e.action, { hash: e.hash, branch: on }) });
    // going back in time: before this switch, another branch was checked out
    const m = /^checkout: moving from (\S+) to \S+$/.exec(e.action || '');
    if (m) on = /^[0-9a-f]{7,64}$/.test(m[1]) ? null : m[1];
    const r = /^rebase\b[^:(]*\((?:finish|abort)\): returning to refs\/heads\/(\S+)/.exec(e.action || '');
    if (r) on = r[1];
  });
  return out;
}
