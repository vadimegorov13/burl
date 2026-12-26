import React, { useEffect, useState } from 'react';
import { git, app } from '../api.js';
import { ui } from '../ui.js';
import { formatDate, relativeTime, shortHash, timeAgo } from '../lib/format.js';
import { Avatar, Icon, Spinner } from './common.jsx';
import { FileRow } from './WipPanel.jsx';
import KeyList from './KeyList.jsx';

const cache = new Map();

// Git messages are usually hard-wrapped at ~72 columns. Join wrapped prose
// back into paragraphs, but leave lists, quotes, code and trailers alone.
const STRUCTURED = /^(\s*([-*+•]|\d+[.)]|>|#)\s|\s{2,}|\t|[\w-]+: )/;
function reflow(text) {
  return text
    .split(/\n{2,}/)
    .map((p) => {
      const lines = p.split('\n');
      return lines.some((l) => STRUCTURED.test(l)) ? p : lines.map((l) => l.trim()).join(' ');
    })
    .join('\n\n');
}

const SIG = {
  G: { label: 'Verified signature', tone: 'ok', hint: 'Signed, and the key is trusted.' },
  U: { label: 'Signed', tone: 'ok', hint: 'Good signature from a key you haven’t marked as trusted.' },
  X: { label: 'Signed (expired)', tone: 'warn', hint: 'Good signature, but it has expired.' },
  Y: { label: 'Signed (expired key)', tone: 'warn', hint: 'Good signature from an expired key.' },
  R: { label: 'Signed (revoked key)', tone: 'danger', hint: 'Good signature from a revoked key.' },
  B: { label: 'Bad signature', tone: 'danger', hint: 'The signature doesn’t match the commit.' },
  E: { label: 'Signed', tone: 'dim', hint: 'Signed, but the signature can’t be checked here (missing key or allowed-signers file).' },
};

function Signature({ sig }) {
  const s = SIG[sig.status] || SIG.E;
  return (
    <div className={`cp-sig ${s.tone}`} title={`${s.hint}${sig.signer ? `\n${sig.signer}` : ''}${sig.key ? `\nKey ${sig.key}` : ''}`}>
      <Icon name="shield" size={12} /> {s.label}
      {sig.signer && <span className="dim"> · {sig.signer}</span>}
    </div>
  );
}

export default function CommitPanel({ root, hash, snap, actions, diffSpec, openDiff, setSiblings, onSelectCommit }) {
  const key = `${root}\0${hash}`;
  const [details, setDetails] = useState(() => cache.get(key) || null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    setError(null);
    const cached = cache.get(key);
    setDetails(cached || null);
    if (!cached) {
      git
        .commitDetails(root, hash)
        .then((d) => {
          if (cache.size > 300) cache.delete(cache.keys().next().value);
          cache.set(key, d);
          if (alive) setDetails(d);
        })
        .catch((e) => alive && setError(e));
    }
    return () => {
      alive = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const specOf = (f) => ({ kind: 'commit', hash: f.hash || details.hash, base: f.base || details.base, path: f.path, origPath: f.origPath, status: f.status });
  useEffect(() => {
    if (details) setSiblings(details.files.map(specOf));
  }, [details]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) {
    return (
      <div className="center-message small">
        <Icon name="alert" size={22} />
        <p>{error.message}</p>
      </div>
    );
  }
  if (!details) {
    return (
      <div className="center-message small">
        <Spinner />
      </div>
    );
  }

  const stash = snap.stashes.find((s) => s.hash === hash);
  const d = details;
  const copy = (text, what) => app.copy(text).then(() => ui.toast(`${what} copied`));

  return (
    <div className="commit-panel">
      <div className="panel-header">
        <div className="ph-row">
          <span className="ph-label">{stash ? 'stash' : 'commit'}</span>
          <button className="sha-chip" onClick={() => copy(d.hash, 'SHA')} title="Copy full SHA">
            {shortHash(d.hash)} <Icon name="copy" size={11} />
          </button>
          {d.parents.length > 0 && <span className="ph-label">{d.parents.length > 1 ? 'parents' : 'parent'}</span>}
          {d.parents.map((p) => (
            <button key={p} className="sha-chip link" onClick={() => onSelectCommit(p)} title="Go to parent">
              {shortHash(p)}
            </button>
          ))}
          <span className="ph-spacer" />
          {stash ? (
            <>
              <button className="btn btn-xs" onClick={() => actions.applyStash(stash.ref)}>
                Apply
              </button>
              <button className="btn btn-xs primary" onClick={() => actions.pop(stash.ref)}>
                Pop
              </button>
              <button className="icon-btn" title="More stash actions" onClick={() => actions.stashMenu(stash)}>
                <Icon name="more" size={15} />
              </button>
            </>
          ) : (
            <button className="icon-btn" title="Commit actions" onClick={() => actions.commitMenu({ ...d })}>
              <Icon name="more" size={15} />
            </button>
          )}
        </div>
      </div>
      <div className="cp-scroll">
        <div className="cp-message">
          <div className="cp-subject">{d.subject}</div>
          {d.description && <div className="cp-body">{reflow(d.description)}</div>}
        </div>
        <div className="cp-author">
          <Avatar name={d.author} email={d.email} size={30} />
          <div>
            <div className="cp-name">
              {d.author} <span className="cp-email">{d.email}</span>
            </div>
            <div className="cp-meta" title={formatDate(d.time)}>
              authored {timeAgo(d.time)}{formatDate(d.time)}
            </div>
            {(d.committer !== d.author || Math.abs(d.committerTime - d.time) > 60) && (
              <div className="cp-meta">
                committed by {d.committer} {relativeTime(d.committerTime)}
              </div>
            )}
            {d.signature && <Signature sig={d.signature} />}
          </div>
        </div>
        <div className="cp-files-head">
          <span>
            {d.files.length} changed file{d.files.length === 1 ? '' : 's'}
          </span>
          {d.parents.length > 1 && <span className="dim">compared with first parent</span>}
        </div>
        <KeyList className="fs-list" label="Changed files">
          {d.files.map((f) => (
            <FileRow
              key={`${f.origPath || ''}>${f.path}`}
              file={f}
              active={diffSpec && diffSpec.kind === 'commit' && diffSpec.hash === d.hash && diffSpec.path === f.path}
              onClick={() => openDiff(specOf(f))}
              onContextMenu={() => actions.fileMenu(f, 'commit', d.hash)}
            />
          ))}
        </KeyList>
      </div>
    </div>
  );
}
