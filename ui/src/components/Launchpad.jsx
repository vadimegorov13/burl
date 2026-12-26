import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { git, app, on, popupMenu } from '../api.js';
import { ui } from '../ui.js';
import { basename } from '../lib/format.js';
import { Icon } from './common.jsx';
import { Popover, SearchList } from './Dropdown.jsx';
import { HostIcon } from './Accounts.jsx';
import Frame, { SideTitle, SideSection } from './Frame.jsx';
import KeyList from './KeyList.jsx';
import { hostLabel, forAccount, remoteKey, itemKey } from '../lib/accounts.js';
import { hostFor } from '../lib/hosting.js';
import { isMine, isSnoozed, stateWords, toReview } from '../lib/library.js';
import { isMod, keys } from '../platform.js';

// Radar's lists, in the side card; the main card shows the chosen one.
const TABS = [
  { id: 'prs', label: 'Mine', title: 'My pull requests', icon: 'pullRequest', about: 'Pull requests you opened or are assigned to.' },
  { id: 'review', label: 'Waiting for my review', icon: 'eye', about: 'Pull requests where someone asked for your review.' },
  { id: 'issues', label: 'Issues', title: 'My issues', icon: 'issue', about: 'Issues you opened or are assigned to.' },
  { id: 'all', label: 'All', title: 'All pull requests and issues', icon: 'list', about: 'Everything you’re involved in, across all your repositories.' },
  { id: 'snoozed', label: 'Snoozed', icon: 'clock', about: 'What you put off. Each item comes back when its snooze ends.' },
  { id: 'wips', label: 'On this computer', title: 'Uncommitted work', icon: 'edit', about: 'Repositories on this computer with changes that aren’t committed yet.', local: true },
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
  const tableRef = useRef(null);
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
          title: s.name,
          url: (hostFor(s.remote) || {}).web || null,
          repo: s.slug || s.name,
          branch: s.branch,
          counts: s.counts,
          localPath: s.path,
        })),
    [summaries],
  );

  const snoozedNow = (id) => isSnoozed(lp.snoozed, id);
  const isPinned = (id) => (lp.pinned || []).includes(id);

  const prs = forAccount((data && data.prs) || [], accountId);
  const issues = forAccount((data && data.issues) || [], accountId);
  const errors = ((data && data.errors) || []).filter((e) => !accountId || e.accountId === accountId);
  const everything = [...prs, ...issues, ...wips];
  const pools = {
    prs: prs.filter((i) => isMine(i) && !snoozedNow(i.id)),
    review: prs.filter((i) => toReview(i) && !snoozedNow(i.id)),
    issues: issues.filter((i) => !snoozedNow(i.id)),
    wips: wips.filter((i) => !snoozedNow(i.id)),
    all: [...prs, ...issues].filter((i) => !snoozedNow(i.id)),
    snoozed: everything.filter((i) => snoozedNow(i.id)),
  };

  const current = TABS.find((t) => t.id === tab) || TABS[0];
  const heading = current.title || current.label;
  const query = q.trim().toLowerCase();
  const items = pools[current.id]
    .filter((i) => !repo || i.repo === repo)
    .filter((i) => !query || `${i.title} ${i.repo} ${i.author || ''} ${i.branch || ''} #${i.number || ''}`.toLowerCase().includes(query))
    .sort((a, b) => Number(isPinned(b.id)) - Number(isPinned(a.id)));

  const setLp = (patch) => update({ launchpad: { ...lp, ...patch } });
  const togglePin = (id) => setLp({ pinned: isPinned(id) ? lp.pinned.filter((x) => x !== id) : [...(lp.pinned || []), id] });
  const snooze = async (item) => {
    if (snoozedNow(item.id)) {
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
    ui.toast('Snoozed. It’s under Snoozed until then.');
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
      ...(item.url ? [{ id: 'open', hint: item.kind === 'wip' ? keys('⌘-click') : undefined, label: `Open on ${hostLabel(item.hostKind || (hostFor(item.url) || {}).kind || 'github', item.host || 'github.com')}`, icon: 'external' }, { id: 'copy', label: 'Copy link', icon: 'link' }] : []),
      ...(canCheckout(item) && local ? [{ id: 'checkout', label: `Check out ${item.branch}`, icon: 'branch' }] : []),
      ...(local ? [{ id: 'repo', label: `Open ${basename(local)} in Burl`, icon: 'folder', hint: item.kind === 'wip' ? undefined : keys('⌘-click') }] : []),
      { type: 'separator' },
      { id: 'pin', label: isPinned(item.id) ? 'Unpin' : 'Pin to top', icon: 'pin' },
      { id: 'snooze', label: snoozedNow(item.id) ? 'Unsnooze' : 'Snooze…', icon: 'clock' },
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

  // ⌘-click: the other place, Burl for a pull request and the browser for uncommitted work
  const openOther = (item) => {
    const local = localFor(item);
    if (item.kind === 'wip') {
      if (item.url) app.openExternal(item.url);
      else ui.toast(`${item.title} has no page on the web.`);
    } else if (local) onOpenPath(local);
    else ui.toast(`${item.repo} isn’t on this computer yet. Clone it to open it in Burl.`);
  };

  const repoOptions = [...new Set(everything.map((i) => i.repo).filter(Boolean))].sort();
  const needsLogin = !signedIn && !current.local && tab !== 'snoozed';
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

  // The status column is as wide as its longest label.
  useLayoutEffect(() => {
    const el = tableRef.current;
    if (!el) return;
    const widths = [...el.querySelectorAll('.lp-status')].map((x) => x.offsetWidth);
    if (widths.length) el.style.setProperty('--status-w', `${Math.max(...widths)}px`);
  });

  const listRow = (t) => (
    <div key={t.id} role="option" aria-selected={current.id === t.id} data-key={t.id} className={`hm-coll${current.id === t.id ? ' on' : ''}${t.id === 'snoozed' ? ' apart' : ''}`} onClick={() => pick(t.id)} title={t.about}>
      <Icon name={t.icon} size={14} className="hm-coll-icon" />
      <span className="hm-coll-name">{t.label}</span>
      <span className="hm-coll-count">{pools[t.id].length}</span>
    </div>
  );

  const side = (
    <>
      {sideTop}
      <SideTitle title="Radar" busy={loading} actions={[{ label: 'Refresh', icon: 'refresh', onClick: load }]} />
      <div className="side-scroll">
        <SideSection id="radar:lists" title="Pull requests and issues">
          {TABS.filter((t) => !t.local).map(listRow)}
        </SideSection>
        <SideSection id="radar:local" title="Uncommitted work">
          {TABS.filter((t) => t.local).map(listRow)}
        </SideSection>
        {several && (
          <SideSection id="radar:accounts" title="Accounts" count={accountList.length}>
            <div role="option" aria-selected={!accountId} data-key="all" className={`hm-coll${!accountId ? ' on' : ''}`} onClick={() => update({ launchpadAccount: null })}>
              <Icon name="user" size={14} className="hm-coll-icon" />
              <span className="hm-coll-name">All accounts</span>
            </div>
            {accountList.map((a) => (
              <div
                key={a.id}
                role="option"
                aria-selected={accountId === a.id}
                data-key={a.id}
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
            <h1>{heading}</h1>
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
            <input value={q} placeholder={`Search ${heading.toLowerCase()}`} aria-label={`Search ${heading.toLowerCase()}`} spellCheck={false} onChange={(e) => setQ(e.target.value)} />
            {q && (
              <button className="icon-btn" title="Clear the search" onClick={() => setQ('')}>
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
          <KeyList className="lp-table" label={heading} innerRef={tableRef}>
            <div className="lp-row lp-header">
              <span className="lp-c-status">Status</span>
              <span className="lp-c-item">Title</span>
              <span className="lp-c-updated">{!current.local && 'Updated'}</span>
            </div>
            {error && !current.local && (
              <div className="lp-error">
                <Icon name="alert" size={14} /> {error.message}
              </div>
            )}
            {!current.local &&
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
              const pinned = isPinned(it.id);
              const act = (fn) => (e) => {
                e.stopPropagation();
                fn(e);
              };
              return (
                <div
                  key={it.id}
                  role="option"
                  aria-selected={false}
                  aria-label={[it.title, it.kind !== 'wip' && it.status && it.status.label, it.repo, pinned && 'pinned'].filter(Boolean).join(', ')}
                  data-key={it.id}
                  data-name={it.title}
                  className={`lp-row${pinned ? ' pinned' : ''}`}
                  title={it.title}
                  onClick={(e) => (isMod(e) ? openOther(it) : activate(it))}
                  onContextMenu={(e) => rowMenu(it, e)}
                >
                  <span className="lp-c-status">
                    <StatusBadge item={it} />
                  </span>
                  <div className="lp-c-item">
                    <div className="lp-title">
                      {pinned && (
                        <span className="lp-pinned" role="img" aria-label="Pinned" title="Pinned to the top">
                          <Icon name="pin" size={12} />
                        </span>
                      )}
                      <span>{it.title}</span>
                    </div>
                    <div className="lp-meta">
                      {it.kind === 'wip' ? (
                        <>
                          <span className="lp-repo">
                            <Icon name="branch" size={11} /> <span>{it.branch || 'detached'}</span>
                          </span>
                          {stateWords({ counts: it.counts }).map((w) => (
                            <span key={w}>{w}</span>
                          ))}
                        </>
                      ) : (
                        <>
                          <span className="lp-repo" title={it.hostKind ? `${it.repo}, from ${it.accountLogin} on ${it.host}` : it.repo}>
                            <HostIcon kind={it.hostKind || 'github'} size={12} /> <span>{it.repo}</span>
                          </span>
                          <span className="lp-num">#{it.number}</span>
                          <span className="lp-author" title={it.author}>
                            {it.avatarUrl && <img className="lp-avatar" src={it.avatarUrl} alt="" />}
                            <span>{it.author}</span>
                          </span>
                          {it.kind === 'pr' && it.additions != null && (
                            <span className="lp-diff" title={`${it.additions} lines added, ${it.deletions} removed`}>
                              <span className="add">+{it.additions}</span> <span className="del">−{it.deletions}</span>
                            </span>
                          )}
                          {tab !== 'review' &&
                            it.roles
                              .filter((r) => ROLE_LABEL[r])
                              .map((r) => (
                                <span key={r} className="lp-role">
                                  {ROLE_LABEL[r]}
                                </span>
                              ))}
                          {it.comments > 0 && (
                            <span className="lp-more" title={`${it.comments} comment${it.comments === 1 ? '' : 's'}`}>
                              <Icon name="message" size={11} /> {it.comments}
                            </span>
                          )}
                          {(it.labels || []).map((l) => (
                            <span key={l.name} className="lp-label lp-more" style={{ borderColor: l.color }}>
                              {l.name}
                            </span>
                          ))}
                          {it.kind === 'pr' && it.branch && (
                            <span className="lp-branch lp-more" title={`${it.branch} → ${it.base}`}>
                              {it.branch} → {it.base}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                  <span className="lp-c-updated">{it.updatedAt ? ago(it.updatedAt) : ''}</span>
                  <span className="lp-actions">
                    {canCheckout(it) && local && (
                      <button className="btn btn-xs" onClick={act(() => checkoutPr(it))} title={`Check out ${it.branch} in ${basename(local)}`}>
                        <Icon name="branch" size={11} /> Checkout
                      </button>
                    )}
                    <button className={`icon-btn${pinned ? ' on' : ''}`} title={pinned ? 'Unpin' : 'Pin to top'} onClick={act(() => togglePin(it.id))}>
                      <Icon name="pin" size={13} />
                    </button>
                    <button className={`icon-btn${snoozedNow(it.id) ? ' on' : ''}`} title={snoozedNow(it.id) ? 'Unsnooze' : 'Snooze…'} onClick={act(() => snooze(it))}>
                      <Icon name="clock" size={13} />
                    </button>
                    <button className="icon-btn" title="More" onClick={act((e) => rowMenu(it, e))}>
                      <Icon name="more" size={14} />
                    </button>
                  </span>
                </div>
              );
            })}
          </KeyList>
        )}
        </div>
      </section>
    </>
  );

  return <Frame side={side} main={main} sideWidth={sideWidth} onSideWidth={onSideWidth} />;
}
