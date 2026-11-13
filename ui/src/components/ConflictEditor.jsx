import React, { useEffect, useMemo, useRef, useState } from 'react';
import { git, app } from '../api.js';
import { ui } from '../ui.js';
import { Icon, Spinner } from './common.jsx';
import { parseConflicts } from '../lib/conflicts.js';

const CHOICES = [
  { id: 'ours', label: 'Current', title: 'Keep the current side' },
  { id: 'theirs', label: 'Incoming', title: 'Keep the incoming side' },
  { id: 'ours-theirs', label: 'Both', title: 'Current, then incoming' },
  { id: 'theirs-ours', label: 'Both ↕', title: 'Incoming, then current' },
];

function resolvedLines(c, choice, custom) {
  switch (choice) {
    case 'ours': return c.ours;
    case 'theirs': return c.theirs;
    case 'ours-theirs': return [...c.ours, ...c.theirs];
    case 'theirs-ours': return [...c.theirs, ...c.ours];
    case 'base': return c.base || [];
    case 'custom': return (custom || '').split('\n');
    default: return null;
  }
}

function buildResult(parsed, choices, customs) {
  const out = [];
  let unresolved = 0;
  parsed.parts.forEach((p, i) => {
    if (p.type === 'text') out.push(...p.lines);
    else {
      const r = resolvedLines(p, choices[i], customs[i]);
      if (r) out.push(...r);
      else {
        unresolved++;
        out.push(`<<<<<<< ${p.oursLabel}`, ...p.ours, '=======', ...p.theirs, `>>>>>>> ${p.theirsLabel}`);
      }
    }
  });
  return { text: out.join('\n') + (parsed.trailingNewline ? '\n' : ''), unresolved };
}

function Lines({ lines, hl, cls, empty }) {
  if (!lines.length) return <div className={`ce-lines ${cls} empty`}>{empty}</div>;
  return (
    <div className={`ce-lines ${cls}`}>
      {lines.map((l, i) => (
        <div key={i} className="ce-line">
          <span className="code-text" dangerouslySetInnerHTML={{ __html: hl(l) || '&#8203;' }} />
        </div>
      ))}
    </div>
  );
}

function Context({ lines, hl, edge }) {
  const [open, setOpen] = useState(false);
  const KEEP = 3;
  if (open || lines.length <= KEEP * 2 + 2) return <Lines lines={lines} hl={hl} cls="ctx" />;
  const head = edge === 'start' ? [] : lines.slice(0, KEEP);
  const tail = edge === 'end' ? [] : lines.slice(-KEEP);
  const hidden = lines.length - head.length - tail.length;
  return (
    <>
      {head.length > 0 && <Lines lines={head} hl={hl} cls="ctx" />}
      <button className="ce-fold" onClick={() => setOpen(true)}>
        <Icon name="chevronDown" size={11} /> {hidden} unchanged line{hidden === 1 ? '' : 's'}
      </button>
      {tail.length > 0 && <Lines lines={tail} hl={hl} cls="ctx" />}
    </>
  );
}

/** Whole-file choices for files that can't be merged as text (binary, or deleted on one side). */
function WholeFile({ info, labels, path, actions, onDone }) {
  const oursGone = info.ours == null;
  const theirsGone = info.theirs == null;
  const binary = (info.ours && info.ours.binary) || (info.theirs && info.theirs.binary) || (info.working && info.working.binary);
  let message;
  if (oursGone && !theirsGone) message = `${labels.ours} deleted this file, and ${labels.theirs} changed it.`;
  else if (theirsGone && !oursGone) message = `${labels.theirs} deleted this file, and ${labels.ours} changed it.`;
  else if (binary) message = 'This is a binary file, so the two versions can’t be combined line by line. Keep one of them.';
  else message = 'Pick the version to keep.';
  const act = async (side) => {
    await actions.resolve(path, side);
    onDone();
  };
  return (
    <div className="ce-whole">
      <Icon name="alert" size={22} />
      <p>{message}</p>
      <div className="row-gap">
        {!oursGone && (
          <button className="btn" onClick={() => act('ours')}>
            Keep {labels.ours}’s version
          </button>
        )}
        {!theirsGone && (
          <button className="btn" onClick={() => act('theirs')}>
            Keep {labels.theirs}’s version
          </button>
        )}
        {(oursGone || theirsGone) && (
          <button className="btn danger" onClick={() => act('delete')}>
            Delete the file
          </button>
        )}
      </div>
    </div>
  );
}

