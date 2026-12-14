import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { git, app, on, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { basename, laneColor, LANE_COLORS } from '../lib/format.js';
import { runOnRepos, subscribeOps, getOps } from '../repoOps.js';
import { Icon, Spinner } from './common.jsx';
import { Select } from './Dropdown.jsx';
import { isMod, keys, revealLabel, terminalLabel } from '../platform.js';

// Two panes: collections on the left (All, Favorites, Recent, your groups),
// the selected collection's repositories on the right. Favorites and groups
// can be ordered by dragging; repositories can be dragged onto any group.

const DRAG_REPO = 'application/x-burl-repo';
const DRAG_GROUP = 'application/x-burl-group';
const COLOR_NAMES = ['Blue', 'Violet', 'Pink', 'Orange', 'Yellow', 'Green', 'Cyan', 'Red', 'Indigo', 'Lime'];

function tildify(p, home) {
  return home && p.startsWith(home) ? `~${p.slice(home.length)}` : p;
}

const byName = (a, b) => basename(a).localeCompare(basename(b), undefined, { sensitivity: 'base' });

function hasChanges(s) {
  const c = s && s.counts;
  return !!c && c.modified + c.added + c.deleted + c.conflicted > 0;
}

export function RepoStatus({ s }) {
  if (!s) return <Spinner size={12} />;
  if (s.missing) return <span className="rs-chip warn">folder missing</span>;
  if (s.error) return <span className="rs-chip warn" title={s.error}>not a git repo</span>;
  const c = s.counts || {};
  return (
    <span className="rs">
      <span className="rs-chip branch" title={s.upstream ? `${s.branch} → ${s.upstream}` : s.branch || ''}>
        <Icon name="branch" size={11} />
        {s.branch || 'detached'}
      </span>
      {(s.ahead > 0 || s.behind > 0) && (
        <span className="rs-chip ab">
          {s.behind > 0 && (
            <span className="ab-down">
              <Icon name="arrowDown" size={11} />
              {s.behind}
            </span>
          )}
          {s.ahead > 0 && (
            <span className="ab-up">
              <Icon name="arrowUp" size={11} />
              {s.ahead}
            </span>
          )}
        </span>
      )}
      {hasChanges(s) && (
        <span className="rs-chip wip">
          {c.conflicted > 0 && <span className="wip-count del">! {c.conflicted}</span>}
          {c.modified > 0 && (
            <span className="wip-count mod">
              <Icon name="edit" size={11} /> {c.modified}
            </span>
          )}
          {c.added > 0 && (
            <span className="wip-count add">
              <Icon name="plus" size={11} /> {c.added}
            </span>
          )}
          {c.deleted > 0 && (
            <span className="wip-count del">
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

function summarize(paths, sum) {
  let behind = 0;
  let ahead = 0;
  let changed = 0;
  let loaded = 0;
  for (const p of paths) {
    const s = sum[p];
    if (!s || !s.counts) continue;
    loaded++;
    behind += s.behind || 0;
    ahead += s.ahead || 0;
    if (hasChanges(s)) changed++;
  }
  return { behind, ahead, changed, loaded };
}

// ------------------------------------------------------------------ left pane item

function CollectionItem({ c, active, onSelect, sum, dropping, onRepoDrop, onDragState, groupDrag }) {
  const st = summarize(c.paths, sum);
  const attention = st.behind > 0 || st.changed > 0;
  const color = c.group ? laneColor(c.group.color) : null;
  return (
    <div
      className={`hm-coll${active ? ' on' : ''}${dropping ? ' drop' : ''}${c.group ? ' group' : ''}`}
      style={color ? { '--group': color } : undefined}
      onClick={() => onSelect(c.id)}
      onContextMenu={c.onMenu}
      draggable={!!c.group}
      onDragStart={(e) => {
        if (!c.group) return;
        e.dataTransfer.setData(DRAG_GROUP, c.group.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onDragOver={(e) => {
        const repo = c.acceptsRepos && e.dataTransfer.types.includes(DRAG_REPO);
        const grp = c.group && e.dataTransfer.types.includes(DRAG_GROUP);
        if (!repo && !grp) return;
        e.preventDefault();
        if (repo) onDragState(c.id);
        if (grp) {
          const r = e.currentTarget.getBoundingClientRect();
          groupDrag.over(c.group.id, e.clientY < r.top + r.height / 2 ? 'before' : 'after');
        }
      }}
      onDragLeave={() => {
        onDragState(null);
        if (c.group) groupDrag.over(null);
      }}
      onDrop={(e) => {
        onDragState(null);
        const repo = e.dataTransfer.getData(DRAG_REPO);
        const gid = e.dataTransfer.getData(DRAG_GROUP);
        if (repo && c.acceptsRepos) {
          e.preventDefault();
          onRepoDrop(c, repo);
        } else if (gid && c.group) {
          e.preventDefault();
          groupDrag.drop(gid, c.group.id);
        }
      }}
      title={c.group ? 'Drag to reorder · drop repositories here to add them' : c.acceptsRepos ? 'Drop repositories here' : ''}
    >
      {c.group && groupDrag.target && groupDrag.target.id === c.group.id && <span className={`hm-insert ${groupDrag.target.pos}`} />}
      {c.group ? <span className="hm-swatch" style={{ background: color }} /> : <Icon name={c.icon} size={15} className="hm-coll-icon" />}
      <span className="hm-coll-name">{c.title}</span>
      {attention && <span className="hm-attn" title={`${st.behind} commits to pull · ${st.changed} with changes`} />}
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

function RepoRow({ path, s, op, fav, checked, selecting, home, coll, groups, reorderable, insert, showGroups, onOpenGroup, onToggleFav, onCheck, onOpen, onRemove, onAddToGroup, onNewGroup, onRemoveFromGroup, onRowDrag }) {
  const menu = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const g = coll.group;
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
      className={`hm-row${checked ? ' checked' : ''}${missing ? ' missing' : ''}${selecting ? ' selecting' : ''}${showGroups ? ' with-groups' : ''}`}
      onClick={(e) => {
        if (isMod(e) || e.shiftKey || selecting) return onCheck(path);
        if (!s?.missing) onOpen(path);
      }}
      onContextMenu={menu}
      title={path}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_REPO, path);
        e.dataTransfer.effectAllowed = 'copyMove';
        onRowDrag.start(path);
      }}
      onDragEnd={onRowDrag.end}
      onDragOver={(e) => {
        if (!reorderable || !e.dataTransfer.types.includes(DRAG_REPO)) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        onRowDrag.over(path, e.clientY < r.top + r.height / 2 ? 'before' : 'after');
      }}
      onDrop={(e) => {
        if (!reorderable) return;
        const from = e.dataTransfer.getData(DRAG_REPO);
        if (!from) return;
        e.preventDefault();
        e.stopPropagation();
        onRowDrag.drop(from);
      }}
    >
      {insert && <span className={`hm-insert ${insert}`} />}
      <span className={`hm-grip${reorderable ? '' : ' off'}`} title={reorderable ? 'Drag to reorder' : ''}>
        <Icon name="grip" size={14} />
      </span>
      <label className="hm-check" onClick={(e) => e.stopPropagation()}>
        <input type="checkbox" checked={checked} onChange={() => onCheck(path)} />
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
      {showGroups && (
        <GroupCell
          path={path}
          memberOf={groups.filter((g) => g.paths.includes(path))}
          groups={groups}
          onOpenGroup={onOpenGroup}
          onAddToGroup={onAddToGroup}
          onNewGroup={onNewGroup}
        />
      )}
      <div className="hm-owner">{s && s.owner ? s.owner : s && !missing ? 'local' : ''}</div>
      <div className="hm-status">
        <OpChip op={op} />
        <RepoStatus s={s} />
      </div>
      <button className="icon-btn hm-more" title="More" onClick={menu}>
        <Icon name="more" size={15} />
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ screen

export default function Home({ settings, update, home, onOpenPath, onOpenDialog, onClone, onInit, onScan }) {
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [sum, setSum] = useState({});
  const [ops, setOps] = useState(getOps);
  const [dropColl, setDropColl] = useState(null);
  const [rowInsert, setRowInsert] = useState(null); // { path, pos }
  const [groupInsert, setGroupInsert] = useState(null); // { id, pos }
  const dragging = useRef(null);
  const rowInsertRef = useRef(null); // live drop position (state lags a render behind)
  const groupInsertRef = useRef(null);
  const searchRef = useRef(null);

  const favorites = settings.favorites || [];
  const groups = settings.groups || [];
  const recent = (settings.recent || []).map((r) => r.path);
  const sort = settings.homeSort || 'manual';

  useEffect(() => subscribeOps(setOps), []);

  const allPaths = useMemo(
    () => [...new Set([...(settings.library || []), ...favorites, ...recent, ...groups.flatMap((g) => g.paths), ...(settings.tabs || [])])],
    [settings.library, favorites, recent.join('\n'), groups, settings.tabs], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const key = allPaths.join('\n');
  const load = useCallback(async () => {
    for (let i = 0; i < allPaths.length; i += 24) {
      const list = await git.summaries(allPaths.slice(i, i + 24)).catch(() => []);
      setSum((prev) => ({ ...prev, ...Object.fromEntries(list.map((s) => [s.path, s])) }));
    }
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => on('window:focus', load), [load]);
  const refreshOne = useCallback((p) => {
    git
      .summaries([p])
      .then(([s]) => s && setSum((prev) => ({ ...prev, [p]: s })))
      .catch(() => {});
  }, []);

  // ---------------------------------------------------------------- groups & favorites

  const nextColor = () => {
    const used = new Set(groups.map((g) => g.color));
    for (let i = 0; i < LANE_COLORS.length; i++) if (!used.has(i)) return i;
    return groups.length % LANE_COLORS.length;
  };

  const newGroup = async (paths = []) => {
    const v = await ui.prompt({
      title: 'New group',
      message: paths.length ? `${paths.length} repositor${paths.length === 1 ? 'y' : 'ies'} will be added to it.` : 'Then drag repositories onto it in the list on the left.',
      fields: [{ name: 'name', label: 'Group name', placeholder: 'Work, School, Side projects…', autofocus: true }],
      confirmLabel: 'Create group',
    });
    const name = (v?.name || '').trim();
    if (!name) return;
    const g = { id: Date.now().toString(36), name, color: nextColor(), paths: [...new Set(paths)] };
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
      const v = await ui.prompt({ title: 'Rename group', fields: [{ name: 'name', label: 'Group name', value: g.name }], confirmLabel: 'Rename' });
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

  const recentIdx = (p) => {
    const i = recent.indexOf(p);
    return i === -1 ? 1e6 : i;
  };
  const attention = (p) => {
    const s = sum[p];
    if (!s || !s.counts) return 0;
    return (s.counts.conflicted ? 8 : 0) + (s.behind ? 4 : 0) + (hasChanges(s) ? 2 : 0) + (s.ahead ? 1 : 0);
  };
  const effectiveSort = sort === 'manual' && !coll.ordered && coll.id !== 'recent' ? 'name' : sort;
  let paths = coll.paths;
  if (effectiveSort === 'name') paths = [...paths].sort(byName);
  else if (effectiveSort === 'recent') paths = [...paths].sort((a, b) => recentIdx(a) - recentIdx(b) || byName(a, b));
  else if (effectiveSort === 'status') paths = [...paths].sort((a, b) => attention(b) - attention(a) || byName(a, b));
  else if (effectiveSort === 'group') {
    const rank = (p) => {
      const i = groups.findIndex((g) => g.paths.includes(p));
      return i === -1 ? 1e6 : i;
    };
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
    let idx = list.indexOf(to);
    if (idx === -1) list.push(from);
    else list.splice(pos === 'after' ? idx + 1 : idx, 0, from);
    if (coll.id === 'fav') update({ favorites: list });
    else setGroups((gs) => gs.map((g) => (g.id === coll.group.id ? { ...g, paths: list } : g)));
  };

  const rowDrag = {
    start: (p) => (dragging.current = p),
    end: () => {
      dragging.current = null;
      rowInsertRef.current = null;
      setRowInsert(null);
      setDropColl(null);
    },
    over: (path, pos) => {
      const cur = rowInsertRef.current;
      if (!cur || cur.path !== path || cur.pos !== pos) {
        rowInsertRef.current = { path, pos };
        setRowInsert({ path, pos });
      }
    },
    drop: (from) => {
      const at = rowInsertRef.current;
      if (at) reorderWithin(from, at.path, at.pos);
      rowInsertRef.current = null;
      setRowInsert(null);
    },
  };

  const groupDrag = {
    target: groupInsert,
    over: (id, pos) => {
      if (!id) {
        groupInsertRef.current = null;
        return setGroupInsert(null);
      }
      const cur = groupInsertRef.current;
      if (!cur || cur.id !== id || cur.pos !== pos) {
        groupInsertRef.current = { id, pos };
        setGroupInsert({ id, pos });
      }
    },
    drop: (fromId, toId) => {
      const pos = groupInsertRef.current ? groupInsertRef.current.pos : 'before';
      groupInsertRef.current = null;
      setGroupInsert(null);
      if (fromId === toId) return;
      const moving = groups.find((g) => g.id === fromId);
      const list = groups.filter((g) => g.id !== fromId);
      const idx = list.findIndex((g) => g.id === toId);
      list.splice(pos === 'after' ? idx + 1 : idx, 0, moving);
      update({ groups: list });
    },
  };

  const onRepoDrop = (c, p) => {
    if (c.id === 'fav') {
      if (!favorites.includes(p)) update({ favorites: [...favorites, p] });
      ui.toast(`${basename(p)} added to Favorites`, { kind: 'success', timeout: 2000 });
    } else if (c.group) {
      if (!c.group.paths.includes(p)) addToGroup(c.group.id, [p]);
      ui.toast(`${basename(p)} added to “${c.group.name}”`, { kind: 'success', timeout: 2000 });
    }
  };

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
    runOnRepos(ok, kind, { pullMode: settings.pullMode || 'ff', label: list === coll.paths ? `“${coll.title}” (${ok.length})` : `${ok.length} repositories`, onEach: refreshOne });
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

  const st = summarize(coll.paths, sum);
  const selectedPaths = [...selected];
  const selecting = selected.size > 0;
  const color = coll.group ? laneColor(coll.group.color) : null;

  const summaryParts = [];
  summaryParts.push(`${coll.paths.length} repositor${coll.paths.length === 1 ? 'y' : 'ies'}`);
  if (st.behind) summaryParts.push(<span key="b" className="ab-down"><Icon name="arrowDown" size={11} /> {st.behind} to pull</span>);
  if (st.ahead) summaryParts.push(<span key="a" className="ab-up"><Icon name="arrowUp" size={11} /> {st.ahead} to push</span>);
  if (st.changed) summaryParts.push(<span key="c" className="wip-count mod"><Icon name="edit" size={11} /> {st.changed} with changes</span>);
  if (st.loaded === coll.paths.length && coll.paths.length && !st.behind && !st.ahead && !st.changed) summaryParts.push(<span key="u" className="hm-clean"><Icon name="checkCircle" size={11} /> all up to date</span>);

  return (
    <div className="hm">
      <aside className="hm-side">
        <button className="btn primary hm-add" onClick={addMenu}>
          <Icon name="plus" size={14} /> Add repositories <Icon name="chevronDown" size={12} />
        </button>
        <div className="hm-side-label">Library</div>
        {collections
          .filter((c) => !c.group)
          .map((c) => (
            <CollectionItem key={c.id} c={c} active={coll.id === c.id} onSelect={select} sum={sum} dropping={dropColl === c.id} onRepoDrop={onRepoDrop} onDragState={setDropColl} groupDrag={groupDrag} />
          ))}
        <div className="hm-side-label">
          Groups
          <button className="icon-btn" title="New group" onClick={() => newGroup([])}>
            <Icon name="plus" size={13} />
          </button>
        </div>
        {collections
          .filter((c) => c.group)
          .map((c) => (
            <CollectionItem key={c.id} c={c} active={coll.id === c.id} onSelect={select} sum={sum} dropping={dropColl === c.id} onRepoDrop={onRepoDrop} onDragState={setDropColl} groupDrag={groupDrag} />
          ))}
        {groups.length === 0 ? (
          <button className="hm-newgroup empty" onClick={() => newGroup([])}>
            <Icon name="plus" size={13} />
            <span>
              New group
              <small>Collect related repos to fetch or pull them together</small>
            </span>
          </button>
        ) : (
          <button className="hm-newgroup" onClick={() => newGroup([])}>
            <Icon name="plus" size={13} /> New group
          </button>
        )}
      </aside>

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
            {coll.paths.length > 0 && (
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
              <Icon name="fetch" size={12} /> Fetch
            </button>
            <button className="btn btn-xs" onClick={() => runColl('pull', selectedPaths)}>
              <Icon name="pull" size={12} /> Pull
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
              <input ref={searchRef} value={q} placeholder={`Search ${coll.title.toLowerCase()}`} spellCheck={false} onChange={(e) => setQ(e.target.value)} />
              {q && (
                <button className="icon-btn" onClick={() => setQ('')}>
                  <Icon name="x" size={12} />
                </button>
              )}
            </div>
            <span className="hm-sort-label">Sort</span>
            <Select
              value={sort}
              width={170}
              onChange={(v) => update({ homeSort: v })}
              options={[
                { value: 'manual', label: coll.ordered ? 'Manual (drag)' : coll.id === 'recent' ? 'Most recent' : 'Manual (by name)' },
                { value: 'name', label: 'Name' },
                { value: 'recent', label: 'Recently opened' },
                { value: 'status', label: 'Needs attention' },
                { value: 'group', label: 'Group' },
              ]}
            />
          </div>
        )}

        <div className="hm-list" onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setRowInsert(null)}>
          {coll.paths.length === 0 && (
            <div className="hm-empty">
              {coll.id === 'fav' ? (
                <>
                  <Icon name="star" size={26} />
                  <h2>No favorites yet</h2>
                  <p>Star a repository, or drag one onto Favorites on the left. Your first nine favorites open with {keys('⌃⌘1–9')}.</p>
                </>
              ) : coll.group ? (
                <>
                  <span className="hm-swatch huge" style={{ background: color }} />
                  <h2>“{coll.title}” is empty</h2>
                  <p>Drag repositories onto “{coll.title}” in the list on the left, or select several in All repositories and choose Add to group.</p>
                  <button className="btn" onClick={() => select('all')}>
                    Go to All repositories
                  </button>
                </>
              ) : (
                <>
                  <Icon name="folder" size={26} />
                  <h2>No repositories yet</h2>
                  <p>Scan a folder to add every repository inside it, open a single repository, or clone one from GitHub.</p>
                  <button className="btn primary" onClick={onScan}>
                    <Icon name="search" size={13} /> Scan a folder for repositories
                  </button>
                </>
              )}
            </div>
          )}
          {paths.length > 0 && (
            <div className={`hm-colhead${!coll.group ? ' with-groups' : ''}`}>
              <span />
              <span />
              <span>Repository</span>
              {!coll.group && <span>Group</span>}
              <span>Owner</span>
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
              fav={favorites.includes(p)}
              checked={selected.has(p)}
              selecting={selecting}
              home={home}
              coll={coll}
              groups={groups}
              reorderable={reorderable}
              insert={rowInsert && rowInsert.path === p && dragging.current !== p ? rowInsert.pos : null}
              onToggleFav={toggleFav}
              onCheck={check}
              onOpen={onOpenPath}
              onRemove={removeFromBurl}
              onAddToGroup={addToGroup}
              onNewGroup={newGroup}
              onRemoveFromGroup={removeFromGroup}
              onRowDrag={rowDrag}
              showGroups={!coll.group}
              onOpenGroup={(gid) => select(`g:${gid}`)}
            />
          ))}
          {reorderable && paths.length > 1 && <div className="hm-hint">Drag the ⋮⋮ handle to reorder{coll.id === 'fav' ? `. Order sets the ${keys('⌃⌘1–9')} shortcuts` : ''}.</div>}
        </div>
      </section>
    </div>
  );
}
