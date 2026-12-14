import { test } from 'node:test';
import assert from 'node:assert/strict';
import { subcommand, mainCommand, commandLine, lastAction } from '../../ui/src/lib/gitCommands.js';

const cmd = (args, code = 0) => ({ args, code, ms: 1, output: '' });

test('the subcommand comes after options such as -c x=y and -C dir', () => {
  assert.deepEqual(subcommand(['-c', 'core.hooksPath=x', 'push', 'origin']), { name: 'push', at: 2 });
  assert.deepEqual(subcommand(['-C', '/r', '--no-pager', 'commit', '-F', '-']), { name: 'commit', at: 3 });
  assert.deepEqual(subcommand(['--version']), { name: '', at: 1 });
});

test('the command shown is the one that did the work, not the looking around', () => {
  const e = { commands: [cmd(['rev-parse', 'HEAD']), cmd(['push', 'origin', 'main']), cmd(['for-each-ref'])] };
  assert.deepEqual(mainCommand(e).args, ['push', 'origin', 'main']);
  // only looking around (setting config, say, which runs `config`): the last one
  assert.deepEqual(mainCommand({ commands: [cmd(['rev-parse', 'HEAD']), cmd(['status'])] }).args, ['status']);
  assert.equal(mainCommand({ commands: [] }), null);
});

test('command lines read like a terminal, quoted where needed and cut short when long', () => {
  assert.equal(commandLine(cmd(['-c', 'x=y', 'commit', '-m', "it's done"])), `git commit -m 'it'\\''s done'`);
  assert.equal(commandLine(cmd(['-c', 'x=y', 'push']), { full: true }), 'git -c x=y push');
  const paths = Array.from({ length: 30 }, (_, i) => `f${i}.txt`);
  assert.equal(commandLine(cmd(['add', '--', ...paths])), 'git add -- f0.txt f1.txt f2.txt f3.txt f4.txt f5.txt f6.txt … 23 more');
  assert.equal(commandLine(cmd(['add', '--', ...paths]), { full: true }).split(' ').length, 33);
  assert.equal(commandLine(null), '');
});

test('the last action: in one repository or anywhere, background ones only when asked', () => {
  const log = [
    { id: 1, root: '/a', background: false },
    { id: 2, root: '/b', background: false },
    { id: 3, root: '/a', background: true },
  ];
  assert.equal(lastAction(log, '/a').id, 1);
  assert.equal(lastAction(log, '/a', { background: true }).id, 3);
  assert.equal(lastAction(log, null).id, 2);
  assert.equal(lastAction(log, '/c'), null);
  assert.equal(lastAction([], null), null);
});
