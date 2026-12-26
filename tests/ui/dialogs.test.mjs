// The words and rules behind the dialogs, the palette and the menus.
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeHistory, describeStep } from '../../ui/src/lib/reflogText.js';
import { branchProblem, cleanName, emailProblem, looksLikeRepo, remoteProblem, repoNameOf, tagProblem } from '../../ui/src/lib/names.js';
import { rank, rankGroups } from '../../ui/src/lib/rank.js';
import { describePrompt, hostInError, sshAddCommand, tokenPage } from '../../ui/src/lib/signin.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

test('undo history says what happened, not what git calls it', () => {
  const say = (a, o) => describeStep(a, o).text;
  assert.equal(say('commit: Fix the menu'), 'Committed “Fix the menu”');
  assert.equal(say('commit (amend): Fix: the menu'), 'Changed the last commit to “Fix: the menu”');
  assert.equal(say('checkout: moving from main to feature/x'), 'Switched from main to feature/x');
  assert.equal(say(`checkout: moving from main to ${A}`), 'Switched from main to aaaaaaa');
  assert.equal(say('reset: moving to HEAD~1', { hash: B, branch: 'main' }), 'Moved main to bbbbbbb');
  assert.equal(say("merge feature/x: Merge made by the 'ort' strategy."), 'Merged feature/x');
  assert.equal(say('pull: Fast-forward'), 'Pulled');
  assert.equal(say('pull --rebase origin main (finish): returning to refs/heads/main'), 'Pulled');
  assert.equal(say('rebase (finish): returning to refs/heads/feature/x'), 'Rebased feature/x');
  assert.equal(say('rebase -i (abort): returning to refs/heads/main'), 'Stopped the rebase of main');
  assert.equal(say('something new: whatever'), 'something new: whatever', 'what it doesn’t know keeps git’s text');
});

test('undo history leaves out resets that went nowhere, and knows the branch at the time', () => {
  const list = [
    { hash: B, action: 'reset: moving to HEAD' },
    { hash: B, action: 'reset: moving to HEAD' },
    { hash: B, action: 'checkout: moving from topic to main' },
    { hash: A, action: 'reset: moving to HEAD~1' },
    { hash: B, action: 'commit: Two' },
  ];
  const got = describeHistory(list, 'main');
  assert.deepEqual(got.map((e) => e.text), ['Moved main to bbbbbbb', 'Switched from topic to main', 'Moved topic to aaaaaaa', 'Committed “Two”']);
  assert.deepEqual(got.map((e) => e.at), [0, 2, 3, 4]);
});

