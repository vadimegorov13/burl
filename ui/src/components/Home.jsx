import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { app, popupMenu } from '../api.js';
import { refreshSummary, useSummaries } from '../repoSummaries.js';
import { ui } from '../ui.js';
import { basename, laneColor, LANE_COLORS } from '../lib/format.js';
import { runOnRepos, subscribeOps, getOps } from '../repoOps.js';
import { installPointerDrag } from '../lib/pointerDrag.js';
import { columnsFor, countRepos, countWords, folderHints, hasChanges, sortFor, sortsFor, stateWords } from '../lib/library.js';
import { Icon, Spinner } from './common.jsx';
import { Select } from './Dropdown.jsx';
import Frame, { SideTitle, SideSection } from './Frame.jsx';
import KeyList from './KeyList.jsx';
import { isMod, keys, revealLabel, terminalLabel } from '../platform.js';

// Repositories: the collections (All, Open tabs, Favorites, Recently opened and
// your groups) in the side card, the chosen collection's repositories in the
// main card. Drag a repository onto Favorites or a group to add it, along an
// ordered list to reorder it, and drag groups to reorder them. The drags are
// pointer-based (lib/pointerDrag.js): HTML5 drops never reach Burl's window.
const COLOR_NAMES = ['Blue', 'Violet', 'Pink', 'Orange', 'Yellow', 'Green', 'Cyan', 'Red', 'Indigo', 'Lime'];

function tildify(p, home) {
  return home && p.startsWith(home) ? `~${p.slice(home.length)}` : p;
}

const byName = (a, b) => basename(a).localeCompare(basename(b), undefined, { sensitivity: 'base' });

