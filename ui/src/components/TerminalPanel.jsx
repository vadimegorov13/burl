import React, { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { app, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { Icon } from './common.jsx';
import KeyList from './KeyList.jsx';
import { isMac, keys, terminalLabel, inBrackets } from '../platform.js';
import {
  subscribe,
  getVersion,
  stateFor,
  createSession,
  ensureSession,
  closeSession,
  setActive,
  setOpen,
  parkElement,
  activeSession,
  refreshTitles,
} from '../terminals.js';

export function useTerminals() {
  return useSyncExternalStore(subscribe, getVersion);
}

export default function TerminalPanel({ root, height, setHeight }) {
  useTerminals();
  const hostRef = useRef(null);
  const st = stateFor(root);

  // A freshly opened panel starts a shell.
  useEffect(() => {
    if (!st.sessions.length) {
      ensureSession(root, hostRef.current).catch((e) => {
        ui.error('Couldn’t start a terminal', e);
        setOpen(root, false);
      });
    }
  }, [root, st.sessions.length]);

  // Show the active session here; park the others.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    for (const s of st.sessions) {
      if (s.id === st.active) {
        if (s.el.parentElement !== host) host.appendChild(s.el);
      } else if (s.el.parentElement === host) parkElement(s.el);
    }
    const s = activeSession(root);
    if (s) {
      requestAnimationFrame(() => {
        try {
          s.fit.fit();
        } catch {}
        s.term.focus();
      });
    }
  }, [root, st.active, st.sessions.length]);

  // Keep the shell sized to the panel; park everything when the panel goes away.
  useEffect(() => {
    const host = hostRef.current;
    const ro = new ResizeObserver(() => {
      const s = activeSession(root);
      if (s && host.clientWidth > 0 && host.clientHeight > 0) {
        try {
          s.fit.fit();
        } catch {}
      }
    });
    ro.observe(host);
    const t = setInterval(() => refreshTitles(root), 1500);
    return () => {
      ro.disconnect();
      clearInterval(t);
      for (const s of stateFor(root).sessions) parkElement(s.el);
    };
  }, [root]);

  const startResize = (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    const move = (ev) => setHeight(Math.max(110, Math.min(window.innerHeight - 220, Math.round(startH - (ev.clientY - startY)))));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing-v');
    };
    document.body.classList.add('resizing-v');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const more = async (e) => {
    const s = activeSession(root);
    const id = await popupMenu(
      [
        { id: 'clear', label: 'Clear', hint: isMac ? '⌘K' : undefined, icon: 'trash', enabled: !!s },
        { id: 'window', label: terminalLabel(), icon: 'external' },
        { type: 'separator' },
        { id: 'close', label: 'Close this terminal', icon: 'x', enabled: !!s },
      ],
      e.currentTarget.getBoundingClientRect(),
    );
    if (id === 'clear') s.term.clear();
    if (id === 'window') app.openTerminal(root);
    if (id === 'close') closeSession(s.id);
  };

  return (
    <div className="term-panel" style={{ height }}>
      <div className="term-resize" onMouseDown={startResize} title="Drag to resize" />
      <div className="term-bar">
        <span className="term-label">
          <Icon name="terminal" size={13} /> Terminal
        </span>
        <KeyList className="term-tabs" role="tablist" horizontal label="Terminals">
          {st.sessions.map((s) => (
            <div
              key={s.id}
              role="tab"
              aria-selected={s.id === st.active}
              data-key={s.id}
              className={`term-tab${s.id === st.active ? ' on' : ''}`}
              onClick={() => setActive(root, s.id)}
              onMouseDown={(e) => e.button === 1 && closeSession(s.id)}
              title={`${s.title} · terminal ${s.n}`}
            >
              <span className="term-tab-name">{s.title}</span>
              {st.sessions.length > 1 && <span className="term-tab-n">{s.n}</span>}
              <button
                className="term-tab-x"
                onClick={(e) => {
                  e.stopPropagation();
                  closeSession(s.id);
                }}
                title="Close terminal"
              >
                <Icon name="x" size={10} />
              </button>
            </div>
          ))}
          <button
            className="icon-btn term-add"
            title={`New terminal${inBrackets('⌃⇧`')}`}
            onClick={() => createSession(root, hostRef.current).catch((e) => ui.error('Couldn’t start a terminal', e))}
          >
            <Icon name="plus" size={13} />
          </button>
        </KeyList>
        <span className="ph-spacer" />
        <button className="btn btn-xs" title={`Hide the terminals; they keep running${inBrackets('⌃`')}`} onClick={() => setOpen(root, false)}>
          Hide
        </button>
        <button className="icon-btn" title="More" aria-haspopup="menu" onClick={more}>
          <Icon name="more" size={14} />
        </button>
      </div>
      <div className="term-body" ref={hostRef} />
    </div>
  );
}