export default function ConflictEditor({ root, path, hl, actions, onDone, version }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [choices, setChoices] = useState({});
  const [customs, setCustoms] = useState({});
  const [editing, setEditing] = useState(null); // index of a conflict being edited by hand
  const [manual, setManual] = useState(null); // whole result edited by hand
  const [saving, setSaving] = useState(false);
  const bodyRef = useRef(null);

  // A new file starts fresh; a refresh of the same file keeps your choices unless the file itself changed.
  const workingRef = useRef(null);
  useEffect(() => {
    let alive = true;
    setInfo(null);
    setError(null);
    setChoices({});
    setCustoms({});
    setManual(null);
    workingRef.current = null;
    git
      .conflictFile(root, path)
      .then((d) => {
        if (!alive) return;
        workingRef.current = d.working;
        setInfo(d);
      })
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, [root, path]);
  useEffect(() => {
    if (workingRef.current == null) return undefined;
    let alive = true;
    git
      .conflictFile(root, path)
      .then((d) => {
        if (!alive || JSON.stringify(d.working) === JSON.stringify(workingRef.current)) return;
        workingRef.current = d.working;
        setInfo(d);
        setChoices({});
        setCustoms({});
        setManual(null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps

  const parsed = useMemo(() => (info && typeof info.working === 'string' ? parseConflicts(info.working) : null), [info]);
  const conflictIdx = useMemo(() => (parsed ? parsed.parts.map((p, i) => (p.type === 'conflict' ? i : -1)).filter((i) => i >= 0) : []), [parsed]);
  const result = useMemo(() => (parsed ? buildResult(parsed, choices, customs) : null), [parsed, choices, customs]);

  if (error) {
    return (
      <div className="center-message small">
        <Icon name="alert" size={22} />
        <p>{error.message}</p>
      </div>
    );
  }
  if (!info) {
    return (
      <div className="center-message small">
        <Spinner />
      </div>
    );
  }
  const labels = info.labels || { ours: 'Current', theirs: 'Incoming' };
  if (!parsed || info.ours == null || info.theirs == null || (info.ours && info.ours.binary) || (info.theirs && info.theirs.binary)) {
    return <WholeFile info={info} labels={labels} path={path} actions={actions} onDone={onDone} />;
  }
  if (!conflictIdx.length) {
    return (
      <div className="ce-whole">
        <Icon name="check" size={22} />
        <p>No conflict markers are left in this file. If it looks right, mark it resolved.</p>
        <div className="row-gap">
          <button className="btn" onClick={() => app.openFile(root, path)}>Open in editor</button>
          <button className="btn primary" onClick={() => actions.resolve(path, null).then(onDone)}>Mark resolved</button>
        </div>
      </div>
    );
  }

  const done = conflictIdx.filter((i) => choices[i]).length;
  const setAll = (choice) => setChoices(Object.fromEntries(conflictIdx.map((i) => [i, choice])));
  const finalText = manual != null ? manual : result.text;
  const markersLeft = /^(<<<<<<<|>>>>>>>)( |$)/m.test(finalText);
  const canSave = manual != null ? true : result.unresolved === 0;

  const save = async () => {
    if (markersLeft) {
      const ok = await ui.confirm({ title: 'Conflict markers are still in the file', message: 'Save it anyway and mark it resolved?', confirmLabel: 'Save anyway', danger: true });
      if (!ok) return;
    }
    setSaving(true);
    const r = await actions.run('Resolve', () => git.saveResolution(root, path, finalText, true), { success: `Resolved ${path.split('/').pop()}` });
    setSaving(false);
    if (r) onDone();
  };

  const jump = (dir) => {
    const cards = [...(bodyRef.current?.querySelectorAll('.ce-conflict') || [])];
    if (!cards.length) return;
    const top = bodyRef.current.getBoundingClientRect().top + 8;
    const pos = cards.findIndex((c) => c.getBoundingClientRect().top > top + (dir > 0 ? 4 : -4));
    let target = dir > 0 ? (pos === -1 ? cards[0] : cards[pos]) : cards[Math.max(0, (pos === -1 ? cards.length : pos) - 2)];
    target?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  return (
    <div className="conflict-editor">
      <div className="ce-bar">
        <span className="legend ours" title={labels.oursHint}>
          Current: <b>{labels.ours}</b>
        </span>
        <span className="legend theirs" title={labels.theirsHint}>
          Incoming: <b>{labels.theirs}</b>
        </span>
        <span className="ce-count">
          {done}/{conflictIdx.length} resolved
        </span>
        <span className="ph-spacer" />
        <button className="icon-btn" title="Previous conflict" onClick={() => jump(-1)}>
          <Icon name="chevronUp" size={13} />
        </button>
        <button className="icon-btn" title="Next conflict" onClick={() => jump(1)}>
          <Icon name="chevronDown" size={13} />
        </button>
        <button className="btn btn-xs" onClick={() => setAll('ours')}>All current</button>
        <button className="btn btn-xs" onClick={() => setAll('theirs')}>All incoming</button>
        <button className="btn btn-xs" onClick={() => app.openFile(root, path)} title="Edit the file in your editor instead">
          Open in editor
        </button>
      </div>
      <div className="ce-body" ref={bodyRef}>
        {manual == null &&
          parsed.parts.map((p, i) => {
            if (p.type === 'text') return <Context key={i} lines={p.lines} hl={hl} edge={i === 0 ? 'start' : i === parsed.parts.length - 1 ? 'end' : null} />;
            const n = conflictIdx.indexOf(i) + 1;
            const choice = choices[i];
            const set = (c) => setChoices((x) => ({ ...x, [i]: x[i] === c ? undefined : c }));
            return (
              <div key={i} className={`ce-conflict${choice ? ' chosen' : ''}`}>
                <div className="ce-conflict-head">
                  <span className="ce-num">Conflict {n}</span>
                  <div className="seg ce-seg">
                    {CHOICES.map((c) => (
                      <button key={c.id} className={choice === c.id ? 'on' : ''} title={c.title} onClick={() => set(c.id)}>
                        {c.label}
                      </button>
                    ))}
                    {p.base && (
                      <button className={choice === 'base' ? 'on' : ''} title="Keep the original from before both changes" onClick={() => set('base')}>
                        Original
                      </button>
                    )}
                    <button
                      className={choice === 'custom' ? 'on' : ''}
                      title="Write this part yourself"
                      onClick={() => {
                        if (customs[i] == null) setCustoms((x) => ({ ...x, [i]: (resolvedLines(p, choice || 'ours-theirs', '') || []).join('\n') }));
                        setChoices((x) => ({ ...x, [i]: 'custom' }));
                        setEditing(i);
                      }}
                    >
                      Edit
                    </button>
                  </div>
                </div>
                {choice === 'custom' ? (
                  <textarea
                    className="ce-custom mono"
                    value={customs[i] || ''}
                    autoFocus={editing === i}
                    spellCheck={false}
                    rows={Math.min(18, Math.max(3, (customs[i] || '').split('\n').length + 1))}
                    onChange={(e) => setCustoms((x) => ({ ...x, [i]: e.target.value }))}
                  />
                ) : choice ? (
                  <Lines lines={resolvedLines(p, choice, customs[i])} hl={hl} cls="result" empty="(nothing)" />
                ) : (
                  <div className="ce-sides">
                    <button className="ce-side ours" onClick={() => set('ours')} title="Use this side">
                      <span className="ce-side-label">{labels.ours}</span>
                      <Lines lines={p.ours} hl={hl} cls="ours" empty="(deleted these lines)" />
                    </button>
                    <button className="ce-side theirs" onClick={() => set('theirs')} title="Use this side">
                      <span className="ce-side-label">{labels.theirs}</span>
                      <Lines lines={p.theirs} hl={hl} cls="theirs" empty="(deleted these lines)" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        {manual != null && (
          <textarea className="ce-manual mono" value={manual} spellCheck={false} onChange={(e) => setManual(e.target.value)} />
        )}
      </div>
      <div className="ce-foot">
        {manual == null ? (
          <button className="link-btn" onClick={() => setManual(result.text)} title="Edit the whole merged file as text">
            Edit the whole result…
          </button>
        ) : (
          <button className="link-btn" onClick={() => setManual(null)}>
            Back to conflict by conflict
          </button>
        )}
        <span className="ph-spacer" />
        {manual == null && result.unresolved > 0 && (
          <span className="dim">
            {result.unresolved} conflict{result.unresolved === 1 ? '' : 's'} left
          </span>
        )}
        <button className="btn btn-sm primary" disabled={!canSave || saving} onClick={save}>
          {saving ? <Spinner size={12} /> : <Icon name="check" size={13} />} Save and mark resolved
        </button>
      </div>
    </div>
  );
}
