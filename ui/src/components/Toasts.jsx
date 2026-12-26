import React, { useLayoutEffect, useRef } from 'react';
import { dismissToast, holdToast, releaseToast } from '../ui.js';
import { slideFrom } from '../lib/motion.js';
import { Icon, Spinner } from './common.jsx';

const TOAST_ICON = { success: 'check', error: 'alert', warn: 'alert', info: 'commit' };

/**
 * The messages at the bottom of the main card, clear of the commit button on its
 * right. A new one rises from the edge, one that leaves fades where it is, and the
 * others slide to their new places. The stack hangs from its bottom edge, so places
 * are measured from there.
 */
export default function Toasts({ toasts }) {
  const box = useRef(null);
  const places = useRef(new Map()); // id -> px from the bottom of the stack

  // In the middle of the main card, above the terminal when it's open.
  const some = toasts.length > 0;
  useLayoutEffect(() => {
    const card = document.querySelector('.main-card');
    if (!some || !card) return undefined;
    const put = () => {
      const c = card.getBoundingClientRect();
      const term = card.querySelector('.term-panel');
      const bottom = term ? term.getBoundingClientRect().top : c.bottom;
      box.current.style.left = `${Math.round(c.left + c.width / 2)}px`;
      box.current.style.bottom = `${Math.round(window.innerHeight - bottom + 12)}px`;
      box.current.style.setProperty('--room', `${Math.round(c.width - 24)}px`);
    };
    put();
    const ro = new ResizeObserver(put);
    ro.observe(card);
    window.addEventListener('resize', put);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', put);
    };
  }, [some]);

  useLayoutEffect(() => {
    const host = box.current;
    const next = new Map();
    toasts.forEach((t, i) => {
      const el = host.children[i];
      const was = places.current.get(t.id);
      if (t.leaving) {
        next.set(t.id, was);
        return;
      }
      const place = host.offsetHeight - el.offsetTop - el.offsetHeight;
      next.set(t.id, place);
      if (was != null && was !== place) slideFrom(el, place - was);
    });
    places.current = next;
  }, [toasts]);

  return (
    <div className="toasts" ref={box} role="status">
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.kind === 'error' || t.kind === 'warn' ? 'alert' : undefined}
          onMouseEnter={() => holdToast(t.id)}
          onMouseLeave={() => releaseToast(t.id)}
          onFocus={() => holdToast(t.id)}
          onBlur={() => releaseToast(t.id)}
          className={`toast ${t.kind}${t.settled ? ' settled' : ''}${t.leaving ? ' leaving' : ''}`}
          // out of the stack while it fades, so the others can close the gap
          style={t.leaving ? { bottom: places.current.get(t.id) || 0 } : undefined}
        >
          {t.kind === 'progress' ? <Spinner /> : <Icon name={TOAST_ICON[t.kind] || 'commit'} size={15} />}
          <div className="toast-text">
            <div>{t.message}</div>
            {t.detail && <div className="toast-detail">{t.detail}</div>}
          </div>
          {t.action && (
            <button
              className="btn btn-xs"
              onClick={() => {
                dismissToast(t.id);
                t.action.fn();
              }}
            >
              {t.action.label}
            </button>
          )}
          {t.kind !== 'progress' && (
            <button className="icon-btn" aria-label="Dismiss" title="Dismiss" onClick={() => dismissToast(t.id)}>
              <Icon name="x" size={12} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
