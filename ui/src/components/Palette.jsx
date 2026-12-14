import React, { useMemo } from 'react';
import { app, bus } from '../api.js';
import { ui } from '../ui.js';
import { basename } from '../lib/format.js';
import { current } from '../current.js';
import { SearchList } from './Dropdown.jsx';
import { runOnRepos } from '../repoOps.js';
import { revealLabel, terminalLabel } from '../platform.js';

// ⌘P: run any action, check out a branch, or jump to a repository by typing.
export default function Palette({ settings, onClose, nav }) {
  const groups = useMemo(() => {
    const repo = current.repo && settings.view === 'repo' && settings.activeTab === current.repo.root ? current.repo : null;
    const snap = repo ? repo.getSnap() : null;
    const a = repo ? repo.actions : null;
    const g = [];

    if (repo && snap) {
      const cur = snap.branch;
      g.push({
        id: 'repo',
        label: basename(repo.root),
        items: [
          { id: 'fetch', label: 'Fetch all remotes', icon: 'fetch', hint: '⇧⌘F', run: () => a.fetch() },
          { id: 'pull', label: 'Pull', icon: 'pull', hint: '⇧⌘L', run: () => a.pull() },
          { id: 'pull-rebase', label: 'Pull (rebase)', icon: 'pull', run: () => a.pull('rebase') },
          { id: 'push', label: 'Push', icon: 'push', hint: '⇧⌘P', run: () => a.push() },
          { id: 'force', label: 'Force push (with lease)…', icon: 'push', run: () => a.forcePush() },
          { id: 'branch', label: 'Create branch…', icon: 'branch', hint: '⌘B', run: () => a.createBranch() },
          { id: 'stash', label: 'Stash all changes', icon: 'stash', hint: '⇧⌘S', run: () => a.stash() },
          { id: 'stash-msg', label: 'Stash with message…', icon: 'stash', run: () => a.stashWithMessage() },
          { id: 'pop', label: 'Pop latest stash', icon: 'pop', run: () => a.pop() },
          { id: 'stage-all', label: 'Stage all changes', icon: 'plus', hint: '⇧⌘A', run: () => a.stageAll() },
          { id: 'unstage-all', label: 'Unstage all changes', icon: 'minus', run: () => a.unstageAll() },
          { id: 'discard-all', label: 'Discard all unstaged changes…', icon: 'trash', run: () => a.discardAll() },
          { id: 'wip', label: 'Show working changes', icon: 'edit', hint: '⇧⌘W', run: () => repo.selectWip() },
          { id: 'head', label: 'Jump to HEAD', icon: 'target', hint: '⇧⌘H', run: () => snap.head && repo.selectCommit(snap.head) },
          { id: 'undo', label: 'Undo last commit', icon: 'undo', run: () => a.undoLastCommit() },
          { id: 'remote', label: 'Add remote…', icon: 'cloud', run: () => a.addRemote() },
          { id: 'editor', label: 'Open repository in editor', icon: 'code', hint: '⇧⌘E', keywords: 'vscode ide', run: () => bus.emit('open-editor') },
          { id: 'choose-editor', label: 'Choose editor / IDE…', icon: 'code', keywords: 'vscode ide settings', run: () => bus.emit('choose-editor') },
          { id: 'term', label: 'Toggle terminal', icon: 'terminal', hint: '⌃`', keywords: 'shell console', run: () => bus.emit('menu', 'toggle-terminal') },
          { id: 'term-new', label: 'New terminal', icon: 'terminal', hint: '⌃⇧`', keywords: 'shell console', run: () => bus.emit('menu', 'new-terminal') },
          { id: 'terminal', label: terminalLabel(), icon: 'terminal', hint: '⌥⌘T', run: () => app.openTerminal(repo.root) },
          { id: 'finder', label: revealLabel(), icon: 'folder', hint: '⌥⌘F', keywords: 'finder explorer files reveal', run: () => app.reveal(repo.root) },
          { id: 'copy-path', label: 'Copy repository path', icon: 'copy', run: () => app.copy(repo.root).then(() => ui.toast('Path copied')) },
          { id: 'refresh', label: 'Refresh', icon: 'refresh', hint: '⌘R', run: () => repo.refresh() },
        ],
      });
      const locals = snap.refs.local.filter((b) => !b.isHead);
      const localNames = new Set(snap.refs.local.map((b) => b.name));
      g.push({
        id: 'checkout',
        label: 'Check out branch',
        onlyWhenQuery: true,
        limit: 12,
        items: [
          ...locals.map((b) => ({ id: `co:${b.name}`, label: b.name, icon: 'branch', keywords: 'checkout switch', run: () => a.checkout({ kind: 'local', name: b.name }) })),
          ...snap.refs.remote
            .filter((r) => !localNames.has(r.short))
            .map((r) => ({ id: `cr:${r.name}`, label: r.name, icon: 'cloud', keywords: 'checkout switch', run: () => a.checkout({ kind: 'remote', ...r }) })),
        ],
      });
      if (cur) {
        g.push({
          id: 'merge',
          label: `Merge into ${cur}`,
          onlyWhenQuery: true,
          limit: 6,
          items: locals.map((b) => ({ id: `mg:${b.name}`, label: `Merge ${b.name}`, icon: 'merge', keywords: b.name, run: () => a.merge(b.name) })),
        });
      }
    }

    const groups = settings.groups || [];
    if (groups.length) {
      g.push({
        id: 'groups',
        label: 'Groups',
        items: groups.flatMap((gr) => [
          { id: `gf:${gr.id}`, label: `Fetch all in ${gr.name}`, icon: 'fetch', keywords: 'group', run: () => runOnRepos(gr.paths, 'fetch', { label: `“${gr.name}”` }) },
          { id: `gp:${gr.id}`, label: `Pull all in ${gr.name}`, icon: 'pull', keywords: 'group', run: () => runOnRepos(gr.paths, 'pull', { pullMode: settings.pullMode || 'ff', label: `“${gr.name}”` }) },
          { id: `go:${gr.id}`, label: `Open all in ${gr.name}`, icon: 'external', keywords: 'group tabs', run: async () => { for (const p of gr.paths) await nav.openPath(p); } },
        ]),
      });
    }
    const favs = settings.favorites || [];
    const recent = [...new Set([...(settings.recent || []).map((r) => r.path), ...(settings.library || [])])].filter((p) => !favs.includes(p));
    g.push({
      id: 'repos',
      label: 'Repositories',
      limit: 8,
      items: [...favs, ...recent].map((p) => ({ id: `repo:${p}`, label: basename(p), icon: favs.includes(p) ? 'star' : 'folder', title: p, keywords: p, run: () => nav.openPath(p) })),
    });

    g.push({
      id: 'app',
      label: 'Burl',
      items: [
        { id: 'repositories', label: 'Go to Repositories', icon: 'list', hint: '⌥⌘1', run: () => nav.repositories() },
        { id: 'launchpad', label: 'Go to Radar', icon: 'radar', hint: '⌥⌘2', keywords: 'pull requests issues launchpad wip', run: () => nav.launchpad() },
        { id: 'open', label: 'Open repository…', icon: 'folder', hint: '⌘O', run: () => nav.openDialog() },
        { id: 'clone', label: 'Clone repository…', icon: 'download', hint: '⇧⌘O', run: () => nav.clone() },
        { id: 'init', label: 'New repository…', icon: 'folderPlus', hint: '⌥⌘N', run: () => nav.init() },
        { id: 'scan', label: 'Scan folder for repositories…', icon: 'search', hint: '⌥⌘O', keywords: 'add find import', run: () => nav.scan() },
        { id: 'prefs', label: 'Settings', icon: 'gear', hint: '⌘,', run: () => nav.prefs() },
        { id: 'accounts', label: 'Accounts (GitHub, GitLab, Bitbucket…)…', icon: 'user', run: () => nav.prefs('accounts') },
        { id: 'columns', label: 'Choose graph columns…', icon: 'gear', run: () => nav.prefs('graph') },
        { id: 'shortcuts', label: 'Keyboard shortcuts', icon: 'keyboard', run: () => nav.prefs('shortcuts') },
        { id: 'panel', label: 'Show or hide details', icon: 'list', hint: '⇧⌘J', keywords: 'panel toggle side bar right', run: () => bus.emit('menu', 'toggle-panel') },
        { id: 'find', label: 'Search commits', icon: 'search', hint: '⌘F', run: () => bus.emit('menu', 'find') },
        { id: 'git-output', label: 'Show git output', icon: 'terminal', hint: '⇧⌘U', keywords: 'log commands history console what git did', run: () => nav.gitOutput() },
        { id: 'updates', label: 'Check for updates…', icon: 'download', keywords: 'update new version', run: () => nav.checkUpdates() },
      ],
    });
    return g;
  }, [settings, nav]);

  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="palette"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <SearchList
          groups={groups}
          placeholder="Type a command, branch or repository…"
          maxHeight={420}
          onPick={(it) => {
            onClose();
            setTimeout(() => it.run && it.run(), 0);
          }}
        />
      </div>
    </div>
  );
}