test('names are checked against git’s rules while you type', () => {
  assert.equal(cleanName('  my new  thing '), 'my-new-thing');
  for (const ok of ['feature/x', 'fix-1.2', 'ünïcode', 'a@b', 'x]']) assert.equal(branchProblem(ok), null, ok);
  for (const bad of ['-x', '@', 'HEAD', 'a..b', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[b', 'a\\b', '/a', 'a/', 'a//b', 'a.', '.a', 'a/.b', 'a.lock', 'a.lock/b', 'a@{1}']) assert.ok(branchProblem(bad), bad);
  assert.equal(branchProblem(''), null, 'empty is not wrong yet');
  assert.equal(branchProblem('feature/x', ['main', 'feature/x']), 'feature/x already exists');
  assert.equal(branchProblem('feature/x', ['feature/x'], 'feature/x'), null, 'a rename may keep its name');
  assert.match(branchProblem('feature', ['feature/x']), /folder/);
  assert.match(branchProblem('main/x', ['main']), /can’t be a folder/);
  assert.match(tagProblem('v 1'), /spaces/);
  assert.equal(tagProblem('v1.0.0', ['v1.0.0']), 'v1.0.0 already exists');
  assert.equal(remoteProblem('origin', ['origin']), 'origin already exists');
  assert.equal(remoteProblem('origin', ['origin'], 'origin'), null);
  assert.ok(emailProblem('nope'));
  assert.equal(emailProblem('you@example.com'), null);
});

test('only an address with a repository in it is offered for cloning', () => {
  for (const ok of ['https://github.com/you/repo', 'https://github.com/you/repo.git', 'git@github.com:you/repo.git', 'ssh://git@host.example:22/you/repo', 'https://git.example.com/a/b/c.git']) assert.ok(looksLikeRepo(ok), ok);
  for (const no of ['', 'hello', 'https://example.com', 'https://news.example.com/2026/story', 'https://github.com/you', 'https://github.com/you/repo/pull/3', 'you@example.com', 'two words']) assert.ok(!looksLikeRepo(no), no);
  assert.equal(repoNameOf('git@github.com:you/repo.git'), 'repo');
  assert.equal(repoNameOf('https://github.com/you/repo/'), 'repo');
});

const PALETTE = [
  { id: 'repo', items: [{ label: 'Pull' }, { label: 'Pull (rebase)' }, { label: 'Stash all changes' }, { label: 'Pop latest stash' }, { label: 'Toggle terminal', keywords: 'shell console' }] },
  { id: 'repos', items: [{ label: 'lumen', place: '/Users/me/Projects/lumen' }, { label: 'atlas', place: '/Users/me/stuff/a-s-h/atlas' }, { label: 'plumbing', place: '/Users/me/Projects/plumbing' }] },
  { id: 'app', items: [{ label: 'Go to Radar', keywords: 'pull requests issues' }] },
];
const found = (q) => rankGroups(PALETTE, q).flatMap((x) => x.found.map((f) => f.it.label));

test('the palette puts whole words in a name first', () => {
  assert.deepEqual(found('stash'), ['Stash all changes', 'Pop latest stash'], 'no repository whose path only has the letters');
  assert.deepEqual(found('pull'), ['Pull', 'Pull (rebase)', 'Go to Radar']);
  assert.deepEqual(found('lum'), ['lumen', 'plumbing']);
  assert.deepEqual(found('shell'), ['Toggle terminal']);
  assert.deepEqual(found('Projects/lu'), ['lumen'], 'a path matches as unbroken text');
  assert.deepEqual(found('stsh').slice(0, 1), ['Stash all changes'], 'scattered letters still count when nothing else does');
  assert.deepEqual(found('zzz'), []);
  assert.equal(found('').length, 9);
});

test('a match says which letters to mark', () => {
  assert.deepEqual(rank({ label: 'Pop latest stash' }, 'stash').ranges, [[11, 16]]);
  assert.deepEqual(rank({ label: 'Pop latest stash' }, 'stash pop').ranges, [[0, 3], [11, 16]]);
  assert.deepEqual(rank({ label: 'Go to Radar', keywords: 'issues' }, 'issues').ranges, []);
});

test('sign-in help fits the server', () => {
  assert.match(tokenPage('github.com').url, /^https:\/\/github\.com\/settings\/tokens/);
  assert.match(tokenPage('gitlab.example.com').url, /^https:\/\/gitlab\.example\.com\//);
  assert.equal(tokenPage('codeberg.org').name, 'Codeberg');
  assert.equal(tokenPage('git.example.com'), null, 'an unknown server isn’t sent to GitHub');
  const p = describePrompt("Password for 'https://me@github.com': ", { repo: 'lumen', doing: 'push' });
  assert.equal(p.message, 'github.com needs a token to push lumen.');
  assert.equal(p.label, 'Personal access token');
  assert.ok(p.secret);
  const own = describePrompt("Password for 'https://git.example.com': ");
  assert.equal(own.label, 'Password or personal access token');
  assert.equal(own.message, 'git.example.com needs a password or token.');
  assert.equal(describePrompt("Enter passphrase for key '/Users/me/.ssh/id_ed25519': ").label, 'Passphrase for ~/.ssh/id_ed25519');
  assert.ok(describePrompt('Are you sure you want to continue connecting (yes/no/[fingerprint])?').yesNo);
  assert.equal(hostInError("fatal: Authentication failed for 'https://gitlab.com/a/b.git/'"), 'gitlab.com');
  assert.equal(hostInError('git@github.com: Permission denied (publickey).'), 'github.com');
  assert.equal(hostInError('nothing', 'git@host.example:a/b.git'), 'host.example');
});

test('commands to copy fit the system', () => {
  assert.match(sshAddCommand({ isMac: true }), /apple-use-keychain/);
  assert.equal(sshAddCommand({ isWindows: true }), 'ssh-add ~/.ssh/id_ed25519');
  assert.equal(sshAddCommand({ isLinux: true }), 'ssh-add ~/.ssh/id_ed25519');
});
