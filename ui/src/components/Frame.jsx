import React, { useState, useSyncExternalStore } from 'react';
import { FoldArrow, Icon, Resizer, Spinner } from './common.jsx';
import KeyList from './KeyList.jsx';
import { DETAIL_MIN, SIDE_MAX, SIDE_MIN, fitCards } from '../lib/frameWidths.js';

// Every view's layout (docs/DESIGN.md): the side card, the main card and, in a
// repository, the details card, the same gaps between them everywhere. The gaps
// are the resize handles. The side card is always there; the details can be hidden.

const onResize = (f) => {
  window.addEventListener('resize', f);
  return () => window.removeEventListener('resize', f);
};
const windowWidth = () => window.innerWidth;

export const sideWidthOf = (settings) => Math.max(SIDE_MIN, Math.min(SIDE_MAX, Number(settings.sidebarWidth) || 250));

/**
 * side, main: what goes in the side and main cards.
 * Widths are the saved ones; a small window draws them narrower (lib/frameWidths.js).
 * detail: { width, collapsed, onWidth, onCollapse, content } in a repository, or nothing.
 */
export default function Frame({ side, main, sideWidth, onSideWidth, detail = null, frameRef = null, className = '' }) {
  const shown = detail && !detail.collapsed;
  const fit = fitCards(useSyncExternalStore(onResize, windowWidth), sideWidth, shown ? detail.width : null);
  return (
    <div className={`frame ${className}`} ref={frameRef}>
      <div className="card side-card" style={{ width: fit.side }}>
        {side}
      </div>
      <Resizer side="left" width={fit.side} min={SIDE_MIN} max={fit.sideMax} onChange={onSideWidth} title="Drag to resize" />
      <div className="center card main-card">{main}</div>
      {detail && (
        <>
          <Resizer
            side="right"
            width={shown ? fit.detail : detail.width}
            min={DETAIL_MIN}
            max={shown ? fit.detailMax : detail.width}
            collapsed={detail.collapsed}
            onChange={detail.onWidth}
            onCollapse={detail.onCollapse}
            title={detail.collapsed ? 'Drag or double-click to show the details' : 'Drag to resize · double-click to hide the details'}
          />
          {!detail.collapsed && (
            <div className="panel card detail-card" style={{ width: fit.detail }}>
              {detail.content}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** The view's name at the top of the side card, with its actions (shown on hover).
 *  While busy, a spinner stands where the actions are. */
export function SideTitle({ title, actions = [], busy = false, children }) {
  return (
    <div className="side-title">
      <span className="side-title-text" role="heading" aria-level={1}>
        {title}
      </span>
      {children}
      {busy ? (
        <span className="side-title-busy" title="Loading…">
          <Spinner size={12} />
        </span>
      ) : (
      <div className="side-title-actions">
        {actions.map((a) => (
          <button key={a.label} className="icon-btn" title={a.hint ? `${a.label} (${a.hint})` : a.label} onClick={a.onClick} disabled={a.disabled}>
            <Icon name={a.icon} size={14} />
          </button>
        ))}
      </div>
      )}
    </div>
  );
}

// Folded sections stay folded while you move between views.
const folds = new Map();

/** A section of the side card: a bold title-case header with a chevron, like VS Code's "Open Editors". */
export function SideSection({ id, title, count, actions = [], children, drop }) {
  const [folded, setFolded] = useState(() => !!folds.get(id));
  const toggle = () => {
    folds.set(id, !folded);
    setFolded(!folded);
  };
  return (
    <div className="side-sec">
      <div className="sb-head" onClick={toggle} data-drop={drop} data-spring={folded && drop ? drop : undefined}>
        {/* its click reaches the header, which folds */}
        <div className="sb-head-h" role="heading" aria-level={2}>
          <button className="sb-head-btn" aria-expanded={!folded}>
            <FoldArrow open={!folded} size={13} className="sb-caret" />
            <span className="sb-title">{title}</span>
            {count != null && <span className="sb-count">{count}</span>}
          </button>
        </div>
        {actions.map((a) => (
          <button
            key={a.label}
            className="icon-btn side-sec-action"
            title={a.label}
            onClick={(e) => {
              e.stopPropagation();
              a.onClick(e);
            }}
          >
            <Icon name={a.icon} size={13} />
          </button>
        ))}
      </div>
      {!folded && <KeyList label={title}>{children}</KeyList>}
    </div>
  );
}
