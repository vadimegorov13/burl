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
import { disposeRoot as disposeTerminals } from '../terminals.js';
import { applyTheme, resolveTheme } from '../theme.js';

// ------------------------------------------------------------------ left rail

function RailBtn({ icon, label, hint, active, badge, onClick, children }) {
  return (
    <button className={`rail-btn${active ? ' on' : ''}`} onClick={onClick} aria-label={label}>
      {children || <Icon name={icon} size={19} />}
      {badge ? <span className="rail-badge">{badge > 99 ? '99+' : badge}</span> : null}
      <span className="rail-tip">
        {label}
        {hint && <small>{hint}</small>}
      </span>
    </button>
  );
}

// macOS-style window buttons, stacked vertically at the top of the rail.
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

function Rail({ view, hasRepo, activeName, lpBadge, accounts, onView, onPrefs }) {
  const list = (accounts && accounts.accounts) || [];
  const user = list[0];
  return (
    <nav className="rail">
      <WindowControls />
      <div className="rail-nav">
        <RailBtn icon="list" label="Repositories" hint="⌥⌘1" active={view === 'repositories'} onClick={() => onView('repositories')} />
        <RailBtn icon="radar" label="Radar" hint="⌥⌘2 · PRs, issues & uncommitted work" active={view === 'launchpad'} badge={lpBadge} onClick={() => onView('launchpad')} />
        {hasRepo && <RailBtn icon="branch" label="Graph" hint={activeName ? `⌥⌘3 · ${activeName}` : '⌥⌘3'} active={view === 'repo'} onClick={() => onView('repo')} />}
      </div>
      <div className="rail-spacer" />
      <RailBtn label={user ? `@${user.login}` : 'Add an account'} hint={user ? (list.length > 1 ? `Accounts · ${list.length}` : `Account · ${user.site}`) : 'GitHub, GitLab, Bitbucket…'} onClick={() => onPrefs('accounts')}>
        {user && user.avatarUrl ? <img className="rail-avatar" src={user.avatarUrl} alt="" /> : <Icon name="user" size={19} />}
      </RailBtn>
      <RailBtn icon="gear" label="Settings" hint="⌘," onClick={() => onPrefs('general')} />
    </nav>
  );
}

// ------------------------------------------------------------------ tabs (repositories only)

function TitleBar({ tabs, active, favorites, onSelect, onClose, onReorder, onTabMenu, plusRef, onPlus, chooserOpen }) {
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
    <div className="titlebar">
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
  const [accounts, setAccounts] = useState(null);
  const [prefs, setPrefs] = useState(null);
  const [palette, setPalette] = useState(false);
  const [scan, setScan] = useState(null);
  const [chooser, setChooser] = useState(null); // anchor rect while the + chooser is open
  const [lp, setLp] = useState({ data: null, loading: false, error: null });
  const [lic] = useLicence();
  const settingsRef = useRef(null);
  const accountsRef = useRef(null);
  const plusRef = useRef(null);
  const saveTimer = useRef(null);
  const pending = useRef({});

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
    Promise.all([app.getSettings(), app.homeDir()]).then(([s, h]) => {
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
    });
  }, [loadAccounts]);

  // Launchpad data lives here so the rail badge stays current.
  const refreshLaunchpad = useCallback(async () => {
    if (!accountsRef.current || !accountsRef.current.accounts.length) return;
    setLp((s) => ({ ...s, loading: true }));
    try {
      const data = await app.radar();
      setLp({ data, loading: false, error: null });
    } catch (e) {
      setLp((s) => ({ ...s, loading: false, error: e }));
    }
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
    const offAsk = on('askpass:request', async ({ id, prompt, accounts: choices }) => {
      const value = await ui.askpass(prompt, choices);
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

  return (
    <div className="app">
      <Rail
        view={view}
        hasRepo={!!active}
        activeName={active ? basename(active) : ''}
        lpBadge={lpBadge}
        accounts={accounts}
        onView={setView}
        onPrefs={(section) => setPrefs(section)}
      />
      <div className="app-col">
      <TitleBar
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
      <div className="app-main">
        {lic && lic.locked && <TrialEnded lic={lic} onEnterKey={() => setPrefs('licence')} />}
        <div className="app-body" style={lic && lic.locked ? { display: 'none' } : undefined}>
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
                onShowRepos={() => setView('repositories')}
                onOpenDialog={openDialog}
              />
            </div>
          )}
          {view === 'launchpad' && (
            <Launchpad settings={settings} update={update} accounts={accounts} onOpenPath={openPath} onSignIn={() => setPrefs('accounts')} lp={lp} onRefresh={refreshLaunchpad} />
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
      </div>
      </div>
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
      {prefs && <Preferences settings={settings} update={update} accounts={accounts} onAccountsChanged={loadAccounts} initialSection={prefs} onClose={() => setPrefs(null)} />}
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
