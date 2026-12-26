import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { git, app, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { scrollBehavior } from '../lib/motion.js';
import { FoldArrow, Icon, Spinner } from './common.jsx';
import { parseConflicts, resolvedLines, buildResult } from '../lib/conflicts.js';
import { keepWork, recallWork, forgetWork } from '../lib/conflictwork.js';

/** A branch name or a commit's subject, short enough for a button or a menu. */
const brief = (s, n = 40) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

const wayLabels = (labels) => ({
  ours: brief(labels.ours),
  theirs: brief(labels.theirs),
  'ours-theirs': `Both, ${brief(labels.ours, 28)} first`,
  'theirs-ours': `Both, ${brief(labels.theirs, 28)} first`,
  base: 'The original, from before both',
  custom: 'Your own version',
});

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

/** What a choice left out: one line, opened by a click. */
function LeftOut({ lines, from, hl }) {
  const [open, setOpen] = useState(false);
  if (!lines.length) return null;
  return (
    <>
      <button className="ce-left-out" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <FoldArrow open={open} />
        Left out: {plural(lines.length, 'line')} from {from}
      </button>
      {open && <Lines lines={lines} hl={hl} cls="ctx" />}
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
    if (await actions.resolve(path, side)) onDone();
  };
  return (
    <div className="ce-whole">
      <Icon name="alert" size={22} />
      <p>{message}</p>
      <div className="row-gap">
        {!oursGone && (
          <button className="btn" onClick={() => act('ours')}>
            Use the version from {brief(labels.ours)}
          </button>
        )}
        {!theirsGone && (
          <button className="btn" onClick={() => act('theirs')}>
            Use the version from {brief(labels.theirs)}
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

/**
 * Picks what to keep in a conflicted file. Its controls go in the file's header (`slot`),
 * so there is one bar.
 */
export default function ConflictEditor({ root, path, hl, actions, onDone, version, slot, onHistory, onBlame }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [choices, setChoices] = useState({});
  const [customs, setCustoms] = useState({});
  const [editing, setEditing] = useState(null); // index of a conflict being edited by hand
  const [manual, setManual] = useState(null); // whole result edited by hand
  const [saving, setSaving] = useState(false);
  const bodyRef = useRef(null);

  // Opening a file brings back what was chosen in it before. A refresh keeps the choices too, unless the file itself changed.
  const loaded = useRef(null);
  useEffect(() => {
    let alive = true;
    git
      .conflictFile(root, path)
      .then((d) => {
        if (!alive) return;
        const same = loaded.current && JSON.stringify(d.working) === JSON.stringify(loaded.current.working);
        loaded.current = d;
        setError(null);
        setInfo(d);
        if (same) return;
        const kept = (typeof d.working === 'string' && recallWork(root, path, d.working)) || { choices: {}, customs: {}, manual: null };
        setChoices(kept.choices);
        setCustoms(kept.customs);
        setManual(kept.manual);
      })
      .catch((e) => alive && !loaded.current && setError(e));
    return () => {
      alive = false;
    };
  }, [root, path, version]);

  const parsed = useMemo(() => (info && typeof info.working === 'string' ? parseConflicts(info.working) : null), [info]);
  const conflictIdx = useMemo(() => (parsed ? parsed.parts.map((p, i) => (p.type === 'conflict' ? i : -1)).filter((i) => i >= 0) : []), [parsed]);
  const result = useMemo(() => (parsed ? buildResult(parsed, choices, customs) : null), [parsed, choices, customs]);
  useEffect(() => {
    if (parsed && conflictIdx.length) keepWork(root, path, { working: info.working, choices, customs, manual, total: conflictIdx.length });
  }, [parsed, choices, customs, manual]); // eslint-disable-line react-hooks/exhaustive-deps

  const asText = !!parsed && conflictIdx.length > 0 && info.ours != null && info.theirs != null && !info.ours.binary && !info.theirs.binary;

  const more = async (e) => {
    const id = await popupMenu(
      [
        { id: 'open', label: 'Open in your editor', icon: 'external' },
        { id: 'history', label: 'File history', icon: 'clock' },
        { id: 'blame', label: 'Blame: who changed each line', icon: 'user' },
        { type: 'separator' },
        ...(asText && manual == null ? [{ id: 'manual', label: 'Edit the whole file as text', icon: 'edit' }] : []),
        { id: 'asis', label: 'Mark resolved as it is', icon: 'check' },
      ],
      e.currentTarget,
    );
    if (id === 'open') app.openFile(root, path);
    if (id === 'history') onHistory?.(path);
    if (id === 'blame') onBlame?.(path, null);
    if (id === 'manual') setManual(result.text);
    if (id === 'asis' && (await actions.resolve(path, null))) onDone();
  };
  const tools = (children = null, save = null) =>
    slot &&
    createPortal(
      <>
        {children}
        <button className="icon-btn" onClick={more} title="More for this file" aria-label="More for this file">
          <Icon name="more" size={15} />
        </button>
        {save}
      </>,
      slot,
    );

  if (error) {
    return (
      <div className="center-message small">
        {tools()}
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
  const labels = info.labels || { ours: 'one side', theirs: 'the other side' };
  if (!asText && (!parsed || conflictIdx.length || info.ours == null || info.theirs == null || info.ours.binary || info.theirs.binary)) {
    return (
      <>
        {tools()}
        <WholeFile info={info} labels={labels} path={path} actions={actions} onDone={onDone} />
      </>
    );
  }
  if (!asText) {
    return (
      <div className="ce-whole">
        {tools()}
        <Icon name="check" size={22} />
        <p>No conflict markers are left in this file. If it looks right, mark it resolved.</p>
        <div className="row-gap">
          <button className="btn" onClick={() => app.openFile(root, path)}>Open in your editor</button>
          <button className="btn primary" onClick={() => actions.resolve(path, null).then((r) => r && onDone())}>Mark resolved</button>
        </div>
      </div>
    );
  }

  const ways = wayLabels(labels);
  const done = conflictIdx.filter((i) => choices[i]).length;
  const finalText = manual != null ? manual : result.text;
  const left = manual != null ? 0 : result.unresolved;

  const useAll = async (e) => {
    const id = await popupMenu(
      [
        { id: 'ours', label: `All from ${ways.ours}` },
        { id: 'theirs', label: `All from ${ways.theirs}` },
        { type: 'separator' },
        { id: 'ours-theirs', label: ways['ours-theirs'] },
        { id: 'theirs-ours', label: ways['theirs-ours'] },
      ],
      e.currentTarget,
    );
    if (id) setChoices(Object.fromEntries(conflictIdx.map((i) => [i, id])));
  };

  const keep = async (i, p, e) => {
    const id = await popupMenu(
      [
        ...['ours', 'theirs', 'ours-theirs', 'theirs-ours', ...(p.base ? ['base'] : [])].map((c) => ({ id: c, label: ways[c], checked: choices[i] === c })),
        { id: 'custom', label: 'Write it yourself', checked: choices[i] === 'custom' },
        ...(choices[i] ? [{ type: 'separator' }, { id: 'none', label: 'Choose again', icon: 'undo' }] : []),
      ],
      e.currentTarget,
    );
    if (!id) return;
    if (id === 'custom') {
      if (customs[i] == null) setCustoms((x) => ({ ...x, [i]: (resolvedLines(p, choices[i] || 'ours-theirs', '') || []).join('\n') }));
      setEditing(i);
    }
    setChoices((x) => ({ ...x, [i]: id === 'none' ? undefined : id }));
  };

  const backToChoices = async () => {
    if (manual !== result.text) {
      const ok = await ui.confirm({ title: 'Go back to the choices?', message: 'What you typed in the whole file goes away. The choices you made before it are still there.', confirmLabel: 'Go back', danger: true });
      if (!ok) return;
    }
    setManual(null);
  };

  const save = async () => {
    if (/^(<<<<<<<|>>>>>>>)( |$)/m.test(finalText)) {
      const ok = await ui.confirm({ title: 'Conflict markers are still in the file', message: 'Lines like <<<<<<< are still in the text. Save it anyway and mark it resolved?', confirmLabel: 'Save anyway', danger: true });
      if (!ok) return;
    }
    setSaving(true);
    const r = await actions.run('Resolve', () => git.saveResolution(root, path, finalText, true), { success: `Resolved ${path.split('/').pop()}` });
    setSaving(false);
    if (!r) return;
    forgetWork(root, path);
    onDone();
  };

  const jump = (dir) => {
    const cards = [...(bodyRef.current?.querySelectorAll('.ce-conflict') || [])];
    if (!cards.length) return;
    const top = bodyRef.current.getBoundingClientRect().top + 8;
    const pos = cards.findIndex((c) => c.getBoundingClientRect().top > top + (dir > 0 ? 4 : -4));
    const target = dir > 0 ? (pos === -1 ? cards[0] : cards[pos]) : cards[Math.max(0, (pos === -1 ? cards.length : pos) - 2)];
    target?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
  };

  return (
    <div className="conflict-editor">
      {tools(
        manual == null ? (
          <>
            <span className="ce-count">
              {done} of {conflictIdx.length} chosen
            </span>
            {conflictIdx.length > 1 && (
              <span className="ce-jump">
                <button className="icon-btn" title="Previous conflict" aria-label="Previous conflict" onClick={() => jump(-1)}>
                  <Icon name="chevronUp" size={13} />
                </button>
                <button className="icon-btn" title="Next conflict" aria-label="Next conflict" onClick={() => jump(1)}>
                  <Icon name="chevronDown" size={13} />
                </button>
              </span>
            )}
            <button className="btn btn-sm" onClick={useAll}>
              Use all <Icon name="chevronDown" size={11} />
            </button>
          </>
        ) : (
          <button className="btn btn-sm" onClick={backToChoices}>
            Back to the choices
          </button>
        ),
        <button className="btn btn-sm primary" disabled={left > 0 || saving} onClick={save}>
          {saving && <Spinner size={12} />}
          {left > 0 ? `${plural(left, 'conflict')} left` : 'Save and mark resolved'}
        </button>,
      )}
      <div className="ce-body" ref={bodyRef}>
        {manual == null &&
          parsed.parts.map((p, i) => {
            if (p.type === 'text') return <Context key={i} lines={p.lines} hl={hl} edge={i === 0 ? 'start' : i === parsed.parts.length - 1 ? 'end' : null} />;
            const choice = choices[i];
            const take = (side) => setChoices((x) => ({ ...x, [i]: side }));
            return (
              <div key={i} className={`ce-conflict${choice ? ' chosen' : ''}`}>
                <div className="ce-conflict-head">
                  <span className="ce-num">
                    {choice && <Icon name="check" size={12} />} Conflict {conflictIdx.indexOf(i) + 1}
                  </span>
                  <button className="btn btn-xs ce-keep" onClick={(e) => keep(i, p, e)}>
                    <span>{choice ? `Kept: ${ways[choice]}` : 'Keep'}</span> <Icon name="chevronDown" size={11} />
                  </button>
                </div>
                {choice === 'custom' ? (
                  <textarea
                    className="ce-custom mono"
                    aria-label={`Your own version of conflict ${conflictIdx.indexOf(i) + 1}`}
                    value={customs[i] || ''}
                    autoFocus={editing === i}
                    spellCheck={false}
                    rows={Math.min(18, Math.max(3, (customs[i] || '').split('\n').length + 1))}
                    onChange={(e) => setCustoms((x) => ({ ...x, [i]: e.target.value }))}
                  />
                ) : choice ? (
                  <>
                    <Lines lines={resolvedLines(p, choice, customs[i])} hl={hl} cls="result" empty="(nothing)" />
                    {(choice === 'theirs' || choice === 'base') && <LeftOut lines={p.ours} from={labels.ours} hl={hl} />}
                    {(choice === 'ours' || choice === 'base') && <LeftOut lines={p.theirs} from={labels.theirs} hl={hl} />}
                  </>
                ) : (
                  <div className="ce-sides">
                    {['ours', 'theirs'].map((side) => (
                      <button key={side} className={`ce-side ${side}`} onClick={() => take(side)} title={`Keep this side: ${labels[side]}${labels[`${side}Hint`] ? `, ${labels[`${side}Hint`]}` : ''}`}>
                        <span className="ce-side-label">
                          <b>{labels[side]}</b>
                          {labels[`${side}Hint`] && <span>{labels[`${side}Hint`]}</span>}
                        </span>
                        <Lines lines={p[side]} hl={hl} cls={side} empty="(deleted these lines)" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        {manual != null && <textarea className="ce-manual mono" aria-label="The whole file" value={manual} spellCheck={false} onChange={(e) => setManual(e.target.value)} />}
      </div>
    </div>
  );
}
