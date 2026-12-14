import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { git, app, on, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { basename } from '../lib/format.js';
import { Icon } from './common.jsx';
import { Popover, SearchList } from './Dropdown.jsx';
import { HostIcon } from './Accounts.jsx';
import Frame, { SideTitle, SideSection } from './Frame.jsx';
import { hostLabel, forAccount, remoteKey, itemKey } from '../lib/accounts.js';

// Radar's lists, in the side card; the main card shows the chosen one.
const TABS = [
  { id: 'prs', label: 'My pull requests', icon: 'pullRequest', about: 'Pull requests you opened, were asked to review or are assigned to.' },
  { id: 'issues', label: 'My issues', icon: 'issue', about: 'Issues you opened or are assigned to.' },
  { id: 'wips', label: 'WIPs', icon: 'edit', about: 'Repositories on this computer with changes that aren’t committed yet.' },
  { id: 'all', label: 'All', icon: 'list', about: 'Everything waiting on you, across all your repositories.' },
  { id: 'snoozed', label: 'Snoozed', icon: 'clock', about: 'What you put off. Each item comes back when its snooze ends.' },
];

// The last uncommitted-work summaries, so Radar's counts are there at once when you come back.
const summaryCache = { list: [] };

function ago(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)}d`;
  if (s < 86400 * 365) return `${Math.round(s / (86400 * 30))}mo`;
  return `${Math.round(s / (86400 * 365))}y`;
}

const ROLE_LABEL = { reviewer: 'Review requested', assignee: 'Assigned' };

function StatusBadge({ item }) {
  if (item.kind === 'wip') {
    return (
      <span className="lp-status tone-warn">
        <Icon name="edit" size={11} /> Uncommitted
      </span>
    );
  }
  const st = item.status || {};
  const icon = st.tone === 'danger' ? 'xCircle' : st.tone === 'ok' ? 'checkCircle' : st.tone === 'warn' ? 'alert' : item.kind === 'pr' ? 'pullRequest' : 'issue';
  return (
    <span className={`lp-status tone-${st.tone || 'info'}`}>
      <Icon name={icon} size={11} /> {st.label}
    </span>
  );
}

export default function Launchpad({ settings, update, accounts, onOpenPath, onSignIn, lp: lpState = {}, onRefresh = () => {}, sideTop, tabs, sideWidth, onSideWidth }) {
  const [tab, setTab] = useState(settings.launchpadTab || 'prs');
  const data = lpState.data || null;
  const error = lpState.error || null;
  const [wipLoading, setWipLoading] = useState(false);
  const loading = !!lpState.loading || wipLoading;
  const [summaries, setSummariesState] = useState(() => summaryCache.list);
  const [q, setQ] = useState('');
  const [repo, setRepo] = useState(null);
  const [repoAnchor, setRepoAnchor] = useState(null);
  const repoBtn = useRef(null);
  const lp = settings.launchpad || { pinned: [], snoozed: {} };
  const accountList = (accounts && accounts.accounts) || [];
  const signedIn = accountList.length > 0;
  const several = accountList.length > 1;
  const accountId = several && accountList.some((a) => a.id === settings.launchpadAccount) ? settings.launchpadAccount : null;

  const known = useMemo(
    () => [
      ...new Set([...(settings.tabs || []), ...(settings.favorites || []), ...(settings.recent || []).map((r) => r.path), ...(settings.library || [])]),
    ],
    [settings.tabs, settings.favorites, settings.recent, settings.library],
  );

  const setSummaries = useCallback((list) => {
    summaryCache.list = list;
    setSummariesState(list);
  }, []);

  // Pull requests and issues are loaded (and kept fresh) by the app so the rail badge works;
  // here we refresh it on open and load uncommitted-work summaries.
  const load = useCallback(async () => {
    onRefresh();
    setWipLoading(true);
    const sums = await git.summaries(known).catch(() => []);
    setSummaries(sums);
    setWipLoading(false);
  }, [known.join('\n'), onRefresh]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => on('window:focus', () => git.summaries(known).then(setSummaries).catch(() => {})), [known.join('\n')]); // eslint-disable-line

  // Local clones by "host/owner/repo", to open a row's repository (any host) or check out a GitHub pull request.
  const localByKey = useMemo(() => {
    const m = new Map();
    for (const s of summaries) {
      if (!s) continue;
      for (const k of [s.slug && `github.com/${s.slug.toLowerCase()}`, s.remote && remoteKey(s.remote)]) if (k && !m.has(k)) m.set(k, s.path);
    }
    return m;
  }, [summaries]);
  const localFor = (it) => it.localPath || (it.repo ? localByKey.get(itemKey(it)) : null);
  const canCheckout = (it) => it.kind === 'pr' && (!it.hostKind || it.hostKind === 'github') && it.branch;

  const wips = useMemo(
    () =>
      summaries
        .filter((s) => s && s.counts && s.counts.modified + s.counts.added + s.counts.deleted + s.counts.conflicted > 0)
        .map((s) => ({
          id: `wip:${s.path}`,
          kind: 'wip',
          title: `WIP on ${s.name}`,
          repo: s.slug || s.name,
          branch: s.branch,
          counts: s.counts,
          localPath: s.path,
        })),
    [summaries],
  );

  const now = Date.now();
  const isSnoozed = (id) => Object.prototype.hasOwnProperty.call(lp.snoozed || {}, id) && (lp.snoozed[id] === 0 || lp.snoozed[id] > now);
  const isPinned = (id) => (lp.pinned || []).includes(id);

  const prs = forAccount((data && data.prs) || [], accountId);
  const issues = forAccount((data && data.issues) || [], accountId);
  const errors = ((data && data.errors) || []).filter((e) => !accountId || e.accountId === accountId);
  const everything = [...prs, ...issues, ...wips];
  const pools = {
    prs: prs.filter((i) => !isSnoozed(i.id)),
    issues: issues.filter((i) => !isSnoozed(i.id)),
    wips: wips.filter((i) => !isSnoozed(i.id)),
    all: everything.filter((i) => !isSnoozed(i.id)),
    snoozed: everything.filter((i) => isSnoozed(i.id)),
  };

  const query = q.trim().toLowerCase();
  const items = pools[tab]
    .filter((i) => !repo || i.repo === repo)
    .filter((i) => !query || `${i.title} ${i.repo} ${i.author || ''} ${i.branch || ''} #${i.number || ''}`.toLowerCase().includes(query))
    .sort((a, b) => Number(isPinned(b.id)) - Number(isPinned(a.id)));

  const setLp = (patch) => update({ launchpad: { ...lp, ...patch } });
  const togglePin = (id) => setLp({ pinned: isPinned(id) ? lp.pinned.filter((x) => x !== id) : [...(lp.pinned || []), id] });
  const snooze = async (item) => {
    if (isSnoozed(item.id)) {
      const next = { ...lp.snoozed };
      delete next[item.id];
      return setLp({ snoozed: next });
    }
    const id = await popupMenu([
      { header: true, label: 'Snooze until…' },
      { id: '3600000', label: 'In 1 hour', icon: 'clock' },
      { id: 'tomorrow', label: 'Tomorrow morning', icon: 'clock' },
      { id: '604800000', label: 'Next week', icon: 'clock' },
      { id: '0', label: 'I unsnooze it', icon: 'clock' },
    ]);
    if (id == null) return;
    let until = 0;
    if (id === 'tomorrow') {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      until = d.getTime();
    } else if (id !== '0') until = Date.now() + Number(id);
    setLp({ snoozed: { ...(lp.snoozed || {}), [item.id]: until } });
    ui.toast('Snoozed. Find it under the Snoozed tab.');
  };

  const checkoutPr = async (item) => {
    const local = localFor(item);
    if (!local) return;
    const prog = ui.progress(`Checking out #${item.number}…`);
    try {
      const r = await git.checkoutPullRequest(local, { number: item.number, branch: item.branch, slug: item.repo });
      prog.done(`Checked out ${r.branch}`);
      onOpenPath(local);
    } catch (e) {
      prog.close();
      ui.error('Couldn’t check out the pull request', e);
    }
  };

  const rowMenu = async (item, e) => {
    if (e) e.preventDefault();
    const local = localFor(item);
    const id = await popupMenu([
      ...(item.url ? [{ id: 'open', label: `Open on ${hostLabel(item.hostKind || 'github', item.host)}`, icon: 'external' }, { id: 'copy', label: 'Copy link', icon: 'link' }] : []),
      ...(canCheckout(item) && local ? [{ id: 'checkout', label: `Check out ${item.branch}`, icon: 'branch' }] : []),
      ...(local ? [{ id: 'repo', label: `Open ${basename(local)} in Burl`, icon: 'folder' }] : []),
      { type: 'separator' },
      { id: 'pin', label: isPinned(item.id) ? 'Unpin' : 'Pin to top', icon: 'pin' },
      { id: 'snooze', label: isSnoozed(item.id) ? 'Unsnooze' : 'Snooze…', icon: 'clock' },
    ]);
    if (id === 'open') app.openExternal(item.url);
    if (id === 'copy') app.copy(item.url).then(() => ui.toast('Link copied'));
    if (id === 'checkout') checkoutPr(item);
    if (id === 'repo') onOpenPath(local);
    if (id === 'pin') togglePin(item.id);
    if (id === 'snooze') snooze(item);
  };

  const activate = (item) => {
    if (item.kind === 'wip') onOpenPath(item.localPath);
    else if (item.url) app.openExternal(item.url);
  };

  const repoOptions = [...new Set(everything.map((i) => i.repo).filter(Boolean))].sort();
  const needsLogin = !signedIn && (tab === 'prs' || tab === 'issues');
  const current = TABS.find((t) => t.id === tab) || TABS[0];
  const pick = (id) => {
    setTab(id);
    update({ launchpadTab: id });
  };
  const updated = data
    ? (() => {
        const t = ago(new Date(data.fetchedAt).toISOString());
        return t === 'just now' ? `Updated ${t}` : `Updated ${t} ago`;
      })()
    : null;

  const side = (
    <>
      {sideTop}
      <SideTitle title="Radar" busy={loading} actions={[{ label: 'Refresh', icon: 'refresh', onClick: load }]} />
      <div className="side-scroll">
        <SideSection id="radar:lists" title="Waiting on you">
          {TABS.map((t) => (
            <div
              key={t.id}
              className={`hm-coll${tab === t.id ? ' on' : ''}${t.id === 'snoozed' ? ' apart' : ''}`}
              onClick={() => pick(t.id)}
              title={t.about}
            >
              <Icon name={t.icon} size={14} className="hm-coll-icon" />
              <span className="hm-coll-name">{t.label}</span>
              <span className="hm-coll-count">{pools[t.id].length}</span>
            </div>
          ))}
        </SideSection>
        {several && (
          <SideSection id="radar:accounts" title="Accounts" count={accountList.length}>
            <div className={`hm-coll${!accountId ? ' on' : ''}`} onClick={() => update({ launchpadAccount: null })}>
              <Icon name="user" size={14} className="hm-coll-icon" />
              <span className="hm-coll-name">All accounts</span>
            </div>
            {accountList.map((a) => (
              <div
                key={a.id}
                className={`hm-coll${accountId === a.id ? ' on' : ''}`}
                onClick={() => update({ launchpadAccount: a.id })}
                title={`${a.login} on ${a.site || a.host}`}
              >
                {a.avatarUrl ? <img className="hm-coll-avatar" src={a.avatarUrl} alt="" /> : <HostIcon kind={a.kind} size={14} />}
                <span className="hm-coll-name">{a.login}</span>
                <span className="hm-coll-count">{a.site || a.host}</span>
              </div>
            ))}
          </SideSection>
        )}
      </div>
    </>
  );

  const main = (
    <>
      {tabs}
      <section className="hm-main launchpad">
        <header className="hm-head">
          <div className="hm-title">
            <Icon name={current.icon} size={18} className="hm-title-icon" />
            <h1>{current.label}</h1>
            <span className="ph-spacer" />
            {(loading || updated) && <span className="lp-updated">{loading ? 'Updating…' : updated}</span>}
            <button className="icon-btn" title="Refresh" onClick={load} disabled={loading}>
              <Icon name="refresh" size={15} />
            </button>
          </div>
          <div className="hm-summary">{current.about}</div>
        </header>
        <div className="hm-tools">
          <div className="home-search hm-search">
            <Icon name="search" size={14} />
            <input value={q} placeholder={`Search ${current.label.toLowerCase()}`} spellCheck={false} onChange={(e) => setQ(e.target.value)} />
            {q && (
              <button className="icon-btn" onClick={() => setQ('')}>
                <Icon name="x" size={12} />
              </button>
            )}
          </div>
          <button ref={repoBtn} className="lp-repo-btn" onClick={() => setRepoAnchor(repoAnchor ? null : repoBtn.current.getBoundingClientRect())}>
            <Icon name="folder" size={14} />
            <span>{repo || 'All repositories'}</span>
            <Icon name="chevronDown" size={12} />
          </button>
          {repoAnchor && (
            <Popover anchor={repoAnchor} onClose={() => setRepoAnchor(null)} ignore={repoBtn.current} className="picker-pop" width={320}>
              <SearchList
                placeholder="Filter repositories"
                groups={[
                  { id: 'all', items: [{ id: '__all', label: 'All repositories', icon: 'list', current: !repo, static: true }] },
                  { id: 'repos', label: 'Repositories', items: repoOptions.map((r) => ({ id: r, label: r, icon: 'folder', current: r === repo })) },
                ]}
                onPick={(it) => {
                  setRepo(it.id === '__all' ? null : it.id);
                  setRepoAnchor(null);
                }}
              />
            </Popover>
          )}
        </div>

        <div className="hm-list lp-list">
        {needsLogin ? (
          <div className="lp-empty">
            <Icon name="user" size={30} />
            <h2>Add an account</h2>
            <p>
              Add your account on GitHub, GitLab, Bitbucket, Gitea, Codeberg or Azure DevOps to see the pull requests, merge requests and issues
              you’re involved in, across all your repositories. Several accounts work too.
            </p>
            <button className="btn primary" onClick={onSignIn}>
              Add an account
            </button>
          </div>
        ) : (
          <div className="lp-table">
            <div className="lp-row lp-header">
              <span className="lp-c-pin" title="Pinned">
                <Icon name="pin" size={13} />
              </span>
              <span className="lp-c-snooze" title="Snooze">
                <Icon name="clock" size={13} />
              </span>
              <span className="lp-c-status">Status</span>
              <span className="lp-c-item">Item</span>
              <span className="lp-c-updated">Updated</span>
            </div>
            {error && (tab === 'prs' || tab === 'issues' || tab === 'all') && (
              <div className="lp-error">
                <Icon name="alert" size={14} /> {error.message}
              </div>
            )}
            {(tab === 'prs' || tab === 'issues' || tab === 'all') &&
              errors.map((e) => (
                <div key={e.accountId} className="lp-error">
                  <HostIcon kind={e.kind} size={14} /> <b>{e.login}</b>: {e.message}
                </div>
              ))}
            {!loading && items.length === 0 && (
              <div className="lp-none">{tab === 'snoozed' ? 'Nothing snoozed.' : tab === 'wips' ? 'No uncommitted work in your repositories.' : 'Nothing here. Nice.'}</div>
            )}
            {items.map((it) => {
              const local = localFor(it);
              return (
                <div key={it.id} className={`lp-row${isPinned(it.id) ? ' pinned' : ''}`} onDoubleClick={() => activate(it)} onContextMenu={(e) => rowMenu(it, e)}>
                  <button className={`lp-c-pin icon-btn${isPinned(it.id) ? ' on' : ''}`} title={isPinned(it.id) ? 'Unpin' : 'Pin to top'} onClick={() => togglePin(it.id)}>
                    <Icon name="pin" size={13} />
                  </button>
                  <button className={`lp-c-snooze icon-btn${isSnoozed(it.id) ? ' on' : ''}`} title={isSnoozed(it.id) ? 'Unsnooze' : 'Snooze'} onClick={() => snooze(it)}>
                    <Icon name="clock" size={13} />
                  </button>
                  <span className="lp-c-status">
                    <StatusBadge item={it} />
                  </span>
                  <div className="lp-c-item">
                    <div className="lp-title" onClick={() => activate(it)}>
                      {it.title}
                    </div>
                    <div className="lp-meta">
                      {it.kind === 'wip' ? (
                        <>
                          <span className="lp-repo">
                            <Icon name="branch" size={11} /> {it.branch || 'detached'}
                          </span>
                          {it.counts.modified > 0 && (
                            <span className="wip-count mod">
                              <Icon name="edit" size={11} /> {it.counts.modified}
                            </span>
                          )}
                          {it.counts.added > 0 && (
                            <span className="wip-count add">
                              <Icon name="plus" size={11} /> {it.counts.added}
                            </span>
                          )}
                          {it.counts.deleted > 0 && (
                            <span className="wip-count del">
                              <Icon name="minus" size={11} /> {it.counts.deleted}
                            </span>
                          )}
                        </>
                      ) : (
                        <>
                          {it.hostKind && (
                            <span className="lp-acct" title={`From ${it.accountLogin} on ${it.host}`}>
                              <HostIcon kind={it.hostKind} size={11} />
                              {several && it.accountLogin}
                            </span>
                          )}
                          {it.avatarUrl && <img className="lp-avatar" src={it.avatarUrl} alt="" />}
                          <span className="lp-repo">
                            <Icon name={it.kind === 'pr' ? 'pullRequest' : 'issue'} size={11} /> {it.repo} #{it.number}
                          </span>
                          {it.kind === 'pr' && it.branch && (
                            <span className="lp-branch" title={`${it.branch} → ${it.base}`}>
                              {it.branch} → {it.base}
                            </span>
                          )}
                          <span>@{it.author}</span>
                          {it.roles
                            .filter((r) => ROLE_LABEL[r])
                            .map((r) => (
                              <span key={r} className="lp-role">
                                {ROLE_LABEL[r]}
                              </span>
                            ))}
                          {it.kind === 'pr' && it.additions != null && (
                            <span className="lp-diff">
                              <span className="add">+{it.additions}</span> <span className="del">−{it.deletions}</span>
                            </span>
                          )}
                          {it.comments > 0 && (
                            <span>
                              <Icon name="message" size={11} /> {it.comments}
                            </span>
                          )}
                          {(it.labels || []).map((l) => (
                            <span key={l.name} className="lp-label" style={{ borderColor: l.color, color: l.color }}>
                              {l.name}
                            </span>
                          ))}
                        </>
                      )}
                    </div>
                  </div>
                  <span className="lp-c-updated">
                    {it.updatedAt ? ago(it.updatedAt) : ''}
                    <span className="lp-actions">
                      {canCheckout(it) && local && (
                        <button className="btn btn-xs" onClick={() => checkoutPr(it)} title={`Check out ${it.branch} in ${basename(local)}`}>
                          <Icon name="branch" size={11} /> Checkout
                        </button>
                      )}
                      {it.kind === 'wip' && (
                        <button className="btn btn-xs" onClick={() => onOpenPath(it.localPath)}>
                          Open
                        </button>
                      )}
                      {it.url && (
                        <button className="icon-btn" title={`Open on ${hostLabel(it.hostKind || 'github', it.host)}`} onClick={() => app.openExternal(it.url)}>
                          <Icon name="external" size={13} />
                        </button>
                      )}
                      <button className="icon-btn" title="More" onClick={(e) => rowMenu(it, e)}>
                        <Icon name="more" size={14} />
                      </button>
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        )}
        </div>
      </section>
    </>
  );

  return <Frame side={side} main={main} sideWidth={sideWidth} onSideWidth={onSideWidth} />;
}
