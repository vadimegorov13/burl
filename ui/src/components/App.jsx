import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLicence, TrialEnded } from './LicencePage.jsx';
import { git, app, on, bus, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { basename } from '../lib/format.js';
import { Icon } from './common.jsx';
import { Popover, SearchList } from './Dropdown.jsx';
import RepoView from './RepoView.jsx';
import UiHost from './UiHost.jsx';
import Home from './Home.jsx';
import Launchpad from './Launchpad.jsx';
import Preferences from './Preferences.jsx';
import Palette from './Palette.jsx';
import ScanDialog from './ScanDialog.jsx';
import RepoChooser from './RepoChooser.jsx';
import { setAvatars, clearAvatars } from '../avatars.js';
import { disposeRoot as disposeTerminals, stateFor as termState } from '../terminals.js';
import { useTerminals } from './TerminalPanel.jsx';
import { applyTheme, resolveTheme, lookMigration } from '../theme.js';
import { useRepoStatus } from '../status.js';

// ------------------------------------------------------------------ VS Code-style shell
// A title bar with a command centre, cards for the side bar, the main view
// and the details, and a status bar along the bottom (docs/DESIGN.md).

export const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent || '');
const MOD = IS_MAC ? '⌘' : 'Ctrl+';
const ALT_MOD = IS_MAC ? '⌥⌘' : 'Ctrl+Alt+';

// macOS-style window buttons at the left of the title bar (Windows and Linux keep their own frame).
function WindowControls() {
  const [st, setSt] = useState({ focused: true, fullscreen: false });
  useEffect(() => {
    app.windowState().then(setSt).catch(() => {});
    return on('window:state', setSt);
  }, []);
  if (st.fullscreen) return <div className="wc-spacer" />;
  return (
    <div className={`wc${st.focused ? '' : ' blurred'}`}>
      <button className="wc-btn close" aria-label="Close window" onClick={() => app.windowAction('close')}>
        <svg viewBox="0 0 12 12"><path d="M3.5 3.5l5 5M8.5 3.5l-5 5" /></svg>
      </button>
      <button className="wc-btn min" aria-label="Minimize" onClick={() => app.windowAction('minimize')}>
        <svg viewBox="0 0 12 12"><path d="M3 6h6" /></svg>
      </button>
      <button
        className="wc-btn max"
        aria-label="Full screen (⌥-click to zoom)"
        title="Full screen · ⌥-click to zoom"
        onClick={(e) => app.windowAction(e.altKey ? 'zoom' : 'fullscreen')}
      >
        <svg viewBox="0 0 12 12"><path d="M3.6 6.9V3.6h3.3zM8.4 5.1v3.3H5.1z" fill="currentColor" stroke="none" /></svg>
      </button>
    </div>
  );
}

function BarBtn({ icon, label, hint, on: pressed, onClick, disabled, children, className = '' }) {
  return (
    <button className={`bar-btn${pressed ? ' on' : ''} ${className}`} onClick={onClick} disabled={disabled} title={hint ? `${label} (${hint})` : label} aria-label={label}>
      {children || <Icon name={icon} size={16} />}
    </button>
  );
}

function TopBar({ title, detail, nav, layout, account, onCommand, onAccount, onSettings }) {
  return (
    <header className="topbar" onDoubleClick={(e) => e.target === e.currentTarget && IS_MAC && app.windowAction('zoom')}>
      <div className="topbar-side left">
        {IS_MAC && <WindowControls />}
        <BarBtn icon="arrowLeft" label="Back" hint={`${MOD}[`} disabled={!nav.canBack} onClick={nav.back} />
        <BarBtn icon="arrowRight" label="Forward" hint={`${MOD}]`} disabled={!nav.canForward} onClick={nav.forward} />
      </div>
      <button className="command-center" onClick={onCommand} title={`Search commands, repositories and branches (${MOD}P)`}>
        <Icon name="search" size={13} />
        <span className="cc-title">{title}</span>
        {detail && <span className="cc-detail">{detail}</span>}
        <kbd className="cc-key">{MOD}P</kbd>
      </button>
      <div className="topbar-side right">
        {layout.map((b) => (
          <BarBtn key={b.id} icon={b.icon} label={b.label} hint={b.hint} on={b.on} disabled={b.disabled} onClick={b.onClick} />
        ))}
        <span className="bar-sep" />
        <BarBtn label={account ? account.label : 'Accounts'} onClick={onAccount} className="bar-account">
          {account && account.avatarUrl ? <img className="bar-avatar" src={account.avatarUrl} alt="" /> : <Icon name="user" size={16} />}
        </BarBtn>
        <BarBtn icon="gear" label="Settings" hint={`${MOD},`} onClick={onSettings} />
      </div>
    </header>
  );
}

