import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { git, app, on, bus, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { basename } from '../lib/format.js';
import { radarNeeds } from '../lib/library.js';
import { Icon, Picture } from './common.jsx';
import { Popover, SearchList } from './Dropdown.jsx';
import RepoView, { forgetRepo } from './RepoView.jsx';
import { SideTitle, sideWidthOf } from './Frame.jsx';
import KeyList from './KeyList.jsx';
import UiHost, { forgetAccountRepos } from './UiHost.jsx';
import Home from './Home.jsx';
import Launchpad from './Launchpad.jsx';
import Preferences from './Preferences.jsx';
import Palette from './Palette.jsx';
import { scrollBehavior } from '../lib/motion.js';
import ScanDialog from './ScanDialog.jsx';
import RepoChooser from './RepoChooser.jsx';
import { setAvatars, clearAvatars } from '../avatars.js';
import { disposeRoot as disposeTerminals } from '../terminals.js';
import { useTerminals } from './TerminalPanel.jsx';
import { applyTheme, resolveTheme, lookMigration } from '../theme.js';
import { useRepoStatus } from '../status.js';
import { installPointerDrag } from '../lib/pointerDrag.js';
import { isMac, keys, revealLabel, terminalLabel, inBrackets } from '../platform.js';
import { current } from '../current.js';
import { startJob, useJobs } from '../jobs.js';
import { useShortcuts } from '../shortcutStore.js';
import { useGitLog, lastAction, mainCommand, commandLine } from '../gitLog.js';
import GitOutput, { toneOf, toneIcon, when, took } from './GitOutput.jsx';

// ------------------------------------------------------------------ VS Code-style shell
// A title bar with a command centre, cards for the side bar, the main view
// and the details, and a status bar along the bottom (docs/DESIGN.md).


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

// No layout toggles here: Details is in the repository's own bar, Terminal in the
// status bar, and the side bar is always shown.
function TopBar({ title, detail, nav, account, onCommand, onAccount, onSettings }) {
  return (
    <header className="topbar">
      <div className="topbar-side left">
        {isMac && <WindowControls />}
        <BarBtn icon="arrowLeft" label="Back" hint={keys(isMac ? '⌘[' : '⌥←')} disabled={!nav.canBack} onClick={nav.back} />
        <BarBtn icon="arrowRight" label="Forward" hint={keys(isMac ? '⌘]' : '⌥→')} disabled={!nav.canForward} onClick={nav.forward} />
      </div>
      <button className="command-center" onClick={onCommand} title={`Search commands, repositories and branches${inBrackets('⌘P')}`}>
        <Icon name="search" size={13} />
        <span className="cc-title">{title}</span>
        {detail && <span className="cc-detail">{detail}</span>}
        {keys('⌘P') && <kbd className="cc-key">{keys('⌘P')}</kbd>}
      </button>
      <div className="topbar-side right">
        <BarBtn label={account ? account.label : 'Accounts'} onClick={onAccount} className="bar-account">
          {account && account.avatarUrl ? <Picture className="bar-avatar" src={account.avatarUrl} size={18} now /> : <Icon name="user" size={16} />}
        </BarBtn>
        <BarBtn icon="gear" label="Settings" hint={keys('⌘,')} onClick={onSettings} />
      </div>
    </header>
  );
}

// The view switcher at the top of the side card (VS Code's activity bar, placed on top).
function ActivityStrip({ view, hasRepo, needs, onView }) {
  const items = [
    { id: 'repositories', icon: 'list', label: 'Repositories', hint: keys('⌥⌘1') },
    { id: 'launchpad', icon: 'radar', label: 'Radar', hint: keys('⌥⌘2'), sub: needs.text || 'pull requests, issues and uncommitted work', badge: needs.count },
    { id: 'repo', icon: 'branch', label: 'Graph', hint: keys('⌥⌘3'), disabled: !hasRepo },
  ];
  return (
    <div
      className="activity"
      role="tablist"
      aria-label="Views"
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (!step || e.altKey || e.metaKey) return;
        e.preventDefault();
        const all = [...e.currentTarget.querySelectorAll('button:not(:disabled)')];
        const to = all[(all.indexOf(document.activeElement) + step + all.length) % all.length];
        if (to) to.focus();
      }}
    >
      {items.map((it) => (
        <button
          key={it.id}
          role="tab"
          aria-selected={view === it.id}
          aria-label={it.badge ? `${it.label}, ${it.sub}` : it.label}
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

function StatusItem({ icon, children, title, onClick, tone, spin, className = '', ...rest }) {
  return (
    <button className={`sb-it${tone ? ` ${tone}` : ''}${onClick ? '' : ' static'}${className ? ` ${className}` : ''}`} title={title} onClick={onClick} tabIndex={onClick ? 0 : -1} {...rest}>
      {icon && <Icon name={icon} size={13} className={spin ? 'spin' : ''} />}
      {children}
    </button>
  );
}

// Along the bottom, like VS Code's: the branch and its sync state, work running in
// the background and the last thing git did on the left; an update, the
// terminal, your account and Burl itself on the right.
function StatusBar({ root, view, status, account, onRepoMenu, onAccount, version, update, onUpdate, onGitOutput }) {
  const s = status;
  const send = (id) => () => bus.emit('menu', id);
  const repoView = view === 'repo' && root && s;
  const jobs = useJobs();
  const log = useGitLog();
  const last = lastAction(log, repoView ? root : null);
  const lastTone = last && toneOf(last);
  const openOutput = (e) => onGitOutput(e.currentTarget.getBoundingClientRect());
  return (
    <footer className="statusbar">
      <div className="sbar-side">
        {repoView ? (
          <>
            <StatusItem icon="branch" title="Switch branch" onClick={() => bus.emit('open-branch-picker')}>
              {s.where}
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
        {jobs.length > 0 && (
          <StatusItem icon="sync" spin className="sb-jobs" data-git-output title={`${jobs.map((j) => j.label).join('\n')}\n\nClick to see git’s output`} onClick={openOutput}>
            {jobs[0].label}
            {jobs.length > 1 ? ` and ${jobs.length - 1} more` : ''}…
          </StatusItem>
        )}
        {last && (
          <StatusItem
            icon={toneIcon[lastTone]}
            tone={lastTone === 'ok' ? 'faint' : lastTone}
            className="sb-git"
            data-git-output
            title={`${last.ok ? 'Finished' : 'Failed'} ${when(last.at)}, in ${took(last.ms)}${last.error ? `: ${last.error}` : ''}\nClick to see what git printed`}
            onClick={openOutput}
          >
            <span className="sb-git-cmd">{commandLine(mainCommand(last))}</span>
          </StatusItem>
        )}
      </div>
      <div className="sbar-side right">
        {update && (
          <StatusItem icon="download" tone="accent" title={`Burl ${update.version} is available (you have ${update.current}). Click to see what’s new and install it.`} onClick={onUpdate}>
            Update to {update.version}
          </StatusItem>
        )}
        {repoView && (
          <StatusItem icon="terminal" title={`Toggle terminal${inBrackets('⌃`')}`} onClick={send('toggle-terminal')}>
            Terminal
          </StatusItem>
        )}
        <StatusItem icon="user" title="Accounts" onClick={onAccount}>
          {account ? account.short : 'Add an account'}
        </StatusItem>
        <StatusItem icon="heart" title="Burl is free and open source. Sponsor it on GitHub" onClick={() => app.openExternal('https://github.com/sponsors/vadimegorov13')}>
          Burl {version}
        </StatusItem>
      </div>
    </footer>
  );
}

// ------------------------------------------------------------------ tabs (repositories only)

// Where the strip was scrolled. The strip is drawn again with each view and
// repository, and starts from here so it doesn't jump or slide.
const tabStrip = { left: 0, keys: false };

function RepoTabs({ tabs, active, favorites, onSelect, onClose, onReorder, onTabMenu, plusRef, onPlus, chooserOpen }) {
  const scroller = useRef(null);
  const listBtn = useRef(null);
  const [drop, setDrop] = useState(null); // insertion index 0..tabs.length while dragging
  const [dragging, setDragging] = useState(null);
  const [edges, setEdges] = useState({ left: false, right: false, over: false });
  const [listAnchor, setListAnchor] = useState(null);

  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    const over = el.scrollWidth > el.clientWidth + 1;
    setEdges((e) => (e.left === left && e.right === right && e.over === over ? e : { left, right, over }));
  }, []);

  // The active tab is shown whole, clear of the arrow and the fade at either end
  // (the first and last tabs go right to their end of the strip).
  const reveal = useCallback((smooth) => {
    const strip = scroller.current;
    const el = strip && strip.querySelector('.tab.active');
    if (!el) return;
    const s = strip.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const x0 = r.left - s.left + strip.scrollLeft;
    const x1 = x0 + r.width;
    const pad = 40;
    const padLeft = x0 < 1 ? 0 : pad;
    const padRight = x1 > strip.scrollWidth - 1 ? 0 : pad;
    let to = strip.scrollLeft;
    if (x0 - padLeft < to) to = x0 - padLeft;
    else if (x1 + padRight > to + strip.clientWidth) to = x1 + padRight - strip.clientWidth;
    to = Math.max(0, Math.min(strip.scrollWidth - strip.clientWidth, Math.round(to)));
    if (Math.abs(to - strip.scrollLeft) < 1) return;
    if (smooth) strip.scrollTo({ left: to, behavior: scrollBehavior() });
    else strip.scrollLeft = to;
  }, []);

  // Measured before the first paint, so the arrows and the list button don't pop in. When
  // the strip changes size (the window, the list button coming or going) the active tab
  // is put back in view before that paint too.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return undefined;
    measure();
    const ro = new ResizeObserver(() => {
      reveal(false);
      measure();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, reveal, tabs.length]);

  // keep the active tab in view: at once when the strip is drawn, smoothly after that
  const shown = useRef(false);
  useLayoutEffect(() => {
    const strip = scroller.current;
    if (!strip) return undefined;
    const first = !shown.current;
    shown.current = true;
    if (first) strip.scrollLeft = tabStrip.left;
    // a tab opened from the keyboard: stay in the strip, so the next arrow goes on
    if (first && tabStrip.keys) {
      strip.dataset.keys = '';
      strip.focus({ preventScroll: true });
    }
    tabStrip.keys = false;
    reveal(!first);
    measure();
    if (first) return undefined;
    const t = setTimeout(measure, 300);
    return () => clearTimeout(t);
  }, [active, tabs.length, measure, reveal]);

  const scrollBy = (dx) => scroller.current && scroller.current.scrollBy({ left: dx, behavior: scrollBehavior() });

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

  // Drag a tab along the strip to reorder. Plain mouse events (lib/pointerDrag.js):
  // HTML5 drops never arrive in Burl's window (docs/DRAG_AND_DROP.md, section 1).
  const live = useRef({});
  live.current = { tabs, onReorder, edgeScroll };
  useEffect(() => {
    const el = scroller.current;
    if (!el) return undefined;
    const indexAt = (tabEl, x) => {
      const r = tabEl.getBoundingClientRect();
      const i = live.current.tabs.indexOf(tabEl.getAttribute('data-drag'));
      return x < r.left + r.width / 2 ? i : i + 1;
    };
    const end = () => {
      setDragging(null);
      setDrop(null);
    };
    return installPointerDrag(el, {
      bodyClass: 'tab-dragging',
      source: (tabEl) => {
        const t = tabEl.getAttribute('data-drag');
        if (!live.current.tabs.includes(t)) return null;
        setDragging(t);
        return { data: t, label: basename(t) };
      },
      target: (hitEl, t, point) => {
        live.current.edgeScroll(point.x);
        let idx = null;
        if (hitEl.classList.contains('tab')) idx = indexAt(hitEl, point.x);
        else if (hitEl === el) {
          const last = el.querySelector('.tab:last-of-type');
          if (last && point.x > last.getBoundingClientRect().right) idx = live.current.tabs.length;
        }
        if (idx == null) return null;
        setDrop(idx);
        return { data: idx, hint: null };
      },
      drop: (t, idx) => {
        const from = live.current.tabs.indexOf(t);
        const to = from < idx ? idx - 1 : idx;
        if (from >= 0 && to !== from) live.current.onReorder(from, to);
        end();
      },
      cancel: end,
    });
  }, []);

  return (
    <div className="rtabs">
      <div className={`tabs-wrap${edges.left ? ' fade-left' : ''}${edges.right ? ' fade-right' : ''}`}>
        {edges.left && (
          <button
            className="tabs-arrow left"
            onClick={() => scrollBy(-260)}
            title="Scroll tabs left"
          >
            <Icon name="chevronRight" size={13} style={{ transform: 'rotate(180deg)' }} />
          </button>
        )}
        <KeyList
          role="tablist"
          horizontal
          label="Open repositories"
          className="tabs"
          innerRef={scroller}
          onScroll={(e) => {
            tabStrip.left = e.currentTarget.scrollLeft;
            measure();
          }}
          onWheel={onWheel}
        >
          {tabs.map((t, i) => (
            <div
              key={t}
              role="tab"
              aria-selected={t === active}
              data-key={t}
              data-name={basename(t)}
              className={`tab${t === active ? ' active' : ''}${dragging === t ? ' dragging' : ''}`}
              title={t}
              data-drag={t}
              onClick={() => {
                const strip = scroller.current;
                tabStrip.keys = document.activeElement === strip && 'keys' in strip.dataset;
                onSelect(t);
              }}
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
                title={`Close tab${inBrackets('⌘W')}`}
              >
                <Icon name="x" size={11} />
              </button>
            </div>
          ))}
        </KeyList>
        {edges.right && (
          <button
            className="tabs-arrow right"
            onClick={() => scrollBy(260)}
            title="Scroll tabs right"
          >
            <Icon name="chevronRight" size={13} />
          </button>
        )}
      </div>
      <button ref={plusRef} className={`tab-new${chooserOpen ? ' on' : ''}`} onClick={onPlus} title={`Open a repository in a new tab${inBrackets('⌘T')}`}>
        <Icon name="plus" size={14} />
        {tabs.length === 0 && <span>Open a repository</span>}
      </button>
      {(edges.over || tabs.length > 6) && (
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
  useShortcuts(); // a changed shortcut redraws every hint
  const [settings, setSettings] = useState(null);
  const [home, setHome] = useState('');
  const [accounts, setAccounts] = useState(null);
  const [prefs, setPrefs] = useState(null);
  const [gitOut, setGitOut] = useState(null); // where Git Output opens from
  const [updateInfo, setUpdateInfo] = useState(null); // an update found and not installed yet
  const closeGitOutput = useCallback(() => setGitOut(null), []);
  const openGitOutput = useCallback(() => {
    const bar = document.querySelector('.statusbar .sbar-side');
    const r = bar ? bar.getBoundingClientRect() : { left: 8, right: 300, top: window.innerHeight - 30, bottom: window.innerHeight - 4 };
    setGitOut((open) => (open ? null : r));
  }, []);
  const [palette, setPalette] = useState(false);
  const [scan, setScan] = useState(null);
  const [chooser, setChooser] = useState(null); // anchor rect while the + chooser is open
  const [lp, setLp] = useState({ data: null, loading: false, error: null });
  const settingsRef = useRef(null);
  const accountsRef = useRef(null);
  const plusRef = useRef(null);
  const saveTimer = useRef(null);
  const pending = useRef({});
  const [version, setVersion] = useState('');
  useEffect(() => {
    app.appInfo().then((i) => setVersion(i.version)).catch(() => {});
  }, []);

  const loadAccounts = useCallback(
    () =>
      app
        .accounts()
        .then((s) => ((accountsRef.current = s), setAccounts(s)))
        .catch(() => setAccounts({ accounts: [] })),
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
    loadAccounts();
    return on('accounts:changed', () => {
      loadAccounts();
      clearAvatars();
      forgetAccountRepos();
    });
  }, [loadAccounts]);

  // Launchpad data lives here so the rail badge stays current.
  const refreshLaunchpad = useCallback(async () => {
    if (!accountsRef.current || !accountsRef.current.accounts.length) return;
    setLp((s) => ({ ...s, loading: true }));
    const job = startJob('Refreshing Radar');
    try {
      const data = await app.radar();
      setLp({ data, loading: false, error: null });
    } catch (e) {
      setLp((s) => ({ ...s, loading: false, error: e }));
    }
    job.done();
  }, []);
  const accountKey = accounts ? accounts.accounts.map((a) => a.id).join(',') : '';
  useEffect(() => {
    if (!accountKey) {
      setLp({ data: null, loading: false, error: null });
      return undefined;
    }
    refreshLaunchpad();
    const t = setInterval(refreshLaunchpad, 10 * 60e3);
    return () => clearInterval(t);
  }, [accountKey, refreshLaunchpad]);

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

  const cloneTo = useCallback(async function clone(v) {
    const prog = ui.progress(`Cloning ${v.name}…`);
    current.asking = { repo: v.name, doing: 'clone' };
    const off = on('git:progress', (line) => prog.update(line));
    try {
      const dest = await git.clone(v.url, v.dest);
      prog.done(`Cloned ${v.name}`);
      openPath(dest);
    } catch (e) {
      prog.close();
      ui.error('Clone failed', e, { remote: v.url, retry: () => clone(v) });
    } finally {
      current.asking = null;
      off();
    }
  }, [openPath]);

  const cloneDialog = useCallback(async () => {
    const recent = settingsRef.current?.recent || [];
    const { parent, sep } = await app.pathParts(recent.length ? recent[0].path : `${home}/Documents/x`);
    const v = await ui.clone({ defaultParent: parent, sep, accounts: !!accountsRef.current?.accounts.length });
    if (v) cloneTo(v);
  }, [home, cloneTo]);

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
      forgetRepo(t);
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
      const shown = s.view === 'repo' && s.activeTab === t && current.repo && current.repo.root === t;
      const id = await popupMenu([
        { id: 'close', label: 'Close tab', hint: '⌘W' },
        { id: 'others', label: 'Close other tabs', enabled: s.tabs.length > 1 },
        { type: 'separator' },
        { id: 'fav', label: fav ? 'Remove from favorites' : 'Add to favorites', icon: 'star' },
        { type: 'separator' },
        { id: 'finder', label: revealLabel(), icon: 'folder', hint: shown ? '⌥⌘F' : undefined },
        { id: 'terminal', label: terminalLabel(), icon: 'terminal', hint: shown ? '⌥⌘T' : undefined },
        { id: 'editor', label: 'Open in Editor', icon: 'code', hint: shown ? '⇧⌘E' : undefined },
        { id: 'copy', label: 'Copy path', icon: 'copy' },
        ...(shown ? [{ type: 'separator' }, { id: 'remote', label: 'Add remote…', icon: 'cloud' }] : []),
      ]);
      if (id === 'close') closeTab(t);
      if (id === 'others') {
        s.tabs.filter((x) => x !== t).forEach((x) => (disposeTerminals(x), forgetRepo(x)));
        update({ tabs: [t], activeTab: t, view: 'repo' });
      }
      if (id === 'fav') update({ favorites: fav ? s.favorites.filter((x) => x !== t) : [...(s.favorites || []), t] });
      if (id === 'finder') app.reveal(t);
      if (id === 'terminal') app.openTerminal(t);
      if (id === 'editor') {
        if (shown) bus.emit('open-editor');
        else app.openInEditor(t).then((r) => r === 'choose' && ui.toast('Choose an editor in Settings › General first.')).catch(() => {});
      }
      if (id === 'copy') app.copy(t).then(() => ui.toast('Path copied'));
      if (id === 'remote' && current.repo && current.repo.actions) current.repo.actions.addRemote();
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
      prefs: (section = 'last') => setPrefs(section),
      scan: () => setScan({}),
      gitOutput: openGitOutput,
      // checkUpdates is declared further down and never changes; this runs after it exists
      checkUpdates: () => checkUpdates(true),
    }),
    [openPath, openDialog, cloneDialog, initDialog, setView, openGitOutput], // eslint-disable-line react-hooks/exhaustive-deps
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
          return setPrefs('last');
        case 'shortcuts':
          return setPrefs('shortcuts');
        case 'check-updates':
          return checkUpdates(true);
        case 'git-output':
          return openGitOutput();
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
          return app.windowAction('close');
        default:
          if (s.view === 'repo') bus.emit('menu', id);
      }
    });
    const offAsk = on('askpass:request', async ({ id, prompt, accounts: choices }) => {
      const value = await ui.askpass(prompt, choices, current.asking);
      window.burl.askpassReply(id, value);
    });
    const offAvatars = on('avatars:update', setAvatars);
    const offSettings = bus.on('open-settings', (section) => setPrefs(section || 'last'));
    return () => {
      offSettings();
      offMenu();
      offAsk();
      offAvatars();
    };
  }, [openDialog, cloneDialog, initDialog, closeTab, update, openPath, openChooser, setView]);

  // Updates: once a day when allowed, and on request (Burl › Check for Updates…).
  const checkUpdates = useCallback(async (interactive) => {
    try {
      const r = await app.checkForUpdates();
      if (r.disabled) {
        if (interactive) ui.toast(r.message);
        return;
      }
      if (!r.available) {
        setUpdateInfo(null);
        if (interactive) ui.toast(`Burl ${r.current} is the latest version.`, { kind: 'success' });
        return;
      }
      // Found by the daily check: a notice in the status bar, not a dialog in your way.
      setUpdateInfo({ version: r.version, current: r.current });
      if (!interactive) return;
      const c = await ui.choose({
        title: `Burl ${r.version} is available`,
        noCancel: true,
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
      const back = isMac ? e.metaKey && !e.shiftKey && !e.altKey && e.key === '[' : e.altKey && e.key === 'ArrowLeft';
      const fwd = isMac ? e.metaKey && !e.shiftKey && !e.altKey && e.key === ']' : e.altKey && e.key === 'ArrowRight';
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

  // Radar's badge: the pull requests that need you, and why (lib/library.js).
  const needs = radarNeeds(lp.data ? lp.data.prs : [], settings.launchpad && settings.launchpad.snoozed);

  // Back and forward through the views and repositories you've looked at.
  const hist = navHist.current;
  const history = {
    canBack: hist.i > 0,
    canForward: hist.i < hist.list.length - 1,
    back: () => goNav(-1),
    forward: () => goNav(1),
  };

  const status = repoStatus;
  const accountList = (accounts && accounts.accounts) || [];
  const firstAccount = accountList[0];
  const account = firstAccount
    ? {
        label: accountList.length > 1 ? `Accounts: ${accountList.length} signed in` : `@${firstAccount.login} on ${firstAccount.site || firstAccount.host}`,
        short: accountList.length > 1 ? `${firstAccount.login} +${accountList.length - 1}` : firstAccount.login,
        avatarUrl: firstAccount.avatarUrl,
      }
    : null;
  const sideWidth = sideWidthOf(settings);
  const setSideWidth = (w) => update({ sidebarWidth: w });
  const ccTitle = view === 'repo' && active ? basename(active) : view === 'launchpad' ? 'Radar' : 'Repositories';
  const ccDetail = view === 'repo' && status && (status.branch || status.head) ? status.where : null;

  const activity = <ActivityStrip view={view} hasRepo={!!active} needs={needs} onView={setView} />;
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
  // The repository's name is on its tab; the side card lists its branches.
  const repoSide = (
    <>
      {activity}
      <SideTitle
        title="Branches"
        actions={[
          { label: 'New branch…', icon: 'plus', hint: keys('⌘B'), onClick: () => bus.emit('menu', 'branch') },
          { label: 'Fetch', icon: 'refresh', hint: keys('⇧⌘F'), onClick: () => bus.emit('menu', 'fetch') },
        ]}
      />
    </>
  );

  return (
    <div className={`app vs${isMac ? ' mac' : ' framed'}`}>
      <TopBar
        title={ccTitle}
        detail={ccDetail}
        nav={history}
        account={account}
        onCommand={() => setPalette(true)}
        onAccount={() => setPrefs('accounts')}
        onSettings={() => setPrefs('last')}
      />
      <div className="workbench">
        {/* The repository stays mounted while you look at other views, so its state is kept. */}
        {active && (
          <div className="view-pane" style={view === 'repo' ? undefined : { display: 'none' }}>
            <RepoView
              key={active}
              root={active}
              settings={settings}
              updateSettings={update}
              onCloseTab={() => closeTab(active)}
              onOpenPath={openPath}
              sideTop={view === 'repo' ? repoSide : null}
              tabs={view === 'repo' ? repoTabs : null}
            />
          </div>
        )}
        {view === 'launchpad' && (
          <div className="view-pane">
            <Launchpad
              settings={settings}
              update={update}
              accounts={accounts}
              onOpenPath={openPath}
              onSignIn={() => setPrefs('accounts')}
              lp={lp}
              onRefresh={refreshLaunchpad}
              sideTop={activity}
              tabs={repoTabs}
              sideWidth={sideWidth}
              onSideWidth={setSideWidth}
            />
          </div>
        )}
        {view === 'repositories' && (
          <div className="view-pane">
            <Home
              settings={settings}
              update={update}
              home={home}
              onOpenPath={openPath}
              onOpenDialog={openDialog}
              onClone={cloneDialog}
              onInit={initDialog}
              onScan={() => setScan({})}
              onSignIn={accounts && !accountList.length ? () => setPrefs('accounts') : null}
              sideTop={activity}
              tabs={repoTabs}
              sideWidth={sideWidth}
              onSideWidth={setSideWidth}
            />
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
        onAccount={() => setPrefs('accounts')}
        update={updateInfo}
        onUpdate={() => checkUpdates(true)}
        onGitOutput={(r) => setGitOut((open) => (open ? null : r))}
      />
      {gitOut && <GitOutput anchor={gitOut} root={view === 'repo' ? active : null} onClose={closeGitOutput} />}
      {chooser && (
        <Popover anchor={chooser} onClose={() => setChooser(null)} ignore={plusRef.current} className="picker-pop" width={360}>
          <RepoChooser
            settings={settings}
            current={view === 'repo' ? active : null}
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
      {prefs && <Preferences settings={settings} update={update} accounts={accounts} onAccountsChanged={loadAccounts} initialSection={prefs} onColumns={active ? () => (setPrefs(null), setView('repo'), setTimeout(() => bus.emit('graph-columns'), 60)) : null} onClose={() => setPrefs(null)} />}
      {palette && <Palette settings={settings} update={update} nav={nav} onClose={() => setPalette(false)} />}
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
