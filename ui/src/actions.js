import { git, app, on, popupMenu } from './api.js';
import { ui } from './ui.js';
import { shortHash } from './lib/format.js';
import { hostFor } from './lib/hosting.js';
import { sourceFromKey, targetFromKey, canDrop, relationTarget, relationRefs, dropMenu, menuInfo, leafOf } from './lib/refDrop.js';
import { RebaseDialog, ReflogDialog, SearchDialog } from './components/Dialogs.jsx';
import { revealLabel } from './platform.js';

// ------------------------------------------------------------ undo journal
// What Burl itself did to each repository, newest last, with how to undo it.
// Kept per repository while the app is open. An entry only undoes while HEAD is
// still where the action left it; otherwise the reflog (Undo history) is the way back.
const journals = new Map();
const journalListeners = new Set();
export function journalFor(root) {
  return journals.get(root) || [];
}
export function onJournal(fn) {
  journalListeners.add(fn);
  return () => journalListeners.delete(fn);
}
function setJournal(root, list) {
  journals.set(root, list);
  journalListeners.forEach((f) => f(root));
}
function remember(root, entry) {
  setJournal(root, [...journalFor(root), { ...entry, at: Date.now() }].slice(-30));
}

const BRANCH_FIELD = (value = '') => ({ name: 'name', label: 'Branch name', value, placeholder: 'feature/my-change', autofocus: true });

function cleanBranchName(s) {
  return (s || '').trim().replace(/\s+/g, '-');
}

