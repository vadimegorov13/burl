import React, { useEffect, useRef, useState } from 'react';
import { app } from '../api.js';
import { ui } from '../ui.js';
import { Icon, Picture, Spinner } from './common.jsx';
import { Select, Toggle } from './Dropdown.jsx';
import { KINDS, kindInfo, tokenUrl, TOKEN_HELP, TOKEN_PLACEHOLDER, siteName, SOURCE_LABEL, gitTargets, cliOffers, cleanHost } from '../lib/accounts.js';
import { keychainName } from '../platform.js';

// Settings › Accounts: every account Burl signs in with, on any Git host, and
// the form that adds one. Also the small pieces Radar and the git login
// prompt use to show which account something belongs to.

export function HostIcon({ kind, size = 14 }) {
  return <Icon name={kindInfo(kind).icon} size={size} />;
}

export function AccountAvatar({ account, size = 36 }) {
  const [failed, setFailed] = useState(false);
  const style = { width: size, height: size };
  if (account && account.avatarUrl && !failed) {
    return <Picture className="acct-avatar" src={account.avatarUrl} size={size} style={style} onError={() => setFailed(true)} />;
  }
  return (
    <span className="acct-avatar acct-avatar-icon" style={style}>
      <HostIcon kind={account && account.kind} size={Math.round(size * 0.55)} />
    </span>
  );
}

function Row({ label, hint, children }) {
  return (
    <div className="pref-row">
      <div className="pref-label">
        <div>{label}</div>
        {hint && <div className="pref-hint">{hint}</div>}
      </div>
      <div className="pref-control">{children}</div>
    </div>
  );
}

const SCOPE_EFFECT = {
  repo: 'private repositories won’t show in Radar and git can’t use it for them',
  read_api: 'Radar can’t list your merge requests and issues',
  write_repository: 'git can’t push with it',
};

function AccountCard({ a, group, several, onRemove, onReplace, onUseForGit }) {
  const missing = a.missingScopes || [];
  return (
    <div className="acct-card">
      <div className="acct-main">
        <AccountAvatar account={a} size={40} />
        <div className="acct-who">
          <b>{a.name || a.login}</b>
          <span className="acct-line">
            @{a.login}
            <span className="acct-dot">·</span>
            <HostIcon kind={a.kind} size={12} /> {a.site}
            {several && a.defaultForHost && <span className="acct-badge">Default for {group}</span>}
          </span>
          <span className="acct-src">
            <Icon name="checkCircle" size={12} /> Added {SOURCE_LABEL[a.source] || ''}
          </span>
        </div>
        <button className="btn btn-sm" onClick={onRemove}>
          <Icon name="trash" size={13} /> Remove
        </button>
      </div>
      {missing.length > 0 && (
        <div className="help-box warn" role="alert">
          <Icon name="alert" size={16} />
          <div>
            This token is missing{' '}
            {missing.map((s, i) => (
              <React.Fragment key={s}>
                {i > 0 && ' and '}
                <code>{s}</code>
              </React.Fragment>
            ))}
            , so {missing.map((s) => SCOPE_EFFECT[s] || `it can’t do everything Burl needs`).join(', and ')}.
            <div className="help-actions">
              <button className="btn btn-sm" onClick={onReplace}>
                <Icon name="external" size={12} /> Replace the token…
              </button>
            </div>
          </div>
        </div>
      )}
      <div className="acct-git">
        <div>
          <div className="acct-git-title">Use for git</div>
          <div className="pref-hint">
            Push, pull and clone over HTTPS to {a.gitHost}
            {a.org ? ` (${a.org})` : ''} with this login, without password prompts. Off: git uses your other saved logins or asks.
          </div>
        </div>
        <Toggle label="Use this account for git" checked={a.useForGit} onChange={onUseForGit} />
      </div>
    </div>
  );
}

