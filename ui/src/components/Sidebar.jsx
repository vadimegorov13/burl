import React, { memo, useMemo, useState } from 'react';
import { buildTree } from '../lib/refs.js';
import { relativeTime } from '../lib/format.js';
import { app, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { FoldArrow, Icon, MidName } from './common.jsx';
import KeyList from './KeyList.jsx';
import { inBrackets } from '../platform.js';

// Branches, remote branches and tags are dragged with the pointer engine that
// RepoView installs (lib/pointerDrag.js): rows carry their keys in data-drag /
// data-drop, and collapsed headers and folded folders data-spring, so holding
// a drag over them opens them (docs/DRAG_AND_DROP.md).
export const refKeys = (key) => ({ 'data-drag': key, 'data-drop': key });

function Section({ id, title, icon, count, collapsed, onToggle, extra, children, drop }) {
  return (
    <div className="sb-section">
      <div className="sb-head" role="treeitem" aria-level={1} aria-expanded={!collapsed} data-key={`section:${id}`} data-name={title} aria-label={`${title}, ${count}`} onClick={() => onToggle(id)} data-drop={drop} data-spring={collapsed ? `section:${id}` : undefined}>
        <FoldArrow open={!collapsed} className="sb-caret" />
        <Icon name={icon} size={14} />
        <span className="sb-title">{title}</span>
        <span className="sb-count">{count}</span>
        {extra && (
          <span className="sb-extra" onClick={(e) => e.stopPropagation()}>
            {extra}
          </span>
        )}
      </div>
      {!collapsed && <div className="sb-body">{children}</div>}
    </div>
  );
}

function Tree({ node, depth, folded, toggleFold, keyPrefix, renderItem, forceOpen, onFolderMenu, folderDrop = false }) {
  const folders = [...node.folders.values()].sort((a, b) => a.name.localeCompare(b.name));
  const items = [...node.items].sort((a, b) => a.leaf.localeCompare(b.leaf));
  return (
    <>
      {folders.map((f) => {
        const key = `${keyPrefix}/${f.path}`;
        const isFolded = !forceOpen && folded.has(key);
        return (
          <React.Fragment key={key}>
            <div
              className="sb-item sb-folder"
              role="treeitem"
              aria-level={depth + 2}
              aria-expanded={!isFolded}
              data-key={key}
              style={{ paddingLeft: 10 + depth * 14 }}
              onClick={() => toggleFold(key)}
              onContextMenu={onFolderMenu ? (e) => onFolderMenu(e, f, depth) : undefined}
              data-drop={folderDrop ? `folder:${f.path}` : undefined}
              data-spring={isFolded ? `fold:${key}` : undefined}
            >
              <FoldArrow open={!isFolded} size={11} className="sb-caret" />
              <Icon name="folder" size={13} />
              <span className="sb-name">{f.name}</span>
            </div>
            {!isFolded && (
              <Tree
                node={f}
                depth={depth + 1}
                folded={folded}
                toggleFold={toggleFold}
                keyPrefix={keyPrefix}
                renderItem={renderItem}
                forceOpen={forceOpen}
                folderDrop={folderDrop}
              />
            )}
          </React.Fragment>
        );
      })}
      {items.map(({ leaf, item }) => renderItem(item, leaf, depth))}
    </>
  );
}

// A dot in the branch's graph lane color (hollow when the tip isn't in the loaded history).
function LaneDot({ color, head }) {
  if (head) return <Icon name="check" size={13} strokeWidth={2.8} className="sb-head-icon" style={color ? { color } : undefined} />;
  return <span className={`sb-dot${color ? '' : ' none'}`} style={color ? { background: color, boxShadow: `0 0 0 3px ${color}26` } : undefined} />;
}

// Drawn again only when something in it changed, since it lists every branch. `filterKey` (what's hidden in
// the graph) and `minute` (the stashes' ages) are there to say so.
export default memo(Sidebar);

function Sidebar({ snap, actions, selection, onSelectCommit, colorOf = () => null }) {
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState(() => new Set(['tags']));
  const [folded, setFolded] = useState(() => new Set());
  const q = filter.trim().toLowerCase();
  const match = (name) => !q || name.toLowerCase().includes(q);
  const selHash = selection?.type === 'commit' ? selection.hash : null;

  const toggle = (id) =>
    setCollapsed((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  const toggleFold = (key) =>
    setFolded((s) => {
      const n = new Set(s);
      n.has(key) ? n.delete(key) : n.add(key);
      return n;
    });

  const locals = useMemo(() => snap.refs.local.filter((b) => match(b.name)), [snap.refs, q]); // eslint-disable-line
  const remotesByName = useMemo(() => {
    const m = new Map(snap.remotes.map((r) => [r, []]));
    for (const r of snap.refs.remote) {
      if (!match(r.name)) continue;
      if (!m.has(r.remote)) m.set(r.remote, []);
      m.get(r.remote).push(r);
    }
    return m;
  }, [snap.refs, snap.remotes, q]); // eslint-disable-line
  const tags = snap.refs.tags.filter((t) => match(t.name));
  const stashes = snap.stashes.filter((s) => match(s.subject));
  const remoteCount = [...remotesByName.values()].reduce((n, l) => n + l.length, 0);

  const localTree = useMemo(() => buildTree(locals), [locals]);
  const remoteTrees = useMemo(() => new Map([...remotesByName].map(([name, list]) => [name, buildTree(list, (r) => r.short)])), [remotesByName]);
  const gf = actions.graphFilter();
  const [hidden, solo] = [new Set(gf.hide), new Set(gf.solo)];
  const refState = (full) => ({ hidden: hidden.has(full), solo: solo.has(full), dim: hidden.has(full) || (solo.size > 0 && !solo.has(full)) });
  const eye = (full, isHead) => {
    const st = refState(full);
    if (isHead) return <span className="sb-eye-space" />; // so the counts line up in every row
    return (
      <button
        className={`sb-eye${st.hidden || st.solo ? ' on' : ''}`}
        title={st.hidden ? 'Hidden in the graph: click to show' : st.solo ? 'Soloed: click to stop' : 'Hide in the graph (right-click for Solo)'}
        onClick={(e) => {
          e.stopPropagation();
          if (st.solo) actions.setGraphFilter({ ...gf, solo: gf.solo.filter((x) => x !== full) });
          else if (st.hidden) actions.setGraphFilter({ ...gf, hide: gf.hide.filter((x) => x !== full) });
          else actions.setGraphFilter({ ...gf, hide: [...gf.hide, full] });
        }}
      >
        <Icon name={st.solo ? 'filter' : st.hidden ? 'eyeOff' : 'eye'} size={12} />
      </button>
    );
  };
  const worktrees = snap.worktrees || [];
  const subs = snap.submodules || [];
  const lfs = snap.lfs || { used: false, patterns: [] };

  const renderLocal = (b, leaf, depth) => {
    const pill = { kind: 'local', name: b.name, isHead: b.isHead, ref: b };
    return (
      <div
        key={b.name}
        role="treeitem"
        aria-level={depth + 2}
        aria-selected={selHash === b.hash}
        aria-label={[b.name, b.isHead && 'checked out', b.behind > 0 && `${b.behind} to pull`, b.ahead > 0 && `${b.ahead} to push`].filter(Boolean).join(', ')}
        data-key={`l:${b.name}`}
        data-name={leaf}
        data-enter="dbl"
        className={`sb-item${b.isHead ? ' head' : ''}${selHash === b.hash ? ' selected' : ''}${refState(`refs/heads/${b.name}`).dim ? ' ref-dim' : ''}`}
        style={{ paddingLeft: 10 + depth * 14 }}
        title={`${b.upstream ? `${b.name} → ${b.upstream}` : b.name}${b.isHead ? '\nChecked out now' : '\nDouble-click to switch'}`}
        onClick={() => onSelectCommit(b.hash)}
        onDoubleClick={() => actions.checkout(pill)}
        onContextMenu={(e) => {
          e.preventDefault();
          actions.refMenu(pill);
        }}
        {...refKeys(`local:${b.name}`)}
      >
        <LaneDot color={colorOf(b.hash)} head={b.isHead} />
        <span className="sb-name" style={b.isHead && colorOf(b.hash) ? { color: colorOf(b.hash) } : undefined}>
          <MidName text={leaf} />
        </span>
        {b.gone && <span className="sb-gone" title="Upstream branch was deleted">gone</span>}
        {(b.ahead > 0 || b.behind > 0) && (
          <span className="sb-ab" title={`${b.ahead} ahead, ${b.behind} behind ${b.upstream}`}>
            {b.behind > 0 && (
              <span>
                <Icon name="arrowDown" size={10} />
                {b.behind}
              </span>
            )}
            {b.ahead > 0 && (
              <span>
                <Icon name="arrowUp" size={10} />
                {b.ahead}
              </span>
            )}
          </span>
        )}
        {eye(`refs/heads/${b.name}`, b.isHead)}
      </div>
    );
  };

  const renderRemote = (r, leaf, depth) => {
    const pill = { kind: 'remote', name: r.name, remote: r.remote, short: r.short, ref: r };
    return (
      <div
        key={r.name}
        role="treeitem"
        aria-level={depth + 2}
        aria-selected={selHash === r.hash}
        data-key={`r:${r.name}`}
        data-name={leaf}
        data-enter="dbl"
        className={`sb-item${selHash === r.hash ? ' selected' : ''}${refState(`refs/remotes/${r.name}`).dim ? ' ref-dim' : ''}`}
        style={{ paddingLeft: 10 + depth * 14 }}
        title={`${r.name}\nDouble-click to switch`}
        onClick={() => onSelectCommit(r.hash)}
        onDoubleClick={() => actions.checkout(pill)}
        onContextMenu={(e) => {
          e.preventDefault();
          actions.refMenu(pill);
        }}
        {...refKeys(`remote:${r.name}`)}
      >
        <LaneDot color={colorOf(r.hash)} />
        <span className="sb-name">
          <MidName text={leaf} />
        </span>
        {eye(`refs/remotes/${r.name}`, false)}
      </div>
    );
  };

  const remoteMenu = async (name) => {
    const id = await popupMenu([
      { id: 'edit', label: 'Edit name or URL…', icon: 'edit' },
      { id: 'copy', label: 'Copy URL', icon: 'copy' },
      { type: 'separator' },
      { id: 'remove', label: `Remove remote “${name}”…`, icon: 'trash', danger: true },
    ]);
    if (id === 'edit') actions.editRemote(name);
    if (id === 'copy') app.copy((snap.remoteUrls || {})[name] || '').then(() => ui.toast('URL copied'));
    if (id === 'remove') actions.removeRemote(name);
  };

  return (
    <div className="sidebar">
      <div className="sb-filter">
        <Icon name="search" size={13} />
        <input value={filter} placeholder="Filter branches, tags, stashes" aria-label="Filter branches, tags and stashes" spellCheck={false} onChange={(e) => setFilter(e.target.value)} />
        {filter && (
          <button className="icon-btn" title="Clear the filter" onClick={() => setFilter('')}>
            <Icon name="x" size={11} />
          </button>
        )}
      </div>
      <KeyList className="sb-scroll" role="tree" label="Branches, tags and stashes">
        <Section id="local" title="Local" icon="laptop" count={locals.length} collapsed={collapsed.has('local')} onToggle={toggle} drop="section:local" extra={<button className="icon-btn" title={`New branch${inBrackets('⌘B')}`} onClick={() => actions.createBranch()}><Icon name="plus" size={13} /></button>}>
          {locals.length === 0 && <div className="sb-empty">{q ? 'No matches' : 'No branches yet. Make a commit first.'}</div>}
          <Tree node={localTree} depth={0} folded={folded} toggleFold={toggleFold} keyPrefix="local" renderItem={renderLocal} forceOpen={!!q} folderDrop />
        </Section>
        <Section
          id="remote"
          title="Remote"
          icon="cloud"
          count={remoteCount}
          collapsed={collapsed.has('remote')}
          onToggle={toggle}
          extra={
            <button className="icon-btn" title="Add remote" onClick={actions.addRemote}>
              <Icon name="plus" size={13} />
            </button>
          }
        >
          {remotesByName.size === 0 && (
            <div className="sb-empty">
              No remotes.{' '}
              <button className="link-btn inline" onClick={actions.addRemote}>
                Add one
              </button>
            </div>
          )}
          {[...remoteTrees].map(([name, tree]) => {
            const key = `remote:${name}`;
            const isFolded = !q && folded.has(key);
            return (
              <React.Fragment key={name}>
                <div
                  className="sb-item sb-folder"
                  role="treeitem"
                  aria-level={2}
                  aria-expanded={!isFolded}
                  data-key={key}
                  style={{ paddingLeft: 10 }}
                  onClick={() => toggleFold(key)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    remoteMenu(name);
                  }}
                  data-drop={`remote-host:${name}`}
                  data-spring={isFolded ? `fold:${key}` : undefined}
                >
                  <FoldArrow open={!isFolded} size={11} className="sb-caret" />
                  <Icon name="cloud" size={13} />
                  <span className="sb-name">{name}</span>
                </div>
                {!isFolded && (
                  <Tree
                    node={tree}
                    depth={1}
                    folded={folded}
                    toggleFold={toggleFold}
                    keyPrefix={key}
                    renderItem={renderRemote}
                    forceOpen={!!q}
                  />
                )}
              </React.Fragment>
            );
          })}
        </Section>
        <Section id="tags" title="Tags" icon="tag" count={tags.length} collapsed={collapsed.has('tags')} onToggle={toggle} drop="section:tags">
          {tags.length === 0 && <div className="sb-empty">No tags</div>}
          {tags.map((t) => {
            const pill = { kind: 'tag', name: t.name, ref: t };
            return (
              <div
                key={t.name}
                role="treeitem"
                aria-level={2}
                aria-selected={selHash === t.hash}
                data-key={`t:${t.name}`}
                className={`sb-item${selHash === t.hash ? ' selected' : ''}`}
                style={{ paddingLeft: 10 }}
                onClick={() => onSelectCommit(t.hash)}
                onDoubleClick={() => actions.checkout(pill)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  actions.refMenu(pill);
                }}
                {...refKeys(`tag:${t.name}`)}
              >
                <LaneDot color={colorOf(t.hash)} />
                <span className="sb-name">
                  <MidName text={t.name} />
                </span>
              </div>
            );
          })}
        </Section>
        <Section id="stashes" title="Stashes" icon="archive" count={stashes.length} collapsed={collapsed.has('stashes')} onToggle={toggle}>
          {stashes.length === 0 && <div className="sb-empty">No stashes</div>}
          {stashes.map((s) => (
            <div
              key={s.ref}
              role="treeitem"
              aria-level={2}
              aria-selected={selHash === s.hash}
              data-key={s.hash}
              className={`sb-item sb-stash${selHash === s.hash ? ' selected' : ''}`}
              style={{ paddingLeft: 10 }}
              title={`${s.subject}\n${relativeTime(s.time)}\nDouble-click to apply`}
              onClick={() => onSelectCommit(s.hash, false)}
              onDoubleClick={() => actions.applyStash(s.ref)}
              onContextMenu={(e) => {
                e.preventDefault();
                actions.stashMenu(s);
              }}
            >
              <span className="sb-spacer" />
              <span className="sb-name">{s.subject.replace(/^(WIP on|On) [^:]+:\s*/, '') || s.subject}</span>
              <span className="sb-time">{relativeTime(s.time)}</span>
            </div>
          ))}
        </Section>
        <Section
          id="worktrees"
          title="Worktrees"
          icon="tree"
          count={worktrees.length}
          collapsed={collapsed.has('worktrees')}
          onToggle={toggle}
          drop="section:worktrees"
          extra={
            <button className="icon-btn" title="New worktree: another folder on another branch" onClick={() => actions.worktreeAdd()}>
              <Icon name="plus" size={13} />
            </button>
          }
        >
          {worktrees.length === 0 && <div className="sb-empty">None. A worktree checks out another branch in a second folder.</div>}
          {worktrees.map((w) => (
            <div
              key={w.path}
              role="treeitem"
              aria-level={2}
              data-key={w.path}
              data-enter="dbl"
              className="sb-item"
              style={{ paddingLeft: 10 }}
              title={`${w.path}\nDouble-click to open`}
              onDoubleClick={() => actions.openPath(w.path)}
              onClick={() => w.head && onSelectCommit(w.head)}
              onContextMenu={(e) => {
                e.preventDefault();
                actions.worktreeMenu(w);
              }}
            >
              <Icon name="tree" size={12} className="sb-lead" />
              <span className="sb-name">{w.branch || (w.head ? `detached ${w.head.slice(0, 7)}` : w.path.split('/').pop())}</span>
              <span className="sb-time">{w.path.split('/').pop()}</span>
            </div>
          ))}
        </Section>
        {subs.length > 0 && (
          <Section
            id="submodules"
            title="Submodules"
            icon="layers"
            count={subs.length}
            collapsed={collapsed.has('submodules')}
            onToggle={toggle}
            extra={
              <button className="icon-btn" title="Update all submodules" onClick={() => actions.submoduleUpdate()}>
                <Icon name="refresh" size={12} />
              </button>
            }
          >
            {subs.map((m) => (
              <div
                key={m.path}
                role="treeitem"
                aria-level={2}
                data-key={m.path}
                data-enter="dbl"
                className="sb-item"
                style={{ paddingLeft: 10 }}
                title={`${m.path}\n${m.url || ''}\n${m.state === 'changed' ? 'Checked out at a different commit than the one recorded' : m.state === 'uninitialized' ? 'Not downloaded yet' : ''}`}
                onDoubleClick={() => (m.state === 'uninitialized' ? actions.submoduleUpdate(m.path) : actions.submoduleMenu(m))}
                onContextMenu={(e) => {
                  e.preventDefault();
                  actions.submoduleMenu(m);
                }}
              >
                <Icon name="layers" size={12} className="sb-lead" />
                <span className="sb-name">{m.path}</span>
                {m.state !== 'ok' && <span className={`sb-badge ${m.state}`}>{m.state === 'uninitialized' ? 'not loaded' : m.state === 'changed' ? 'moved' : m.state}</span>}
              </div>
            ))}
          </Section>
        )}
        {lfs.used && (
          <Section
            id="lfs"
            title="Git LFS"
            icon="box"
            count={lfs.patterns.length}
            collapsed={collapsed.has('lfs')}
            onToggle={toggle}
            extra={
              <>
                <button className="icon-btn" title="Track another pattern with LFS" onClick={() => actions.lfsTrack()}>
                  <Icon name="plus" size={13} />
                </button>
                <button className="icon-btn" title="Download LFS files" onClick={() => actions.lfsPull()} disabled={!lfs.installed}>
                  <Icon name="download" size={12} />
                </button>
              </>
            }
          >
            {!lfs.installed && <div className="sb-empty">git-lfs isn’t installed.</div>}
            {lfs.patterns.map((p) => (
              <div
                key={p}
                role="treeitem"
                aria-level={2}
                data-key={p}
                className="sb-item"
                style={{ paddingLeft: 10 }}
                title={`Files matching ${p} are stored with Git LFS`}
                onContextMenu={async (e) => {
                  e.preventDefault();
                  const id = await popupMenu([{ id: 'untrack', label: `Stop storing ${p} with LFS` }]);
                  if (id === 'untrack') actions.lfsUntrack(p);
                }}
              >
                <Icon name="box" size={12} className="sb-lead" />
                <span className="sb-name mono">{p}</span>
              </div>
            ))}
          </Section>
        )}
      </KeyList>
    </div>
  );
}
