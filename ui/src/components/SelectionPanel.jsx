import React, { useEffect, useMemo, useState } from 'react';
import { git, app } from '../api.js';
import { ui } from '../ui.js';
import { relativeTime, shortHash } from '../lib/format.js';
import { Avatar, Icon, Spinner } from './common.jsx';
import { FileRow } from './WipPanel.jsx';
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

  const Action = ({ id, icon, label, sub, onClick, danger }) => {
    const c = id ? can(id) : { ok: true };
    return (
      <button className={`ms-action${danger ? ' danger' : ''}`} disabled={!c.ok} title={c.ok ? sub : c.why} onClick={onClick}>
        <Icon name={icon} size={15} />
        <span className="ms-action-text">
          <span className="ms-action-label">{label}</span>
          <span className="ms-action-sub">{c.ok ? sub : c.why}</span>
        </span>
      </button>
    );
  };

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
          <Action id="cherry" icon="commit" label="Cherry-pick" sub={`Copy onto ${branch}, oldest first`} onClick={() => actions.cherryPickCommits(hashes)} />
          <Action id="revert" icon="undo" label="Revert" sub="New commits that undo them" onClick={() => actions.revertCommits(hashes)} />
          <Action id="squash" icon="merge" label="Squash into one" sub="Combine into a single commit" onClick={() => actions.squashCommits(hashes)} />
          <Action id="drop" icon="trash" label="Drop" sub={`Remove from ${branch}`} danger onClick={() => actions.dropCommits(hashes)} />
          {n === 2 && <Action icon="split" label="Compare" sub="Files changed between the two" onClick={() => actions.compareCommits(hashes[0], hashes[1])} />}
          <Action icon="download" label="Save as patch" sub="One .patch file, oldest first" onClick={() => actions.savePatch(hashes)} />
          <Action icon="copy" label="Copy SHAs" sub="Newest first, one per line" onClick={() => actions.copyShas(hashes)} />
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
        <div className="ms-list">
          {list.map((c) => (
            <div key={c.hash} className="ms-item" onClick={() => onSelectCommit(c.hash)} title="Show only this commit">
              <Avatar name={c.author} email={c.email} size={22} />
              <div className="ms-item-text">
                <div className="ms-item-subject">{c.subject}</div>
                <div className="ms-item-meta">
                  <span className="mono">{shortHash(c.hash)}</span> · {c.author} · {relativeTime(c.time)}
                  {info.pushed.has(c.hash) && <span className="ms-pushed">pushed</span>}
                </div>
              </div>
              <button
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
        </div>
        <div className="ms-hint">{hint()}</div>
      </div>
    </div>
  );
}

/** Files changed between two commits, or between a commit and the working copy (b = null). */
export function ComparePanel({ root, snap, a, b, version, diffSpec, openDiff, onSelectCommit, onSwap, onClear }) {
  const [files, setFiles] = useState(null);
  const [error, setError] = useState(null);
  const byHash = useMemo(() => new Map(snap.commits.map((c) => [c.hash, c])), [snap]);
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
      <div className="cmp-side" onClick={hash ? () => onSelectCommit(hash) : undefined} title={hash ? 'Show this commit' : undefined}>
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
            <div className="fs-list">
              {files.map((f) => (
                <FileRow
                  key={`${f.origPath || ''}>${f.path}`}
                  file={f}
                  active={isActive(f)}
                  onClick={() => openDiff(specFor(f))}
                  onContextMenu={() => app.copy(f.path).then(() => ui.toast('Path copied'))}
                />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