export function RepoStatus({ s }) {
  if (!s) return <Spinner size={12} />;
  if (s.missing) return <span className="rs-chip warn">folder missing</span>;
  if (s.error) return <span className="rs-chip warn" title={s.error}>not a git repo</span>;
  const c = s.counts || {};
  const words = stateWords(s);
  const word = (w) => words.find((x) => x.includes(w));
  return (
    <span className="rs">
      <span className="rs-chip branch" title={s.upstream ? `${s.branch} → ${s.upstream}` : s.branch || ''}>
        <Icon name="branch" size={11} />
        {s.branch || 'detached'}
      </span>
      {(s.ahead > 0 || s.behind > 0) && (
        <span className="rs-chip ab">
          {s.behind > 0 && (
            <span className="ab-down" title={word('to pull')}>
              <Icon name="arrowDown" size={11} />
              {s.behind}
            </span>
          )}
          {s.ahead > 0 && (
            <span className="ab-up" title={word('to push')}>
              <Icon name="arrowUp" size={11} />
              {s.ahead}
            </span>
          )}
        </span>
      )}
      {hasChanges(s) && (
        <span className="rs-chip wip">
          {c.conflicted > 0 && <span className="wip-count del">{word('conflict')}</span>}
          {c.modified > 0 && (
            <span className="wip-count mod" title={word('edited')}>
              <Icon name="edit" size={11} /> {c.modified}
            </span>
          )}
          {c.added > 0 && (
            <span className="wip-count add" title={word('new')}>
              <Icon name="plus" size={11} /> {c.added}
            </span>
          )}
          {c.deleted > 0 && (
            <span className="wip-count del" title={word('deleted')}>
              <Icon name="minus" size={11} /> {c.deleted}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

const OP_TEXT = {
  queued: () => 'Waiting…',
  running: (k) => (k === 'fetch' ? 'Fetching…' : 'Pulling…'),
  ok: (k) => (k === 'fetch' ? 'Fetched' : 'Pulled'),
  error: () => 'Failed',
};

function OpChip({ op }) {
  if (!op) return null;
  return (
    <span className={`rm-op ${op.state}`} title={op.msg || ''}>
      {op.state === 'running' ? (
        <Spinner size={11} />
      ) : op.state === 'ok' ? (
        <Icon name="checkCircle" size={12} />
      ) : op.state === 'error' ? (
        <Icon name="xCircle" size={12} />
      ) : (
        <Icon name="clock" size={12} />
      )}
      {OP_TEXT[op.state](op.kind)}
    </span>
  );
}

// ------------------------------------------------------------------ side card

function CollectionItem({ c, active, onSelect, sum, insert }) {
  const st = countRepos(c.paths, sum);
  const attention = st.pull > 0 || st.changed > 0;
  const words = countWords(st).map((w) => w.text).join(' · ');
  const color = c.group ? laneColor(c.group.color) : null;
  return (
    <div
      role="option"
      aria-selected={active}
      data-key={c.id}
      data-name={c.title}
      className={`hm-coll${active ? ' on' : ''}${c.group ? ' group' : ''}`}
      style={color ? { '--group': color } : undefined}
      onClick={() => onSelect(c.id)}
      onContextMenu={c.onMenu}
      data-drag={c.group ? `group:${c.group.id}` : undefined}
      data-drop={c.acceptsRepos ? `coll:${c.id}` : undefined}
      title={c.group ? 'Drag to reorder · drop repositories here to add them' : c.acceptsRepos ? 'Drop repositories here to add them' : ''}
    >
      {insert && <span className={`hm-insert ${insert}`} />}
      {c.group ? <span className="hm-swatch" style={{ background: color }} /> : <Icon name={c.icon} size={14} className="hm-coll-icon" />}
      <span className="hm-coll-name">{c.title}</span>
      {attention && <span className="hm-attn" role="img" aria-label={words} title={words} />}
      <span className="hm-coll-count">{c.paths.length}</span>
    </div>
  );
}

// ------------------------------------------------------------------ repository row

function GroupCell({ path, memberOf, groups, onOpenGroup, onAddToGroup, onNewGroup }) {
  const pick = async (e) => {
    e.stopPropagation();
    const id = await popupMenu(
      [
        { header: true, label: 'Add to group' },
        ...groups.map((g) => ({ id: g.id, label: g.name, swatch: laneColor(g.color), checked: g.paths.includes(path) })),
        ...(groups.length ? [{ type: 'separator' }] : []),
        { id: '__new', label: 'New group…', icon: 'plus' },
      ],
      e.currentTarget,
    );
    if (id === '__new') onNewGroup([path]);
    else if (id) onAddToGroup(id, [path]);
  };
  if (!memberOf.length) {
    return (
      <div className="hm-groups empty">
        <button className="hm-group-add" onClick={pick} title="Add to a group">
          <Icon name="plus" size={11} /> Add to group
        </button>
      </div>
    );
  }
  return (
    <div className="hm-groups">
      {memberOf.map((g) => (
        <button
          key={g.id}
          className="hm-group-chip"
          style={{ '--group': laneColor(g.color) }}
          title={`Go to “${g.name}”`}
          onClick={(e) => {
            e.stopPropagation();
            onOpenGroup(g.id);
          }}
        >
          <span className="hm-group-dot" />
          {g.name}
        </button>
      ))}
      <button className="hm-group-more" onClick={pick} title="Add to another group">
        <Icon name="plus" size={11} />
      </button>
    </div>
  );
}

const NONE = [];

// Drawn again only when its own repository changed, not with every other row. `on` is
// the same object throughout, so nothing it holds counts as a change.
const RepoRow = memo(function RepoRow({ path, s, op, fav, checked, selecting, home, group: g, groups, memberOf, reorderable, insert, withGroup, withOwner, cls, hint, on }) {
  const { openGroup: onOpenGroup, toggleFav: onToggleFav, check: onCheck, open: onOpen, remove: onRemove, addToGroup: onAddToGroup, newGroup: onNewGroup, removeFromGroup: onRemoveFromGroup } = on;
  const menu = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const id = await popupMenu([
      { id: 'open', label: 'Open', icon: 'external' },
      { id: 'fav', label: fav ? 'Remove from favorites' : 'Add to favorites', icon: 'star' },
      {
        label: 'Add to group',
        icon: 'list',
        submenu: [
          ...groups.map((x) => ({ id: `group:${x.id}`, label: x.name, swatch: laneColor(x.color), checked: x.paths.includes(path) })),
          ...(groups.length ? [{ type: 'separator' }] : []),
          { id: 'newgroup', label: 'New group…', icon: 'plus' },
        ],
      },
      ...(g ? [{ id: 'ungroup', label: `Remove from “${g.name}”` }] : []),
      { type: 'separator' },
      { id: 'fetch', label: 'Fetch', icon: 'fetch' },
      { id: 'pull', label: 'Pull', icon: 'pull' },
      { type: 'separator' },
      { id: 'finder', label: revealLabel(), icon: 'folder' },
      { id: 'terminal', label: terminalLabel(), icon: 'terminal' },
      { id: 'editor', label: 'Open in Editor', icon: 'code' },
      { id: 'copy', label: 'Copy path', icon: 'copy' },
      { type: 'separator' },
      { id: 'forget', label: 'Remove from Burl', danger: true },
    ]);
    if (!id) return;
    if (id === 'open') onOpen(path);
    if (id === 'fav') onToggleFav(path);
    if (id.startsWith('group:')) onAddToGroup(id.slice(6), [path]);
    if (id === 'newgroup') onNewGroup([path]);
    if (id === 'ungroup') onRemoveFromGroup(g.id, path);
    if (id === 'fetch' || id === 'pull') runOnRepos([path], id, { label: basename(path) });
    if (id === 'finder') app.reveal(path);
    if (id === 'terminal') app.openTerminal(path);
    if (id === 'editor') app.openInEditor(path);
    if (id === 'copy') app.copy(path).then(() => ui.toast('Path copied'));
    if (id === 'forget') onRemove([path]);
  };
  const missing = s && (s.missing || s.error);
  return (
    <div
      role="option"
      aria-selected={checked}
      aria-label={[basename(path), hint && `in ${hint}`, fav && 'favorite', s && s.branch, ...stateWords(s)].filter(Boolean).join(', ')}
      data-key={path}
      data-name={basename(path)}
      className={`hm-row${checked ? ' checked' : ''}${missing ? ' missing' : ''}${selecting ? ' selecting' : ''}${cls}`}
      onClick={(e) => {
        if (isMod(e) || e.shiftKey || selecting) return onCheck(path);
        if (!s?.missing) onOpen(path);
      }}
      onContextMenu={menu}
      title={path}
      data-drag={`repo:${path}`}
      data-drop={reorderable ? `row:${path}` : undefined}
    >
      {insert && <span className={`hm-insert ${insert}`} />}
      <label className="hm-check" onClick={(e) => e.stopPropagation()}>
        <input type="checkbox" data-space="" aria-label={`Select ${basename(path)}`} checked={checked} onChange={() => onCheck(path)} />
      </label>
      <div className="hm-name">
        <div className="hm-name-line">
          <b>{basename(path)}</b>
          <button
            className={`hm-star${fav ? ' on' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFav(path);
            }}
            title={fav ? 'Remove from favorites' : 'Add to favorites'}
          >
            <Icon name="star" size={13} />
          </button>
        </div>
        <span className="hm-path">{tildify(path, home)}</span>
      </div>
      {withGroup && (
        <GroupCell
          path={path}
          memberOf={memberOf}
          groups={groups}
          onOpenGroup={onOpenGroup}
          onAddToGroup={onAddToGroup}
          onNewGroup={onNewGroup}
        />
      )}
      {withOwner && <div className="hm-owner">{(s && s.owner) || ''}</div>}
      <div className="hm-status">
        <OpChip op={op} />
        <RepoStatus s={s} />
      </div>
      <div className="hm-end">
        {reorderable && (
          <span className="hm-grip" title="Drag to reorder">
            <Icon name="grip" size={14} />
          </span>
        )}
        <button className="icon-btn hm-more" title="More" onClick={menu}>
          <Icon name="more" size={15} />
        </button>
      </div>
    </div>
  );
});

// ------------------------------------------------------------------ screen

const halfOf = (el, point) => {
  const r = el.getBoundingClientRect();
  return point.y < r.top + r.height / 2 ? 'before' : 'after';
};

/** Nothing in Burl yet: three ways to begin. Each tile is the button, and 1, 2 and 3 press them. */
function FirstRun({ onScan, onOpenDialog, onClone, onInit, onSignIn }) {
  const tiles = [
    { label: 'Find my repositories', text: 'Looks through a folder you choose and adds every repository in it', icon: 'search', go: onScan },
    { label: 'Open one', text: 'A repository in a folder on this computer', icon: 'folder', go: onOpenDialog },
    { label: 'Clone one', text: 'From GitHub, GitLab or any other address', icon: 'download', go: onClone },
  ];
  const live = useRef(tiles);
  live.current = tiles;
  useEffect(() => {
    const onKey = (e) => {
      const t = live.current[Number(e.key) - 1];
      if (!t || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || e.target.closest?.('input, textarea') || document.querySelector('[role="dialog"], .popover')) return;
      e.preventDefault();
      t.go();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="first">
      <h1>Add your first repository</h1>
      <div className="first-tiles">
        {tiles.map((t, i) => (
          <button key={t.label} className="first-tile" aria-keyshortcuts={String(i + 1)} onClick={t.go}>
            <Icon name={t.icon} size={24} />
            <b>{t.label}</b>
            <span>{t.text}</span>
            <kbd>{i + 1}</kbd>
          </button>
        ))}
      </div>
      <p>
        Or drop a folder anywhere in this window, or{' '}
        <button className="link-btn inline" onClick={onInit}>
          create a new repository
        </button>
        .
      </p>
      {onSignIn && (
        <p>
          <button className="link-btn inline" onClick={onSignIn}>
            Add an account
          </button>{' '}
          to see your pull requests in Radar. You can do that later.
        </p>
      )}
    </div>
  );
}

export default function Home({ settings, update, home, onOpenPath, onOpenDialog, onClone, onInit, onScan, onSignIn, sideTop, tabs, sideWidth, onSideWidth }) {
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [ops, setOps] = useState(getOps);
  const [rowInsert, setRowInsert] = useState(null); // { path, pos } while dragging along the list
  const [groupInsert, setGroupInsert] = useState(null); // { id, pos } while dragging a group
  const searchRef = useRef(null);
  const frameRef = useRef(null);

  const favorites = settings.favorites || NONE;
  const groups = settings.groups || NONE;
  const recent = (settings.recent || []).map((r) => r.path);
  const openTabs = settings.tabs || NONE;
  const sort = settings.homeSort || 'manual';

  useEffect(() => subscribeOps(setOps), []);

  const allPaths = useMemo(
    () => [...new Set([...(settings.library || []), ...favorites, ...recent, ...groups.flatMap((g) => g.paths), ...openTabs])],
    [settings.library, favorites, recent.join('\n'), groups, openTabs], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const key = allPaths.join('\n');
  const { sum } = useSummaries(allPaths);
  // Looked up for every row and every comparison of a sort, so each is a map.
  const favSet = useMemo(() => new Set(favorites), [favorites]);
  const recentAt = useMemo(() => new Map(recent.map((p, i) => [p, i])), [settings.recent]); // eslint-disable-line react-hooks/exhaustive-deps
  const groupsOf = useMemo(() => {
    const m = new Map(); // path -> the groups it's in, in the groups' order
    for (const g of groups) for (const p of new Set(g.paths)) m.has(p) ? m.get(p).push(g) : m.set(p, [g]);
    return m;
  }, [groups]);
  const groupAt = useMemo(() => new Map(groups.map((g, i) => [g, i])), [groups]);

  // ---------------------------------------------------------------- groups & favorites

  const nextColor = () => {
    const used = new Set(groups.map((g) => g.color));
    for (let i = 0; i < LANE_COLORS.length; i++) if (!used.has(i)) return i;
    return groups.length % LANE_COLORS.length;
  };

  // the ones already ticked first, so you can see them
  const pickOrder = (first) => [...first, ...allPaths.filter((p) => !first.includes(p)).sort(byName)];
  const newGroup = async (paths = []) => {
    const v = await ui.prompt({
      title: 'New group',
      message: 'You can fetch or pull everything in a group at once.',
      fields: [
        { name: 'name', label: 'Group name', placeholder: 'Work, School, Side projects…', autofocus: true, required: true },
        ...(allPaths.length ? [{ name: 'paths', label: 'Repositories in it', type: 'pick', value: paths, options: pickOrder(paths).map((p) => ({ value: p, label: basename(p), detail: tildify(p, home) })) }] : []),
      ],
      confirmLabel: 'Create group',
    });
    const name = (v?.name || '').trim();
    if (!name) return;
    const g = { id: Date.now().toString(36), name, color: nextColor(), paths: v.paths || [] };
    update({ groups: [...groups, g], homeCollection: `g:${g.id}` });
    setSelected(new Set());
  };
  const setGroups = (fn) => update({ groups: fn(groups) });
  const addToGroup = (gid, paths) => setGroups((gs) => gs.map((g) => (g.id === gid ? { ...g, paths: [...new Set([...g.paths, ...paths])] } : g)));
  const removeFromGroup = (gid, p) => setGroups((gs) => gs.map((g) => (g.id === gid ? { ...g, paths: g.paths.filter((x) => x !== p) } : g)));
  const toggleFav = (p) => update({ favorites: favorites.includes(p) ? favorites.filter((x) => x !== p) : [...favorites, p] });

  const groupMenu = async (g, anchor) => {
    const id = await popupMenu(
      [
        { id: 'rename', label: 'Rename…', icon: 'edit' },
        { label: 'Color', submenu: LANE_COLORS.map((c, i) => ({ id: `color:${i}`, label: COLOR_NAMES[i], swatch: c, checked: g.color === i })) },
        { type: 'separator' },
        { id: 'open', label: `Open all ${g.paths.length} in tabs`, icon: 'external', enabled: g.paths.length > 0 },
        { type: 'separator' },
        { id: 'delete', label: 'Delete group…', icon: 'trash', danger: true },
      ],
      anchor,
    );
    if (!id) return;
    if (id === 'rename') {
      const v = await ui.prompt({ title: 'Rename group', fields: [{ name: 'name', label: 'Group name', value: g.name, required: true }], confirmLabel: 'Rename' });
      const name = (v?.name || '').trim();
      if (name) setGroups((gs) => gs.map((x) => (x.id === g.id ? { ...x, name } : x)));
    }
    if (id.startsWith('color:')) setGroups((gs) => gs.map((x) => (x.id === g.id ? { ...x, color: Number(id.slice(6)) } : x)));
    if (id === 'open') for (const p of g.paths) await onOpenPath(p);
    if (id === 'delete') {
      const ok = await ui.confirm({ title: `Delete “${g.name}”?`, message: 'The repositories stay in Burl; only the group goes away.', confirmLabel: 'Delete group', danger: true });
      if (ok) update({ groups: groups.filter((x) => x.id !== g.id), homeCollection: 'all' });
    }
  };

  const removeFromBurl = async (paths) => {
    if (paths.length > 1) {
      const ok = await ui.confirm({
        title: `Remove ${paths.length} repositories from Burl?`,
        message: 'They’re only removed from Burl’s lists. Nothing on disk is touched.',
        confirmLabel: 'Remove',
      });
      if (!ok) return;
    }
    const set = new Set(paths);
    paths.forEach((p) => app.removeRecent(p));
    update({
      recent: (settings.recent || []).filter((r) => !set.has(r.path)),
      library: (settings.library || []).filter((p) => !set.has(p)),
      favorites: favorites.filter((p) => !set.has(p)),
      groups: groups.map((g) => ({ ...g, paths: g.paths.filter((p) => !set.has(p)) })),
    });
    setSelected(new Set());
  };

  // ---------------------------------------------------------------- collections

  const collections = [
    { id: 'all', title: 'All repositories', icon: 'list', paths: [...allPaths].sort(byName) },
    ...(openTabs.length ? [{ id: 'open', title: 'Open tabs', icon: 'tabs', paths: openTabs }] : []),
    { id: 'fav', title: 'Favorites', icon: 'star', paths: favorites, ordered: true, acceptsRepos: true },
    { id: 'recent', title: 'Recently opened', icon: 'clock', paths: recent },
    ...groups.map((g) => ({
      id: `g:${g.id}`,
      title: g.name,
      group: g,
      paths: g.paths,
      ordered: true,
      acceptsRepos: true,
      onMenu: (e) => {
        e.preventDefault();
        groupMenu(g, { x: e.clientX, y: e.clientY });
      },
    })),
  ];
  const coll = collections.find((c) => c.id === settings.homeCollection) || collections[0];
  const select = (id) => {
    update({ homeCollection: id });
    setSelected(new Set());
    setQ('');
  };

  // ---------------------------------------------------------------- sorting & filtering

  const recentIdx = (p) => recentAt.get(p) ?? 1e6;
  const attention = (p) => {
    const s = sum[p];
    if (!s || !s.counts) return 0;
    return (s.counts.conflicted ? 8 : 0) + (s.behind ? 4 : 0) + (hasChanges(s) ? 2 : 0) + (s.ahead ? 1 : 0);
  };
  const sorts = sortsFor(coll, groups.length > 0);
  const effectiveSort = sortFor(sorts, sort);
  let paths = coll.paths;
  if (effectiveSort === 'name') paths = [...paths].sort(byName);
  else if (effectiveSort === 'recent') paths = [...paths].sort((a, b) => recentIdx(a) - recentIdx(b) || byName(a, b));
  else if (effectiveSort === 'status') paths = [...paths].sort((a, b) => attention(b) - attention(a) || byName(a, b));
  else if (effectiveSort === 'group') {
    const rank = (p) => (groupsOf.has(p) ? groupAt.get(groupsOf.get(p)[0]) : 1e6);
    paths = [...paths].sort((a, b) => rank(a) - rank(b) || byName(a, b));
  }
  const query = q.trim().toLowerCase();
  if (query) {
    paths = paths.filter((p) => {
      const s = sum[p] || {};
      return `${basename(p)} ${p} ${s.owner || ''} ${s.branch || ''}`.toLowerCase().includes(query);
    });
  }
  const reorderable = !!coll.ordered && effectiveSort === 'manual' && !query;

  const reorderWithin = (from, to, pos) => {
    if (from === to || !coll.ordered) return;
    const list = coll.paths.filter((p) => p !== from);
    const idx = list.indexOf(to);
    if (idx === -1) list.push(from);
    else list.splice(pos === 'after' ? idx + 1 : idx, 0, from);
    if (coll.id === 'fav') update({ favorites: list });
    else setGroups((gs) => gs.map((g) => (g.id === coll.group.id ? { ...g, paths: list } : g)));
  };

  const moveGroup = (fromId, toId, pos) => {
    if (fromId === toId) return;
    const moving = groups.find((g) => g.id === fromId);
    const list = groups.filter((g) => g.id !== fromId);
    const idx = list.findIndex((g) => g.id === toId);
    if (!moving || idx === -1) return;
    list.splice(pos === 'after' ? idx + 1 : idx, 0, moving);
    update({ groups: list });
  };

  const addByDrop = (c, p) => {
    if (c.id === 'fav') {
      if (!favorites.includes(p)) update({ favorites: [...favorites, p] });
      ui.toast(`${basename(p)} added to Favorites`, { kind: 'success', timeout: 2000 });
    } else if (c.group) {
      if (!c.group.paths.includes(p)) addToGroup(c.group.id, [p]);
      ui.toast(`${basename(p)} added to “${c.group.name}”`, { kind: 'success', timeout: 2000 });
    }
  };

  // ---------------------------------------------------------------- dragging (pointer-based)

  const live = useRef({});
  live.current = { collections, coll, reorderWithin, moveGroup, addByDrop, favorites };
  const rowInsertRef = useRef(null);
  const groupInsertRef = useRef(null);
  useEffect(() => {
    const el = frameRef.current;
    if (!el) return undefined;
    const setRow = (v) => {
      const cur = rowInsertRef.current;
      if (cur === v || (cur && v && cur.path === v.path && cur.pos === v.pos)) return;
      rowInsertRef.current = v;
      setRowInsert(v);
    };
    const setGroup = (v) => {
      const cur = groupInsertRef.current;
      if (cur === v || (cur && v && cur.id === v.id && cur.pos === v.pos)) return;
      groupInsertRef.current = v;
      setGroupInsert(v);
    };
    const end = () => {
      setRow(null);
      setGroup(null);
    };
    return installPointerDrag(el, {
      bodyClass: 'repo-dragging',
      scrollers: '.hm-list, .side-scroll',
      source: (srcEl) => {
        const k = srcEl.getAttribute('data-drag') || '';
        if (k.startsWith('repo:')) return { data: { kind: 'repo', path: k.slice(5) }, label: basename(k.slice(5)) };
        if (k.startsWith('group:')) {
          const c = live.current.collections.find((x) => x.group && x.group.id === k.slice(6));
          return c ? { data: { kind: 'group', id: c.group.id }, label: c.title } : null;
        }
        return null;
      },
      target: (t, d, point) => {
        const k = t.getAttribute('data-drop');
        if (!k) return null;
        const L = live.current;
        if (d.kind === 'repo') {
          if (k.startsWith('row:')) {
            const to = k.slice(4);
            if (to === d.path || !L.coll.paths.includes(d.path)) return null;
            setGroup(null);
            setRow({ path: to, pos: halfOf(t, point) });
            return { data: { kind: 'row', path: to }, hint: 'Move here' };
          }
          if (k.startsWith('coll:')) {
            const c = L.collections.find((x) => x.id === k.slice(5));
            if (!c || !c.acceptsRepos) return null;
            setRow(null);
            setGroup(null);
            const has = c.paths.includes(d.path);
            return { data: { kind: 'coll', id: c.id }, hint: has ? ['Already in ', c.title] : ['Add to ', c.title] };
          }
          return null;
        }
        if (d.kind === 'group' && k.startsWith('coll:g:')) {
          const id = k.slice(7);
          if (id === d.id) return null;
          setRow(null);
          setGroup({ id, pos: halfOf(t, point) });
          return { data: { kind: 'group', id }, hint: 'Move here' };
        }
        return null;
      },
      drop: (d, t) => {
        const L = live.current;
        if (d.kind === 'repo' && t.kind === 'row') {
          const at = rowInsertRef.current;
          if (at) L.reorderWithin(d.path, at.path, at.pos);
        } else if (d.kind === 'repo' && t.kind === 'coll') {
          const c = L.collections.find((x) => x.id === t.id);
          if (c) L.addByDrop(c, d.path);
        } else if (d.kind === 'group' && t.kind === 'group') {
          const at = groupInsertRef.current;
          if (at) L.moveGroup(d.id, at.id, at.pos);
        }
        end();
      },
      cancel: end,
    });
  }, []);

  const check = (p) =>
    setSelected((s) => {
      const n = new Set(s);
      n.has(p) ? n.delete(p) : n.add(p);
      return n;
    });

  // ---------------------------------------------------------------- actions

  const runColl = (kind, list = coll.paths) => {
    const ok = list.filter((p) => sum[p] && !sum[p].missing && !sum[p].error);
    if (!ok.length) return ui.toast('No repositories to update here.');
    runOnRepos(ok, kind, { pullMode: settings.pullMode || 'ff', label: list === coll.paths ? `“${coll.title}” (${ok.length})` : `${ok.length} repositories`, onEach: refreshSummary });
  };

  const addMenu = (e) =>
    popupMenu(
      [
        { id: 'scan', label: 'Scan a folder for repositories…', icon: 'search', hint: '⌥⌘O' },
        { id: 'open', label: 'Open a repository…', icon: 'folder', hint: '⌘O' },
        { id: 'clone', label: 'Clone a repository…', icon: 'download', hint: '⇧⌘O' },
        { id: 'init', label: 'Create a new repository…', icon: 'folderPlus', hint: '⌥⌘N' },
      ],
      e.currentTarget,
    ).then((id) => {
      if (id === 'scan') onScan();
      if (id === 'open') onOpenDialog();
      if (id === 'clone') onClone();
      if (id === 'init') onInit();
    });

  const rowActions = useRef(null);
  rowActions.current = { openGroup: (gid) => select(`g:${gid}`), toggleFav, check, open: onOpenPath, remove: removeFromBurl, addToGroup, newGroup, removeFromGroup };
  const onRow = useMemo(() => Object.fromEntries(Object.keys(rowActions.current).map((k) => [k, (...a) => rowActions.current[k](...a)])), []);

  const st = countRepos(coll.paths, sum);
  const selectedPaths = [...selected];
  const selecting = selected.size > 0;
  const color = coll.group ? laneColor(coll.group.color) : null;

  const first = allPaths.length === 0;
  const has = columnsFor(paths, sum, groups, !!coll.group);
  const cols = { ...has, cls: `${has.group ? ' with-groups' : ''}${has.owner ? ' with-owner' : ''}${reorderable ? ' ordered' : ''}` };
  const hints = useMemo(() => folderHints(allPaths), [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const LOOK = { pull: ['ab-down', 'arrowDown'], push: ['ab-up', 'arrowUp'], changed: ['wip-count mod', 'edit'], conflicts: ['wip-count del', 'alert'] };
  const words = countWords(st);
  const summaryParts = [
    ...(words.length ? [] : [`${coll.paths.length} repositor${coll.paths.length === 1 ? 'y' : 'ies'}`]),
    ...words.map((w) => (
      <span key={w.id} className={LOOK[w.id][0]}>
        <Icon name={LOOK[w.id][1]} size={11} /> {w.text}
      </span>
    )),
  ];
  if (st.loaded === coll.paths.length && coll.paths.length && !words.length) summaryParts.push(<span key="u" className="hm-clean"><Icon name="checkCircle" size={11} /> all up to date</span>);

  const item = (c) => (
    <CollectionItem key={c.id} c={c} active={coll.id === c.id} onSelect={select} sum={sum} insert={c.group && groupInsert && groupInsert.id === c.group.id ? groupInsert.pos : null} />
  );

  const side = (
    <>
      {sideTop}
      <SideTitle
        title="Repositories"
        actions={[
          { label: 'Scan a folder for repositories…', icon: 'search', hint: keys('⌥⌘O'), onClick: onScan },
          { label: 'Open a repository…', icon: 'folder', hint: keys('⌘O'), onClick: onOpenDialog },
          { label: 'Clone a repository…', icon: 'download', hint: keys('⇧⌘O'), onClick: onClone },
        ]}
      />
      <div className="side-scroll">
        {!first && (
          <div className="hs-add">
            <button className="btn primary hm-add" onClick={addMenu}>
              <Icon name="plus" size={14} /> Add repositories <Icon name="chevronDown" size={12} />
            </button>
          </div>
        )}
        <SideSection id="home:library" title="Library">
          {collections.filter((c) => !c.group).map(item)}
        </SideSection>
        <SideSection id="home:groups" title="Groups" count={groups.length || null} actions={[{ label: 'New group…', icon: 'plus', onClick: () => newGroup(selectedPaths) }]}>
          {collections.filter((c) => c.group).map(item)}
          {groups.length === 0 ? (
            <button className="hm-newgroup empty" onClick={() => newGroup(selectedPaths)}>
              <Icon name="plus" size={13} />
              <span>
                New group
                <small>Collect related repositories to fetch or pull them together</small>
              </span>
            </button>
          ) : (
            <button className="hm-newgroup" onClick={() => newGroup(selectedPaths)}>
              <Icon name="plus" size={13} /> New group
            </button>
          )}
        </SideSection>
      </div>
    </>
  );

  const main = first ? (
    <>
      {tabs}
      <section className="hm-main">
        <FirstRun onScan={onScan} onOpenDialog={onOpenDialog} onClone={onClone} onInit={onInit} onSignIn={onSignIn} />
      </section>
    </>
  ) : (
    <>
      {tabs}
      <section className="hm-main">
        <header className="hm-head" style={color ? { '--group': color } : undefined}>
          <div className="hm-title">
            {coll.group ? <span className="hm-swatch big" style={{ background: color }} /> : <Icon name={coll.icon} size={18} className="hm-title-icon" />}
            <h1>{coll.title}</h1>
            {coll.group && (
              <button className="icon-btn" title="Group options" onClick={(e) => groupMenu(coll.group, e.currentTarget)}>
                <Icon name="more" size={15} />
              </button>
            )}
            <span className="ph-spacer" />
            {coll.paths.length > 0 && !selecting && (
              <>
                <button className="btn btn-sm" onClick={() => runColl('fetch')} title={`Fetch every repository in ${coll.title}`}>
                  <Icon name="fetch" size={13} /> Fetch all
                </button>
                <button className="btn btn-sm" onClick={() => runColl('pull')} title={`Pull every repository in ${coll.title}`}>
                  <Icon name="pull" size={13} /> Pull all
                </button>
              </>
            )}
          </div>
          <div className="hm-summary">{summaryParts.map((p, i) => <React.Fragment key={i}>{i > 0 && <span className="hm-dot">·</span>}{p}</React.Fragment>)}</div>
        </header>

        {selecting ? (
          <div className="hm-tools bulk">
            <b>{selected.size} selected</b>
            <button className="btn btn-xs" onClick={async () => { for (const p of selectedPaths) await onOpenPath(p); setSelected(new Set()); }}>
              <Icon name="external" size={12} /> Open
            </button>
            <button className="btn btn-xs" onClick={() => runColl('fetch', selectedPaths)}>
              <Icon name="fetch" size={12} /> Fetch {selected.size}
            </button>
            <button className="btn btn-xs" onClick={() => runColl('pull', selectedPaths)}>
              <Icon name="pull" size={12} /> Pull {selected.size}
            </button>
            <button
              className="btn btn-xs"
              onClick={(e) =>
                popupMenu(
                  [
                    ...groups.map((g) => ({ id: g.id, label: g.name, swatch: laneColor(g.color) })),
                    ...(groups.length ? [{ type: 'separator' }] : []),
                    { id: '__new', label: 'New group…', icon: 'plus' },
                  ],
                  e.currentTarget,
                ).then((id) => {
                  if (id === '__new') newGroup(selectedPaths);
                  else if (id) {
                    addToGroup(id, selectedPaths);
                    setSelected(new Set());
                  }
                })
              }
            >
              <Icon name="list" size={12} /> Add to group <Icon name="chevronDown" size={11} />
            </button>
            <button className="btn btn-xs" onClick={() => update({ favorites: [...new Set([...favorites, ...selectedPaths])] })}>
              <Icon name="star" size={12} /> Favorite
            </button>
            {coll.group && (
              <button className="btn btn-xs" onClick={() => { selectedPaths.forEach((p) => removeFromGroup(coll.group.id, p)); setSelected(new Set()); }}>
                Remove from group
              </button>
            )}
            <span className="ph-spacer" />
            <button className="link-btn" onClick={() => setSelected(new Set(paths))}>
              Select all
            </button>
            <button className="link-btn" onClick={() => setSelected(new Set())}>
              Done
            </button>
          </div>
        ) : (
          <div className="hm-tools">
            <div className="home-search hm-search">
              <Icon name="search" size={14} />
              <input ref={searchRef} value={q} placeholder={`Search ${coll.title.toLowerCase()}`} aria-label={`Search ${coll.title.toLowerCase()}`} spellCheck={false} onChange={(e) => setQ(e.target.value)} />
              {q && (
                <button className="icon-btn" title="Clear the search" onClick={() => setQ('')}>
                  <Icon name="x" size={12} />
                </button>
              )}
            </div>
            <span className="hm-sort-label">Sort</span>
            <Select
              label="Sort"
              value={effectiveSort}
              width={170}
              onChange={(v) => update({ homeSort: v })}
              options={sorts}
            />
          </div>
        )}

        <KeyList className="hm-list" label="Repositories">
          {coll.paths.length === 0 && (
            <div className="hm-empty">
              {coll.id === 'fav' ? (
                <>
                  <Icon name="star" size={26} />
                  <h2>No favorites yet</h2>
                  <p>Star a repository, or drag one onto Favorites in the side bar. Your first nine favorites open with {keys('⌃⌘1–9')}.</p>
                </>
              ) : coll.group ? (
                <>
                  <span className="hm-swatch huge" style={{ background: color }} />
                  <h2>“{coll.title}” is empty</h2>
                  <p>Drag repositories onto “{coll.title}” in the side bar, or select several in All repositories and choose Add to group.</p>
                  <button className="btn" onClick={() => select('all')}>
                    Go to All repositories
                  </button>
                </>
              ) : (
                <>
                  <Icon name={coll.icon} size={26} />
                  <h2>Nothing here yet</h2>
                  <p>Repositories you open show up here.</p>
                </>
              )}
            </div>
          )}
          {paths.length > 0 && (
            <div className={`hm-colhead${cols.cls}`}>
              <span>Repository</span>
              {cols.group && <span className="hm-groups">Group</span>}
              {cols.owner && <span className="hm-owner">Owner</span>}
              <span>Status</span>
              <span />
            </div>
          )}
          {coll.paths.length > 0 && paths.length === 0 && <div className="hm-none">No repositories match “{q}”.</div>}
          {paths.map((p) => (
            <RepoRow
              key={p}
              path={p}
              s={sum[p]}
              op={ops[p]}
              fav={favSet.has(p)}
              checked={selected.has(p)}
              selecting={selecting}
              home={home}
              group={coll.group || null}
              groups={groups}
              memberOf={groupsOf.get(p) || NONE}
              reorderable={reorderable}
              insert={rowInsert && rowInsert.path === p ? rowInsert.pos : null}
              withGroup={cols.group}
              withOwner={cols.owner}
              cls={cols.cls}
              hint={hints.get(p)}
              on={onRow}
            />
          ))}
          {reorderable && paths.length > 1 && <div className="hm-hint">Drag a repository to reorder{coll.id === 'fav' ? `. Order sets the ${keys('⌃⌘1–9')} shortcuts` : ''}.</div>}
        </KeyList>
      </section>
    </>
  );

  return <Frame frameRef={frameRef} side={side} main={main} sideWidth={sideWidth} onSideWidth={onSideWidth} />;
}