// The view switcher at the top of the side card (VS Code's activity bar, placed on top).
function ActivityStrip({ view, hasRepo, lpBadge, onView }) {
  const items = [
    { id: 'repositories', icon: 'list', label: 'Repositories', hint: `${ALT_MOD}1` },
    { id: 'launchpad', icon: 'radar', label: 'Radar', hint: `${ALT_MOD}2`, sub: 'pull requests, issues and uncommitted work', badge: lpBadge },
    { id: 'repo', icon: 'branch', label: 'Graph', hint: `${ALT_MOD}3`, disabled: !hasRepo },
  ];
  return (
    <div className="activity" role="tablist">
      {items.map((it) => (
        <button
          key={it.id}
          role="tab"
          aria-selected={view === it.id}
          className={`act${view === it.id ? ' on' : ''}`}
          disabled={it.disabled}
          onClick={() => onView(it.id)}
          title={`${it.label} (${it.hint})${it.sub ? ` · ${it.sub}` : ''}`}
        >
          <Icon name={it.icon} size={17} />
          {it.badge ? <span className="act-badge">{it.badge > 99 ? '99+' : it.badge}</span> : null}
        </button>
      ))}
      <div className="act-fill" />
    </div>
  );
}

function SideTitle({ title, actions = [] }) {
  return (
    <div className="side-title">
      <span>{title}</span>
      <div className="side-title-actions">
        {actions.map((a) => (
          <button key={a.label} className="icon-btn" title={a.label} onClick={a.onClick}>
            <Icon name={a.icon} size={14} />
          </button>
        ))}
      </div>
    </div>
  );
}

