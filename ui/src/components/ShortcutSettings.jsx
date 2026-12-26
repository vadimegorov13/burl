// Settings › Shortcuts: every menu item and its shortcut, changed by clicking it
// and pressing the new keys. The menus, the command palette and every hint follow.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './common.jsx';
import { ui } from '../ui.js';
import { isMac, platform, plainKeys } from '../platform.js';
import { conflictWith, keyCaps, overridesOf, readShortcut, reservedFor, showKeys } from '../shortcuts.js';
import { pauseShortcuts, resetShortcuts, setShortcut, useShortcuts } from '../shortcutStore.js';

const MENUS = ['Burl', 'File', 'Edit', 'View', 'Repository', 'Go', 'Window', 'Help'];

// Keys that work but can't be changed, written the Mac way.
const FIXED = () => [
  [isMac ? '⌘[ · ⌘]' : '⌥← · ⌥→', 'Back · forward'],
  ['↑ ↓', 'Move through commits'],
  ['⌘-click · ⇧-click · ⇧↑↓', 'Select several commits (add · range · extend)'],
  ['⌘-click · ⇧-click · ⇧↑↓', 'Select several changed files'],
  ['Space', 'Stage or unstage the selected files'],
  ['Esc', 'Close a diff or a dialog; clear a multi-commit selection'],
  ['⌘↩', 'Commit, from the message box'],
  ['⌘↑ · ⌘↓', 'Interactive rebase: move a commit'],
  ['p r s f e d', 'Interactive rebase: pick · reword · squash · fixup · edit · drop'],
  [isMac ? '⌘Z ⇧⌘Z ⌘X ⌘C ⌘V ⌘A' : '⌘Z ⌘Y ⌘X ⌘C ⌘V ⌘A', 'Undo, redo, cut, copy, paste and select all, in text'],
];

export function KeyCaps({ accel, held }) {
  const caps = held != null ? (held ? keyCaps(`${held}+X`, platform()).slice(0, -1) : []) : keyCaps(accel, platform());
  return (
    <span className="key-caps">
      {caps.map((c, i) => (
        <kbd key={i} className="cap">
          {c}
        </kbd>
      ))}
    </span>
  );
}

const fail = (e) => ui.error('Couldn’t change the shortcut', e);

