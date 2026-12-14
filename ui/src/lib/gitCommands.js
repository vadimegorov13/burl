// How Git Output and the status bar show what git ran (entries from
// src-tauri/src/git/log.rs). No imports, so the tests can load it.

// Commands an action runs to look around before or after the real work.
const LOOKS = new Set([
  'rev-parse', 'status', 'log', 'for-each-ref', 'show', 'cat-file', 'symbolic-ref', 'merge-base', 'ls-files', 'diff',
  'rev-list', 'show-ref', 'var', 'check-ignore', 'name-rev', 'describe', 'ls-tree', 'diff-index', 'diff-tree', 'check-ref-format',
]);

/** The git subcommand of an argument list, skipping options before it (-c x=y, -C dir). */
export function subcommand(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-c' || a === '-C') i++;
    else if (!a.startsWith('-')) return { name: a, at: i };
  }
  return { name: '', at: args.length };
}

/** The command that did the work: the first that isn't only looking around. */
export function mainCommand(entry) {
  const cmds = (entry && entry.commands) || [];
  return cmds.find((c) => !LOOKS.has(subcommand(c.args).name)) || cmds[cmds.length - 1] || null;
}

const quote = (a) => (/^[\w@%+=:,./^~{}-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);

/** "git push origin main", as typed in a terminal. A long list of paths is cut short. */
export function commandLine(cmd, { full = false } = {}) {
  if (!cmd) return '';
  const args = (full ? cmd.args : cmd.args.slice(subcommand(cmd.args).at)).map(quote);
  if (!full && args.length > 10) return `git ${args.slice(0, 9).join(' ')} … ${args.length - 9} more`;
  return `git ${args.join(' ')}`;
}

/** The last action, in one repository or anywhere. Background fetches count only when asked. */
export function lastAction(list, root, { background = false } = {}) {
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if ((background || !e.background) && (!root || e.root === root)) return e;
  }
  return null;
}
