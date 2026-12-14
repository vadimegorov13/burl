// What each item of a branch drop runs, what it asks first, and its undo entry
// (docs/DRAG_AND_DROP.md, section 7): actions.dropRef against a recording
// stand-in for the Rust side. The menus and dialogs are answered through ui.js
// as a person would. The git commands themselves are tested in src-tauri/tests/git.rs.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// ------------------------------------------------------------ the stand-in for the Rust side

const calls = [];
let answers = {};
// An answer is a value, an Error (git failed), or a function of the call's arguments giving either.
const reply = (op, args) => {
  let a = answers[op];
  if (typeof a === 'function') a = a(...args);
  if (a instanceof Error) return { ok: false, error: { message: a.message, stderr: a.stderr || '' } };
  return { ok: true, data: a === undefined ? null : a };
};
const gitSays = (stderr) => Object.assign(new Error(stderr.split('\n')[0].replace(/^(error|fatal): /, '')), { stderr });
globalThis.window = {
  addEventListener() {},
  burl: {
    git: async (op, ...args) => (calls.push([op, ...args]), reply(op, args)),
    app: async (op, ...args) => (calls.push([`app.${op}`, ...args]), { ok: true, data: null }),
    on: () => () => {},
  },
};
// Toasts close themselves on timers; don't let them hold the test open.
const realSetTimeout = setTimeout;
globalThis.setTimeout = (...a) => {
  const t = realSetTimeout(...a);
  t.unref?.();
  return t;
};