export function createActions(getCtx) {
  const ctx = () => getCtx();
  const root = () => ctx().root;

  // Runs one git operation with busy state, progress/toasts, error dialogs and
  // a refresh afterwards. onError may return a function to run as a follow-up.
  async function run(label, fn, { network = false, success = null, onError = null, undo = null } = {}) {
    const c = ctx();
    if (c.busyRef.current) {
      ui.toast(`Please wait: ${c.busyRef.current} is still running.`);
      return null;
    }
    c.setBusy(label);
    const prog = network ? ui.progress(`${label}…`) : null;
    const off = network ? on('git:progress', (line) => prog.update(line)) : null;
    let followUp = null;
    let result = null;
    let succeeded = false;
    try {
      result = await fn();
      if (result && result.conflicts) {
        prog?.close();
        ui.toast('Stopped because of conflicts. Resolve them in the panel on the right.', { kind: 'warn', timeout: 7000 });
        c.selectWip();
      } else if (result && result.paused) {
        prog?.close();
        ui.toast('Paused at the commit you marked “edit”. Change files, commit or amend, then click Continue.', { kind: 'warn', timeout: 9000 });
        c.selectWip();
      } else {
        if (prog) prog.done(success);
        else if (success) ui.toast(success, { kind: 'success' });
        succeeded = true;
      }
      if (result == null) result = true;
    } catch (e) {
      prog?.close();
      const handled = onError ? await onError(e) : null;
      if (typeof handled === 'function') followUp = handled;
      else if (handled !== true) ui.error(`${label} failed`, e);
      result = null;
    } finally {
      off?.();
      c.setBusy(null);
      await c.refresh();
    }
    // Decided after the refresh, so an undo can look at where HEAD ended up (pull, merge, patch).
    const undoEntry = succeeded && undo ? (typeof undo === 'function' ? undo(result) : undo) : null;
    if (undoEntry && undoEntry.fn) remember(c.root, { label: undoEntry.label || label, fn: undoEntry.fn, head: ctx().snap?.head || null, branch: ctx().snap?.branch || null, anyHead: !!undoEntry.anyHead });
    if (followUp) return followUp();
    return result;
  }

  // Moving back to where HEAD was, keeping uncommitted changes (refused if they'd be overwritten).
  const backTo = (label, hash) => (hash ? { label, fn: () => git.reset(root(), hash, 'keep') } : null);
  const headNow = () => ctx().snap?.head || null;

  async function undo() {
    const list = journalFor(root());
    const e = list[list.length - 1];
    if (!e) return undoLastCommit();
    const s = ctx().snap;
    if (!e.anyHead && (s.head !== e.head || (e.branch || null) !== (s.branch || null))) {
      const open = await ui.confirm({
        title: 'Can’t undo that safely',
        message: `“${e.label}” can’t be undone from here because the repository has changed since (HEAD moved). Undo History shows every step and lets you go back to any of them.`,
        confirmLabel: 'Open Undo History',
      });
      setJournal(root(), list.slice(0, -1));
      if (open) showReflog();
      return null;
    }
    const r = await run(`Undo ${e.label}`, e.fn, { success: `Undid: ${e.label}` });
    if (r) setJournal(root(), journalFor(root()).filter((x) => x !== e));
    return r;
  }

  async function undoMenu(anchor) {
    const list = journalFor(root());
    const last = list[list.length - 1];
    const id = await popupMenu(
      [
        ...(last ? [{ id: 'undo', label: `Undo ${last.label}`, icon: 'undo', hint: '⌥⌘Z' }] : [{ id: 'none', label: 'Nothing to undo yet', enabled: false }]),
        ...list
          .slice(0, -1)
          .reverse()
          .slice(0, 8)
          .map((x) => ({ id: `past:${x.at}`, label: x.label, enabled: false })),
        { type: 'separator' },
        { id: 'commit', label: 'Undo last commit (keep changes)', enabled: !!ctx().snap?.head },
        { id: 'reflog', label: 'Undo history (reflog)…', icon: 'clock', hint: '⇧⌘Y' },
      ],
      anchor,
    );
    if (id === 'undo') return undo();
    if (id === 'commit') return undoLastCommit();
    if (id === 'reflog') return showReflog();
  }

  // ------------------------------------------------------------ history helpers

  /** What can be rewritten / where commits live, from the loaded history. */
  function historyInfo() {
    const s = ctx().snap;
    const byHash = new Map(s.commits.map((c) => [c.hash, c]));
    const order = new Map(s.commits.map((c, i) => [c.hash, i])); // 0 = newest
    const chain = [];
    let h = s.head;
    while (h && byHash.has(h)) {
      const c = byHash.get(h);
      if (c.parents.length > 1) break;
      chain.push(h);
      h = c.parents[0];
    }
    const reach = (start) => {
      const seen = new Set();
      const stack = start ? [start] : [];
      while (stack.length) {
        const x = stack.pop();
        if (seen.has(x) || !byHash.has(x)) continue;
        seen.add(x);
        stack.push(...byHash.get(x).parents);
      }
      return seen;
    };
    const local = s.refs.local.find((b) => b.isHead);
    const up = local && local.upstream ? s.refs.remote.find((r) => r.name === local.upstream) : null;
    return { byHash, order, chain, pos: new Map(chain.map((x, i) => [x, i])), pushed: reach(up && up.hash), inHead: reach(s.head), upstream: local && local.upstream };
  }

  const oldestFirst = (hashes, info = historyInfo()) => [...hashes].sort((a, b) => info.order.get(b) - info.order.get(a));
  const newestFirst = (hashes, info = historyInfo()) => [...hashes].sort((a, b) => info.order.get(a) - info.order.get(b));
  const branchName = () => ctx().snap.branch || 'HEAD';

  function check(kind, hashes) {
    const info = historyInfo();
    const s = ctx().snap;
    const merges = hashes.some((h) => (info.byHash.get(h)?.parents.length || 0) > 1);
    if (kind === 'cherry') {
      if (!s.branch) return { ok: false, why: 'Check out a branch first' };
      if (merges) return { ok: false, why: 'Merge commits can’t be cherry-picked in a batch' };
      if (hashes.every((h) => info.inHead.has(h))) return { ok: false, why: `Already on ${s.branch}` };
      return { ok: true };
    }
    if (kind === 'revert') return merges ? { ok: false, why: 'Merge commits can’t be reverted in a batch' } : { ok: true };
    if (['squash', 'drop', 'reword', 'up', 'down', 'interactive'].includes(kind)) {
      if (!s.branch) return { ok: false, why: 'Check out a branch first' };
      if (!hashes.every((h) => info.pos.has(h))) return { ok: false, why: `Only commits on ${s.branch} since its last merge` };
      if (kind === 'squash') {
        if (hashes.length < 2) return { ok: false, why: 'Select two or more commits' };
        const idx = hashes.map((h) => info.pos.get(h)).sort((a, b) => a - b);
        if (idx[idx.length - 1] - idx[0] !== idx.length - 1) return { ok: false, why: 'Commits must be next to each other' };
      }
      if (kind === 'up' && info.pos.get(hashes[0]) === 0) return { ok: false, why: 'Already the newest commit' };
      if (kind === 'down' && info.pos.get(hashes[0]) >= info.chain.length - 1) return { ok: false, why: 'Already the oldest it can go' };
      if (kind === 'drop' && hashes.length >= info.chain.length && info.pos.get(info.chain[info.chain.length - 1]) === info.chain.length - 1 && !info.byHash.get(info.chain[info.chain.length - 1])?.parents.length && hashes.length === info.chain.length) {
        return { ok: false, why: 'Can’t drop every commit' };
      }
      return { ok: true };
    }
    return { ok: true };
  }

  const pushedNote = (hashes) => {
    const info = historyInfo();
    return hashes.some((h) => info.pushed.has(h))
      ? `\n\nSome of these commits are already pushed to ${info.upstream}. Afterwards you’ll need to force push, which rewrites the branch for everyone.`
      : '';
  };

  /** The web host of the main remote (GitHub, GitLab, Bitbucket, Azure DevOps, Gitea/Codeberg), if any. */
  function hosting() {
    const urls = ctx().snap.remoteUrls || {};
    const names = ['origin', ...Object.keys(urls).filter((n) => n !== 'origin')];
    for (const n of names) {
      const h = hostFor(urls[n]);
      if (h) return h;
    }
    return null;
  }
  function githubSlug() {
    const h = hosting();
    return h && h.kind === 'github' ? h.slug : null;
  }

  // ------------------------------------------------------------ several commits

  async function cherryPickCommits(hashes) {
    const c = check('cherry', hashes);
    if (!c.ok) return ui.toast(c.why);
    const info = historyInfo();
    const list = oldestFirst(hashes.filter((h) => !info.inHead.has(h)), info);
    const skipped = hashes.length - list.length;
    const note = skipped ? ` (skipped ${skipped} already on it)` : '';
    const before = headNow();
    return run(`Cherry-pick ${list.length}`, () => git.cherryPickMany(root(), list), {
      success: `Cherry-picked ${list.length} commit${list.length === 1 ? '' : 's'} onto ${branchName()}${note}`,
      undo: backTo(`cherry-pick of ${list.length} commit${list.length === 1 ? '' : 's'}`, before),
    });
  }

  async function revertCommits(hashes) {
    const c = check('revert', hashes);
    if (!c.ok) return ui.toast(c.why);
    const list = newestFirst(hashes);
    const ok = await ui.confirm({
      title: `Revert ${list.length} commit${list.length > 1 ? 's' : ''}?`,
      message: `Adds ${list.length > 1 ? 'new commits that undo them' : 'a new commit that undoes it'} on ${branchName()}. History isn’t rewritten.`,
      confirmLabel: 'Revert',
    });
    if (!ok) return;
    const before = headNow();
    return run('Revert', () => git.revertMany(root(), list), { success: `Reverted ${list.length} commit${list.length > 1 ? 's' : ''}`, undo: backTo(`revert of ${list.length} commits`, before) });
  }

  async function squashCommits(hashes) {
    const c = check('squash', hashes);
    if (!c.ok) return ui.toast(c.why);
    const info = historyInfo();
    const list = oldestFirst(hashes, info).map((h) => info.byHash.get(h));
    const v = await ui.prompt({
      title: `Squash ${list.length} commits into one`,
      message: `Their changes are combined into a single commit on ${branchName()}.${pushedNote(hashes)}`,
      fields: [
        { name: 'summary', label: 'Summary', value: list[0].subject, autofocus: true },
        { name: 'description', label: 'Description', type: 'textarea', value: list.slice(1).map((x) => `- ${x.subject}`).join('\n') },
      ],
      confirmLabel: 'Squash',
    });
    if (!v || !v.summary.trim()) return;
    const message = v.summary.trim() + (v.description.trim() ? `\n\n${v.description.trim()}` : '');
    const before = headNow();
    return run('Squash', () => git.rewriteHistory(root(), { kind: 'squash', hashes, message }), { success: `Squashed ${list.length} commits`, undo: backTo(`squash of ${list.length} commits`, before) });
  }

  async function dropCommits(hashes) {
    const c = check('drop', hashes);
    if (!c.ok) return ui.toast(c.why);
    const n = hashes.length;
    const ok = await ui.confirm({
      title: `Drop ${n} commit${n > 1 ? 's' : ''} from ${branchName()}?`,
      message: `${n > 1 ? 'These commits and their changes are' : 'This commit and its changes are'} removed from the branch. Later commits are kept.${pushedNote(hashes)}`,
      confirmLabel: 'Drop',
      danger: true,
    });
    if (!ok) return;
    const before = headNow();
    return run('Drop', () => git.rewriteHistory(root(), { kind: 'drop', hashes }), { success: `Dropped ${n} commit${n > 1 ? 's' : ''}`, undo: backTo(`drop of ${n} commit${n > 1 ? 's' : ''}`, before) });
  }

  async function rewordCommit(commit) {
    const c = check('reword', [commit.hash]);
    if (!c.ok) return ui.toast(c.why);
    const d = await git.commitDetails(root(), commit.hash);
    const v = await ui.prompt({
      title: 'Edit commit message',
      message: pushedNote([commit.hash]).trim() || null,
      fields: [
        { name: 'summary', label: 'Summary', value: d.subject, autofocus: true },
        { name: 'description', label: 'Description', type: 'textarea', value: d.description },
      ],
      confirmLabel: 'Save message',
    });
    if (!v || !v.summary.trim()) return;
    const message = v.summary.trim() + (v.description.trim() ? `\n\n${v.description.trim()}` : '');
    const before = headNow();
    return run('Edit message', () => git.rewriteHistory(root(), { kind: 'reword', hashes: [commit.hash], message }), { success: 'Commit message updated', undo: backTo('message edit', before) });
  }

  async function moveCommit(commit, direction) {
    const c = check(direction === 'up' ? 'up' : 'down', [commit.hash]);
    if (!c.ok) return ui.toast(c.why);
    const note = pushedNote([commit.hash]);
    if (note && !(await ui.confirm({ title: 'Move a pushed commit?', message: note.trim(), confirmLabel: 'Move', danger: true }))) return;
    const before = headNow();
    return run('Move commit', () => git.rewriteHistory(root(), { kind: 'move', hashes: [commit.hash], direction }), { success: `Moved commit ${direction}`, undo: backTo('commit move', before) });
  }

  async function savePatch(hashes) {
    const info = historyInfo();
    const list = oldestFirst(hashes, info);
    const first = info.byHash.get(list[0]);
    const file = await app.savePatch(root(), list, list.length > 1 ? `${list.length}-commits` : first ? first.subject : 'commit');
    if (file) ui.toast(`Saved ${file.split('/').pop()}`, { kind: 'success' });
  }

  const copyShas = (hashes) => app.copy(newestFirst(hashes).join('\n')).then(() => ui.toast(`${hashes.length} SHAs copied`));

  function compareCommits(a, b) {
    const info = historyInfo();
    const [older, newer] = oldestFirst([a, b], info);
    ctx().select({ type: 'compare', a: older, b: newer });
  }

  async function multiMenu(hashes, anchor) {
    const n = hashes.length;
    const can = (k) => check(k, hashes);
    const item = (id, label, k, extra = {}) => {
      const c = k ? can(k) : { ok: true };
      return { id, label, enabled: c.ok, hint: c.ok ? extra.hint : c.why, icon: extra.icon, danger: extra.danger };
    };
    const id = await popupMenu(
      [
        { header: true, label: `${n} commits selected` },
        item('cherry', `Cherry-pick ${n} commits onto ${branchName()}`, 'cherry', { icon: 'commit' }),
        item('revert', `Revert ${n} commits`, 'revert', { icon: 'undo' }),
        { type: 'separator' },
        item('squash', `Squash ${n} commits into one…`, 'squash', { icon: 'merge' }),
        item('drop', `Drop ${n} commits…`, 'drop', { icon: 'trash', danger: true }),
        { type: 'separator' },
        ...(n === 2 ? [item('compare', 'Compare these two commits', null, { icon: 'split' })] : []),
        item('patch', 'Save as patch file…', null, { icon: 'download' }),
        item('copy', 'Copy SHAs', null, { icon: 'copy' }),
        { type: 'separator' },
        { id: 'clear', label: 'Clear selection', hint: 'Esc' },
      ],
      anchor,
    );
    if (id === 'cherry') return cherryPickCommits(hashes);
    if (id === 'revert') return revertCommits(hashes);
    if (id === 'squash') return squashCommits(hashes);
    if (id === 'drop') return dropCommits(hashes);
    if (id === 'compare') return compareCommits(hashes[0], hashes[1]);
    if (id === 'patch') return savePatch(hashes);
    if (id === 'copy') return copyShas(hashes);
    if (id === 'clear') return ctx().select({ type: 'commit', hash: newestFirst(hashes)[0] });
  }

  // ------------------------------------------------------------ remotes

  async function addRemote() {
    const v = await ui.prompt({
      title: 'Add remote',
      message: 'Paste the clone URL from GitHub, GitLab, Bitbucket or your own server.',
      fields: [
        { name: 'name', label: 'Name', value: ctx().snap?.remotes?.length ? '' : 'origin', placeholder: 'origin' },
        { name: 'url', label: 'URL', placeholder: 'https://github.com/you/repo.git or git@github.com:you/repo.git', autofocus: true },
      ],
      confirmLabel: 'Add remote',
    });
    if (!v || !v.name.trim() || !v.url.trim()) return null;
    return run('Add remote', () => git.addRemote(root(), v.name.trim(), v.url.trim()), { success: `Added remote ${v.name.trim()}` });
  }

  async function removeRemote(name) {
    if (!(await ui.confirm({ title: `Remove remote “${name}”?`, message: 'Only the local reference to the remote is removed. Nothing on the server changes.', confirmLabel: 'Remove', danger: true }))) return;
    return run('Remove remote', () => git.removeRemote(root(), name), { success: `Removed ${name}` });
  }

  const fetch = () => run('Fetch', () => git.fetch(root()), { network: true, success: 'Fetched all remotes' });

  const pull = (mode = (ctx().settings && ctx().settings.pullMode) || 'ff') => {
    const before = headNow();
    return run('Pull', () => git.pull(root(), mode), {
      network: true,
      success: 'Pulled',
      undo: () => (headNow() !== before ? backTo('pull', before) : null),
      onError: async (e) => {
        if (/divergent branches|Not possible to fast-forward/i.test(`${e.message}\n${e.stderr}`)) {
          const choice = await ui.choose({
            title: 'Your branch and the remote have diverged',
            message: 'Both have commits the other doesn’t. Choose how to combine them.',
            choices: [
              { id: 'ff', label: 'Merge', primary: true },
              { id: 'rebase', label: 'Rebase' },
            ],
          });
          return choice ? () => pull(choice) : true;
        }
        if (/no tracking information/i.test(e.stderr || '')) {
          ui.error('Pull failed', { message: 'This branch has no upstream branch on a remote yet. Push it first to create one.' });
          return true;
        }
        return null;
      },
    });
  };

  const push = (opts = {}) =>
    run(opts.force ? 'Force push' : 'Push', () => git.push(root(), opts), {
      network: true,
      success: opts.force ? 'Force-pushed' : 'Pushed',
      onError: async (e) => {
        if (e.code === 'NO_REMOTE') {
          const added = await ui.confirm({
            title: 'No remote yet',
            message: 'This repository isn’t connected to a server. Add a remote (e.g. a GitHub repo URL) to push to.',
            confirmLabel: 'Add remote…',
          });
          if (!added) return true;
          return async () => {
            if (await addRemote()) return push(opts);
          };
        }
        if (/\[rejected\]|non-fast-forward|fetch first|stale info/i.test(e.stderr || '')) {
          const choice = await ui.choose({
            title: 'Push was rejected',
            message: 'The remote has commits you don’t have locally. Pull them first, or force push to overwrite the remote branch.',
            choices: [
              { id: 'pull', label: 'Pull', primary: true },
              { id: 'force', label: 'Force push', danger: true },
            ],
          });
          if (choice === 'pull') return () => pull();
          if (choice === 'force') return () => push({ ...opts, force: true });
          return true;
        }
        return null;
      },
    });

  // ------------------------------------------------------------ branches

  async function createBranch(start = null, presetName = '') {
    const v = await ui.prompt({
      title: start ? `New branch at ${shortHash(start)}` : 'New branch',
      fields: [BRANCH_FIELD(cleanBranchName(presetName)), { name: 'checkout', label: 'Check out after creating', type: 'checkbox', value: true }],
      confirmLabel: 'Create branch',
    });
    const name = cleanBranchName(v?.name);
    if (!name) return;
    const prev = ctx().snap?.branch || headNow();
    return run('Create branch', () => git.createBranch(root(), name, start, v.checkout), {
      success: `Created ${name}`,
      undo: {
        label: `new branch ${name}`,
        fn: async () => {
          if (v.checkout && prev) await git.checkout(root(), prev);
          await git.deleteBranch(root(), name, true);
        },
      },
    });
  }

  // Runs fn; when uncommitted changes are in the way of a switch, a merge or a
  // rebase, offers to stash them and run it again (with the same undo entry).
  const IN_THE_WAY = /would be overwritten|commit your changes or stash them|cannot rebase: You have unstaged changes|Your index contains uncommitted changes/i;
  function withStashOffer(label, fn, opts = {}, words = {}) {
    const again = () =>
      run(
        label,
        async () => {
          await git.stashSave(root(), `Auto-stash before ${label.toLowerCase()}`);
          return fn();
        },
        opts,
      );
    return run(label, fn, {
      ...opts,
      onError: async (e) => {
        if (IN_THE_WAY.test(`${e.message}\n${e.stderr}`)) {
          const ok = await ui.confirm({
            title: 'You have uncommitted changes',
            message: words.message || 'Stash them first? You can pop the stash afterwards.',
            confirmLabel: words.confirm || 'Stash and continue',
          });
          return ok ? again : true;
        }
        return opts.onError ? opts.onError(e) : null;
      },
    });
  }

  function checkoutWithStashOffer(label, fn) {
    const prev = ctx().snap?.branch || headNow();
    const undo = prev ? { label: label.replace(/^Checkout/, 'checkout of'), fn: () => git.checkout(root(), prev) } : null;
    return withStashOffer(label, fn, { undo }, { message: 'Some of your changes would be overwritten by switching. Stash them first? You can pop the stash afterwards.', confirm: 'Stash and switch' });
  }

  function checkout(pill) {
    if (pill.kind === 'remote') {
      return checkoutWithStashOffer(`Checkout ${pill.short}`, async () => {
        const r = await git.checkoutRemote(root(), pill.name, pill.short);
        ui.toast(r.existed ? `Switched to ${pill.short}` : `Created ${pill.short} tracking ${pill.name}`, { kind: 'success' });
      });
    }
    if (pill.kind === 'tag') return checkoutWithStashOffer(`Checkout ${pill.name}`, () => git.checkout(root(), `refs/tags/${pill.name}`));
    if (pill.isHead) return null;
    return checkoutWithStashOffer(`Checkout ${pill.name}`, () => git.checkout(root(), pill.name));
  }

  const checkoutCommit = (hash) => checkoutWithStashOffer(`Checkout ${shortHash(hash)}`, () => git.checkout(root(), hash));

  async function deleteBranch(name) {
    if (!(await ui.confirm({ title: `Delete branch “${name}”?`, message: 'The local branch is deleted. Commits that are on other branches stay. You can undo this.', confirmLabel: 'Delete', danger: true }))) return;
    const hash = ctx().snap?.refs.local.find((b) => b.name === name)?.hash;
    const undo = hash ? { label: `delete of ${name}`, fn: () => git.restoreBranch(root(), name, hash), anyHead: true } : null;
    return run('Delete branch', () => git.deleteBranch(root(), name, false), {
      success: `Deleted ${name}`,
      undo,
      onError: async (e) => {
        if (/not fully merged/i.test(`${e.message}\n${e.stderr}`)) {
          const force = await ui.confirm({
            title: `“${name}” isn’t fully merged`,
            message: 'It has commits that aren’t on any other branch. Deleting it may lose them. Delete anyway?',
            confirmLabel: 'Delete anyway',
            danger: true,
          });
          return force ? () => run('Delete branch', () => git.deleteBranch(root(), name, true), { success: `Deleted ${name}`, undo }) : true;
        }
        return null;
      },
    });
  }

  async function renameBranch(name) {
    const v = await ui.prompt({ title: `Rename “${name}”`, fields: [BRANCH_FIELD(name)], confirmLabel: 'Rename' });
    const next = cleanBranchName(v?.name);
    if (!next || next === name) return;
    return run('Rename branch', () => git.renameBranch(root(), name, next), { success: `Renamed to ${next}`, undo: { label: `rename to ${next}`, fn: () => git.renameBranch(root(), next, name), anyHead: true } });
  }

  async function deleteRemoteBranch(pill) {
    if (!(await ui.confirm({ title: `Delete ${pill.name} from ${pill.remote}?`, message: 'This deletes the branch on the server for everyone.', confirmLabel: 'Delete from remote', danger: true }))) return;
    return run('Delete remote branch', () => git.deleteRemoteBranch(root(), pill.remote, pill.short), { network: true, success: `Deleted ${pill.name}` });
  }

  const merge = (ref, opts = {}) => {
    const before = headNow();
    const what = opts.squash ? `Squash-merge ${ref}` : `Merge ${ref}`;
    return run(what, () => git.merge(root(), ref, opts), {
      success: opts.squash ? `Changes from ${ref} are staged; commit them to finish` : `Merged ${ref}`,
      undo: () => (headNow() !== before ? backTo(`merge of ${ref}`, before) : null),
    });
  };
  const rebase = (onto) => {
    const before = headNow();
    return run(`Rebase onto ${onto}`, () => git.rebase(root(), onto), { success: `Rebased onto ${onto}`, undo: backTo(`rebase onto ${onto}`, before) });
  };

  // ------------------------------------------------------------ dragging branches (docs/DRAG_AND_DROP.md)

  /** Each remote's web host, by remote name. */
  function hostsByRemote() {
    const out = {};
    for (const [name, url] of Object.entries(ctx().snap.remoteUrls || {})) {
      const h = hostFor(url);
      if (h) out[name] = h;
    }
    return out;
  }

  const gone = (d) => ((d && (d.kind || String(d.key).split(':')[0])) === 'tag' ? 'That tag no longer exists.' : 'That branch no longer exists.');

  /**
   * A branch, remote branch or tag (S) was dropped on T at `point`: look both up
   * again, count the commits between them, offer the menu of section 6 and run the pick.
   */
  async function dropRef(src, tgt, point, { now = false } = {}) {
    const s = ctx().snap;
    if (!s) return null;
    const S = sourceFromKey(src && src.key, s);
    if (!S) return ui.toast(gone(src));
    const T = targetFromKey(tgt && tgt.key, s);
    if (!T) return ui.toast(gone(tgt));
    if (!canDrop(S, T, s)) return null;
    const R = relationTarget(S, T, s);
    let rel = { ahead: 0, behind: 0 };
    if (R) {
      try {
        rel = await git.relation(root(), ...relationRefs(S, R));
      } catch (e) {
        ui.error('Couldn’t compare them', e);
        return null;
      }
    }
    const m = dropMenu(S, T, menuInfo(ctx().snap, rel, hostsByRemote()));
    if (!m.items.length) return ui.toast(m.note || 'Nothing to do there.');
    // ⌥ (Alt) held at the drop: do the obvious thing (merge, push, publish…) without the menu.
    const id = now && m.primary ? m.primary : await popupMenu([{ header: true, plain: true, label: m.title }, ...(m.note ? [{ note: true, label: m.note }] : []), { type: 'separator' }, ...m.items], point);
    if (!id) return null;
    const item = m.items.flatMap((it) => [it, ...(it.submenu || [])]).find((it) => it.id === id) || {};
    return runDrop(id, item, S, m.target, rel, m);
  }

  const isCurrent = (name) => (ctx().snap?.branch || null) === name;
  const revOf = (d) => d.full || d.hash; // what git gets: full ref names stay unambiguous

  function runDrop(id, item, S, T, rel, m = {}) {
    switch (id) {
      case 'ff-target': return fastForwardDrop(T, S);
      case 'ff-source': return fastForwardDrop(S, T);
      // T only behind S: merging is a fast-forward, done without switching branches
      case 'merge': return m.fastForward ? fastForwardDrop(T, S, { merge: true }) : mergeDrop(T, S, {});
      case 'merge-noff': return mergeDrop(T, S, { noFf: true });
      case 'merge-squash': return mergeDrop(T, S, { squash: true });
      case 'merge-into-source': return mergeDrop(S, T, {});
      case 'rebase-target': return rebaseDrop(T, S);
      case 'rebase-source': return rebaseDrop(S, T);
      case 'irebase-source': return rebaseDrop(S, T, { edit: true });
      case 'reset-target': return resetDrop(T, S, rel.behind);
      case 'reset-source': return resetDrop(S, T, rel.ahead);
      case 'push': return pushDrop(S, T.remote, T.short);
      case 'push-target': return pushDrop(T, S.remote, S.short);
      case 'push-force': return forcePushDrop(S, T, rel.behind);
      case 'publish': return pushDrop(S, T.name, S.name);
      case 'push-tag': return run('Push tag', () => git.pushTag(root(), T.name, S.name), { network: true, success: `Pushed ${S.name} to ${T.name}` });
      case 'track': return trackDrop(item.x, item.x === S.name ? T.name : S.name);
      case 'checkout-remote': return checkout({ kind: 'remote', name: S.name, remote: S.remote, short: S.short });
      case 'branch-here': return branchHere(S);
      case 'branch-new': return createBranch(S.hash, S.kind === 'local' ? `${S.name}-copy` : S.kind === 'remote' ? S.short : '');
      case 'move-root': return renameDrop(S.name, leafOf(S.name));
      case 'move-folder': return renameDrop(S.name, `${T.path}/${leafOf(S.name)}`);
      case 'tag-new': return createTag(S.hash);
      case 'worktree': return worktreeAdd(S.name);
      case 'compare': return ctx().select({ type: 'compare', a: T.hash, b: S.hash }); // what S has that T doesn't
      case 'pr': return item.url ? app.openExternal(item.url) : null;
      default: return null;
    }
  }

  // X moves forward to O. Checked out: a fast-forward-only merge. Otherwise the branch is moved and the files stay.
  function fastForwardDrop(X, O, { merge = false } = {}) {
    const label = merge ? `merge of ${O.name} into ${X.name}` : `fast-forward of ${X.name}`;
    const success = merge ? `Merged ${O.name} into ${X.name} (fast-forward)` : `Fast-forwarded ${X.name}`;
    const title = merge ? `Merge ${O.name}` : `Fast-forward ${X.name}`;
    if (isCurrent(X.name)) {
      const before = headNow();
      return withStashOffer(title, () => git.merge(root(), revOf(O), { ffOnly: true }), { success, undo: backTo(label, before) });
    }
    const before = X.hash;
    return run(title, () => git.fastForward(root(), X.name, revOf(O)), {
      success,
      undo: { label, fn: () => git.moveBranch(root(), X.name, before), anyHead: true },
    });
  }

  // O merged into X, switching to X first when it isn't checked out.
  function mergeDrop(X, O, opts) {
    const prev = ctx().snap?.branch || headNow();
    const switching = !isCurrent(X.name);
    const before = X.hash;
    return withStashOffer(
      opts.squash ? `Squash-merge ${O.name}` : `Merge ${O.name}`,
      async () => {
        if (switching) await git.checkout(root(), X.name);
        return git.merge(root(), revOf(O), opts);
      },
      {
        success: opts.squash ? `Changes from ${O.name} are staged on ${X.name}; commit them to finish` : `Merged ${O.name} into ${X.name}`,
        // a squash commits nothing, so there is nothing to undo
        undo: opts.squash
          ? null
          : () => {
              const moved = headNow() !== before;
              if (!moved && !switching) return null;
              return {
                label: `merge of ${O.name} into ${X.name}`,
                fn: async () => {
                  if (moved) await git.reset(root(), before, 'keep');
                  if (switching && prev) await git.checkout(root(), prev);
                },
              };
            },
      },
    );
  }

  // Asks first when X is already on its remote and the rebase would rewrite commits that are there.
  async function confirmPushedRebase(X, O) {
    const s = ctx().snap;
    const b = s.refs.local.find((l) => l.name === X.name);
    const up = b && b.upstream && !b.gone ? s.refs.remote.find((r) => r.name === b.upstream) : null;
    if (!up) return true;
    const rel = await git.relation(root(), `refs/remotes/${up.name}`, revOf(O)).catch(() => null);
    if (!rel || !(rel.ahead > 0)) return true;
    return ui.confirm({
      title: 'Rebase a pushed branch?',
      message: `${X.name} is already on ${up.remote} (${up.name}). Rebasing rewrites its commits, so afterwards you’ll need to force push, which replaces the branch for everyone using it.`,
      confirmLabel: 'Rebase',
      danger: true,
    });
  }

  // X replayed onto O (git switches to X when it isn't checked out). `edit`: then open the interactive rebase on X's commits.
  async function rebaseDrop(X, O, { edit = false } = {}) {
    if (!(await confirmPushedRebase(X, O))) return null;
    const prev = ctx().snap?.branch || headNow();
    const switching = !isCurrent(X.name);
    const before = X.hash;
    const r = await withStashOffer(`Rebase ${X.name}`, () => (switching ? git.rebase(root(), revOf(O), X.name) : git.rebase(root(), revOf(O))), {
      success: `Rebased ${X.name} onto ${O.name}`,
      undo: {
        label: `rebase of ${X.name} onto ${O.name}`,
        fn: async () => {
          await git.reset(root(), before, 'keep');
          if (switching && prev) await git.checkout(root(), prev);
        },
      },
    });
    if (!edit || !r || r.conflicts || r.paused) return r;
    const chain = historyInfo().chain; // newest first, from HEAD (now X) back to the last merge
    const i = chain.indexOf(O.hash);
    if (i <= 0) return ui.toast('Rebased. Right-click a commit and choose Interactive rebase to edit them.', { timeout: 6000 });
    return interactiveRebase(chain[i - 1]);
  }

  async function resetDrop(X, O, n) {
    const current = isCurrent(X.name);
    const lose = n > 0 ? ` ${n === 1 ? `1 commit that is on ${X.name} but not on ${O.name}` : `${n} commits that are on ${X.name} but not on ${O.name}`} will no longer be on it.` : '';
    const message = current
      ? `${X.name} will point at the same commit as ${O.name} and your files change to match.${lose} Uncommitted changes are kept; if they would be overwritten, nothing happens and Burl says so. You can undo this.`
      : `${X.name} will point at the same commit as ${O.name}.${lose} Your files don’t change, because ${X.name} isn’t checked out. You can undo this.`;
    if (!(await ui.confirm({ title: `Reset ${X.name} to ${O.name}?`, message, confirmLabel: `Reset ${X.name}`, danger: n > 0 }))) return null;
    const before = X.hash;
    const label = `reset of ${X.name} to ${O.name}`;
    if (current) {
      return run(`Reset ${X.name}`, () => git.reset(root(), O.hash, 'keep'), {
        success: `Reset ${X.name} to ${O.name}`,
        undo: backTo(label, before),
        onError: async (e) => {
          if (!/not uptodate|cannot merge|would be overwritten/i.test(`${e.message}\n${e.stderr}`)) return null;
          ui.error('Nothing was reset', { message: `Your uncommitted changes would be overwritten, so ${X.name} wasn’t moved. Commit or stash them, then try again.`, stderr: e.stderr });
          return true;
        },
      });
    }
    return run(`Reset ${X.name}`, () => git.moveBranch(root(), X.name, O.hash), {
      success: `Reset ${X.name} to ${O.name}`,
      undo: { label, fn: () => git.moveBranch(root(), X.name, before), anyHead: true },
    });
  }

  // A push can't be taken back from Burl, so there is no undo entry.
  const remoteMoved = async (e) => {
    if (!/\[rejected\]|non-fast-forward|fetch first|stale info/i.test(e.stderr || '')) return null;
    const choice = await ui.choose({ title: 'Push was rejected', message: 'The remote has changed since your last fetch.', choices: [{ id: 'fetch', label: 'Fetch', primary: true }] });
    return choice === 'fetch' ? () => fetch() : true;
  };

  function pushDrop(local, remote, remoteBranch, { force = false } = {}) {
    return run(force ? 'Force push' : 'Push', () => git.pushBranch(root(), remote, local.name, remoteBranch, { force, setUpstream: !local.upstream }), {
      network: true,
      success: `Pushed ${local.name} to ${remote}/${remoteBranch}`,
      onError: remoteMoved,
    });
  }

  async function forcePushDrop(S, T, b) {
    const ok = await ui.confirm({
      title: `Force push ${S.name} to ${T.name}?`,
      message: `${T.name} has ${b === 1 ? '1 commit' : `${b} commits`} that ${S.name} doesn’t. They’ll be removed from ${T.name} for everyone. Burl refuses if someone has pushed since your last fetch. This can’t be undone from Burl.`,
      confirmLabel: 'Force push',
      danger: true,
    });
    return ok ? pushDrop(S, T.remote, T.short, { force: true }) : null;
  }

  function trackDrop(x, upstream) {
    const prev = ctx().snap.refs.local.find((b) => b.name === x)?.upstream || null;
    return run('Track', () => git.setUpstream(root(), x, upstream), {
      success: `${x} now tracks ${upstream}`,
      undo: { label: `${x} tracking ${upstream}`, fn: () => git.setUpstream(root(), x, prev), anyHead: true },
    });
  }

  function branchHere(S) {
    const x = S.short;
    return run('Create branch', async () => {
      await git.createBranch(root(), x, S.full, false);
      await git.setUpstream(root(), x, S.name);
    }, {
      success: `Created ${x} tracking ${S.name}`,
      undo: { label: `new branch ${x}`, fn: () => git.deleteBranch(root(), x, true), anyHead: true },
    });
  }

  const renameDrop = (old, next) =>
    run('Rename branch', () => git.renameBranch(root(), old, next), { success: `Renamed to ${next}`, undo: { label: `rename to ${next}`, fn: () => git.renameBranch(root(), next, old), anyHead: true } });

  // ------------------------------------------------------------ commits

  async function commit(message, amend, opts = {}) {
    const before = headNow();
    const subject = message.split('\n')[0].slice(0, 60);
    const doCommit = () =>
      run(amend ? 'Amend commit' : 'Commit', () => git.commit(root(), message, { amend, ...opts }), {
        success: amend ? 'Commit amended' : 'Committed',
        undo: before ? { label: amend ? `amend of “${subject}”` : `commit “${subject}”`, fn: () => git.reset(root(), before, 'soft') } : null,
        onError: async (e) => {
          if (/Please tell me who you are|empty ident|unable to auto-detect email/i.test(`${e.message}\n${e.stderr}`)) {
            const v = await ui.prompt({
              title: 'Who is committing?',
              message: 'Git needs a name and email to put on your commits. This is saved in your global git config.',
              fields: [
                { name: 'name', label: 'Name', autofocus: true },
                { name: 'email', label: 'Email', placeholder: 'you@example.com' },
              ],
              confirmLabel: 'Save and commit',
            });
            if (!v || !v.name.trim() || !v.email.trim()) return true;
            return async () => {
              await git.setIdentity(v.name.trim(), v.email.trim());
              return doCommit();
            };
          }
          return null;
        },
      });
    return doCommit();
  }

  const cherryPick = (c, opts = {}) => {
    const before = headNow();
    return run('Cherry-pick', () => git.cherryPick(root(), c.hash, c.parents.length > 1, opts), {
      success: opts.noCommit ? `Changes from ${shortHash(c.hash)} are staged` : `Cherry-picked ${shortHash(c.hash)}`,
      undo: opts.noCommit ? null : backTo(`cherry-pick of ${shortHash(c.hash)}`, before),
    });
  };
  const revert = (c) => {
    const before = headNow();
    return run('Revert', () => git.revert(root(), c.hash, c.parents.length > 1), { success: `Reverted ${shortHash(c.hash)}`, undo: backTo(`revert of ${shortHash(c.hash)}`, before) });
  };

  async function reset(hash, mode) {
    const branch = ctx().snap?.branch || 'HEAD';
    if (mode === 'hard') {
      const ok = await ui.confirm({
        title: `Hard reset ${branch} to ${shortHash(hash)}?`,
        message: 'All uncommitted changes will be lost, and commits after this one will no longer be on the branch.',
        confirmLabel: 'Reset hard',
        danger: true,
      });
      if (!ok) return;
    }
    const before = headNow();
    return run('Reset', () => git.reset(root(), hash, mode), {
      success: `Reset ${branch} to ${shortHash(hash)} (${mode})`,
      undo: before ? { label: `reset to ${shortHash(hash)}`, fn: () => git.reset(root(), before, mode === 'hard' ? 'keep' : mode === 'soft' ? 'soft' : 'mixed') } : null,
    });
  }

  async function undoLastCommit() {
    const s = ctx().snap;
    const head = s?.commits.find((c) => c.hash === s.head);
    if (!head || head.parents.length === 0) return ui.toast('There is no commit to undo.');
    const pushed = !!s.upstream && s.ahead === 0;
    const ok = await ui.confirm({
      title: 'Undo last commit?',
      message:
        `“${head.subject}” will be removed from ${s.branch || 'HEAD'}. Its changes stay staged in your working directory.` +
        (pushed ? `\n\nThis commit is already pushed to ${s.upstream}. After undoing it you’d need to force push.` : ''),
      confirmLabel: 'Undo commit',
      danger: pushed,
    });
    if (!ok) return;
    return run('Undo commit', () => git.reset(root(), head.parents[0], 'soft'), {
      success: 'Last commit undone; changes are staged',
      undo: { label: `undo of “${head.subject.slice(0, 50)}”`, fn: () => git.reset(root(), head.hash, 'soft') },
    });
  }

  async function createTag(hash) {
    const v = await ui.prompt({
      title: `New tag at ${shortHash(hash)}`,
      fields: [
        { name: 'name', label: 'Tag name', placeholder: 'v1.0.0', autofocus: true },
        { name: 'message', label: 'Message (optional, makes an annotated tag)', placeholder: '' },
      ],
      confirmLabel: 'Create tag',
    });
    const name = (v?.name || '').trim();
    if (!name) return;
    return run('Create tag', () => git.createTag(root(), name, hash, (v.message || '').trim()), { success: `Tagged ${name}`, undo: { label: `tag ${name}`, fn: () => git.deleteTag(root(), name), anyHead: true } });
  }

  async function deleteTag(name) {
    if (!(await ui.confirm({ title: `Delete tag “${name}”?`, message: 'Only the local tag is deleted.', confirmLabel: 'Delete', danger: true }))) return;
    const t = ctx().snap?.refs.tags.find((x) => x.name === name);
    return run('Delete tag', () => git.deleteTag(root(), name), { success: `Deleted tag ${name}`, undo: t ? { label: `delete of tag ${name}`, fn: () => git.createTag(root(), name, t.hash, null), anyHead: true } : null });
  }

  async function pushTag(name) {
    const remotes = ctx().snap?.remotes || [];
    if (!remotes.length) return ui.toast('Add a remote first.');
    const remote = remotes.includes('origin') ? 'origin' : remotes[0];
    return run('Push tag', () => git.pushTag(root(), remote, name), { network: true, success: `Pushed ${name} to ${remote}` });
  }

  // ------------------------------------------------------------ working tree

  const stage = (paths) => run('Stage', () => git.stage(root(), paths));
  const unstage = (paths) => run('Unstage', () => git.unstage(root(), paths));
  const stageAll = () => run('Stage all', () => git.stage(root(), []));
  const unstageAll = () => run('Unstage all', () => git.unstage(root(), []));

  async function discard(files) {
    const names = files.map((f) => f.path);
    const ok = await ui.confirm({
      title: files.length === 1 ? `Discard changes to ${names[0]}?` : `Discard changes to ${files.length} files?`,
      message: files.some((f) => f.status === '?') ? 'New files will be deleted. You can undo this with Undo in the toolbar.' : 'Your unstaged changes will be removed. You can undo this with Undo in the toolbar.',
      confirmLabel: 'Discard',
      danger: true,
    });
    if (!ok) return;
    return run('Discard', () => git.discard(root(), files), {
      success: 'Changes discarded',
      undo: (r) => (r && r.backup ? { label: `discard of ${files.length === 1 ? names[0].split('/').pop() : `${files.length} files`}`, fn: () => git.restoreBackup(root(), r.backup), anyHead: true } : null),
    });
  }

  async function discardAll() {
    const ok = await ui.confirm({
      title: 'Discard all unstaged changes?',
      message: 'Unstaged edits are removed and new untracked files are deleted. Staged changes are kept. You can undo this with Undo in the toolbar.',
      confirmLabel: 'Discard all',
      danger: true,
    });
    if (!ok) return;
    return run('Discard all', () => git.discardAll(root()), {
      success: 'Unstaged changes discarded',
      undo: (r) => (r && r.backup ? { label: 'discard of all changes', fn: () => git.restoreBackup(root(), r.backup), anyHead: true } : null),
    });
  }

  const applyPatch = (label, patch, opts) => run(label, () => git.applyPatch(root(), patch, opts));

  async function stash() {
    const s = ctx().snap;
    const n = s ? s.status.staged.length + s.status.unstaged.length : 0;
    if (!n) return ui.toast('Nothing to stash; your working directory is clean.');
    return run('Stash', () => git.stashSave(root(), ''), { success: 'Changes stashed', undo: { label: 'stash', fn: () => git.stashPop(root(), 'stash@{0}') } });
  }

  async function stashWithMessage() {
    const v = await ui.prompt({ title: 'Stash changes', fields: [{ name: 'message', label: 'Message', placeholder: 'What were you working on?', autofocus: true }], confirmLabel: 'Stash' });
    if (!v) return;
    return run('Stash', () => git.stashSave(root(), v.message.trim()), { success: 'Changes stashed' });
  }

  function pop(ref) {
    const s = ctx().snap;
    if (!s?.stashes.length) return ui.toast('There are no stashes.');
    return run('Pop stash', () => git.stashPop(root(), ref || s.stashes[0].ref), { success: 'Stash popped' });
  }
  const applyStash = (ref) => run('Apply stash', () => git.stashApply(root(), ref), { success: 'Stash applied' });
  async function dropStash(st) {
    if (!(await ui.confirm({ title: 'Delete stash?', message: st.subject, confirmLabel: 'Delete stash', danger: true }))) return;
    return run('Delete stash', () => git.stashDrop(root(), st.ref), { success: 'Stash deleted', undo: { label: 'delete of a stash', fn: () => git.stashStore(root(), st.hash, st.subject), anyHead: true } });
  }

  const abort = () => run('Abort', () => git.abortOperation(root()), { success: 'Aborted' });
  const continueOp = () => run('Continue', () => git.continueOperation(root()), { success: 'Done' });
  const skip = () => run('Skip commit', () => git.skipRebaseCommit(root()));
  const resolve = (file, side) => run('Resolve', () => git.resolveConflict(root(), file, side));
  const ignore = (file, pattern = false) => run('Ignore', () => git.addToGitignore(root(), file, pattern), { success: `Added ${file} to .gitignore` });

  // ------------------------------------------------------------ menus

  async function commitMenu(c) {
    const s = ctx().snap;
    const isHead = c.hash === s.head;
    const branch = s.branch || 'HEAD';
    const can = (k) => check(k, [c.hash]);
    const opt = (id, label, k, extra = {}) => {
      const r = k ? can(k) : { ok: true };
      return { id, label, enabled: r.ok && extra.enabled !== false, hint: r.ok ? extra.hint : r.why, icon: extra.icon, danger: extra.danger };
    };
    const host = hosting();
    const bis = s.bisect;
    const id = await popupMenu([
      { id: 'checkout', label: 'Checkout this commit', enabled: !isHead },
      { type: 'separator' },
      { id: 'branch', label: 'Create branch here…', icon: 'branch' },
      opt('cherry', `Cherry-pick onto ${branch}`, 'cherry', { icon: 'commit' }),
      { label: 'Cherry-pick options', submenu: [{ id: 'cherry-nocommit', label: 'Apply the changes without committing' }, { id: 'cherry-x', label: 'Cherry-pick and note the original SHA (-x)' }] },
      {
        label: `Reset ${branch} to this commit`,
        submenu: [
          { id: 'reset-soft', label: 'Soft: keep all changes staged' },
          { id: 'reset-mixed', label: 'Mixed: keep changes in working dir' },
          { id: 'reset-hard', label: 'Hard: discard all changes' },
        ],
      },
      opt('reword', 'Edit commit message…', 'reword', { icon: 'edit' }),
      { id: 'revert', label: 'Revert commit', icon: 'undo' },
      { type: 'separator' },
      opt('drop', 'Drop commit…', 'drop', { icon: 'trash', danger: true }),
      opt('up', 'Move commit up', 'up', { icon: 'arrowUp' }),
      opt('down', 'Move commit down', 'down', { icon: 'arrowDown' }),
      opt('interactive', 'Interactive rebase from here…', 'interactive', { icon: 'list' }),
      ...(isHead && c.parents.length ? [{ id: 'undo', label: 'Undo this commit (keep changes)' }] : []),
      { type: 'separator' },
      bis
        ? {
            label: 'Bisect',
            submenu: [
              { id: 'bisect-good', label: 'Mark this commit good' },
              { id: 'bisect-bad', label: 'Mark this commit bad' },
              { id: 'bisect-skip', label: 'Skip this commit' },
              { type: 'separator' },
              { id: 'bisect-reset', label: 'Stop bisecting' },
            ],
          }
        : { id: 'bisect', label: 'Find the commit that broke something (bisect)…', icon: 'target', enabled: !!s.head && !isHead },
      { type: 'separator' },
      { id: 'compare-wt', label: 'Compare with working copy', icon: 'split' },
      { id: 'browse', label: 'Browse files at this commit…', icon: 'folder' },
      { id: 'copy-sha', label: 'Copy commit SHA', icon: 'copy' },
      { id: 'copy-msg', label: 'Copy commit message' },
      ...(host ? [{ id: 'copy-link', label: `Copy link on ${host.name}`, icon: 'link' }, { id: 'open-link', label: `Open on ${host.name}`, icon: 'external' }] : []),
      { id: 'patch', label: 'Save as patch file…', icon: 'download' },
      { type: 'separator' },
      { id: 'tag', label: 'Create tag here…', icon: 'tag' },
    ]);
    switch (id) {
      case 'checkout': return checkoutCommit(c.hash);
      case 'branch': return createBranch(c.hash);
      case 'cherry': return cherryPick(c);
      case 'cherry-nocommit': return cherryPick(c, { noCommit: true });
      case 'cherry-x': return cherryPick(c, { recordOrigin: true });
      case 'interactive': return interactiveRebase(c.hash);
      case 'bisect': return bisectStart(c.hash);
      case 'bisect-good': return bisectMark('good', c.hash);
      case 'bisect-bad': return bisectMark('bad', c.hash);
      case 'bisect-skip': return bisectMark('skip', c.hash);
      case 'bisect-reset': return bisectReset();
      case 'browse': return ctx().openView({ type: 'tree', rev: c.hash });
      case 'open-link': return app.openExternal(host.commitUrl(c.hash));
      case 'reset-soft': return reset(c.hash, 'soft');
      case 'reset-mixed': return reset(c.hash, 'mixed');
      case 'reset-hard': return reset(c.hash, 'hard');
      case 'reword': return rewordCommit(c);
      case 'revert': return revert(c);
      case 'drop': return dropCommits([c.hash]);
      case 'up': return moveCommit(c, 'up');
      case 'down': return moveCommit(c, 'down');
      case 'undo': return undoLastCommit();
      case 'compare-wt': return ctx().select({ type: 'compare', a: c.hash, b: null });
      case 'copy-sha': return app.copy(c.hash).then(() => ui.toast('SHA copied'));
      case 'copy-msg': return app.copy(c.subject).then(() => ui.toast('Message copied'));
      case 'copy-link': return app.copy(host.commitUrl(c.hash)).then(() => ui.toast('Link copied'));
      case 'patch': return savePatch([c.hash]);
      case 'tag': return createTag(c.hash);
    }
  }

  async function refMenu(pill) {
    const s = ctx().snap;
    const cur = s.branch;
    let items = [];
    const host = hosting();
    const local = pill.kind === 'local' ? s.refs.local.find((b) => b.name === pill.name) : null;
    const twin = local ? s.refs.remote.find((r) => r.short === pill.name) : null;
    const fullRef = pill.kind === 'local' ? `refs/heads/${pill.name}` : pill.kind === 'remote' ? `refs/remotes/${pill.name}` : null;
    const f = graphFilter();
    const viewItems = fullRef
      ? [
          { type: 'separator' },
          f.hide.includes(fullRef) ? { id: 'show', label: 'Show in graph', icon: 'eye' } : { id: 'hide', label: 'Hide in graph', icon: 'eyeOff', enabled: !pill.isHead },
          f.solo.includes(fullRef) ? { id: 'unsolo', label: 'Stop soloing', icon: 'eye' } : { id: 'solo', label: 'Solo: show only this branch', icon: 'filter' },
          ...(f.hide.length || f.solo.length ? [{ id: 'show-all', label: 'Show all branches' }] : []),
        ]
      : [];
    if (pill.kind === 'local') {
      items = [
        { id: 'checkout', label: `Checkout ${pill.name}`, enabled: !pill.isHead },
        ...(host ? [{ id: 'pr', label: `Open ${host.prLabel} on ${host.name}`, icon: 'pullRequest' }] : []),
        ...(local && !local.upstream && twin ? [{ id: 'track', label: `Track ${twin.name}`, icon: 'link' }] : []),
        ...(pill.isHead
          ? [{ id: 'push', label: 'Push' }, { id: 'pull', label: 'Pull' }]
          : cur
            ? [
                { id: 'merge', label: `Merge ${pill.name} into ${cur}` },
                { label: 'Merge options', submenu: [{ id: 'merge-noff', label: `Merge ${pill.name} with a merge commit (--no-ff)` }, { id: 'merge-squash', label: `Squash ${pill.name} into staged changes` }] },
                { id: 'rebase', label: `Rebase ${cur} onto ${pill.name}` },
              ]
            : []),
        { type: 'separator' },
        { id: 'branch', label: 'Create branch here…' },
        { id: 'worktree', label: 'Check out in a new worktree…', icon: 'tree', enabled: !pill.isHead },
        { id: 'rename', label: 'Rename…' },
        { id: 'delete', label: `Delete ${pill.name}…`, enabled: !pill.isHead },
        ...(twin ? [{ id: 'delete-both', label: `Delete ${pill.name} and ${twin.name}…`, enabled: !pill.isHead, danger: true }] : []),
        { type: 'separator' },
        { id: 'copy', label: 'Copy branch name' },
        ...(host && twin ? [{ id: 'copy-branch-link', label: `Copy link on ${host.name}`, icon: 'link' }] : []),
        ...viewItems,
      ];
    } else if (pill.kind === 'remote') {
      items = [
        { id: 'checkout', label: `Checkout ${pill.short}` },
        ...(host ? [{ id: 'pr', label: `Open ${host.prLabel} on ${host.name}`, icon: 'pullRequest' }] : []),
        ...(cur ? [{ id: 'merge', label: `Merge ${pill.name} into ${cur}` }, { id: 'rebase', label: `Rebase ${cur} onto ${pill.name}` }] : []),
        { type: 'separator' },
        { id: 'branch', label: 'Create branch here…' },
        { id: 'delete-remote', label: `Delete ${pill.short} from ${pill.remote}…` },
        { type: 'separator' },
        { id: 'copy', label: 'Copy branch name' },
        ...viewItems,
      ];
    } else if (pill.kind === 'tag') {
      items = [
        { id: 'checkout', label: `Checkout ${pill.name}` },
        { id: 'push-tag', label: 'Push tag to remote' },
        { id: 'push-tags', label: 'Push all tags' },
        { id: 'delete-tag', label: `Delete ${pill.name}…` },
        { id: 'delete-remote-tag', label: `Delete ${pill.name} from the remote…` },
        { type: 'separator' },
        { id: 'copy', label: 'Copy tag name' },
      ];
    } else {
      items = [{ id: 'branch', label: 'Create branch here…' }];
    }
    const id = await popupMenu(items);
    const hash = pill.ref?.hash || s.head;
    switch (id) {
      case 'checkout': return checkout(pill);
      case 'push': return push();
      case 'pull': return pull();
      case 'merge': return merge(pill.kind === 'tag' ? `refs/tags/${pill.name}` : pill.name);
      case 'rebase': return rebase(pill.name);
      case 'branch': return createBranch(hash);
      case 'rename': return renameBranch(pill.name);
      case 'delete': return deleteBranch(pill.name);
      case 'delete-remote': return deleteRemoteBranch(pill);
      case 'push-tag': return pushTag(pill.name);
      case 'delete-tag': return deleteTag(pill.name);
      case 'copy': return app.copy(pill.name).then(() => ui.toast('Copied'));
      case 'pr': return app.openExternal(host.prUrl(pill.kind === 'remote' ? pill.short : pill.name));
      case 'merge-noff': return merge(pill.name, { noFf: true });
      case 'merge-squash': return merge(pill.name, { squash: true });
      case 'worktree': return worktreeAdd(pill.name);
      case 'push-tags': return pushAllTags();
      case 'delete-remote-tag': return deleteRemoteTag(pill.name);
      case 'hide': return setGraphFilter({ ...f, hide: [...f.hide, fullRef] });
      case 'show': return setGraphFilter({ ...f, hide: f.hide.filter((x) => x !== fullRef) });
      case 'solo': return setGraphFilter({ hide: [], solo: [...f.solo, fullRef] });
      case 'unsolo': return setGraphFilter({ ...f, solo: f.solo.filter((x) => x !== fullRef) });
      case 'show-all': return setGraphFilter({ hide: [], solo: [] });
      case 'track': return run('Track', () => git.setUpstream(root(), pill.name, twin.name), { success: `${pill.name} now tracks ${twin.name}` });
      case 'copy-branch-link': return app.copy(host.branchUrl(pill.name)).then(() => ui.toast('Link copied'));
      case 'delete-both': {
        const ok = await ui.confirm({
          title: `Delete ${pill.name} here and on ${twin.remote}?`,
          message: 'The local branch is deleted, and the branch on the server is deleted for everyone.',
          confirmLabel: 'Delete both',
          danger: true,
        });
        if (!ok) return;
        return run('Delete branch', async () => {
          await git.deleteBranch(root(), pill.name, true);
          await git.deleteRemoteBranch(root(), twin.remote, twin.short);
        }, { network: true, success: `Deleted ${pill.name} and ${twin.name}` });
      }
    }
  }

  /** where: unstaged | staged | conflict | commit (with rev = that commit) */
  async function fileMenu(file, where, rev = null) {
    const items = [];
    const ext = /\.([^./]+)$/.exec(file.path)?.[1];
    const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : null;
    if (where === 'unstaged') items.push({ id: 'stage', label: 'Stage file' }, { id: 'discard', label: 'Discard changes…' }, { id: 'stash-file', label: 'Stash this file', icon: 'stash' });
    if (where === 'staged') items.push({ id: 'unstage', label: 'Unstage file' }, { id: 'stash-file', label: 'Stash this file', icon: 'stash' });
    if (where === 'conflict') items.push({ id: 'ours', label: 'Take current version (ours)' }, { id: 'theirs', label: 'Take incoming version (theirs)' }, { id: 'resolved', label: 'Mark as resolved' });
    if (where === 'commit' && rev) items.push({ id: 'restore', label: 'Restore the file to this version…', icon: 'undo', enabled: file.status !== 'D' });
    if (items.length) items.push({ type: 'separator' });
    items.push(
      { id: 'history', label: 'File history', icon: 'clock', enabled: file.status !== '?' },
      { id: 'blame', label: 'Blame', icon: 'user', enabled: file.status !== '?' && file.status !== 'D' },
      { type: 'separator' },
      { id: 'open', label: 'Open file', enabled: file.status !== 'D' },
      { id: 'reveal', label: revealLabel(), enabled: file.status !== 'D' },
      { id: 'copy', label: 'Copy path' },
    );
    if (file.status === '?') {
      items.push(
        { type: 'separator' },
        {
          label: 'Ignore',
          submenu: [
            { id: 'ignore', label: `Ignore ${file.path.split('/').pop()}` },
            ...(ext ? [{ id: 'ignore-ext', label: `Ignore all .${ext} files` }] : []),
            ...(dir ? [{ id: 'ignore-dir', label: `Ignore the ${dir}/ folder` }] : []),
          ],
        },
      );
    }
    const id = await popupMenu(items);
    switch (id) {
      case 'stash-file': return stashFiles([file.path, ...(file.origPath ? [file.origPath] : [])]);
      case 'restore': return restoreFile(rev, file.path);
      case 'history': return ctx().openView({ type: 'history', path: file.path });
      case 'blame': return ctx().openView({ type: 'blame', path: file.path, rev: where === 'commit' ? rev : null });
      case 'ignore-ext': return ignore(`*.${ext}`, true);
      case 'ignore-dir': return ignore(`/${dir}/`, true);
      case 'stage': return stage([file.path]);
      case 'unstage': return unstage([file.path, ...(file.origPath ? [file.origPath] : [])]);
      case 'discard': return discard([file]);
      case 'ours': return resolve(file.path, 'ours');
      case 'theirs': return resolve(file.path, 'theirs');
      case 'resolved': return resolve(file.path, null);
      case 'open': return app.openFile(root(), file.path);
      case 'reveal': return app.reveal(root(), file.path);
      case 'copy': return app.copy(file.path).then(() => ui.toast('Path copied'));
      case 'ignore': return ignore(file.path);
    }
  }

  async function stashMenu(st) {
    const id = await popupMenu([
      { id: 'apply', label: 'Apply stash' },
      { id: 'pop', label: 'Pop stash' },
      { type: 'separator' },
      { id: 'drop', label: 'Delete stash…' },
    ]);
    if (id === 'apply') return applyStash(st.ref);
    if (id === 'pop') return pop(st.ref);
    if (id === 'drop') return dropStash(st);
  }

  async function pullMenu(anchor) {
    const def = (ctx().settings && ctx().settings.pullMode) || 'ff';
    const id = await popupMenu(
      [
        { id: 'fetch', label: 'Fetch all', icon: 'fetch', hint: '⇧⌘F' },
        { type: 'separator' },
        { id: 'ff', label: 'Pull (fast-forward if possible)', checked: def === 'ff' },
        { id: 'ff-only', label: 'Pull (fast-forward only)', checked: def === 'ff-only' },
        { id: 'rebase', label: 'Pull (rebase)', checked: def === 'rebase' },
      ],
      anchor,
    );
    if (id === 'fetch') return fetch();
    if (id) return pull(id);
  }

  async function stashMenu2(anchor) {
    const id = await popupMenu(
      [
        { id: 'stash', label: 'Stash all changes', icon: 'stash', hint: '⇧⌘S' },
        { id: 'message', label: 'Stash with message…', icon: 'edit' },
        { type: 'separator' },
        { id: 'staged', label: 'Stash only staged changes', enabled: !!ctx().snap?.status.staged.length },
        { id: 'keep', label: 'Stash, but keep staged changes in place' },
      ],
      anchor,
    );
    if (id === 'stash') return stash();
    if (id === 'message') return stashWithMessage();
    if (id === 'staged') return run('Stash', () => git.stashSave(root(), 'Staged changes', { staged: true }), { success: 'Staged changes stashed' });
    if (id === 'keep') return run('Stash', () => git.stashSave(root(), '', { keepIndex: true }), { success: 'Changes stashed; staged changes kept' });
  }

  async function pushMenu(anchor) {
    const id = await popupMenu(
      [
        { id: 'push', label: 'Push', icon: 'push', hint: '⇧⌘P' },
        { id: 'force', label: 'Force push (with lease)…', icon: 'alert' },
      ],
      anchor,
    );
    if (id === 'push') return push();
    if (id === 'force') return forcePush();
  }

  async function forcePush() {
    const ok = await ui.confirm({
      title: 'Force push?',
      message: 'This overwrites the remote branch with yours. It’s refused if someone else pushed in the meantime (--force-with-lease).',
      confirmLabel: 'Force push',
      danger: true,
    });
    if (ok) return push({ force: true });
  }

  // ------------------------------------------------------------ graph filters (hide / solo branches)

  function graphFilter() {
    const all = ctx().settings.graphFilters || {};
    const f = all[root()] || {};
    return { hide: f.hide || [], solo: f.solo || [] };
  }
  function setGraphFilter(f) {
    const all = { ...(ctx().settings.graphFilters || {}) };
    if (!f.hide.length && !f.solo.length) delete all[root()];
    else all[root()] = f;
    ctx().updateSettings({ graphFilters: all });
  }

  // ------------------------------------------------------------ interactive rebase

  async function interactiveRebase(hash) {
    const c = check('interactive', [hash]);
    if (!c.ok) return ui.toast(c.why);
    const info = historyInfo();
    const idx = info.pos.get(hash);
    if (idx + 1 > 150) return ui.toast('Pick a commit closer to HEAD: up to 150 commits at a time.');
    const hashes = info.chain.slice(0, idx + 1).reverse();
    const details = await Promise.all(hashes.map((h) => git.commitDetails(root(), h)));
    const commits = details.map((d) => ({ hash: d.hash, subject: d.subject, message: d.description ? `${d.subject}\n\n${d.description}` : d.subject }));
    const pushedCount = hashes.filter((h) => info.pushed.has(h)).length;
    const steps = await ui.custom(RebaseDialog, { commits, branch: branchName(), pushedCount });
    if (!steps) return null;
    const before = headNow();
    return run('Interactive rebase', () => git.rewriteHistory(root(), { kind: 'plan', steps }), { success: 'Rebase finished', undo: backTo('interactive rebase', before) });
  }

  // ------------------------------------------------------------ bisect

  async function bisectStart(goodHash) {
    const s = ctx().snap;
    const ok = await ui.confirm({
      title: 'Find the commit that broke something',
      message: `Burl assumes ${shortHash(goodHash)} still worked and ${s.branch || 'HEAD'} (${shortHash(s.head)}) doesn’t. Git then checks out commits in between, halving the range each time. Test each one and mark it Good or Bad in the banner; it takes about ${Math.max(1, Math.ceil(Math.log2(Math.max(2, (historyInfo().order.get(goodHash) || 2)))))} steps.`,
      confirmLabel: 'Start bisecting',
    });
    if (!ok) return null;
    return run('Bisect', async () => {
      const r = await git.bisectStart(root(), s.head, goodHash);
      ctx().setBisectMessage(r.output);
      return r;
    });
  }

  async function bisectMark(mark, hash = null) {
    return run(`Bisect: ${mark}`, async () => {
      const r = await git.bisectMark(root(), mark, hash);
      ctx().setBisectMessage(r.output);
      const m = /^([0-9a-f]{40}) is the first bad commit/m.exec(r.output || '');
      if (m) {
        ui.toast(`Found it: ${shortHash(m[1])} is the first bad commit.`, { kind: 'success', timeout: 9000 });
        setTimeout(() => ctx().selectCommit(m[1]), 50);
      }
      return r;
    });
  }

  const bisectReset = () =>
    run('Stop bisecting', async () => {
      await git.bisectReset(root());
      ctx().setBisectMessage(null);
    }, { success: 'Back where you started' });

  // ------------------------------------------------------------ history tools

  async function showReflog() {
    const v = await ui.custom(ReflogDialog, { root: root(), head: headNow() });
    if (!v) return null;
    const e = v.entry;
    if (v.action === 'show') return ctx().selectCommit(e.hash);
    if (v.action === 'branch') return createBranch(e.hash);
    if (v.action === 'reset') {
      const branch = ctx().snap?.branch || 'HEAD';
      const ok = await ui.confirm({
        title: `Move ${branch} back to ${shortHash(e.hash)}?`,
        message: `${branch} will point at “${e.subject}”. Uncommitted changes are kept (git refuses if they’d be overwritten). The commits after it stay in Undo history.`,
        confirmLabel: 'Reset here',
      });
      if (!ok) return null;
      const before = headNow();
      return run('Reset', () => git.reset(root(), e.hash, 'keep'), { success: `${branch} is now at ${shortHash(e.hash)}`, undo: backTo(`reset to ${shortHash(e.hash)}`, before) });
    }
    return null;
  }

  async function searchHistory(initial) {
    const v = await ui.custom(SearchDialog, { root: root(), initial });
    if (v && v.hash) ctx().selectCommit(v.hash);
  }

  async function restoreFile(rev, path) {
    const ok = await ui.confirm({
      title: `Restore ${path.split('/').pop()} to ${shortHash(rev)}?`,
      message: `Your copy of ${path} is replaced with the version from that commit (staged). You can undo this with Undo in the toolbar.`,
      confirmLabel: 'Restore',
    });
    if (!ok) return null;
    return run('Restore file', () => git.restoreFile(root(), rev, path), {
      success: `Restored ${path.split('/').pop()}`,
      undo: (r) => (r && r.backup ? { label: `restore of ${path.split('/').pop()}`, fn: async () => { await git.unstage(root(), [path]); await git.restoreBackup(root(), r.backup); }, anyHead: true } : null),
    });
  }

  const stashFiles = (paths) =>
    run('Stash', () => git.stashSave(root(), `Stash of ${paths[0].split('/').pop()}${paths.length > 1 ? ` and ${paths.length - 1} more` : ''}`, { paths }), {
      success: 'Stashed',
      undo: { label: 'stash', fn: () => git.stashPop(root(), 'stash@{0}') },
    });

  async function applyPatchFile() {
    const file = await app.pickFile({ title: 'Apply a patch file', filterName: 'Patches', extensions: ['patch', 'diff', 'mbox', 'eml', 'txt'] });
    if (!file) return null;
    const before = headNow();
    return run('Apply patch', () => git.applyPatchFile(root(), file), { success: `Applied ${file.split('/').pop()}`, undo: () => (headNow() !== before ? backTo('patch', before) : null) });
  }

  // ------------------------------------------------------------ worktrees, submodules, LFS

  async function worktreeAdd(branch = null) {
    const parent = root().replace(/\/[^/]+$/, '');
    const name = root().split('/').pop();
    const v = await ui.prompt({
      title: branch ? `Check out ${branch} in a new worktree` : 'New worktree',
      message: 'A worktree is a second folder of the same repository, on another branch. Work on both at once; they share commits and stashes.',
      fields: [
        ...(branch ? [] : [{ name: 'branch', label: 'New branch name', placeholder: 'feature/side-quest', autofocus: true }]),
        { name: 'path', label: 'Folder', value: `${parent}/${name}-${(branch || 'worktree').replace(/[^\w.-]+/g, '-')}`, autofocus: !!branch },
        { name: 'open', label: 'Open it in a new tab', type: 'checkbox', value: true },
      ],
      confirmLabel: 'Create worktree',
    });
    if (!v) return null;
    const b = branch || cleanBranchName(v.branch);
    const path = (v.path || '').trim();
    if (!b || !path) return null;
    const r = await run('New worktree', () => git.worktreeAdd(root(), path, b, !branch, branch ? null : headNow()), { success: `Worktree ready at ${path}` });
    if (r && v.open) ctx().openPath(path);
    return r;
  }

  async function worktreeRemove(path) {
    const ok = await ui.confirm({ title: 'Remove this worktree?', message: `${path}\n\nThe folder is deleted. Its branch and commits stay in the repository.`, confirmLabel: 'Remove', danger: true });
    if (!ok) return null;
    return run('Remove worktree', () => git.worktreeRemove(root(), path, false), {
      success: 'Worktree removed',
      onError: async (e) => {
        if (/modified or untracked files|is dirty/i.test(`${e.message}\n${e.stderr}`)) {
          const force = await ui.confirm({ title: 'The worktree has uncommitted changes', message: 'Remove it anyway? Those changes are lost.', confirmLabel: 'Remove anyway', danger: true });
          return force ? () => run('Remove worktree', () => git.worktreeRemove(root(), path, true), { success: 'Worktree removed' }) : true;
        }
        return null;
      },
    });
  }

  async function worktreeMenu(w) {
    const id = await popupMenu([
      { id: 'open', label: 'Open in a new tab', icon: 'folder' },
      { id: 'finder', label: revealLabel() },
      { id: 'copy', label: 'Copy path', icon: 'copy' },
      { type: 'separator' },
      { id: 'remove', label: 'Remove worktree…', icon: 'trash', danger: true, enabled: !w.current },
    ]);
    if (id === 'open') return ctx().openPath(w.path);
    if (id === 'finder') return app.reveal(w.path);
    if (id === 'copy') return app.copy(w.path).then(() => ui.toast('Path copied'));
    if (id === 'remove') return worktreeRemove(w.path);
  }

  const submoduleUpdate = (path = null, remote = false) =>
    run(remote ? 'Update submodule to latest' : 'Update submodules', () => git.submoduleUpdate(root(), path, { remote, recursive: true }), {
      network: true,
      success: remote ? 'Submodule moved to its branch’s latest commit; commit the change to keep it' : 'Submodules are up to date',
    });

  async function submoduleMenu(sub) {
    const id = await popupMenu([
      { id: 'open', label: 'Open in a new tab', icon: 'folder', enabled: sub.state !== 'uninitialized' },
      { id: 'update', label: sub.state === 'uninitialized' ? 'Download (initialize)' : 'Update to the recorded commit', icon: 'download' },
      { id: 'remote', label: 'Update to the latest on its branch', icon: 'pull' },
      { type: 'separator' },
      { id: 'finder', label: revealLabel(), enabled: sub.state !== 'uninitialized' },
      { id: 'copy', label: 'Copy URL', enabled: !!sub.url },
    ]);
    if (id === 'open') return ctx().openPath(sub.abs);
    if (id === 'update') return submoduleUpdate(sub.path);
    if (id === 'remote') return submoduleUpdate(sub.path, true);
    if (id === 'finder') return app.reveal(sub.abs);
    if (id === 'copy') return app.copy(sub.url).then(() => ui.toast('URL copied'));
  }

  const lfsPull = () => run('Pull LFS files', () => git.lfsPull(root()), { network: true, success: 'LFS files downloaded' });
  async function lfsTrack() {
    const v = await ui.prompt({
      title: 'Store files with Git LFS',
      message: 'Large files matching this pattern are kept on the LFS server instead of in every clone. The pattern goes into .gitattributes; commit it.',
      fields: [{ name: 'pattern', label: 'Pattern', placeholder: '*.psd', autofocus: true }],
      confirmLabel: 'Track',
    });
    const pattern = (v?.pattern || '').trim();
    if (!pattern) return null;
    return run('LFS track', () => git.lfsTrack(root(), pattern), { success: `Tracking ${pattern} with LFS` });
  }
  const lfsUntrack = (pattern) => run('LFS untrack', () => git.lfsUntrack(root(), pattern), { success: `Stopped tracking ${pattern}` });

  // ------------------------------------------------------------ remotes and tags

  async function editRemote(name) {
    const url = (ctx().snap.remoteUrls || {})[name] || '';
    const v = await ui.prompt({
      title: `Edit remote “${name}”`,
      fields: [
        { name: 'name', label: 'Name', value: name },
        { name: 'url', label: 'URL', value: url, autofocus: true },
      ],
      confirmLabel: 'Save',
    });
    if (!v) return null;
    const n = v.name.trim();
    const u = v.url.trim();
    return run('Edit remote', async () => {
      if (u && u !== url) await git.setRemoteUrl(root(), name, u);
      if (n && n !== name) await git.renameRemote(root(), name, n);
    }, { success: 'Remote updated' });
  }

  function remoteName() {
    const remotes = ctx().snap?.remotes || [];
    return remotes.includes('origin') ? 'origin' : remotes[0];
  }
  const pushAllTags = () => {
    const r = remoteName();
    if (!r) return ui.toast('Add a remote first.');
    return run('Push tags', () => git.pushAllTags(root(), r), { network: true, success: `Pushed all tags to ${r}` });
  };
  async function deleteRemoteTag(name) {
    const r = remoteName();
    if (!r) return ui.toast('Add a remote first.');
    if (!(await ui.confirm({ title: `Delete tag ${name} from ${r}?`, message: 'The tag is deleted on the server for everyone. Your local tag stays.', confirmLabel: 'Delete from remote', danger: true }))) return null;
    return run('Delete remote tag', () => git.deleteRemoteTag(root(), r, name), { network: true, success: `Deleted ${name} from ${r}` });
  }

  return {
    run, fetch, pull, push, addRemote, removeRemote,
    createBranch, checkout, checkoutCommit, deleteBranch, renameBranch, deleteRemoteBranch, merge, rebase, dropRef,
    commit, cherryPick, revert, reset, undoLastCommit, createTag, deleteTag, pushTag,
    stage, unstage, stageAll, unstageAll, discard, discardAll, applyPatch,
    stash, stashWithMessage, pop, applyStash, dropStash,
    abort, continueOp, skip, resolve, ignore,
    commitMenu, refMenu, fileMenu, stashMenu, pullMenu, pushMenu, stashOptionsMenu: stashMenu2, forcePush,
    historyInfo, check, multiMenu, cherryPickCommits, revertCommits, squashCommits, dropCommits, rewordCommit, moveCommit,
    savePatch, copyShas, compareCommits, githubSlug, hosting,
    undo, undoMenu, graphFilter, setGraphFilter, interactiveRebase, bisectStart, bisectMark, bisectReset,
    showReflog, searchHistory, restoreFile, stashFiles, applyPatchFile,
    worktreeAdd, worktreeRemove, worktreeMenu, submoduleUpdate, submoduleMenu, lfsPull, lfsTrack, lfsUntrack,
    editRemote, pushAllTags, deleteRemoteTag,
    openPath: (p) => ctx().openPath(p),
    selectMany: (hashes) => ctx().select({ type: 'commits', hashes, focus: hashes[0], anchor: hashes[0] }),
  };
}
