import React, { useEffect, useMemo, useState } from 'react';
import { git, app, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { relativeTime, shortHash } from '../lib/format.js';
import { Avatar, Icon, Spinner } from './common.jsx';
import { FileRow } from './WipPanel.jsx';
import KeyList from './KeyList.jsx';
import { keys } from '../platform.js';

const hint = () => keys('⌘-click to add or remove · ⇧-click for a range · Esc to clear');

/** Right-hand panel when several commits are selected in the graph. */
export function MultiPanel({ snap, hashes, actions, onSelectCommit, onClear }) {
  const info = useMemo(() => actions.historyInfo(), [snap, actions]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useMemo(
    () => hashes.map((h) => info.byHash.get(h)).filter(Boolean).sort((a, b) => info.order.get(a.hash) - info.order.get(b.hash)),
    [hashes, info],
  );
  const n = list.length;
  const branch = snap.branch || 'HEAD';
  const pushed = list.filter((c) => info.pushed.has(c.hash)).length;
  const can = (k) => actions.check(k, hashes);

  // Likeliest first: the two that can be done now are buttons, the rest is under More.
  const all = [
    ...(n === 2 ? [{ id: 'compare', icon: 'split', label: 'Compare', sub: 'Files changed between the two', run: () => actions.compareCommits(hashes[0], hashes[1]) }] : []),
    { id: 'cherry', icon: 'commit', label: `Cherry-pick ${n} commits`, sub: `Copy onto ${branch}, oldest first`, run: () => actions.cherryPickCommits(hashes), ...can('cherry') },
    { id: 'squash', icon: 'merge', label: 'Squash into one', sub: 'Combine into a single commit', run: () => actions.squashCommits(hashes), ...can('squash') },
    { id: 'revert', icon: 'undo', label: `Revert ${n} commits`, sub: 'New commits that undo them', run: () => actions.revertCommits(hashes), ...can('revert') },
    { id: 'patch', icon: 'download', label: 'Save as patch', sub: 'One .patch file, oldest first', run: () => actions.savePatch(hashes) },
    { id: 'copy', icon: 'copy', label: 'Copy SHAs', sub: 'Newest first, one per line', run: () => actions.copyShas(hashes) },
    { id: 'drop', icon: 'trash', label: `Drop ${n} commits…`, sub: `Remove from ${branch}`, danger: true, run: () => actions.dropCommits(hashes), ...can('drop') },
  ];
  const usable = (x) => x.ok !== false;
  const shown = all.filter(usable).slice(0, 2);
  const more = async (anchor) => {
    const rest = all.filter((x) => !shown.includes(x));
    const id = await popupMenu(
      rest.map((x) => ({ id: x.id, icon: x.icon, label: x.label, hint: usable(x) ? undefined : x.why, enabled: usable(x), danger: x.danger })),
      anchor,
    );
    const it = id && all.find((x) => x.id === id);
    if (it) it.run();
  };

  const Action = ({ icon, label, sub, run }) => (
    <button className="ms-action" onClick={run}>
      <Icon name={icon} size={15} />
      <span className="ms-action-text">
        <span className="ms-action-label">{label}</span>
        <span className="ms-action-sub">{sub}</span>
      </span>
    </button>
  );

  return (
    <div className="commit-panel multi-panel">
      <div className="panel-header">
        <div className="ph-row">
          <span className="ms-count">{n}</span>
          <span className="ms-title">commits selected</span>
          <span className="ph-spacer" />
          <button className="btn btn-xs" onClick={onClear} title="Esc">
            Clear
          </button>
        </div>
      </div>
      <div className="cp-scroll">
        <div className="ms-actions">
          {shown.map((x) => (
            <Action key={x.id} {...x} />
          ))}
          <button className="btn ms-more" onClick={(e) => more(e.currentTarget)} aria-haspopup="menu">
            More <Icon name="chevronDown" size={12} />
          </button>
        </div>
        {pushed > 0 && (can('squash').ok || can('drop').ok) && (
          <div className="ms-note">
            <Icon name="alert" size={13} />
            <span>
              {pushed === n ? 'All of these are' : `${pushed} of these ${pushed === 1 ? 'is' : 'are'}`} already pushed. Squashing or dropping them means force pushing{' '}
              {info.upstream ? <b>{info.upstream}</b> : 'the branch'} afterwards.
            </span>
          </div>
        )}
        <div className="cp-files-head">
          <span>Selected, newest first</span>
        </div>
        <KeyList className="ms-list" label="Selected commits">
          {list.map((c) => (
            <div key={c.hash} data-key={c.hash} role="option" aria-selected={false} className="ms-item" onClick={() => onSelectCommit(c.hash)} title="Show only this commit">
              <Avatar name={c.author} email={c.email} size={22} />
              <div className="ms-item-text">
                <div className="ms-item-subject">{c.subject}</div>
                <div className="ms-item-meta">
                  <span className="mono">{shortHash(c.hash)}</span> · {c.author} · {relativeTime(c.time)}
                  {info.pushed.has(c.hash) && <span className="ms-pushed">pushed</span>}
                </div>
              </div>
              <button
                data-space=""
                className="icon-btn ms-item-x"
                title="Remove from selection"
                onClick={(e) => {
                  e.stopPropagation();
                  const rest = hashes.filter((h) => h !== c.hash);
                  if (rest.length === 1) onSelectCommit(rest[0], false);
                  else actions.selectMany(rest);
                }}
              >
                <Icon name="x" size={11} />
              </button>
            </div>
          ))}
        </KeyList>
        <div className="ms-hint">{hint()}</div>
      </div>
    </div>
  );
}

/** Files changed between two commits, or between a commit and the working copy (b = null). */
export function ComparePanel({ root, snap, a, b, version, diffSpec, openDiff, setSiblings, onSelectCommit, onSwap, onClear }) {
  const [files, setFiles] = useState(null);
  const [error, setError] = useState(null);
  const byHash = useMemo(() => new Map(snap.commits.map((c) => [c.hash, c])), [snap.commits]);
  const reload = b ? 0 : version;

  useEffect(() => {
    let alive = true;
    setError(null);
    git
      .compareFiles(root, a, b)
      .then((f) => alive && setFiles(f))
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, [root, a, b, reload]);

  useEffect(() => setFiles(null), [a, b]);

  const side = (hash, label) => {
    const c = hash ? byHash.get(hash) : null;
    return (
      <div className="cmp-side" role={hash ? 'button' : undefined} tabIndex={hash ? 0 : undefined} onKeyDown={(e) => hash && e.key === 'Enter' && onSelectCommit(hash)} onClick={hash ? () => onSelectCommit(hash) : undefined} title={hash ? 'Show this commit' : undefined}>
        <span className="cmp-tag">{label}</span>
        {hash ? (
          <>
            <span className="sha-chip">{shortHash(hash)}</span>
            <span className="cmp-subject">{c ? c.subject : ''}</span>
          </>
        ) : (
          <>
            <span className="sha-chip wip">
              <Icon name="edit" size={10} /> working copy
            </span>
            <span className="cmp-subject dim">Your files on disk, including uncommitted changes</span>
          </>
        )}
      </div>
    );
  };

  const specFor = (f) => (b ? { kind: 'commit', base: a, hash: b, path: f.path, origPath: f.origPath, status: f.status } : { kind: 'worktree', base: a, path: f.path, origPath: f.origPath, status: f.status });
  useEffect(() => {
    if (files) setSiblings(files.map(specFor));
  }, [files]); // eslint-disable-line react-hooks/exhaustive-deps
  const isActive = (f) => diffSpec && diffSpec.path === f.path && diffSpec.base === a && (b ? diffSpec.kind === 'commit' && diffSpec.hash === b : diffSpec.kind === 'worktree');

  return (
    <div className="commit-panel compare-panel">
      <div className="panel-header">
        <div className="ph-row">
          <span className="ph-label">compare</span>
          <span className="ph-spacer" />
          {b && (
            <button className="icon-btn" title="Swap sides" onClick={onSwap}>
              <Icon name="swap" size={13} />
            </button>
          )}
          <button className="btn btn-xs" onClick={onClear} title="Esc">
            Done
          </button>
        </div>
      </div>
      <div className="cp-scroll">
        <div className="cmp-sides">
          {side(a, 'from')}
          <div className="cmp-arrow">
            <Icon name="arrowDown" size={13} />
          </div>
          {side(b, 'to')}
        </div>
        {error ? (
          <div className="center-message small">
            <Icon name="alert" size={20} />
            <p>{error.message}</p>
          </div>
        ) : !files ? (
          <div className="center-message small">
            <Spinner />
          </div>
        ) : (
          <>
            <div className="cp-files-head">
              <span>
                {files.length ? `${files.length} file${files.length === 1 ? '' : 's'} differ` : 'No differences'}
              </span>
            </div>
            <KeyList className="fs-list" label="Changed files">
              {files.map((f) => (
                <FileRow
                  key={`${f.origPath || ''}>${f.path}`}
                  file={f}
                  active={isActive(f)}
                  onClick={() => openDiff(specFor(f))}
                  onContextMenu={() => app.copy(f.path).then(() => ui.toast('Path copied'))}
                />
              ))}
            </KeyList>
          </>
        )}
      </div>
    </div>
  );
}