let A; // the bundled actions.js and ui.js
before(async () => {
  const out = await esbuild.build({
    stdin: {
      contents: "export { createActions, journalFor } from './ui/src/actions.js'; export { subscribe, closeMenu, closeModal } from './ui/src/ui.js'; export { sourceFromKey } from './ui/src/lib/refDrop.js';",
      resolveDir: repo,
      sourcefile: 'entry.js',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'burl-dropactions-'));
  const file = path.join(dir, 'actions.mjs');
  fs.writeFileSync(file, out.outputFiles[0].text);
  A = await import(pathToFileURL(file).href);
  fs.rmSync(dir, { recursive: true, force: true });
  // Answer menus and dialogs like a person would, and remember what was asked.
  A.subscribe((state) => {
    if (state.menu && !state.menu.seen) {
      state.menu.seen = true;
      asked.menus.push(state.menu.items);
      const id = asked.pick;
      queueMicrotask(() => A.closeMenu(id));
    }
    for (const m of state.modals) {
      if (m.seen) continue;
      m.seen = true;
      asked.modals.push(m);
      const v = asked.answer(m);
      queueMicrotask(() => A.closeModal(m.id, v));
    }
    for (const t of state.toasts) if (!asked.toasts.includes(t.message)) asked.toasts.push(t.message);
  });
});
const asked = { menus: [], modals: [], toasts: [], pick: null, answer: () => null };

// ------------------------------------------------------------ a made-up repository

const hx = (s) => s.padEnd(40, '0');
const H = { main: hx('a1'), topic: hx('b2'), fx: hx('c3'), solo: hx('d4'), om: hx('a0'), ot: hx('b1'), nb: hx('e5'), v1: hx('f6'), c1: hx('11'), c2: hx('12') };
const local = (name, hash, upstream = null, isHead = false) => ({ name, hash, upstream, isHead, ahead: 0, behind: 0, gone: false });
function makeSnap() {
  return {
    head: H.main,
    branch: 'main',
    state: null,
    bisect: null,
    remotes: ['origin'],
    remoteUrls: { origin: 'git@github.com:me/app.git' },
    refs: {
      local: [local('main', H.main, 'origin/main', true), local('topic', H.topic), local('feature/x', H.fx), local('solo', H.solo)],
      remote: [
        { name: 'origin/main', remote: 'origin', short: 'main', hash: H.om },
        { name: 'origin/topic', remote: 'origin', short: 'topic', hash: H.ot },
        { name: 'origin/newbranch', remote: 'origin', short: 'newbranch', hash: H.nb },
      ],
      tags: [{ name: 'v1', hash: H.v1 }],
    },
    commits: Object.values(H).map((hash) => ({ hash, parents: [], subject: 's', author: 'a', email: 'e', time: 0 })),
    worktrees: [],
    status: { staged: [], unstaged: [], conflicted: [] },
    stashes: [],
  };
}

let n = 0;
/**
 * Drops key S on key T, picks `pick` from the menu, answers dialogs with `answer`.
 * rel: what git.relation answers, by "a...b" (default 0/0). after(ctx): what the git work did, for the refresh.
 */
async function drop(S, T, { pick, rel = {}, answer = () => true, after = null, git = {}, now = false } = {}) {
  const ctx = {
    root: `/repo${++n}`,
    snap: makeSnap(),
    settings: {},
    busyRef: { current: null },
    selected: [],
    setBusy: (b) => (ctx.busyRef.current = b),
    refresh: async () => {
      if (after) after(ctx);
      after = null;
    },
    select: (s) => ctx.selected.push(s),
    selectWip() {},
    selectCommit() {},
    openView() {},
    openPath() {},
    updateSettings() {},
    setBisectMessage() {},
  };
  calls.length = 0;
  asked.menus.length = 0;
  asked.modals.length = 0;
  asked.toasts.length = 0;
  asked.pick = pick;
  asked.answer = answer;
  answers = { relation: (root, a, b) => rel[`${a}...${b}`] || { ahead: 0, behind: 0 }, merge: { conflicts: false }, rebase: { conflicts: false }, ...git };
  const actions = A.createActions(() => ctx);
  const result = await actions.dropRef({ key: S }, { key: T }, { x: 40, y: 50 }, { now });
  const ops = calls.filter((c) => c[0] !== 'relation').map(([op, , ...args]) => [op, ...args]);
  const journal = A.journalFor(ctx.root);
  // Undoing: what the last entry runs.
  const undo = async () => {
    calls.length = 0;
    const e = journal[journal.length - 1];
    await e.fn();
    return calls.map(([op, , ...args]) => [op, ...args]);
  };
  return { ctx, result, ops, journal, undo, menu: asked.menus[0], modals: [...asked.modals], toasts: [...asked.toasts], relations: calls.filter((c) => c[0] === 'relation') };
}
const R = (a, b, ahead, behind) => ({ [`${a}...${b}`]: { ahead, behind } });
const moved = (hash, branch) => (ctx) => Object.assign(ctx.snap, { head: hash, branch });

// ------------------------------------------------------------ fast-forward

test('merge onto a branch that is only behind, checked out: a fast-forward-only merge, undone by moving back', async () => {
  const d = await drop('local:topic', 'local:main', { pick: 'merge', rel: R('refs/heads/topic', 'refs/heads/main', 3, 0), after: moved(H.topic, 'main') });
  assert.deepEqual(d.relations.map((c) => c.slice(2)), [['refs/heads/topic', 'refs/heads/main']], 'one git call before the menu');
  assert.equal(d.menu[0].label, 'topic → main');
  assert.equal(d.menu[1].label, 'main is 3 commits behind topic.');
  const first = d.menu.find((it) => it.id);
  assert.equal(first.id, 'merge', 'Merge is the first thing offered');
  assert.equal(first.primary, true, 'and it is pre-selected, so Return merges');
  assert.equal(first.label, 'Merge topic into main');
  assert.deepEqual(d.ops, [['merge', 'refs/heads/topic', { ffOnly: true }]]);
  assert.ok(d.toasts.includes('Merged topic into main (fast-forward)'));
  assert.equal(d.journal.at(-1).label, 'merge of topic into main');
  assert.equal(d.journal.at(-1).anyHead, false);
  assert.deepEqual(await d.undo(), [['reset', H.main, 'keep']]);
});

test('holding ⌥ at the drop merges at once, without the menu', async () => {
  let d = await drop('local:topic', 'local:main', { now: true, rel: R('refs/heads/topic', 'refs/heads/main', 2, 3), after: moved(H.c1, 'main') });
  assert.equal(d.menu, undefined, 'no menu');
  assert.deepEqual(d.ops, [['merge', 'refs/heads/topic', {}]]);
  assert.ok(d.toasts.includes('Merged topic into main'));
  assert.deepEqual(await d.undo(), [['reset', H.main, 'keep']]);
  // nothing to merge: the menu opens as usual and nothing runs by itself
  d = await drop('local:topic', 'local:main', { now: true, rel: R('refs/heads/topic', 'refs/heads/main', 0, 3) });
  assert.ok(d.menu, 'the menu opens');
  assert.deepEqual(d.ops, []);
});

test('ff-target and ff-source, the branch not checked out: moved without touching the files', async () => {
  let d = await drop('local:main', 'local:topic', { pick: 'merge', rel: R('refs/heads/main', 'refs/heads/topic', 3, 0) });
  assert.deepEqual(d.ops, [['fastForward', 'topic', 'refs/heads/main']]);
  assert.ok(d.toasts.includes('Merged main into topic (fast-forward)'));
  assert.equal(d.journal.at(-1).anyHead, true);
  assert.deepEqual(await d.undo(), [['moveBranch', 'topic', H.topic]]);
  d = await drop('local:topic', 'tag:v1', { pick: 'ff-source', rel: R('refs/heads/topic', 'refs/tags/v1', 0, 2) });
  assert.deepEqual(d.ops, [['fastForward', 'topic', 'refs/tags/v1']]);
  assert.ok(d.toasts.includes('Fast-forwarded topic'));
  assert.deepEqual(await d.undo(), [['moveBranch', 'topic', H.topic]]);
});

// ------------------------------------------------------------ merge

test('merge into the checked-out branch; undone with reset --keep', async () => {
  const d = await drop('local:topic', 'local:main', { pick: 'merge', rel: R('refs/heads/topic', 'refs/heads/main', 2, 3), after: moved(H.c1, 'main') });
  assert.deepEqual(d.ops, [['merge', 'refs/heads/topic', {}]]);
  assert.ok(d.toasts.includes('Merged topic into main'));
  assert.equal(d.journal.at(-1).label, 'merge of topic into main');
  assert.deepEqual(await d.undo(), [['reset', H.main, 'keep']]);
});

test('merge into a branch that isn’t checked out switches first, and undo switches back', async () => {
  const d = await drop('local:main', 'local:topic', { pick: 'merge', rel: R('refs/heads/main', 'refs/heads/topic', 2, 3), after: moved(H.c1, 'topic') });
  assert.deepEqual(d.ops, [['checkout', 'topic'], ['merge', 'refs/heads/main', {}]], 'the branch git stays on goes by its short name');
  assert.deepEqual(await d.undo(), [['reset', H.topic, 'keep'], ['checkout', 'main']]);
});

test('stopped by conflicts: the conflict toast, and no undo entry for the unfinished merge', async () => {
  const d = await drop('local:topic', 'local:main', { pick: 'merge', rel: R('refs/heads/topic', 'refs/heads/main', 2, 3), git: { merge: { conflicts: true, state: 'merge' } } });
  assert.ok(d.toasts.includes('Stopped because of conflicts. Resolve them in the panel on the right.'));
  assert.equal(d.journal.length, 0);
});

test('merge options: --no-ff, and squash (staged, so nothing to undo)', async () => {
  let d = await drop('local:topic', 'local:main', { pick: 'merge-noff', rel: R('refs/heads/topic', 'refs/heads/main', 3, 0), after: moved(H.c1, 'main') });
  assert.deepEqual(d.ops, [['merge', 'refs/heads/topic', { noFf: true }]]);
  assert.equal(d.journal.length, 1);
  d = await drop('local:topic', 'local:main', { pick: 'merge-squash', rel: R('refs/heads/topic', 'refs/heads/main', 2, 3) });
  assert.deepEqual(d.ops, [['merge', 'refs/heads/topic', { squash: true }]]);
  assert.equal(d.journal.length, 0, 'a squash commits nothing');
  assert.ok(d.toasts.includes('Changes from topic are staged on main; commit them to finish'));
});

test('merge-into-source: a tag merged into the branch dragged', async () => {
  const d = await drop('local:topic', 'tag:v1', { pick: 'merge-into-source', rel: R('refs/heads/topic', 'refs/tags/v1', 2, 3), after: moved(H.c1, 'topic') });
  assert.deepEqual(d.ops, [['checkout', 'topic'], ['merge', 'refs/tags/v1', {}]]);
  assert.ok(d.toasts.includes('Merged v1 into topic'));
  assert.deepEqual(await d.undo(), [['reset', H.topic, 'keep'], ['checkout', 'main']]);
});

test('uncommitted changes in the way of a switch or a rebase: offer to stash, then go on', async () => {
  let refused = 0;
  const d = await drop('local:main', 'local:topic', {
    pick: 'merge',
    rel: R('refs/heads/main', 'refs/heads/topic', 2, 3),
    git: { checkout: () => (refused++ ? null : gitSays('error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\nPlease commit your changes or stash them before you switch branches.')) },
    after: moved(H.c1, 'topic'),
  });
  assert.equal(d.modals.length, 1);
  assert.equal(d.modals[0].title, 'You have uncommitted changes');
  assert.equal(d.modals[0].message, 'Stash them first? You can pop the stash afterwards.');
  assert.equal(d.modals[0].confirmLabel, 'Stash and continue');
  assert.deepEqual(d.ops, [['checkout', 'topic'], ['stashSave', 'Auto-stash before merge main'], ['checkout', 'topic'], ['merge', 'refs/heads/main', {}]]);
  assert.equal(d.journal.at(-1).label, 'merge of main into topic', 'the retry keeps its undo entry');

  refused = 0;
  const r = await drop('local:topic', 'local:main', {
    pick: 'rebase-source',
    rel: R('refs/heads/topic', 'refs/heads/main', 2, 3),
    git: { rebase: () => (refused++ ? { conflicts: false } : gitSays('error: cannot rebase: You have unstaged changes.\nerror: Please commit or stash them.')) },
    after: moved(H.c1, 'topic'),
  });
  assert.equal(r.modals[0].confirmLabel, 'Stash and continue');
  assert.deepEqual(r.ops, [['rebase', 'refs/heads/main', 'topic'], ['stashSave', 'Auto-stash before rebase topic'], ['rebase', 'refs/heads/main', 'topic']]);

  // declining leaves everything as it was
  refused = 0;
  const no = await drop('local:topic', 'local:main', {
    pick: 'rebase-source',
    rel: R('refs/heads/topic', 'refs/heads/main', 2, 3),
    answer: () => false,
    git: { rebase: () => gitSays('error: cannot rebase: Your index contains uncommitted changes.') },
  });
  assert.deepEqual(no.ops, [['rebase', 'refs/heads/main', 'topic']]);
  assert.equal(no.journal.length, 0);
});

// ------------------------------------------------------------ rebase

test('rebase-target onto a branch: asks first when the branch is already pushed', async () => {
  const rel = { ...R('refs/heads/topic', 'refs/heads/main', 2, 3), ...R('refs/remotes/origin/main', 'refs/heads/topic', 4, 0) };
  const d = await drop('local:topic', 'local:main', { pick: 'rebase-target', rel, after: moved(H.c1, 'main') });
  assert.equal(d.modals[0].title, 'Rebase a pushed branch?');
  assert.equal(d.modals[0].message, 'main is already on origin (origin/main). Rebasing rewrites its commits, so afterwards you’ll need to force push, which replaces the branch for everyone using it.');
  assert.equal(d.modals[0].confirmLabel, 'Rebase');
  assert.equal(d.modals[0].danger, true);
  assert.deepEqual(d.ops, [['rebase', 'refs/heads/topic']], 'main is checked out: no branch argument');
  assert.ok(d.toasts.includes('Rebased main onto topic'));
  assert.deepEqual(await d.undo(), [['reset', H.main, 'keep']]);
  // said no: nothing runs
  const no = await drop('local:topic', 'local:main', { pick: 'rebase-target', rel, answer: () => false });
  assert.deepEqual(no.ops, []);
  // its upstream already in what it's rebased onto: nothing to ask
  const quiet = await drop('remote:origin/main', 'local:main', { pick: 'rebase-target', rel: R('refs/remotes/origin/main', 'refs/heads/main', 2, 3), after: moved(H.c1, 'main') });
  assert.equal(quiet.modals.length, 0);
  assert.deepEqual(quiet.ops, [['rebase', 'refs/remotes/origin/main']]);
});

test('rebase-source switches to the branch (git rebase onto branch) and undo switches back', async () => {
  const d = await drop('local:topic', 'local:main', { pick: 'rebase-source', rel: R('refs/heads/topic', 'refs/heads/main', 2, 3), after: moved(H.c1, 'topic') });
  assert.equal(d.modals.length, 0, 'topic has no upstream: nothing to ask');
  assert.deepEqual(d.ops, [['rebase', 'refs/heads/main', 'topic']]);
  assert.equal(d.journal.at(-1).label, 'rebase of topic onto main');
  assert.deepEqual(await d.undo(), [['reset', H.topic, 'keep'], ['checkout', 'main']]);
});

test('irebase-source: rebase, then the interactive rebase dialog on the branch’s own commits', async () => {
  const after = (ctx) => {
    // topic's two commits now sit on main's tip
    ctx.snap = { ...ctx.snap, head: H.c1, branch: 'topic', commits: [{ hash: H.c1, parents: [H.c2] }, { hash: H.c2, parents: [H.main] }, { hash: H.main, parents: [H.om] }, { hash: H.om, parents: [] }].map((c) => ({ subject: 's', author: 'a', email: 'e', time: 0, ...c })) };
  };
  const d = await drop('local:topic', 'local:main', {
    pick: 'irebase-source',
    rel: R('refs/heads/topic', 'refs/heads/main', 2, 3),
    after,
    git: { commitDetails: (root, h) => ({ hash: h, subject: `subject of ${h.slice(0, 2)}`, description: '' }) },
    answer: () => null, // close the dialog
  });
  assert.deepEqual(d.ops.slice(0, 1), [['rebase', 'refs/heads/main', 'topic']]);
  const dialog = d.modals.find((m) => m.type === 'custom');
  assert.ok(dialog, 'the interactive rebase dialog opened');
  assert.deepEqual(dialog.props.commits.map((c) => c.hash), [H.c2, H.c1], 'oldest first: the commits above main’s tip');
  assert.equal(d.journal.at(-1).label, 'rebase of topic onto main', 'the rebase has its own entry');
  // main's tip not in the history in front of HEAD: say how to get there
  const lost = await drop('local:topic', 'local:main', { pick: 'irebase-source', rel: R('refs/heads/topic', 'refs/heads/main', 2, 3), after: moved(H.c1, 'topic') });
  assert.ok(lost.toasts.includes('Rebased. Right-click a commit and choose Interactive rebase to edit them.'));
});

// ------------------------------------------------------------ reset

test('reset-target, not checked out: asks, then moves the branch; undo moves it back', async () => {
  const d = await drop('local:main', 'local:topic', { pick: 'reset-target', rel: R('refs/heads/main', 'refs/heads/topic', 0, 2) });
  assert.equal(d.modals[0].title, 'Reset topic to main?');
  assert.equal(d.modals[0].message, 'topic will point at the same commit as main. 2 commits that are on topic but not on main will no longer be on it. Your files don’t change, because topic isn’t checked out. You can undo this.');
  assert.equal(d.modals[0].confirmLabel, 'Reset topic');
  assert.equal(d.modals[0].danger, true);
  assert.deepEqual(d.ops, [['moveBranch', 'topic', H.main]]);
  assert.equal(d.journal.at(-1).anyHead, true);
  assert.deepEqual(await d.undo(), [['moveBranch', 'topic', H.topic]]);
  const no = await drop('local:main', 'local:topic', { pick: 'reset-target', rel: R('refs/heads/main', 'refs/heads/topic', 0, 2), answer: () => false });
  assert.deepEqual(no.ops, []);
});

test('reset-source, checked out: reset --keep; undo with reset --keep back', async () => {
  const d = await drop('local:main', 'tag:v1', { pick: 'reset-source', rel: R('refs/heads/main', 'refs/tags/v1', 1, 0), after: moved(H.v1, 'main') });
  assert.equal(d.modals[0].message, 'main will point at the same commit as v1 and your files change to match. 1 commit that is on main but not on v1 will no longer be on it. Uncommitted changes are kept; if they would be overwritten, nothing happens and Burl says so. You can undo this.');
  assert.deepEqual(d.ops, [['reset', H.v1, 'keep']]);
  assert.equal(d.journal.at(-1).anyHead, false);
  assert.deepEqual(await d.undo(), [['reset', H.main, 'keep']]);
  // files in the way: nothing happens, and Burl says so
  const blocked = await drop('local:main', 'tag:v1', { pick: 'reset-source', rel: R('refs/heads/main', 'refs/tags/v1', 1, 0), git: { reset: gitSays('error: Entry \'a.txt\' not uptodate. Cannot merge.') } });
  const e = blocked.modals.find((m) => m.type === 'error');
  assert.equal(e.title, 'Nothing was reset');
  assert.equal(blocked.journal.length, 0);
});

// ------------------------------------------------------------ push

test('push, push-target and publish: pushBranch with the upstream set only when there is none; no undo', async () => {
  let d = await drop('local:topic', 'remote:origin/topic', { pick: 'push', rel: R('refs/heads/topic', 'refs/remotes/origin/topic', 2, 0) });
  assert.deepEqual(d.ops, [['pushBranch', 'origin', 'topic', 'topic', { force: false, setUpstream: true }]]);
  assert.ok(d.toasts.includes('Pushed topic to origin/topic'));
  assert.equal(d.journal.length, 0, 'a push can’t be taken back from Burl');
  d = await drop('local:main', 'remote:origin/topic', { pick: 'push', rel: R('refs/heads/main', 'refs/remotes/origin/topic', 2, 0) });
  assert.deepEqual(d.ops, [['pushBranch', 'origin', 'main', 'topic', { force: false, setUpstream: false }]], 'main already has an upstream');
  d = await drop('remote:origin/topic', 'local:topic', { pick: 'push-target', rel: R('refs/remotes/origin/topic', 'refs/heads/topic', 0, 2) });
  assert.deepEqual(d.ops, [['pushBranch', 'origin', 'topic', 'topic', { force: false, setUpstream: true }]]);
  d = await drop('local:solo', 'remote-host:origin', { pick: 'publish' });
  assert.deepEqual(d.ops, [['pushBranch', 'origin', 'solo', 'solo', { force: false, setUpstream: true }]]);
  assert.equal(d.menu[0].label, 'solo → origin');
  assert.equal(d.journal.length, 0);
});

test('push-force asks first, then pushes with lease', async () => {
  const d = await drop('local:topic', 'remote:origin/topic', { pick: 'push-force', rel: R('refs/heads/topic', 'refs/remotes/origin/topic', 2, 3) });
  assert.equal(d.modals[0].title, 'Force push topic to origin/topic?');
  assert.equal(d.modals[0].message, 'origin/topic has 3 commits that topic doesn’t. They’ll be removed from origin/topic for everyone. Burl refuses if someone has pushed since your last fetch. This can’t be undone from Burl.');
  assert.equal(d.modals[0].confirmLabel, 'Force push');
  assert.equal(d.modals[0].danger, true);
  assert.deepEqual(d.ops, [['pushBranch', 'origin', 'topic', 'topic', { force: true, setUpstream: true }]]);
  assert.equal(d.journal.length, 0);
});

test('a push the remote rejects: “The remote has changed since your last fetch”, and Fetch', async () => {
  const d = await drop('local:topic', 'remote:origin/topic', {
    pick: 'push-force',
    rel: R('refs/heads/topic', 'refs/remotes/origin/topic', 2, 3),
    git: { pushBranch: gitSays('To ../remote.git\n ! [rejected]        topic -> topic (stale info)\nerror: failed to push some refs') },
    answer: (m) => (m.type === 'choose' ? 'fetch' : true),
  });
  const c = d.modals.find((m) => m.type === 'choose');
  assert.equal(c.title, 'Push was rejected');
  assert.equal(c.message, 'The remote has changed since your last fetch.');
  assert.deepEqual(c.choices.map((x) => x.label), ['Fetch']);
  assert.deepEqual(d.ops.map((o) => o[0]), ['pushBranch', 'fetch']);
});

test('push-tag pushes the tag to the remote it was dropped on', async () => {
  const d = await drop('tag:v1', 'remote-host:origin', { pick: 'push-tag' });
  assert.deepEqual(d.ops, [['pushTag', 'origin', 'v1']]);
  assert.ok(d.toasts.includes('Pushed v1 to origin'));
  assert.equal(d.journal.length, 0);
});

// ------------------------------------------------------------ track

test('track, both ways round; undo restores the previous upstream or none', async () => {
  let d = await drop('remote:origin/topic', 'local:topic', { pick: 'track', rel: R('refs/remotes/origin/topic', 'refs/heads/topic', 0, 2) });
  assert.deepEqual(d.ops, [['setUpstream', 'topic', 'origin/topic']]);
  assert.ok(d.toasts.includes('topic now tracks origin/topic'));
  assert.equal(d.journal.at(-1).anyHead, true);
  assert.deepEqual(await d.undo(), [['setUpstream', 'topic', null]], 'no upstream before: unset');
  d = await drop('local:main', 'remote:origin/topic', { pick: 'track', rel: R('refs/heads/main', 'refs/remotes/origin/topic', 2, 0) });
  assert.deepEqual(d.ops, [['setUpstream', 'main', 'origin/topic']]);
  assert.deepEqual(await d.undo(), [['setUpstream', 'main', 'origin/main']]);
});

// ------------------------------------------------------------ the sidebar's headers and folders

test('checkout-remote and branch-here from the Local header', async () => {
  let d = await drop('remote:origin/newbranch', 'section:local', { pick: 'checkout-remote', after: moved(H.nb, 'newbranch'), git: { checkoutRemote: { existed: false } } });
  assert.equal(d.relations.length, 0, 'no commits to count');
  assert.deepEqual(d.ops, [['checkoutRemote', 'origin/newbranch', 'newbranch']]);
  assert.deepEqual(await d.undo(), [['checkout', 'main']]);
  d = await drop('remote:origin/newbranch', 'section:local', { pick: 'branch-here' });
  assert.deepEqual(d.ops, [['createBranch', 'newbranch', 'refs/remotes/origin/newbranch', false], ['setUpstream', 'newbranch', 'origin/newbranch']]);
  assert.ok(d.toasts.includes('Created newbranch tracking origin/newbranch'));
  assert.equal(d.journal.at(-1).anyHead, true);
  assert.deepEqual(await d.undo(), [['deleteBranch', 'newbranch', true]]);
});

test('branch-new: the New branch prompt, with the name filled in', async () => {
  const name = (m) => m.fields.find((f) => f.name === 'name').value;
  let d = await drop('local:topic', 'section:local', { pick: 'branch-new', answer: (m) => ({ name: name(m), checkout: false }) });
  assert.equal(name(d.modals[0]), 'topic-copy');
  assert.deepEqual(d.ops, [['createBranch', 'topic-copy', H.topic, false]]);
  assert.ok(d.journal.at(-1).fn, 'the existing undo');
  d = await drop('remote:origin/newbranch', 'section:local', { pick: 'branch-new', answer: () => null });
  assert.equal(name(d.modals[0]), 'newbranch');
  d = await drop('tag:v1', 'section:local', { pick: 'branch-new', answer: () => null });
  assert.equal(name(d.modals[0]), '');
  assert.equal(d.modals[0].title, `New branch at ${H.v1.slice(0, 7)}`);
});

test('move-folder and move-root rename without asking; undo renames back', async () => {
  let d = await drop('local:solo', 'folder:feature', { pick: 'move-folder' });
  assert.equal(d.modals.length, 0);
  assert.deepEqual(d.ops, [['renameBranch', 'solo', 'feature/solo']]);
  assert.ok(d.toasts.includes('Renamed to feature/solo'));
  assert.equal(d.journal.at(-1).anyHead, true);
  assert.deepEqual(await d.undo(), [['renameBranch', 'feature/solo', 'solo']]);
  d = await drop('local:feature/x', 'section:local', { pick: 'move-root' });
  assert.deepEqual(d.ops, [['renameBranch', 'feature/x', 'x']]);
  assert.deepEqual(await d.undo(), [['renameBranch', 'x', 'feature/x']]);
});

test('tag-new and worktree: the existing prompts', async () => {
  let d = await drop('remote:origin/topic', 'section:tags', { pick: 'tag-new', answer: () => ({ name: 'v2', message: '' }) });
  assert.deepEqual(d.ops, [['createTag', 'v2', H.ot, '']]);
  assert.ok(d.journal.at(-1).fn);
  d = await drop('local:topic', 'section:worktrees', { pick: 'worktree', answer: () => ({ path: '/elsewhere/app-topic', open: false }) });
  assert.equal(d.modals[0].title, 'Check out topic in a new worktree');
  assert.deepEqual(d.ops, [['worktreeAdd', '/elsewhere/app-topic', 'topic', false, null]]);
});

// ------------------------------------------------------------ compare and pull requests

test('compare shows what S has that T doesn’t; pr opens the host’s page; neither changes anything', async () => {
  let d = await drop('local:topic', 'local:main', { pick: 'compare', rel: R('refs/heads/topic', 'refs/heads/main', 2, 3) });
  assert.deepEqual(d.ctx.selected, [{ type: 'compare', a: H.main, b: H.topic }]);
  assert.deepEqual(d.ops, []);
  d = await drop('local:topic', 'remote:origin/topic', { pick: 'pr', rel: R('refs/heads/topic', 'refs/remotes/origin/topic', 2, 0) });
  assert.deepEqual(
    calls.filter((c) => c[0] !== 'relation'),
    [['app.openExternal', 'https://github.com/me/app/compare/topic...topic?expand=1']],
  );
  assert.equal(d.journal.length, 0);
});

// ------------------------------------------------------------ stale data and dismissals

test('the dragged branch is looked up again at drop time', async () => {
  const d = await drop('local:gone', 'local:main', { pick: 'merge' });
  assert.ok(d.toasts.includes('That branch no longer exists.'));
  assert.equal(d.menu, undefined);
  assert.deepEqual(calls, []);
  const t = await drop('tag:gone', 'local:main', { pick: 'merge' });
  assert.ok(t.toasts.includes('That tag no longer exists.'));
});

test('closing the menu does nothing', async () => {
  const d = await drop('local:topic', 'local:main', { pick: null, rel: R('refs/heads/topic', 'refs/heads/main', 2, 3) });
  assert.ok(d.menu, 'the menu opened');
  assert.deepEqual(d.ops, []);
  assert.equal(d.journal.length, 0);
});