export default function ShortcutSettings() {
  const list = useShortcuts();
  const os = platform();
  const [query, setQuery] = useState('');
  // { id, held, error, conflict: { accel, other } } while a shortcut is being changed
  const [rec, setRec] = useState(null);
  const listRef = useRef(list);
  listRef.current = list;

  const listening = !!rec && !rec.conflict;
  const asking = !!rec && !!rec.conflict;
  const busyId = rec ? rec.id : null;

  // While a shortcut is being changed, the clash question included, the menu
  // takes no keys and Esc belongs to this page, not to Settings.
  useEffect(() => {
    pauseShortcuts(!!busyId);
    if (!busyId) return undefined;
    // clicking anywhere else, or leaving the window, stops it
    const onDown = (e) => !e.target.closest(`[data-sc="${busyId}"]`) && setRec(null);
    const onBlur = () => setRec(null);
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [busyId]);

  useEffect(() => {
    if (!asking) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setRec(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [asking]);

  useEffect(() => {
    if (!listening) return undefined;
    const id = busyId;
    const update = (patch) => setRec((r) => (r && r.id === id ? { ...r, ...patch } : r));
    const onKey = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      const r = readShortcut(e, os);
      if (r.held !== undefined) return update({ held: r.held });
      if (r.cancel) return setRec(null);
      if (r.remove) {
        setRec(null);
        return setShortcut(id, null).catch(fail);
      }
      if (r.error) return update({ held: null, error: r.error });
      const taken = reservedFor(r.accel, os);
      if (taken) return update({ held: null, error: `${showKeys(r.accel, os)} is ${taken}, which can’t be changed. Try other keys.` });
      const mine = listRef.current.find((s) => s.id === id);
      if (mine && mine.accel && showKeys(mine.accel, os) === showKeys(r.accel, os)) return setRec(null);
      const other = conflictWith(listRef.current, id, r.accel, os);
      if (other) return update({ held: null, error: null, conflict: { accel: r.accel, other } });
      setRec(null);
      setShortcut(id, r.accel).catch(fail);
    };
    const onUp = (e) => {
      const r = readShortcut(e, os);
      if (r.held !== undefined) update({ held: r.held });
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onUp, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onUp, true);
    };
  }, [listening, busyId, os]);
  useEffect(() => () => void pauseShortcuts(false), []);

  const changed = Object.keys(overridesOf(list)).length;
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hit = (s) =>
      !q ||
      s.label.toLowerCase().includes(q) ||
      s.menu.toLowerCase().includes(q) ||
      (s.accel && (showKeys(s.accel, os).toLowerCase().includes(q) || keyCaps(s.accel, os).join(' ').toLowerCase().includes(q)));
    return MENUS.map((m) => ({ menu: m, items: list.filter((s) => s.menu === m && hit(s)) })).filter((g) => g.items.length);
  }, [list, query, os]);

  const row = (s) => {
    const on = rec && rec.id === s.id;
    const isChanged = (s.accel || null) !== (s.default || null);
    return (
      <React.Fragment key={s.id}>
        <div className={`sc-row${on ? ' on' : ''}${isChanged ? ' changed' : ''}`} data-sc={s.id}>
          <span className="sc-label">{s.label}</span>
          {isChanged && (
            <button
              className="icon-btn sc-reset"
              title={s.default ? `Back to ${showKeys(s.default, os)}` : 'Back to no shortcut'}
              onClick={() => setShortcut(s.id, s.default || null).catch(fail)}
            >
              <Icon name="undo" size={12} />
            </button>
          )}
          <button
            className={`sc-keys${on && !rec.conflict ? ' listening' : ''}`}
            title={on ? undefined : s.accel ? 'Click, then press the new keys' : 'Click, then press keys to give it a shortcut'}
            onClick={() => setRec(on && !rec.conflict ? null : { id: s.id, held: null })}
          >
            {on && !rec.conflict ? (
              rec.held ? <KeyCaps held={rec.held} /> : <span className="sc-wait">Press keys…</span>
            ) : s.accel ? (
              <KeyCaps accel={s.accel} />
            ) : (
              <span className="sc-none">None</span>
            )}
          </button>
        </div>
        {on && rec.conflict && (
          <div className="sc-note warn" data-sc={s.id}>
            <span>
              <KeyCaps accel={rec.conflict.accel} /> is already the shortcut for {rec.conflict.other.label.replace(/…$/, '')}. Using it here leaves that with none.
            </span>
            <span className="sc-note-actions">
              <button
                className="btn btn-sm primary"
                onClick={() => {
                  const { accel, other } = rec.conflict;
                  setRec(null);
                  setShortcut(s.id, accel, { [other.id]: null }).catch(fail);
                }}
              >
                Use it here
              </button>
              <button className="btn btn-sm" onClick={() => setRec(null)}>
                Cancel
              </button>
            </span>
          </div>
        )}
        {on && !rec.conflict && (
          <div className={`sc-note${rec.error ? ' warn' : ''}`} data-sc={s.id}>
            {rec.error || `Press the new keys · Esc cancels · ${plainKeys('⌫')} removes the shortcut`}
          </div>
        )}
      </React.Fragment>
    );
  };

  return (
    <>
      <div className="sc-head">
        <h2>Keyboard shortcuts</h2>
        {changed > 0 && (
          <button className="btn btn-sm" onClick={() => (setRec(null), resetShortcuts().catch(fail))} title="Every shortcut back to Burl’s own">
            Reset {changed === 1 ? '1 change' : `all ${changed} changes`}
          </button>
        )}
      </div>
      <p className="sc-intro">Click a shortcut, then press the new keys. The menus, the command palette and the hints follow.</p>
      <div className="sc-search">
        <Icon name="search" size={13} />
        <input value={query} placeholder="Search by name or keys" aria-label="Search shortcuts" spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
        {query && (
          <button className="icon-btn" title="Clear" onClick={() => setQuery('')}>
            <Icon name="x" size={12} />
          </button>
        )}
      </div>
      {groups.map((g) => (
        <div key={g.menu} className="sc-group">
          <div className="sc-group-title">{g.menu}</div>
          {g.items.map(row)}
        </div>
      ))}
      {!groups.length && list.length > 0 && <div className="sc-empty">No shortcut matches “{query}”.</div>}
      {!query && (
        <div className="sc-group">
          <div className="sc-group-title">Can’t be changed</div>
          {FIXED().map(([k, d]) => (
            <div key={d} className="sc-row fixed">
              <span className="sc-label">{d}</span>
              <span className="sc-fixed-keys">{plainKeys(k)}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