// The side card for Repositories and Radar: open tabs, favorites and recent repositories.
function QuickList({ settings, active, onOpen, onClose }) {
  const [folded, setFolded] = useState({});
  const recent = (settings.recent || []).map((r) => r.path).filter((p) => !settings.tabs.includes(p)).slice(0, 12);
  const favs = (settings.favorites || []).filter((p) => !settings.tabs.includes(p));
  const sections = [
    { id: 'open', title: 'Open', items: settings.tabs, closable: true },
    { id: 'favorites', title: 'Favorites', items: favs },
    { id: 'recent', title: 'Recent', items: recent },
  ].filter((sct) => sct.items.length);
  if (!sections.length) return <div className="quick-empty">Repositories you open show up here.</div>;
  return (
    <div className="quick sb-scroll">
      {sections.map((sct) => (
        <div key={sct.id} className="quick-sec">
          <div className="sb-head" onClick={() => setFolded((f) => ({ ...f, [sct.id]: !f[sct.id] }))}>
            <Icon name={folded[sct.id] ? 'chevronRight' : 'chevronDown'} size={13} className="sb-caret" />
            <span className="sb-title">{sct.title}</span>
            <span className="sb-count">{sct.items.length}</span>
          </div>
          {!folded[sct.id] &&
            sct.items.map((p) => (
              <div key={p} className={`quick-row${p === active ? ' on' : ''}`} onClick={() => onOpen(p)} title={p}>
                <Icon name={(settings.favorites || []).includes(p) ? 'star' : 'folder'} size={13} className="quick-icon" />
                <span className="quick-name">{basename(p)}</span>
                <span className="quick-dir">{basename(p.replace(/[\\/][^\\/]+$/, ''))}</span>
                {sct.closable && (
                  <button
                    className="icon-btn quick-close"
                    title="Close tab"
                    onClick={(e) => {
                      e.stopPropagation();
                      onClose(p);
                    }}
                  >
                    <Icon name="x" size={11} />
                  </button>
                )}
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}

function StatusItem({ icon, children, title, onClick, tone, spin }) {
  return (
    <button className={`sb-it${tone ? ` ${tone}` : ''}${onClick ? '' : ' static'}`} title={title} onClick={onClick} tabIndex={onClick ? 0 : -1}>
      {icon && <Icon name={icon} size={13} className={spin ? 'spin' : ''} />}
      {children}
    </button>
  );
}

// Along the bottom, like VS Code's: the branch and its sync state on the left, the app on the right.
function StatusBar({ root, view, status, account, onRepoMenu, onAccount, version }) {
  const s = status;
  const send = (id) => () => bus.emit('menu', id);
  const repoView = view === 'repo' && root && s;
  return (
    <footer className="statusbar">
      <div className="sbar-side">
        {repoView ? (
          <>
            <StatusItem icon="branch" title="Switch branch" onClick={() => bus.emit('open-branch-picker')}>
              {s.branch || (s.head ? `detached ${s.head.slice(0, 7)}` : 'no commits yet')}
            </StatusItem>
            {s.remotes > 0 && (
              <StatusItem
                icon="sync"
                spin={!!s.busy && /^(Fetch|Pull|Push)/.test(s.busy)}
                title={s.behind ? `Pull ${s.behind} commit${s.behind === 1 ? '' : 's'}` : s.ahead ? `Push ${s.ahead} commit${s.ahead === 1 ? '' : 's'}` : 'Fetch'}
                onClick={send(s.behind ? 'pull' : s.ahead ? 'push' : 'fetch')}
              >
                {s.behind > 0 && <span>{s.behind}↓</span>}
                {s.ahead > 0 && <span>{s.ahead}↑</span>}
              </StatusItem>
            )}
            {s.state && (
              <StatusItem icon="merge" tone="warn" title={`A ${s.state} is in progress`}>
                {s.state === 'am' ? 'Applying patches' : `${s.state[0].toUpperCase()}${s.state.slice(1)} in progress`}
              </StatusItem>
            )}
            {s.bisect && <StatusItem icon="target" tone="warn" title="Bisecting">Bisecting</StatusItem>}
            {s.conflicts > 0 && (
              <StatusItem icon="alert" tone="danger" title="Show the conflicted files" onClick={send('show-wip')}>
                {s.conflicts} conflict{s.conflicts === 1 ? '' : 's'}
              </StatusItem>
            )}
            {s.changes > 0 && (
              <StatusItem icon="edit" title="Show uncommitted changes" onClick={send('show-wip')}>
                {s.changes} change{s.changes === 1 ? '' : 's'}
              </StatusItem>
            )}
            {s.busy && !/^(Fetch|Pull|Push)/.test(s.busy) && <StatusItem icon="refresh" spin>{s.busy}…</StatusItem>}
          </>
        ) : root && view !== 'repo' ? (
          <StatusItem icon="folder" title="Back to the graph" onClick={onRepoMenu}>
            {basename(root)}
          </StatusItem>
        ) : null}
      </div>
      <div className="sbar-side right">
        {repoView && (
          <StatusItem icon="terminal" title={`Toggle terminal (⌃\`)`} onClick={send('toggle-terminal')}>
            Terminal
          </StatusItem>
        )}
        <StatusItem icon="user" title="Accounts" onClick={onAccount}>
          {account ? account.short : 'Sign in'}
        </StatusItem>
        <StatusItem icon="heart" title="Burl is free and open source. Sponsor it on GitHub" onClick={() => app.openExternal('https://github.com/sponsors/vadimegorov13')}>
          Burl {version}
        </StatusItem>
      </div>
    </footer>
  );
}

// ------------------------------------------------------------------ tabs (repositories only)

function RepoTabs({ tabs, active, favorites, onSelect, onClose, onReorder, onTabMenu, plusRef, onPlus, chooserOpen }) {
  const scroller = useRef(null);
  const listBtn = useRef(null);
  const dragFrom = useRef(null);
  const [drop, setDrop] = useState(null); // insertion index 0..tabs.length while dragging
  const [dragging, setDragging] = useState(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const [listAnchor, setListAnchor] = useState(null);

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setEdges((e) => (e.left === left && e.right === right ? e : { left, right }));
  }, []);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return undefined;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, tabs.length]);

  // keep the active tab in view
  useEffect(() => {
    const el = scroller.current && scroller.current.querySelector('.tab.active');
    if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    setTimeout(measure, 300);
  }, [active, tabs.length, measure]);

  const scrollBy = (dx) => scroller.current && scroller.current.scrollBy({ left: dx, behavior: 'smooth' });

  // vertical wheel / two-finger swipe scrolls the strip sideways
  const onWheel = (e) => {
    const el = scroller.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) el.scrollLeft += e.deltaY;
  };

  const edgeScroll = (x) => {
    const el = scroller.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (x < r.left + 48) el.scrollLeft -= 14;
    else if (x > r.right - 48) el.scrollLeft += 14;
  };

  const endDrag = () => {
    dragFrom.current = null;
    setDragging(null);
    setDrop(null);
  };

  const commitDrop = () => {
    const from = dragFrom.current;
    if (from != null && drop != null) {
      const to = from < drop ? drop - 1 : drop;
      if (to !== from) onReorder(from, to);
    }
    endDrag();
  };

  return (
    <div className="rtabs">
      <div className={`tabs-wrap${edges.left ? ' fade-left' : ''}${edges.right ? ' fade-right' : ''}`}>
        {edges.left && (
          <button
            className="tabs-arrow left"
            onClick={() => scrollBy(-260)}
            onDragOver={(e) => {
              e.preventDefault();
              scrollBy(-40);
            }}
            title="Scroll tabs left"
          >
            <Icon name="chevronRight" size={13} style={{ transform: 'rotate(180deg)' }} />
          </button>
        )}
        <div
          className="tabs"
          ref={scroller}
          onScroll={measure}
          onWheel={onWheel}
          onDragOver={(e) => {
            if (dragFrom.current == null) return;
            e.preventDefault();
            edgeScroll(e.clientX);
            // past the last tab → drop at the end
            const last = scroller.current.querySelector('.tab:last-of-type');
            if (last && e.clientX > last.getBoundingClientRect().right) setDrop(tabs.length);
          }}
          onDrop={(e) => {
            if (dragFrom.current == null) return;
            e.preventDefault();
            commitDrop();
          }}
        >
          {tabs.map((t, i) => (
            <div
              key={t}
              className={`tab${t === active ? ' active' : ''}${dragging === t ? ' dragging' : ''}`}
              title={t}
              draggable
              onDragStart={(e) => {
                dragFrom.current = i;
                setDragging(t);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', t);
              }}
              onDragOver={(e) => {
                if (dragFrom.current == null) return;
                e.preventDefault();
                e.stopPropagation();
                edgeScroll(e.clientX);
                const r = e.currentTarget.getBoundingClientRect();
                const idx = e.clientX < r.left + r.width / 2 ? i : i + 1;
                if (idx !== drop) setDrop(idx);
              }}
              onDrop={(e) => {
                if (dragFrom.current == null) return;
                e.preventDefault();
                e.stopPropagation();
                commitDrop();
              }}
              onDragEnd={endDrag}
              onClick={() => onSelect(t)}
              onMouseDown={(e) => {
                if (e.button === 1) onClose(t);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                onTabMenu(t);
              }}
            >
              {drop === i && dragging && <span className="tab-drop before" />}
              {drop === tabs.length && i === tabs.length - 1 && dragging && <span className="tab-drop after" />}
              <Icon name={favorites.includes(t) ? 'star' : 'folder'} size={13} className={favorites.includes(t) ? 'tab-fav' : ''} />
              <span className="tab-name">{basename(t)}</span>
              <button
                className="tab-close"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(t);
                }}
                title="Close tab (⌘W)"
              >
                <Icon name="x" size={11} />
              </button>
            </div>
          ))}
        </div>
        {edges.right && (
          <button
            className="tabs-arrow right"
            onClick={() => scrollBy(260)}
            onDragOver={(e) => {
              e.preventDefault();
              scrollBy(40);
            }}
            title="Scroll tabs right"
          >
            <Icon name="chevronRight" size={13} />
          </button>
        )}
      </div>
      <button ref={plusRef} className={`tab-new${chooserOpen ? ' on' : ''}`} onClick={onPlus} title="Open a repository in a new tab (⌘T)">
        <Icon name="plus" size={14} />
        {tabs.length === 0 && <span>Open a repository</span>}
      </button>
      {(edges.left || edges.right || tabs.length > 6) && (
        <button
          ref={listBtn}
          className={`tab-new tab-list${listAnchor ? ' on' : ''}`}
          onClick={() => setListAnchor(listAnchor ? null : listBtn.current.getBoundingClientRect())}
          title={`All ${tabs.length} open tabs`}
        >
          <Icon name="chevronDown" size={13} />
          <span className="tab-count">{tabs.length}</span>
        </button>
      )}
      {listAnchor && (
        <Popover anchor={listAnchor} onClose={() => setListAnchor(null)} ignore={listBtn.current} className="picker-pop" width={340}>
          <SearchList
            placeholder="Search open tabs"
            groups={[
              {
                id: 'tabs',
                label: `${tabs.length} open tabs`,
                items: tabs.map((t) => ({
                  id: t,
                  label: basename(t),
                  icon: favorites.includes(t) ? 'star' : 'folder',
                  current: t === active,
                  detail: t.split('/').slice(-2, -1)[0],
                  title: t,
                  keywords: t,
                })),
              },
            ]}
            onPick={(it) => {
              setListAnchor(null);
              onSelect(it.id);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ app

function normalize(s) {
  let activeTab = s.activeTab === 'launchpad' ? null : s.activeTab;
  if (!activeTab || !s.tabs.includes(activeTab)) activeTab = s.tabs[0] || null;
  let view = s.view;
  if (!view) view = s.activeTab === 'launchpad' ? 'launchpad' : s.activeTab && s.tabs.includes(s.activeTab) ? 'repo' : 'repositories';
  if (view === 'repo' && !activeTab) view = 'repositories';
  return { ...s, activeTab, view };
}

export default function App() {
  const [settings, setSettings] = useState(null);
  const [home, setHome] = useState('');
  const [gh, setGh] = useState(null);
  const [prefs, setPrefs] = useState(null);
  const [palette, setPalette] = useState(false);
  const [scan, setScan] = useState(null);
  const [chooser, setChooser] = useState(null); // anchor rect while the + chooser is open
  const [lp, setLp] = useState({ data: null, loading: false, error: null });
  const [lic] = useLicence();
  const settingsRef = useRef(null);
  const ghRef = useRef(null);
  const plusRef = useRef(null);
  const saveTimer = useRef(null);
  const pending = useRef({});
  const [version, setVersion] = useState('');
  useEffect(() => {
    app.appInfo().then((i) => setVersion(i.version)).catch(() => {});
  }, []);

  const loadGh = useCallback(
    () =>
      app
        .githubStatus()
        .then((s) => ((ghRef.current = s), setGh(s)))
        .catch(() => setGh({ signedIn: false })),
    [],
  );

  const update = useCallback((patch) => {
    const next = { ...settingsRef.current, ...patch };
    settingsRef.current = next;
    setSettings(next);
    pending.current = { ...pending.current, ...patch };
    clearTimeout(saveTimer.current);
    const flush = () => {
      const p = pending.current;
      pending.current = {};
      app.updateSettings(p);
    };
    // Settings the main process acts on are saved immediately; the rest are batched.
    if (['editor', 'editorCustom', 'avatars', 'autoFetch', 'theme', 'themeFollowSystem', 'themeLight', 'themeDark', 'accent', 'uiZoom'].some((k) => k in patch)) flush();
    else saveTimer.current = setTimeout(flush, 250);
  }, []);

  useEffect(() => {
    Promise.all([app.getSettings(), app.homeDir()]).then(([s0, h]) => {
      const look = lookMigration(s0);
      const s = look ? { ...s0, ...look } : s0;
      if (look) app.updateSettings(look);
      const n = normalize(s);
      settingsRef.current = n;
      setSettings(n);
      setHome(h);
      if (n.view !== s.view || n.activeTab !== s.activeTab) app.updateSettings({ view: n.view, activeTab: n.activeTab });
    });
    loadGh();
    return on('github:changed', () => {
      loadGh();
      clearAvatars();
    });
  }, [loadGh]);

  // Launchpad data lives here so the rail badge stays current.
  const refreshLaunchpad = useCallback(async () => {
    if (!ghRef.current || !ghRef.current.signedIn) return;
    setLp((s) => ({ ...s, loading: true }));
    try {
      const data = await app.githubLaunchpad();
      setLp({ data, loading: false, error: null });
    } catch (e) {
      setLp((s) => ({ ...s, loading: false, error: e }));
    }
  }, []);
  const signedIn = !!(gh && gh.signedIn);
  useEffect(() => {
    if (!signedIn) {
      setLp({ data: null, loading: false, error: null });
      return undefined;
    }
    refreshLaunchpad();
    const t = setInterval(refreshLaunchpad, 10 * 60e3);
    return () => clearInterval(t);
  }, [signedIn, refreshLaunchpad]);

  const setView = useCallback((view) => update({ view }), [update]);

  const openPath = useCallback(
    async (dir) => {
      try {
        const root = await git.repoRoot(dir);
        const s = settingsRef.current;
        update({ tabs: s.tabs.includes(root) ? s.tabs : [...s.tabs, root], activeTab: root, view: 'repo' });
        await app.addRecent(root);
        const fresh = await app.getSettings();
        update({ recent: fresh.recent, library: fresh.library });
      } catch (e) {
        ui.error('Could not open repository', e);
      }
    },
    [update],
  );

  const openOrScan = useCallback(
    async (dir) => {
      if (await app.isRepo(dir)) return openPath(dir);
      const ok = await ui.confirm({
        title: `${basename(dir)} isn’t a Git repository`,
        message: 'Do you want to scan it for repositories inside and add them to Burl?',
        confirmLabel: 'Scan folder…',
      });
      if (ok) setScan({ dir });
    },
    [openPath],
  );

  const openDialog = useCallback(async () => {
    const dir = await app.pickFolder({ title: 'Open a Git repository', buttonLabel: 'Open' });
    if (dir) openOrScan(dir);
  }, [openOrScan]);

  const cloneDialog = useCallback(async () => {
    const recent = settingsRef.current?.recent || [];
    const defaultParent = recent.length ? recent[0].path.replace(/\/[^/]+$/, '') : `${home}/Documents`;
    const v = await ui.clone({ defaultParent });
    if (!v) return;
    const prog = ui.progress(`Cloning ${v.name}…`);
    const off = on('git:progress', (line) => prog.update(line));
    try {
      const dest = await git.clone(v.url, v.dest);
      prog.done(`Cloned ${v.name}`);
      openPath(dest);
    } catch (e) {
      prog.close();
      ui.error('Clone failed', e);
    } finally {
      off();
    }
  }, [home, openPath]);

  const initDialog = useCallback(async () => {
    const dir = await app.pickFolder({ title: 'Choose or create a folder for the new repository', buttonLabel: 'Create Repository' });
    if (!dir) return;
    try {
      const root = await git.init(dir);
      ui.toast(`Initialized ${basename(root)}`, { kind: 'success' });
      openPath(root);
    } catch (e) {
      ui.error('Could not create repository', e);
    }
  }, [openPath]);

  const closeTab = useCallback(
    (t) => {
      const s = settingsRef.current;
      const idx = s.tabs.indexOf(t);
      const tabs = s.tabs.filter((x) => x !== t);
      disposeTerminals(t);
      let activeTab = s.activeTab;
      if (s.activeTab === t) activeTab = tabs.length ? tabs[Math.min(idx, tabs.length - 1)] : null;
      update({ tabs, activeTab, view: tabs.length ? s.view : 'repositories' });
    },
    [update],
  );

  const tabMenu = useCallback(
    async (t) => {
      const s = settingsRef.current;
      const fav = (s.favorites || []).includes(t);
      const id = await popupMenu([
        { id: 'close', label: 'Close tab', hint: '⌘W' },
        { id: 'others', label: 'Close other tabs', enabled: s.tabs.length > 1 },
        { type: 'separator' },
        { id: 'fav', label: fav ? 'Remove from favorites' : 'Add to favorites', icon: 'star' },
        { id: 'finder', label: 'Show in Finder', icon: 'folder' },
        { id: 'copy', label: 'Copy path', icon: 'copy' },
      ]);
      if (id === 'close') closeTab(t);
      if (id === 'others') {
        s.tabs.filter((x) => x !== t).forEach(disposeTerminals);
        update({ tabs: [t], activeTab: t, view: 'repo' });
      }
      if (id === 'fav') update({ favorites: fav ? s.favorites.filter((x) => x !== t) : [...(s.favorites || []), t] });
      if (id === 'finder') app.reveal(t);
      if (id === 'copy') app.copy(t).then(() => ui.toast('Path copied'));
    },
    [closeTab, update],
  );

  const reorder = useCallback(
    (from, to) => {
      const tabs = [...settingsRef.current.tabs];
      const [moved] = tabs.splice(from, 1);
      tabs.splice(to, 0, moved);
      update({ tabs });
    },
    [update],
  );

  const openChooser = useCallback(() => {
    if (plusRef.current) setChooser(plusRef.current.getBoundingClientRect());
  }, []);

  const nav = useMemo(
    () => ({
      openPath,
      openDialog,
      clone: cloneDialog,
      init: initDialog,
      launchpad: () => setView('launchpad'),
      repositories: () => setView('repositories'),
      prefs: (section = 'general') => setPrefs(section),
      scan: () => setScan({}),
    }),
    [openPath, openDialog, cloneDialog, initDialog, setView],
  );

  // Menu-bar commands and credential prompts from git.
  useEffect(() => {
    const offMenu = on('menu', (id) => {
      const s = settingsRef.current;
      if (!s) return;
      const tabs = s.tabs;
      const cur = tabs.indexOf(s.activeTab);
      let m;
      if ((m = /^tab-(\d)$/.exec(id))) {
        const t = tabs[Number(m[1]) - 1];
        if (t) update({ activeTab: t, view: 'repo' });
        return;
      }
      if ((m = /^fav-(\d)$/.exec(id))) {
        const p = (s.favorites || [])[Number(m[1]) - 1];
        if (p) openPath(p);
        return;
      }
      switch (id) {
        case 'open':
          return openDialog();
        case 'clone':
          return cloneDialog();
        case 'init':
          return initDialog();
        case 'new-tab':
          return openChooser();
        case 'repositories':
          return setView('repositories');
        case 'launchpad':
          return setView('launchpad');
        case 'graph':
          return s.activeTab && s.tabs.includes(s.activeTab) ? setView('repo') : undefined;
        case 'prefs':
          return setPrefs('general');
        case 'prefs-licence':
          return setPrefs('licence');
        case 'shortcuts':
          return setPrefs('shortcuts');
        case 'check-updates':
          return checkUpdates(true);
        case 'zoom-in':
        case 'zoom-out':
        case 'zoom-reset': {
          const z = Number(s.uiZoom) || 1;
          const next = id === 'zoom-reset' ? 1 : Math.round(Math.min(1.4, Math.max(0.8, z + (id === 'zoom-in' ? 0.1 : -0.1))) * 10) / 10;
          return update({ uiZoom: next });
        }
        case 'palette':
          return setPalette((p) => !p);
        case 'scan':
          return setScan({});
        case 'tab-next':
        case 'tab-prev':
          if (!tabs.length) return;
          return update({ activeTab: tabs[(cur + (id === 'tab-next' ? 1 : -1) + tabs.length) % tabs.length], view: 'repo' });
        case 'close-tab':
          if (s.view === 'repo' && s.activeTab) return closeTab(s.activeTab);
          if (tabs.length) return setView('repo');
          return;
        default:
          if (s.view === 'repo') bus.emit('menu', id);
      }
    });
    const offAsk = on('askpass:request', async ({ id, prompt }) => {
      const value = await ui.askpass(prompt);
      window.burl.askpassReply(id, value);
    });
    const offAvatars = on('avatars:update', setAvatars);
    return () => {
      offMenu();
      offAsk();
      offAvatars();
    };
  }, [openDialog, cloneDialog, initDialog, closeTab, update, openPath, openChooser, setView]);

  // A licence link that didn't work (burl://activate?key=…).
  useEffect(
    () =>
      on('licence:link-error', async ({ message }) => {
        const c = await ui.choose({
          title: 'Burl couldn’t use that link',
          message: `${message} You can also paste the key in Settings › Licence.`,
          choices: [{ id: 'open', label: 'Open Settings', primary: true }],
        });
        if (c === 'open') setPrefs('licence');
      }),
    [],
  );

  // Updates: once a day when allowed, and on request (Burl › Check for Updates…).
  const checkUpdates = useCallback(async (interactive) => {
    const s = settingsRef.current;
    const u = (s && s.updates) || {};
    try {
      const r = await app.checkForUpdates(!!u.beta);
      if (r.disabled) {
        if (interactive) ui.toast(r.message);
        return;
      }
      if (!r.available) {
        if (interactive) ui.toast(`Burl ${r.current} is the latest version.`, { kind: 'success' });
        return;
      }
      const c = await ui.choose({
        title: `Burl ${r.version} is available`,
        message: `You have ${r.current}.${r.notes ? `\n\n${r.notes}` : ''}`,
        choices: [
          { id: 'later', label: 'Later' },
          { id: 'install', label: 'Install and Relaunch', primary: true },
        ],
      });
      if (c === 'install') {
        const p = ui.progress('Downloading the update…');
        try {
          await app.installUpdate();
        } catch (e) {
          p.close();
          ui.error('The update couldn’t be installed', e);
        }
      }
    } catch (e) {
      if (interactive) ui.error('Couldn’t check for updates', e);
    }
  }, []);
  const autoUpdates = settings ? !(settings.updates && settings.updates.auto === false) : false;
  useEffect(() => {
    if (!autoUpdates) return undefined;
    const first = setTimeout(() => checkUpdates(false), 20e3);
    const timer = setInterval(() => checkUpdates(false), 24 * 3600e3);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [autoUpdates, checkUpdates]);

  // ---------------------------------------------------------------- theme
  const [systemDark, setSystemDark] = useState(true);
  useEffect(() => on('appearance:changed', ({ systemDark: d }) => setSystemDark(d)), []);
  const themeKey = settings
    ? JSON.stringify([settings.theme, settings.themeFollowSystem, settings.themeLight, settings.themeDark, settings.accent, settings.customTheme, systemDark])
    : '';
  useEffect(() => {
    if (!settings) return undefined;
    let cancelled = false;
    (async () => {
      let sysDark = systemDark;
      if (settings.themeFollowSystem) {
        const r = await app.setAppearance({ source: 'system' }).catch(() => null);
        if (r) sysDark = r.systemDark;
      }
      if (cancelled) return;
      const t = applyTheme(resolveTheme(settings, sysDark), settings.accent);
      app.setAppearance({ source: settings.themeFollowSystem ? 'system' : t.dark ? 'dark' : 'light', bg: t.vars['--bg-deep'] }).catch(() => {});
    })();
    return () => {
      cancelled = true;
    };
  }, [themeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const uiZoom = settings ? Number(settings.uiZoom) || 1 : 1;
  useEffect(() => {
    app.setZoom(uiZoom).catch(() => {});
  }, [uiZoom]);

  // Folders dropped on the window open (or are scanned for repositories).
  const openOrScanRef = useRef(null);
  openOrScanRef.current = openOrScan;
  useEffect(() => on('drop:paths', (paths) => paths && paths[0] && openOrScanRef.current && openOrScanRef.current(paths[0])), []);

  const avatarsOn = settings ? settings.avatars !== false : true;
  useEffect(() => {
    if (!avatarsOn) clearAvatars();
  }, [avatarsOn]);

  // ---------------------------------------------------------------- back / forward
  const activeRoot = settings && settings.activeTab && settings.tabs.includes(settings.activeTab) ? settings.activeTab : null;
  const repoStatus = useRepoStatus(activeRoot);
  useTerminals();
  const navHist = useRef({ list: [], i: -1, moving: false });
  const [, bumpNav] = useState(0);
  const locView = settings ? settings.view : null;
  const locTab = settings ? settings.activeTab : null;
  useEffect(() => {
    if (!locView) return;
    const h = navHist.current;
    if (h.moving) {
      h.moving = false;
      return;
    }
    const cur = h.list[h.i];
    if (cur && cur.view === locView && (locView !== 'repo' || cur.tab === locTab)) return;
    h.list = [...h.list.slice(0, h.i + 1), { view: locView, tab: locTab }].slice(-60);
    h.i = h.list.length - 1;
    bumpNav((n) => n + 1);
  }, [locView, locTab]);
  const goNav = useCallback(
    (d) => {
      const h = navHist.current;
      const s = settingsRef.current;
      let j = h.i + d;
      // skip places that are gone (a closed tab)
      while (h.list[j] && h.list[j].view === 'repo' && !s.tabs.includes(h.list[j].tab)) j += d;
      const loc = h.list[j];
      if (!loc) return;
      h.i = j;
      h.moving = true;
      update(loc.view === 'repo' ? { view: 'repo', activeTab: loc.tab } : { view: loc.view });
      bumpNav((n) => n + 1);
    },
    [update],
  );
  useEffect(() => {
    const onKey = (e) => {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const back = IS_MAC ? e.metaKey && !e.shiftKey && !e.altKey && e.key === '[' : e.altKey && e.key === 'ArrowLeft';
      const fwd = IS_MAC ? e.metaKey && !e.shiftKey && !e.altKey && e.key === ']' : e.altKey && e.key === 'ArrowRight';
      if (!back && !fwd) return;
      e.preventDefault();
      goNav(back ? -1 : 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goNav]);

  if (!settings) return <div className="app" />;
  const view = settings.view;
  const active = settings.activeTab && settings.tabs.includes(settings.activeTab) ? settings.activeTab : null;

  // Badge: pull requests waiting on you (review requested, failing, changes requested).
  const snoozed = (settings.launchpad && settings.launchpad.snoozed) || {};
  const now = Date.now();
  const lpBadge = lp.data
    ? lp.data.prs.filter(
        (p) =>
          !(Object.prototype.hasOwnProperty.call(snoozed, p.id) && (snoozed[p.id] === 0 || snoozed[p.id] > now)) &&
          (p.roles.includes('reviewer') || p.status.tone === 'danger' || p.status.tone === 'warn'),
      ).length
    : 0;

  // Back and forward through the views and repositories you've looked at.
  const hist = navHist.current;
  const history = {
    canBack: hist.i > 0,
    canForward: hist.i < hist.list.length - 1,
    back: () => goNav(-1),
    forward: () => goNav(1),
  };

  const status = repoStatus;
  const account = gh && gh.signedIn && gh.user ? { label: `GitHub: @${gh.user.login}`, short: gh.user.login, avatarUrl: gh.user.avatarUrl } : null;
  const sideWidth = Math.max(170, Math.min(520, Number(settings.sidebarWidth) || 240));
  const terminalOn = !!(active && termState(active).open);
  const layout = [
    { id: 'side', icon: 'layoutSidebarLeft', label: settings.sidebarCollapsed ? 'Show side bar' : 'Hide side bar', hint: `${MOD}B`, on: !settings.sidebarCollapsed, onClick: () => update({ sidebarCollapsed: !settingsRef.current.sidebarCollapsed }) },
    { id: 'term', icon: 'layoutPanel', label: 'Toggle terminal', hint: '⌃`', on: terminalOn, disabled: view !== 'repo', onClick: () => bus.emit('menu', 'toggle-terminal') },
    { id: 'panel', icon: 'layoutSidebarRight', label: settings.panelCollapsed ? 'Show details' : 'Hide details', hint: `⇧${MOD}J`, on: !settings.panelCollapsed, disabled: view !== 'repo', onClick: () => update({ panelCollapsed: !settingsRef.current.panelCollapsed }) },
  ];
  const ccTitle = view === 'repo' && active ? basename(active) : view === 'launchpad' ? 'Radar' : 'Repositories';
  const ccDetail = view === 'repo' && status ? status.branch || (status.head ? `detached at ${status.head.slice(0, 7)}` : null) : null;

  const activity = <ActivityStrip view={view} hasRepo={!!active} lpBadge={lpBadge} onView={setView} />;
  const repoTabs = (
    <RepoTabs
      tabs={settings.tabs}
      active={view === 'repo' ? active : null}
      favorites={settings.favorites || []}
      onSelect={(t) => update({ activeTab: t, view: 'repo' })}
      onClose={closeTab}
      onReorder={reorder}
      onTabMenu={tabMenu}
      plusRef={plusRef}
      onPlus={() => (chooser ? setChooser(null) : openChooser())}
      chooserOpen={!!chooser}
    />
  );
  const repoSide = (
    <>
      {activity}
      <SideTitle
        title={active ? basename(active) : 'Repository'}
        actions={[
          { label: 'New branch…', icon: 'plus', onClick: () => bus.emit('menu', 'branch') },
          { label: 'Fetch', icon: 'refresh', onClick: () => bus.emit('menu', 'fetch') },
        ]}
      />
    </>
  );

  return (
    <div className={`app vs${IS_MAC ? ' mac' : ' framed'}`}>
      <TopBar
        title={ccTitle}
        detail={ccDetail}
        nav={history}
        layout={layout}
        account={account}
        onCommand={() => setPalette(true)}
        onAccount={() => setPrefs('github')}
        onSettings={() => setPrefs('general')}
      />
      <div className="workbench">
        {/* The repository stays mounted while you look at other views, so its state is kept. */}
        {active && (
          <div className="view-pane" style={view === 'repo' && !(lic && lic.locked) ? undefined : { display: 'none' }}>
            <RepoView
              key={active}
              root={active}
              settings={settings}
              updateSettings={update}
              onCloseTab={() => closeTab(active)}
              onOpenPath={openPath}
              onShowRepos={() => setView('repositories')}
              onOpenDialog={openDialog}
              sideTop={view === 'repo' ? repoSide : null}
              tabs={view === 'repo' ? repoTabs : null}
            />
          </div>
        )}
        {(view !== 'repo' || (lic && lic.locked)) && (
          <div className="repo-main">
            {!settings.sidebarCollapsed && (
              <div className="card side-card" style={{ width: sideWidth }}>
                {activity}
                {view === 'launchpad' ? (
                  <SideTitle title="Radar" actions={[{ label: 'Refresh', icon: 'refresh', onClick: refreshLaunchpad }]} />
                ) : (
                  <SideTitle
                    title="Repositories"
                    actions={[
                      { label: 'Open a repository…', icon: 'folder', onClick: openDialog },
                      { label: 'Clone…', icon: 'download', onClick: cloneDialog },
                    ]}
                  />
                )}
                <QuickList settings={settings} active={active} onOpen={openPath} onClose={closeTab} />
              </div>
            )}
            <div className="center card main-card">
              {repoTabs}
              {lic && lic.locked ? (
                <TrialEnded lic={lic} onEnterKey={() => setPrefs('licence')} />
              ) : (
                <div className="app-body">
                  {view === 'launchpad' && (
                    <Launchpad settings={settings} update={update} gh={gh} onOpenPath={openPath} onSignIn={() => setPrefs('github')} lp={lp} onRefresh={refreshLaunchpad} />
                  )}
                  {view === 'repositories' && (
                    <Home
                      settings={settings}
                      update={update}
                      home={home}
                      onOpenPath={openPath}
                      onOpenDialog={openDialog}
                      onClone={cloneDialog}
                      onInit={initDialog}
                      onScan={() => setScan({})}
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      <StatusBar
        root={active}
        view={view}
        status={status}
        account={account}
        version={version}
        onRepoMenu={() => setView('repo')}
        onAccount={() => setPrefs('github')}
      />
      {chooser && (
        <Popover anchor={chooser} onClose={() => setChooser(null)} ignore={plusRef.current} className="picker-pop" width={360}>
          <RepoChooser
            settings={settings}
            current={null}
            placeholder="Open a repository…"
            onPick={(p) => {
              setChooser(null);
              openPath(p);
            }}
            footer={[
              { label: 'Open folder…', icon: 'folder', onClick: () => (setChooser(null), openDialog()) },
              { label: 'Clone…', icon: 'download', onClick: () => (setChooser(null), cloneDialog()) },
              { label: 'Scan folder for repositories…', icon: 'search', onClick: () => (setChooser(null), setScan({})) },
              { label: 'View all repositories', icon: 'list', onClick: () => (setChooser(null), setView('repositories')) },
            ]}
          />
        </Popover>
      )}
      {prefs && <Preferences settings={settings} update={update} gh={gh} onGhChanged={loadGh} initialSection={prefs} onClose={() => setPrefs(null)} />}
      {palette && <Palette settings={settings} nav={nav} onClose={() => setPalette(false)} />}
      {scan && (
        <ScanDialog
          settings={settings}
          update={update}
          home={home}
          initialDir={scan.dir}
          onClose={() => setScan(null)}
          onAdded={(n) => {
            if (n) ui.toast(`Added ${n} repositor${n === 1 ? 'y' : 'ies'}`, { kind: 'success' });
            setView('repositories');
          }}
        />
      )}
      <UiHost />
    </div>
  );
}