function DeviceCode({ flow, onCancel }) {
  return (
    <div className="acct-device">
      <div>
        Enter this code on the page that just opened in your browser (it’s copied too):
        <div className="acct-code">{flow.userCode}</div>
        <span className="pref-hint">
          <Spinner size={11} /> Waiting for the browser… Burl finishes by itself once you approve.
        </span>
      </div>
      <div className="acct-device-actions">
        <button className="btn btn-sm" onClick={() => app.openExternal(flow.verificationUriComplete || flow.verificationUri)}>
          <Icon name="external" size={12} /> Open the page again
        </button>
        <button className="link-btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** replacing: the account whose token is being replaced. A token for the same login takes its place and keeps its settings. */
function AddAccount({ accounts, replacing = null, onAdded, onCancel }) {
  const [kind, setKind] = useState(replacing ? replacing.kind : 'github');
  const [host, setHost] = useState(replacing ? replacing.gitHost || replacing.host : KINDS[0].host);
  const [org, setOrg] = useState((replacing && replacing.org) || '');
  const [email, setEmail] = useState((replacing && replacing.email) || '');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [detected, setDetected] = useState(null);
  const [flow, setFlow] = useState(null);
  const flowRef = useRef(null);
  const tokenRef = useRef(null);
  const info = kindInfo(kind);

  // the form is under the accounts: bring it into view, ready for the token
  useEffect(() => {
    if (!replacing) return;
    tokenRef.current.closest('.acct-add').scrollIntoView({ block: 'nearest' });
    tokenRef.current.focus({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    app.accountsDetect().then(setDetected).catch(() => setDetected([]));
    return () => {
      flowRef.current = null;
    };
  }, []);

  const h = info.hostField ? cleanHost(host) || info.host : info.host;
  const offers = cliOffers(detected, kind, h);
  const site = kind === 'azure' ? siteName('azure', org.trim() ? `dev.azure.com/${org.trim()}` : '') : siteName(kind, h);
  const url = tokenUrl(kind, h, org);
  const canDevice = !!(accounts.deviceFlow && accounts.deviceFlow[kind]) && ((kind === 'github' && h === 'github.com') || (kind === 'gitlab' && h === 'gitlab.com'));
  const ready = token.trim() && (!info.email || email.includes('@')) && (!info.org || org.trim());

  const stopFlow = () => {
    flowRef.current = null;
    setFlow(null);
  };
  const pickKind = (k) => {
    setKind(k);
    setHost(kindInfo(k).host);
    setToken('');
    setError(null);
    stopFlow();
  };
  const run = async (label, fn) => {
    setBusy(label);
    setError(null);
    try {
      const a = await fn();
      setToken('');
      onAdded(a);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const poll = (id, interval) =>
    setTimeout(async () => {
      if (flowRef.current !== id) return;
      try {
        const r = await app.accountDevicePoll(id);
        if (flowRef.current !== id) return;
        if (r.status === 'pending') return poll(id, r.interval || interval);
        stopFlow();
        if (r.status === 'done') onAdded(r.account);
        else setError(r.status === 'denied' ? 'The sign-in was declined in the browser. Nothing was added.' : 'The code expired before the sign-in finished. Start again.');
      } catch (e) {
        stopFlow();
        setError(e.message);
      }
    }, Math.max(1, interval || 5) * 1000);

  const startFlow = async () => {
    setBusy('device');
    setError(null);
    try {
      const f = await app.accountDeviceStart(kind, h);
      flowRef.current = f.flowId;
      setFlow(f);
      app.copy(f.userCode).catch(() => {});
      app.openExternal(f.verificationUriComplete || f.verificationUri);
      poll(f.flowId, f.interval);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const cliName = (src) => (src === 'gh' ? 'GitHub CLI' : 'GitLab CLI');

  return (
    <div className="acct-add">
      <div className="acct-add-head">
        <b>{replacing ? `Replace the token for ${replacing.login}` : 'Add an account'}</b>
        {onCancel && (
          <button className="link-btn" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      {!replacing && (
        <>
          <Row label="Where" hint="The service the account is on.">
            <Select value={kind} width={240} onChange={pickKind} options={KINDS.map((k) => ({ value: k.id, label: k.label, icon: k.icon }))} />
          </Row>
          {info.hostField && (
            <Row label="Server" hint={info.hostHint}>
              <input className="acct-input" aria-label="Server" value={host} spellCheck={false} autoCapitalize="off" placeholder={info.host} onChange={(e) => setHost(e.target.value)} />
            </Row>
          )}
          {info.org && (
            <Row label="Organization" hint="The name after dev.azure.com/ in your organization’s address.">
              <div className="acct-prefix">
                <span>dev.azure.com/</span>
                <input aria-label="Organization" value={org} spellCheck={false} autoCapitalize="off" placeholder="your-organization" onChange={(e) => setOrg(e.target.value)} />
              </div>
            </Row>
          )}
        </>
      )}

      {!replacing && (offers.length > 0 || canDevice) && (
        <div className="acct-quick">
          {offers.map((o) => (
            <button key={`${o.source}:${o.host}:${o.login}`} className="gh-continue" disabled={!!busy} onClick={() => run(`cli:${o.login}`, () => app.accountAdd({ kind, host: o.host, method: o.source, login: o.login }))}>
              <HostIcon kind={kind} size={22} />
              <div>
                <b>
                  Use {o.login} from the {cliName(o.source)}
                </b>
                <span>Already signed in on this computer. Burl asks the CLI for the login when it needs it; nothing is copied.</span>
              </div>
              {busy === `cli:${o.login}` ? <Spinner /> : <Icon name="chevronRight" size={16} />}
            </button>
          ))}
          {canDevice &&
            (flow ? (
              <DeviceCode flow={flow} onCancel={stopFlow} />
            ) : (
              <button className="gh-continue" disabled={!!busy} onClick={startFlow}>
                <HostIcon kind={kind} size={22} />
                <div>
                  <b>Sign in with the browser</b>
                  <span>Opens {site} to approve Burl. No token to copy.</span>
                </div>
                {busy === 'device' ? <Spinner /> : <Icon name="chevronRight" size={16} />}
              </button>
            ))}
          <div className="gh-or">
            <span>or use a token</span>
          </div>
        </div>
      )}

      <ol className="gh-steps">
        <li>
          <button className="btn btn-sm" disabled={!url} onClick={() => app.openExternal(url)} title={url ? undefined : 'Enter the organization first'}>
            <Icon name="external" size={12} /> Create a token on {site}
          </button>
          <span className="pref-hint">{TOKEN_HELP[kind]}</span>
        </li>
        <li>
          <form
            className="acct-token-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (ready && !busy) run('token', () => app.accountAdd({ kind, host: h, method: 'token', token, email, org }));
            }}
          >
            {info.email && <input type="email" aria-label="Email" value={email} placeholder="Your Atlassian account’s email" spellCheck={false} autoCapitalize="off" onChange={(e) => setEmail(e.target.value)} />}
            <div className="acct-token-row">
              <input ref={tokenRef} type="password" aria-label="Access token" value={token} placeholder={TOKEN_PLACEHOLDER[kind]} spellCheck={false} onChange={(e) => setToken(e.target.value)} />
              <button className="btn primary" disabled={!ready || !!busy} type="submit">
                {busy === 'token' ? 'Checking…' : replacing ? 'Replace' : 'Add'}
              </button>
            </div>
          </form>
        </li>
      </ol>
      <p className="pref-hint">Burl checks the token with {site} before saving it. It’s kept in {keychainName()} and only ever sent to {site}.</p>
      {error && (
        <div className="gh-error">
          <Icon name="alert" size={14} /> {error}
        </div>
      )}
    </div>
  );
}

export default function AccountsSettings({ accounts, onChanged }) {
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState(null);
  if (!accounts) return <Spinner />;
  const list = accounts.accounts || [];
  const groups = gitTargets(list);

  const act = async (fn) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    }
    onChanged();
  };
  const remove = async (a) => {
    const cli = a.source === 'gh' || a.source === 'glab';
    const ok = await ui.confirm({
      title: `Remove ${a.login} on ${a.site}?`,
      message: cli
        ? `Burl stops using this login. You stay signed in to the ${a.source === 'gh' ? 'GitHub' : 'GitLab'} CLI, and you can add the account here again any time.`
        : `Burl forgets this account and deletes its token from ${keychainName()}. The token itself keeps working until you revoke it on ${a.site}. You can add the account again any time.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (ok) act(() => app.accountRemove(a.id));
  };
  const setDefault = (g, v) => {
    const cur = g.accounts.find((a) => a.defaultForHost);
    if (v === '__ask') return cur ? act(() => app.accountUpdate(cur.id, { defaultForHost: false })) : undefined;
    return act(() => app.accountUpdate(v, { defaultForHost: true }));
  };

  return (
    <div className="acct">
      {groups.map((g) => (
        <section key={g.key} className="acct-group">
          {g.accounts.length > 1 && (
            <Row label={`For git on ${g.label}`} hint="Signs in when a repository’s address doesn’t name an account. With “Ask each time”, Burl shows a choice when git needs a login.">
              <Select
                value={(g.accounts.find((a) => a.defaultForHost) || {}).id || '__ask'}
                width={240}
                onChange={(v) => setDefault(g, v)}
                options={[
                  ...g.accounts.map((a) => ({ value: a.id, label: a.login, img: a.avatarUrl || undefined, icon: a.avatarUrl ? undefined : kindInfo(a.kind).icon })),
                  { value: '__ask', label: 'Ask each time' },
                ]}
              />
            </Row>
          )}
          {g.accounts.map((a) => (
            <AccountCard
              key={a.id}
              a={a}
              group={g.label}
              several={g.accounts.length > 1}
              onRemove={() => remove(a)}
              onReplace={() => {
                setAdding(a);
                const page = tokenUrl(a.kind, a.gitHost || a.host, a.org);
                if (page) app.openExternal(page);
              }}
              onUseForGit={(on) => act(() => app.accountUpdate(a.id, { useForGit: on }))}
            />
          ))}
        </section>
      ))}
      {error && (
        <div className="gh-error">
          <Icon name="alert" size={14} /> {error}
        </div>
      )}
      {adding || list.length === 0 ? (
        <AddAccount
          key={adding && adding.id ? adding.id : 'new'}
          accounts={accounts}
          replacing={adding && adding.id ? adding : null}
          onAdded={(a) => {
            setAdding(false);
            onChanged();
            if (a && a.login) ui.toast(`${adding && adding.id === a.id ? 'Replaced the token for' : 'Added'} ${a.login} on ${a.site}`, { kind: 'success' });
          }}
          onCancel={list.length ? () => setAdding(false) : null}
        />
      ) : (
        <button className="btn acct-add-btn" onClick={() => setAdding(true)}>
          <Icon name="plus" size={13} /> Add account
        </button>
      )}
    </div>
  );
}

/** Body of the git login prompt when several accounts could answer: pick one, or type a login. */
export function AccountChoice({ host, accounts, onPick, onManual }) {
  const first = useRef(null);
  useEffect(() => {
    const t = setTimeout(() => first.current && first.current.focus(), 30);
    return () => clearTimeout(t);
  }, []);
  const move = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const btns = [...e.currentTarget.querySelectorAll('button')];
    const i = btns.indexOf(document.activeElement);
    btns[(i + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length].focus();
  };
  return (
    <>
      <p className="modal-message">
        Git needs to sign in to {host}, and more than one of your accounts can. To skip this question, choose a default for {host} in Settings › Accounts.
      </p>
      <div className="acct-choices" onKeyDown={move}>
        {accounts.map((a, i) => (
          <button key={a.id} ref={i === 0 ? first : undefined} className="gh-continue" onClick={() => onPick(a)}>
            <AccountAvatar account={a} size={28} />
            <div>
              <b>{a.name || a.login}</b>
              <span>
                @{a.login} · {a.site}
              </span>
            </div>
            <Icon name="chevronRight" size={16} />
          </button>
        ))}
      </div>
      <button className="link-btn" onClick={onManual}>
        Type a different login instead
      </button>
    </>
  );
}
