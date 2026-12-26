import { branchProblem, cleanName, emailProblem, remoteProblem, tagProblem } from './lib/names.js';
import { git, app, on, pointer, popupMenu } from './api.js';
import { ui } from './ui.js';
import { basename, shortHash } from './lib/format.js';
import { current } from './current.js';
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
  const e = { ...entry, at: Date.now() };
  setJournal(root, [...journalFor(root), e].slice(-30));
  return e;
}

const many = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const inWords = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

const required = (f) => ({ ...f, required: true });
/** snap: what branches there are; self: the one being renamed. */
const BRANCH_FIELD = (snap, value = '', self = null) =>
  required({ name: 'name', label: 'Branch name', value, placeholder: 'feature/my-change', autofocus: true, validate: (v) => branchProblem(v, (snap?.refs.local || []).map((b) => b.name), self) });

// What git is doing on the network, in words that follow "to": "needs a token to push lumen".
const doingWord = (label) => (/push|delete remote/i.test(label) ? 'push' : /pull/i.test(label) ? 'pull' : /fetch/i.test(label) ? 'fetch' : null);

export function createActions(getCtx) {
  const ctx = () => getCtx();
  const root = () => ctx().root;

  // Runs one git operation with busy state, progress/toasts, error dialogs and
  // a refresh afterwards. onError may return a function to run as a follow-up.
  // offerUndo puts an Undo button on the message, for what is easily clicked by mistake.
  async function run(label, fn, { network = false, success = null, onError = null, undo = null, offerUndo = false } = {}) {
    const c = ctx();
    if (c.busyRef.current) {
      ui.toast(`Please wait: ${c.busyRef.current} is still running.`);
      return null;
    }
    c.setBusy(label);
    if (network) current.asking = { repo: basename(c.root), doing: doingWord(label) };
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
        else if (success && !offerUndo) ui.toast(success, { kind: 'success' });
        succeeded = true;
      }
      if (result == null) result = true;
    } catch (e) {
      prog?.close();
      const handled = onError ? await onError(e) : null;
      if (typeof handled === 'function') followUp = handled;
      else if (handled !== true) ui.error(`${label} failed`, e, { remote: remoteUrl(), retry: network ? () => run(label, fn, { network, success, onError, undo, offerUndo }) : null });
      result = null;
    } finally {
      off?.();
      if (network) current.asking = null;
      c.setBusy(null);
      await c.refresh();
    }
    // Decided after the refresh, so an undo can look at where HEAD ended up (pull, merge, patch).
    const undoEntry = succeeded && undo ? (typeof undo === 'function' ? undo(result) : undo) : null;
    let entry = null;
    if (undoEntry && undoEntry.fn) {
      const s = ctx().snap;
      // `rewrites`: undoing takes commits off the branch, which matters once they've been pushed (`unpushed`: they weren't yet).
      entry = remember(c.root, { ...undoEntry, label: undoEntry.label || label, head: s?.head || null, branch: s?.branch || null, anyHead: !!undoEntry.anyHead, unpushed: !s?.upstream || s.ahead > 0 });
    }
    if (succeeded && offerUndo && success) ui.toast(success, { kind: 'success', timeout: entry ? 8000 : undefined, action: entry && { label: 'Undo', fn: () => undoEntryNow(entry) } });
    if (followUp) return followUp();
    return result;
  }

  // Moving back to where HEAD was, keeping uncommitted changes (refused if they'd be overwritten).
  const backTo = (label, hash) => (hash ? { label, rewrites: true, fn: () => git.reset(root(), hash, 'keep') } : null);
  const headNow = () => ctx().snap?.head || null;

  // The branch's newest commit is on the server too, so taking it off the branch isn't the end of it.
  const onServer = () => (ctx().snap?.upstream && ctx().snap.ahead === 0 ? ctx().snap.upstream : null);
  const pushedWarning = (what) => `${what} already pushed to ${onServer()}. After undoing it you’d need to force push.`;

  function undo() {
    const list = journalFor(root());
    const e = list[list.length - 1];
    return e ? undoEntryNow(e) : undoLastCommit();
  }

  async function undoEntryNow(e) {
    const list = journalFor(root());
    if (!list.includes(e)) return ui.toast('That’s already undone.');
    const s = ctx().snap;
    if (!e.anyHead && (s.head !== e.head || (e.branch || null) !== (s.branch || null))) {
      const open = await ui.confirm({
        title: 'Can’t undo that safely',
        message: `“${e.label}” can’t be undone from here because the repository has changed since (HEAD moved). Undo History shows every step and lets you go back to any of them.`,
        confirmLabel: 'Open Undo History',
      });
      setJournal(root(), list.filter((x) => x !== e));
      if (open) showReflog();
      return null;
    }
    if (e.rewrites && e.unpushed && onServer()) {
      const ok = await ui.confirm({ title: `Undo ${e.label}?`, message: pushedWarning('This is'), confirmLabel: 'Undo' });
      if (!ok) return null;
    }
    const r = await run(`Undo ${e.label}`, e.fn, {
      success: e.done || `Undid: ${e.label}`,
      onError: async (err) => {
        const said = `${err.message}\n${err.stderr}`;
        if (err.code !== 'CHANGED_SINCE' && !(e.patch && /patch failed|does not apply|No such file/i.test(said))) return null;
        const forget = await ui.confirm({
          title: `Can’t undo the ${e.label}`,
          message: `${err.code === 'CHANGED_SINCE' ? err.message : `${e.patch} has changed since.`} Putting the old version back would overwrite that, so nothing was touched.`,
          confirmLabel: 'Remove from the undo list',
          cancelLabel: 'Keep it',
        });
        if (forget) setJournal(root(), journalFor(root()).filter((x) => x !== e));
        return true;
      },
    });
    if (r) setJournal(root(), journalFor(root()).filter((x) => x !== e));
    return r;
  }

  async function undoMenu(anchor) {
    const list = journalFor(root());
    const last = list[list.length - 1];
    const s = ctx().snap;
    const canUndoCommit = !!s?.commits.find((c) => c.hash === s.head)?.parents.length;
    const id = await popupMenu(
      [
        ...(last ? [{ id: 'undo', label: `Undo ${last.label}`, icon: 'undo', hint: '⌥⌘Z' }] : [{ id: 'commit', label: 'Undo last commit (keep changes)', icon: 'undo', hint: '⌥⌘Z', enabled: canUndoCommit }]),
        ...list
          .slice(0, -1)
          .reverse()
          .slice(0, 8)
          .map((x) => ({ id: `past:${x.at}`, label: x.label, enabled: false })),
        ...(last ? [{ note: true, label: 'Burl remembers these until you quit it.' }] : []),
        { type: 'separator' },
        // with nothing of Burl's own to undo, or a commit as the last thing done, the first item already does it
        ...(last && !last.commit ? [{ id: 'commit', label: 'Undo last commit (keep changes)', enabled: canUndoCommit }] : []),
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
  // Worked out once for each state of the history: a menu asks for it several times over.
  let info = null;
  function historyInfo() {
    const s = ctx().snap;
    if (!info || info.commits !== s.commits || info.refs !== s.refs || info.head !== s.head) info = { commits: s.commits, refs: s.refs, head: s.head, ...readHistory(s) };
    return info;
  }

  function readHistory(s) {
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

  /** The address of the remote this branch goes to, or the main one. */
  function remoteUrl() {
    const s = ctx().snap;
    const urls = s?.remoteUrls || {};
    return urls[(s?.upstream || '').split('/')[0]] || urls.origin || Object.values(urls)[0] || null;
  }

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
        required({ name: 'summary', label: 'Summary', value: list[0].subject, autofocus: true }),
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
      message: `${n > 1 ? 'These commits and their changes are' : 'This commit and its changes are'} removed from the branch. Later commits are kept. You can undo this.${pushedNote(hashes)}`,
      confirmLabel: 'Drop',
      danger: true,
      undoable: true,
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
        required({ name: 'summary', label: 'Summary', value: d.subject, autofocus: true }),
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
        required({ name: 'name', label: 'Name', value: ctx().snap?.remotes?.length ? '' : 'origin', placeholder: 'origin', validate: (v) => remoteProblem(v, ctx().snap?.remotes || []) }),
        required({ name: 'url', label: 'URL', placeholder: 'https://github.com/you/repo.git or git@github.com:you/repo.git', autofocus: true }),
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

  const REJECTED = /\[rejected\]|non-fast-forward|fetch first|stale info/i;

  const push = (opts = {}) =>
    run('Push', () => git.push(root(), opts), {
      network: true,
      success: 'Pushed',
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
        if (REJECTED.test(e.stderr || '')) {
          const choice = await ui.choose({
            title: 'Push was rejected',
            message: 'The server has commits you don’t have here. Pull them first, then push again. If you rewrote your own commits, force push instead: Burl shows what that would remove before it does anything.',
            choices: [
              { id: 'force', label: 'Force push…' },
              { id: 'rebase', label: 'Pull with rebase' },
              { id: 'pull', label: 'Pull', primary: true },
            ],
          });
          if (choice === 'pull') return () => pull();
          if (choice === 'rebase') return () => pull('rebase');
          if (choice === 'force') return () => forcePush();
          return true;
        }
        return null;
      },
    });

  /** Force push of the current branch to wherever it's pushed. */
  function forcePush() {
    const s = ctx().snap;
    if (!s?.branch) return ui.toast('You’re not on a branch. Create one first, then push it.');
    if (!s.remotes?.length) return push(); // which offers to add one
    return forcePushTo(s.refs.local.find((b) => b.name === s.branch) || { name: s.branch, upstream: s.upstream });
  }

  /**
   * The only way to a force push: look at the server first, say whose commits would go, then replace
   * exactly what was shown. `to`: the remote branch ("origin/x"); null for where git would push it.
   */
  async function forcePushTo(local, to = null) {
    const now = await run('Check the server', () => git.checkForcePush(root(), local.name, to), {
      network: true,
      onError: (e) => {
        ui.error('Nothing was pushed: Burl couldn’t check the server first', e);
        return true;
      },
    });
    if (!now) return null;
    // nothing there that isn't here: an ordinary push does it
    if (!now.behind) return pushDrop(local, now.remote, now.branch);
    const n = now.total;
    const who = now.authors.map((a) => `${a.count} by ${a.yours ? 'you' : a.name}`);
    const authors = inWords(who.length > 4 ? [...who.slice(0, 3), `${now.authors.slice(3).reduce((x, a) => x + a.count, 0)} by others`] : who);
    const ok = await ui.confirm(
      n
        ? {
            title: `Force push and remove ${many(n, 'commit')} from ${now.target}?`,
            message:
              `${n === 1 ? 'This commit is' : 'These are'} on the server but not in ${local.name}: ${authors}. ${n === 1 ? 'It’ll' : 'They’ll'} be gone from ${now.target} for everyone, and Burl can’t undo that.` +
              (now.authors.every((a) => a.yours) ? ` If you amended or rebased, ${n === 1 ? 'this is the old version' : 'these are the old versions'}.` : ''),
            list: [...now.commits.slice(0, 5).map((c) => ({ text: c.subject, note: `${shortHash(c.hash)} · ${c.yours ? 'you' : c.author}` })), ...(n > 5 ? [{ more: `and ${n - 5} more` }] : [])],
            confirmLabel: `Remove ${many(n, 'commit')}`,
            danger: true,
          }
        : {
            title: `Force push ${local.name}?`,
            message: `Replaces ${now.target} with your version. No work on the server is lost: every change there is in yours too.`,
            confirmLabel: 'Force push',
          },
    );
    return ok ? pushDrop(local, now.remote, now.branch, { expect: now.hash }) : null;
  }

  // ------------------------------------------------------------ branches

  /** "Starts from main at 7ea240d. Your 4 uncommitted changes come along." */
  function startsFrom(start, switching) {
    const s = ctx().snap;
    const at = start || s?.head;
    if (!at) return null;
    const c = start && s.commits.find((x) => x.hash === start);
    const from = start && start !== s.head ? `Starts from ${shortHash(start)}${c ? `, “${c.subject}”` : ''}.` : `Starts from ${s.branch || 'HEAD'} at ${shortHash(at)}.`;
    const n = s.status.staged.length + s.status.unstaged.length;
    return n && switching ? `${from} Your ${n === 1 ? 'uncommitted change comes' : `${n.toLocaleString()} uncommitted changes come`} along.` : from;
  }

  async function createBranch(start = null, presetName = '') {
    const v = await ui.prompt({
      title: start ? `New branch at ${shortHash(start)}` : 'New branch',
      message: (v) => startsFrom(start, v.checkout),
      fields: [BRANCH_FIELD(ctx().snap, cleanName(presetName)), { name: 'checkout', label: 'Check out after creating', type: 'checkbox', value: true }],
      confirmLabel: 'Create branch',
    });
    const name = cleanName(v?.name);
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
    if (!(await ui.confirm({ title: `Delete branch “${name}”?`, message: 'The local branch is deleted. Commits that are on other branches stay. You can undo this.', confirmLabel: 'Delete', danger: true, undoable: true }))) return;
    const hash = ctx().snap?.refs.local.find((b) => b.name === name)?.hash;
    const undo = hash ? { label: `delete of ${name}`, fn: () => git.restoreBranch(root(), name, hash), anyHead: true } : null;
    return run('Delete branch', () => git.deleteBranch(root(), name, false), {
      success: `Deleted ${name}`,
      undo,
      onError: async (e) => {
        if (/not fully merged/i.test(`${e.message}\n${e.stderr}`)) {
          const force = await ui.confirm({
            title: `“${name}” isn’t fully merged`,
            message: 'It has commits that aren’t on any other branch. Undo brings the branch back with them, until you quit Burl.',
            confirmLabel: 'Delete anyway',
            danger: true,
            undoable: true,
          });
          return force ? () => run('Delete branch', () => git.deleteBranch(root(), name, true), { success: `Deleted ${name}`, undo }) : true;
        }
        return null;
      },
    });
  }

  async function renameBranch(name) {
    const v = await ui.prompt({ title: `Rename “${name}”`, fields: [BRANCH_FIELD(ctx().snap, name, name)], confirmLabel: 'Rename' });
    const next = cleanName(v?.name);
    if (!next || next === name) return;
    return run('Rename branch', () => git.renameBranch(root(), name, next), { success: `Renamed to ${next}`, undo: { label: `rename to ${next}`, fn: () => git.renameBranch(root(), next, name), anyHead: true } });
  }

  async function deleteRemoteBranch(pill) {
    if (!(await ui.confirm({ title: `Delete ${pill.name} from ${pill.remote}?`, message: 'This deletes the branch on the server for everyone.', confirmLabel: 'Delete from remote', danger: true }))) return;
    return run('Delete remote branch', () => git.deleteRemoteBranch(root(), pill.remote, pill.short), { network: true, success: `Deleted ${pill.name}` });
  }

  // The menus and the palette do what dragging does: offer to stash, and warn before rewriting pushed commits.
  const here = () => ({ name: branchName(), hash: headNow(), current: true });
  const asRef = ({ kind, name }) => ({ name, full: `refs/${kind === 'remote' ? 'remotes' : kind === 'tag' ? 'tags' : 'heads'}/${name}` });
  const merge = (ref, opts = {}) => mergeDrop(here(), asRef(ref), opts);
  const rebase = (onto) => {
    return rebaseDrop(here(), asRef(onto));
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
      case 'push-force': return forcePushTo(S, T.name);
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
    const switching = !X.current && !isCurrent(X.name);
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
                rewrites: true,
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
    const switching = !X.current && !isCurrent(X.name);
    const before = X.hash;
    const r = await withStashOffer(`Rebase ${X.name}`, () => (switching ? git.rebase(root(), revOf(O), X.name) : git.rebase(root(), revOf(O))), {
      success: `Rebased ${X.name} onto ${O.name}`,
      undo: {
        label: `rebase of ${X.name} onto ${O.name}`,
        rewrites: true,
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
    if (!(await ui.confirm({ title: `Reset ${X.name} to ${O.name}?`, message, confirmLabel: `Reset ${X.name}`, danger: n > 0, undoable: true }))) return null;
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
    if (!REJECTED.test(e.stderr || '')) return null;
    const choice = await ui.choose({ title: 'Push was rejected', message: 'The remote has changed since your last fetch.', choices: [{ id: 'fetch', label: 'Fetch', primary: true }] });
    return choice === 'fetch' ? () => fetch() : true;
  };

  // `expect` forces it, replacing that commit and no other (forcePushTo is the only caller that does).
  function pushDrop(local, remote, remoteBranch, { expect = null } = {}) {
    return run(expect ? 'Force push' : 'Push', () => git.pushBranch(root(), remote, local.name, remoteBranch, { ...(expect ? { force: true, expect } : {}), setUpstream: !local.upstream }), {
      network: true,
      success: `${expect ? 'Force-pushed' : 'Pushed'} ${local.name} to ${remote}/${remoteBranch}`,
      onError: async (e) => {
        if (!expect || !REJECTED.test(e.stderr || '')) return remoteMoved(e);
        const again = await ui.confirm({
          title: 'Nothing was pushed',
          message: `Someone pushed to ${remote}/${remoteBranch} after Burl checked it, so the force push was refused. Look again to see what’s there now.`,
          confirmLabel: 'Look again…',
        });
        return again ? () => forcePushTo(local, `${remote}/${remoteBranch}`) : true;
      },
    });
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
        undo: before ? { label: amend ? `amend of “${subject}”` : `commit “${subject}”`, commit: !amend, rewrites: true, fn: () => git.reset(root(), before, 'soft') } : null,
        onError: async (e) => {
          if (/Please tell me who you are|empty ident|unable to auto-detect email/i.test(`${e.message}\n${e.stderr}`)) {
            const v = await ui.prompt({
              title: 'Who is committing?',
              message: 'Git needs a name and email to put on your commits. This is saved in your global git config.',
              fields: [
                required({ name: 'name', label: 'Name', autofocus: true }),
                required({ name: 'email', label: 'Email', placeholder: 'you@example.com', validate: emailProblem }),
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
    if (mode === 'hard') return resetHard(hash, branch);
    const before = headNow();
    return run('Reset', () => git.reset(root(), hash, mode), {
      success: `Reset ${branch} to ${shortHash(hash)} (${mode})`,
      undo: before ? { label: `reset to ${shortHash(hash)}`, rewrites: true, fn: () => git.reset(root(), before, mode === 'soft' ? 'soft' : 'mixed') } : null,
    });
  }

  // Uncommitted changes are copied aside first, so Undo brings back both the commits and them.
  async function resetHard(hash, branch) {
    let now;
    try {
      now = await git.resetPreview(root());
    } catch (e) {
      return ui.error('Reset failed', e);
    }
    const lost = now.tooBig;
    const names = inWords(lost.length > 3 ? [...lost.slice(0, 3), `${lost.length - 3} more`] : lost);
    const ok = await ui.confirm({
      title: `Hard reset ${branch} to ${shortHash(hash)}?`,
      message:
        `${now.files ? 'Your uncommitted changes are put aside, and commits' : 'Commits'} after this one leave the branch. Undo brings ${now.files ? 'both' : 'them'} back, until you quit Burl.` +
        (lost.length ? `\n\nToo big to put aside, so ${lost.length === 1 ? 'its changes' : 'their changes'} will be lost: ${names}.` : ''),
      confirmLabel: 'Reset hard',
      danger: true,
      undoable: !lost.length,
    });
    if (!ok) return null;
    const before = headNow();
    return run('Reset', () => git.resetHard(root(), hash, lost), {
      success: `Reset ${branch} to ${shortHash(hash)} (hard)`,
      offerUndo: true,
      undo: (r) =>
        before && {
          label: `hard reset to ${shortHash(hash)}`,
          rewrites: true,
          done: r.backup ? 'The commits and your changes are back. What was staged is now unstaged.' : null,
          fn: () => git.undoResetHard(root(), before, r.backup),
        },
    });
  }

  async function undoLastCommit() {
    const s = ctx().snap;
    const head = s?.commits.find((c) => c.hash === s.head);
    if (!head || head.parents.length === 0) return ui.toast('There is no commit to undo.');
    const pushed = !!onServer();
    const ok = await ui.confirm({
      title: 'Undo last commit?',
      message:
        `“${head.subject}” will be removed from ${s.branch || 'HEAD'}. Its changes stay staged in your working directory.` +
        (pushed ? `\n\n${pushedWarning('This commit is')}` : ''),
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
        required({ name: 'name', label: 'Tag name', placeholder: 'v1.0.0', autofocus: true, validate: (v) => tagProblem(v, (ctx().snap?.refs.tags || []).map((t) => t.name)) }),
        { name: 'message', label: 'Message (optional, makes an annotated tag)', placeholder: '' },
      ],
      confirmLabel: 'Create tag',
    });
    const name = (v?.name || '').trim();
    if (!name) return;
    return run('Create tag', () => git.createTag(root(), name, hash, (v.message || '').trim()), { success: `Tagged ${name}`, undo: { label: `tag ${name}`, fn: () => git.deleteTag(root(), name), anyHead: true } });
  }

  async function deleteTag(name) {
    if (!(await ui.confirm({ title: `Delete tag “${name}”?`, message: 'Only the local tag is deleted. You can undo this.', confirmLabel: 'Delete', danger: true, undoable: true }))) return;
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
      message: `${files.some((f) => f.status === '?') ? 'New files will be deleted.' : 'Your unstaged changes will be removed.'} You can undo this until you quit Burl.`,
      confirmLabel: 'Discard',
      danger: true,
      undoable: true,
    });
    if (!ok) return;
    return run('Discard', () => git.discard(root(), files), {
      success: 'Changes discarded',
      offerUndo: true,
      undo: (r) => (r && r.backup ? { label: `discard of ${files.length === 1 ? names[0].split('/').pop() : `${files.length} files`}`, fn: () => git.restoreBackup(root(), r.backup, true), anyHead: true } : null),
    });
  }

  async function discardAll() {
    const ok = await ui.confirm({
      title: 'Discard all unstaged changes?',
      message: 'Unstaged edits are removed and new untracked files are deleted. Staged changes are kept. You can undo this until you quit Burl.',
      confirmLabel: 'Discard all',
      danger: true,
      undoable: true,
    });
    if (!ok) return;
    return run('Discard all', () => git.discardAll(root()), {
      success: 'Unstaged changes discarded',
      offerUndo: true,
      undo: (r) => (r && r.backup ? { label: 'discard of all changes', fn: () => git.restoreBackup(root(), r.backup, true), anyHead: true } : null),
    });
  }

  const applyPatch = (label, patch, opts, more = {}) => run(label, () => git.applyPatch(root(), patch, opts), more);

  /** Takes a hunk or some lines (`n` of them) out of the file. No question: the same patch puts them back. */
  function discardPatch(path, patch, n) {
    return applyPatch('Discard', patch, { reverse: true }, {
      success: `Discarded ${many(n, 'line')}`,
      offerUndo: true,
      undo: { label: `discard of ${many(n, 'line')} in ${path.split('/').pop()}`, anyHead: true, patch: path, fn: () => git.applyPatch(root(), patch, {}) },
    });
  }

  // Undoing a stash pops that very stash, wherever it is in the list by then.
  const unstash = () => {
    const h = ctx().snap?.stashes[0]?.hash;
    return h
      ? {
          label: 'stash',
          fn: () => {
            const st = ctx().snap.stashes.find((x) => x.hash === h);
            if (!st) throw new Error('That stash isn’t in the list any more.');
            return git.stashPop(root(), st.ref);
          },
        }
      : null;
  };

  async function stash() {
    const s = ctx().snap;
    const n = s ? s.status.staged.length + s.status.unstaged.length : 0;
    if (!n) return ui.toast('Nothing to stash; your working directory is clean.');
    return run('Stash', () => git.stashSave(root(), ''), { success: 'Changes stashed', undo: unstash });
  }

  async function stashWithMessage() {
    const v = await ui.prompt({ title: 'Stash changes', fields: [{ name: 'message', label: 'Message', placeholder: 'What were you working on?', autofocus: true }], confirmLabel: 'Stash' });
    if (!v) return;
    return run('Stash', () => git.stashSave(root(), v.message.trim()), { success: 'Changes stashed', undo: unstash });
  }

  function pop(ref) {
    const s = ctx().snap;
    if (!s?.stashes.length) return ui.toast('There are no stashes.');
    const st = s.stashes.find((x) => x.ref === ref) || s.stashes[0];
    return run('Pop stash', () => git.stashPop(root(), ref || st.ref), {
      success: 'Stash popped',
      undo: { label: 'pop: put the stash back in the list', done: 'The stash is back in the list. Your files keep its changes.', fn: () => git.stashStore(root(), st.hash, st.subject), anyHead: true },
    });
  }
  const applyStash = (ref) => run('Apply stash', () => git.stashApply(root(), ref), { success: 'Stash applied' });
  async function dropStash(st) {
    if (!(await ui.confirm({ title: 'Delete stash?', message: `${st.subject}\n\nYou can undo this until you quit Burl.`, confirmLabel: 'Delete stash', danger: true, undoable: true }))) return;
    return run('Delete stash', () => git.stashDrop(root(), st.ref), { success: 'Stash deleted', undo: { label: 'delete of a stash', fn: () => git.stashStore(root(), st.hash, st.subject), anyHead: true } });
  }

  const OPERATION = { merge: 'merge', rebase: 'rebase', 'cherry-pick': 'cherry-pick', revert: 'revert', am: 'patch' };

  // What stopping would throw away: files whose conflicts are resolved, or edits made while a rebase waits.
  const unfinished = () => {
    const s = ctx().snap;
    const paths = new Set([...s.status.staged, ...s.status.unstaged.filter((f) => f.status !== '?')].map((f) => f.path));
    return { resolved: s.resolved || 0, edited: s.rebase?.editing && !s.resolved ? paths.size : 0 };
  };

  async function abort() {
    const op = OPERATION[ctx().snap?.state] || 'operation';
    const { resolved, edited } = unfinished();
    if (resolved || edited) {
      const n = resolved || edited;
      const ok = await ui.confirm({
        title: `Abort the ${op}?`,
        message: `${many(n, 'file')} you’ve ${resolved ? 'already resolved' : 'changed'} ${n === 1 ? 'goes' : 'go'} back to how ${n === 1 ? 'it was' : 'they were'} before the ${op}. This can’t be undone.`,
        confirmLabel: `Abort ${op}`,
        danger: true,
      });
      if (!ok) return null;
    }
    return run('Abort', () => git.abortOperation(root()), { success: `Stopped the ${op}` });
  }
  const continueOp = () => run('Continue', () => git.continueOperation(root()), { success: 'Done' });
  async function skip() {
    const { resolved } = unfinished();
    const what = ctx().snap?.state === 'am' ? 'patch' : 'commit';
    if (resolved) {
      const ok = await ui.confirm({
        title: `Skip this ${what}?`,
        message: `It’s left out of the ${OPERATION[ctx().snap.state] || 'operation'}, along with the ${many(resolved, 'file')} you’ve resolved for it. This can’t be undone.`,
        confirmLabel: `Skip ${what}`,
        danger: true,
      });
      if (!ok) return null;
    }
    return run(`Skip ${what}`, () => git.skipRebaseCommit(root()));
  }

  /** side: 'ours' | 'theirs' | 'delete', or null for the file as it is (refused while it still has conflict markers). */
  async function resolve(file, side = null) {
    const r = await run('Resolve', async () => {
      try {
        await git.resolveConflict(root(), file, side, false);
        return { resolved: true };
      } catch (e) {
        if (e.code === 'MARKERS_LEFT') return { markers: true };
        throw e;
      }
    });
    if (!r?.markers) return r;
    const pick = await ui.choose({
      title: `${file.split('/').pop()} still has conflict markers`,
      message: 'Lines like <<<<<<< are still in the file. Open it to pick what to keep.',
      choices: [
        { id: 'force', label: 'Mark resolved anyway', danger: true },
        { id: 'open', label: 'Open it', primary: true },
      ],
    });
    if (pick === 'open') ctx().openConflict(file);
    if (pick === 'force') return run('Resolve', () => git.resolveConflict(root(), file, null, true));
    return null;
  }
  const ignore = (file, pattern = false) => run('Ignore', () => git.addToGitignore(root(), file, pattern), { success: `Added ${file} to .gitignore` });

  // ------------------------------------------------------------ menus

  async function commitMenu(c) {
    const s = ctx().snap;
    const isHead = c.hash === s.head;
    const branch = s.branch || 'HEAD';
    const host = hosting();
    const bis = s.bisect;
    // Why something is off is said once, under its group, not beside each item.
    const group = (...items) => {
      const why = [];
      const out = items.map(([id, label, kind, icon, danger]) => {
        const r = kind ? check(kind, [c.hash]) : { ok: true };
        if (!r.ok && !why.includes(r.why)) why.push(r.why);
        return { id, label, enabled: r.ok, icon, danger };
      });
      return [...out, ...why.map((label) => ({ note: true, label }))];
    };
    const cherry = check('cherry', [c.hash]).ok;
    const id = await popupMenu([
      { id: 'checkout', label: 'Checkout this commit', enabled: !isHead },
      { id: 'branch', label: 'Create branch here…', icon: 'branch' },
      { id: 'tag', label: 'Create tag here…', icon: 'tag' },
      { type: 'separator' },
      ...group(['cherry', `Cherry-pick onto ${branch}`, 'cherry', 'commit']),
      { id: 'revert', label: 'Revert commit', icon: 'undo' },
      {
        label: `Reset ${branch} to this commit`,
        submenu: [
          { id: 'reset-soft', label: 'Soft: keep all changes staged' },
          { id: 'reset-mixed', label: 'Mixed: keep changes in working dir' },
          { id: 'reset-hard', label: 'Hard: discard all changes…', danger: true },
        ],
      },
      ...(isHead && c.parents.length ? [{ id: 'undo', label: 'Undo this commit (keep changes)' }] : []),
      { type: 'separator' },
      ...group(
        ['reword', 'Edit commit message…', 'reword', 'edit'],
        ['up', 'Move commit up', 'up', 'arrowUp'],
        ['down', 'Move commit down', 'down', 'arrowDown'],
        ['interactive', 'Interactive rebase from here…', 'interactive', 'list'],
        ['drop', 'Drop commit…', 'drop', 'trash', true],
      ),
      { type: 'separator' },
      { id: 'compare-wt', label: 'Compare with working copy', icon: 'split' },
      { id: 'browse', label: 'Browse files at this commit…', icon: 'folder' },
      { id: 'copy-sha', label: 'Copy commit SHA', icon: 'copy' },
      ...(host ? [{ id: 'copy-link', label: `Copy link on ${host.name}`, icon: 'link' }, { id: 'open-link', label: `Open on ${host.name}`, icon: 'external' }] : []),
      ...(bis
        ? [{
            label: 'Bisect',
            icon: 'target',
            submenu: [
              { id: 'bisect-good', label: 'Mark this commit good' },
              { id: 'bisect-bad', label: 'Mark this commit bad' },
              { id: 'bisect-skip', label: 'Skip this commit' },
              { type: 'separator' },
              { id: 'bisect-reset', label: 'Stop bisecting' },
            ],
          }]
        : []),
      { type: 'separator' },
      {
        label: 'More',
        submenu: [
          { id: 'cherry-nocommit', label: 'Cherry-pick without committing', enabled: cherry },
          { id: 'cherry-x', label: 'Cherry-pick and note the original SHA (-x)', enabled: cherry },
          ...(bis ? [] : [{ id: 'bisect', label: 'Find the commit that broke something (bisect)…', icon: 'target', enabled: !!s.head && !isHead }]),
          { type: 'separator' },
          { id: 'copy-msg', label: 'Copy commit message' },
          { id: 'patch', label: 'Save as patch file…', icon: 'download' },
        ],
      },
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
        { id: 'delete', label: `Delete ${pill.name}…`, enabled: !pill.isHead, danger: true },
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
        { id: 'delete-remote', label: `Delete ${pill.short} from ${pill.remote}…`, danger: true },
        { type: 'separator' },
        { id: 'copy', label: 'Copy branch name' },
        ...viewItems,
      ];
    } else if (pill.kind === 'tag') {
      items = [
        { id: 'checkout', label: `Checkout ${pill.name}` },
        { id: 'push-tag', label: 'Push tag to remote' },
        { id: 'push-tags', label: 'Push all tags' },
        { type: 'separator' },
        { id: 'copy', label: 'Copy tag name' },
        { type: 'separator' },
        { id: 'delete-tag', label: `Delete ${pill.name}…`, danger: true },
        { type: 'separator' },
        { id: 'delete-remote-tag', label: `Delete ${pill.name} from the remote…`, danger: true },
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
      case 'merge': return merge(pill);
      case 'rebase': return rebase(pill);
      case 'branch': return createBranch(hash);
      case 'rename': return renameBranch(pill.name);
      case 'delete': return deleteBranch(pill.name);
      case 'delete-remote': return deleteRemoteBranch(pill);
      case 'push-tag': return pushTag(pill.name);
      case 'delete-tag': return deleteTag(pill.name);
      case 'copy': return app.copy(pill.name).then(() => ui.toast('Copied'));
      case 'pr': return app.openExternal(host.prUrl(pill.kind === 'remote' ? pill.short : pill.name));
      case 'merge-noff': return merge(pill, { noFf: true });
      case 'merge-squash': return merge(pill, { squash: true });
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
        const n = await git.onlyOn(root(), pill.name, twin.name).catch(() => 0);
        const ok = await ui.confirm({
          title: `Delete ${pill.name} here and on ${twin.remote}?`,
          message:
            `The branch on ${twin.remote} is deleted for everyone.` +
            (n ? ` ${many(n, 'commit')} ${n === 1 ? 'isn’t' : 'aren’t'} on any other branch.` : '') +
            ` Undo brings back your local branch${n ? ' with its commits' : ''}, but not the one on ${twin.remote}.`,
          confirmLabel: 'Delete both',
          danger: true,
        });
        if (!ok) return;
        // the server first: if that fails, both are still there
        return run('Delete branch', async () => {
          await git.deleteRemoteBranch(root(), twin.remote, twin.short);
          await git.deleteBranch(root(), pill.name, true);
        }, {
          network: true,
          success: `Deleted ${pill.name} and ${twin.name}`,
          undo: { label: `delete of ${pill.name} (here only)`, fn: () => git.restoreBranch(root(), pill.name, hash), anyHead: true },
        });
      }
    }
  }

  /** where: unstaged | staged | conflict | commit (with rev = that commit) */
  async function fileMenu(file, where, rev = null) {
    const items = [];
    let anchor;
    const ext = /\.([^./]+)$/.exec(file.path)?.[1];
    const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : null;
    if (where === 'unstaged') items.push({ id: 'stage', label: 'Stage file' }, { id: 'discard', label: 'Discard changes…', danger: true }, { id: 'stash-file', label: 'Stash this file', icon: 'stash' });
    if (where === 'staged') items.push({ id: 'unstage', label: 'Unstage file' }, { id: 'stash-file', label: 'Stash this file', icon: 'stash' });
    if (where === 'conflict') {
      const at = pointer();
      const names = await git.conflictLabels(root()).catch(() => null);
      const side = (s, other) => (names?.[s] ? { id: s, label: `Use the version from ${names[s].length > 40 ? `${names[s].slice(0, 39)}…` : names[s]}`, hint: names[`${s}Hint`] } : { id: s, label: other });
      items.push(side('ours', 'Use the first version'), side('theirs', 'Use the second version'), { id: 'resolved', label: 'Mark as resolved' });
      anchor = at;
    }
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
    const id = await popupMenu(items, anchor);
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

  /** The same for several files at once, from unstaged | staged | conflict. */
  async function filesMenu(files, where) {
    const n = files.length;
    const paths = files.flatMap((f) => (f.origPath ? [f.path, f.origPath] : [f.path]));
    const items = [];
    if (where === 'unstaged') items.push({ id: 'stage', label: `Stage ${n} files` }, { id: 'discard', label: `Discard changes to ${n} files…`, danger: true });
    if (where === 'staged') items.push({ id: 'unstage', label: `Unstage ${n} files` });
    if (where !== 'conflict') items.push({ id: 'stash', label: `Stash ${n} files`, icon: 'stash' }, { type: 'separator' });
    items.push({ id: 'copy', label: `Copy ${n} paths` });
    switch (await popupMenu(items)) {
      case 'stage': return stage(files.map((f) => f.path));
      case 'unstage': return unstage(paths);
      case 'discard': return discard(files);
      case 'stash': return stashFiles(paths);
      case 'copy': return app.copy(files.map((f) => f.path).join('\n')).then(() => ui.toast('Paths copied'));
    }
  }

  async function stashMenu(st) {
    const id = await popupMenu([
      { id: 'apply', label: 'Apply stash' },
      { id: 'pop', label: 'Pop stash' },
      { type: 'separator' },
      { id: 'drop', label: 'Delete stash…', danger: true },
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
    if (id === 'staged') return run('Stash', () => git.stashSave(root(), 'Staged changes', { staged: true }), { success: 'Staged changes stashed', undo: unstash });
    if (id === 'keep') return run('Stash', () => git.stashSave(root(), '', { keepIndex: true }), { success: 'Changes stashed; staged changes kept' });
  }

  async function pushMenu(anchor) {
    const id = await popupMenu(
      [
        { id: 'push', label: 'Push', icon: 'push', hint: '⇧⌘P' },
        { id: 'force', label: 'Force push…', icon: 'alert' },
      ],
      anchor,
    );
    if (id === 'push') return push();
    if (id === 'force') return forcePush();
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
    const commits = await git.commitMessages(root(), hashes);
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
    const v = await ui.custom(ReflogDialog, { root: root(), head: headNow(), branch: ctx().snap?.branch || null });
    if (!v) return null;
    const e = v.entry;
    if (v.action === 'show') return ctx().selectCommit(e.hash);
    if (v.action === 'branch') return createBranch(e.hash);
    if (v.action === 'reset') {
      const branch = ctx().snap?.branch || 'HEAD';
      const ok = await ui.confirm({
        title: `Move ${branch} back to ${shortHash(e.hash)}?`,
        message: `${branch} will point at “${e.subject}”. Uncommitted changes are kept (git refuses if they’d be overwritten). The commits after it stay in Undo history.`,
        confirmLabel: 'Go back',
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
      message: `Your copy of ${path} is replaced with the version from that commit (staged). You can undo this until you quit Burl.`,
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
      undo: unstash,
    });

  async function applyPatchFile() {
    const file = await app.pickFile({ title: 'Apply a patch file', filterName: 'Patches', extensions: ['patch', 'diff', 'mbox', 'eml', 'txt'] });
    if (!file) return null;
    const before = headNow();
    return run('Apply patch', () => git.applyPatchFile(root(), file), { success: `Applied ${file.split('/').pop()}`, undo: () => (headNow() !== before ? backTo('patch', before) : null) });
  }

  // ------------------------------------------------------------ worktrees, submodules, LFS

  async function worktreeAdd(branch = null) {
    const here = await app.pathParts(root());
    const folder = (dir, b) => `${dir}${dir.endsWith(here.sep) ? '' : here.sep}${here.name}-${cleanName(b || 'worktree').replace(/[^\p{L}\p{N}_.-]+/gu, '-')}`;
    const v = await ui.prompt({
      title: branch ? `Check out ${branch} in a new worktree` : 'New worktree',
      message: 'A worktree is a second folder of the same repository, on another branch. Work on both at once; they share commits and stashes.',
      fields: [
        ...(branch ? [] : [{ ...BRANCH_FIELD(ctx().snap), name: 'branch', label: 'New branch name', placeholder: 'feature/side-quest' }]),
        required({ name: 'path', label: 'Folder', from: (v) => folder(here.parent, branch || v.branch), browse: { title: 'Make the worktree’s folder in…', join: (dir, v) => folder(dir, branch || v.branch) }, autofocus: !!branch }),
        { name: 'open', label: 'Open it in a new tab', type: 'checkbox', value: true },
      ],
      confirmLabel: 'Create worktree',
    });
    if (!v) return null;
    const b = branch || cleanName(v.branch);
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
      fields: [required({ name: 'pattern', label: 'Pattern', placeholder: '*.psd', autofocus: true })],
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
        required({ name: 'name', label: 'Name', value: name, validate: (v) => remoteProblem(v, ctx().snap?.remotes || [], name) }),
        required({ name: 'url', label: 'URL', value: url, autofocus: true }),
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
    stage, unstage, stageAll, unstageAll, discard, discardAll, applyPatch, discardPatch,
    stash, stashWithMessage, pop, applyStash, dropStash,
    abort, continueOp, skip, resolve, ignore,
    commitMenu, refMenu, fileMenu, filesMenu, stashMenu, pullMenu, pushMenu, stashOptionsMenu: stashMenu2, forcePush,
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
