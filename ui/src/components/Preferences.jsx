import React, { useEffect, useState } from 'react';
import { app, git } from '../api.js';
import { ui } from '../ui.js';
import { current } from '../current.js';
import { Icon, Spinner } from './common.jsx';
import { Select, Toggle } from './Dropdown.jsx';
import { COLUMN_DEFS, DEFAULT_COLUMNS, resolveColumns } from '../lib/columns.js';
import { THEMES, ACCENTS, derive, findTheme, currentTheme } from '../theme.js';
import { fileManager, isMac, isWindows, keys, systemName } from '../platform.js';

const SECTIONS = [
  { id: 'appearance', label: 'Appearance', icon: 'edit' },
  { id: 'general', label: 'General', icon: 'gear' },
  { id: 'github', label: 'GitHub', icon: 'github' },
  { id: 'git', label: 'Git', icon: 'branch' },
  { id: 'graph', label: 'Commit graph', icon: 'commit' },
  { id: 'shortcuts', label: 'Shortcuts', icon: 'keyboard' },
];

// How GPG asks for a passphrase on each system.
const PINENTRY = () =>
  isMac ? 'pinentry-mac (brew install pinentry-mac)' : isWindows ? 'Gpg4win’s pinentry (gpg4win.org)' : 'your desktop’s pinentry (for example pinentry-gnome3)';

// Written the Mac way; keys() shows them as Ctrl+… on Windows and Linux.
const SHORTCUTS = [
  ['⌘P', 'Command palette'],
  ['⌘,', 'Settings'],
  ['⌥⌘1 · ⌥⌘2 · ⌥⌘3', 'Repositories · Radar · Graph'],
  ['⌘T', 'Open a repository in a new tab'],
  ['⌘O · ⇧⌘O · ⌥⌘N', 'Open · clone · create repository'],
  ['⌥⌘O', 'Scan a folder for repositories'],
  ['⌘T · ⌘W', 'New tab · close tab'],
  ['⌘1 … ⌘9', 'Switch to tab'],
  ['⌃⌘1 … ⌃⌘9', 'Open favorite repository'],
  ['⌃Tab · ⌃⇧Tab', 'Next / previous tab'],
  ['⌘F', 'Find in the loaded commits'],
  ['⇧⌘G', 'Search all history (message, author, changed code, file)'],
  ['⌥⌘Z', 'Undo the last git action'],
  ['⇧⌘Y', 'Undo history (reflog)'],
  ['↑ ↓', 'Move through commits'],
  ['⌘-click · ⇧-click · ⇧↑↓', 'Select several commits (add · range · extend)'],
  ['Esc', 'Clear a multi-commit selection'],
  ['⇧⌘H', 'Jump to HEAD'],
  ['⇧⌘W', 'Show working changes'],
  ['⇧⌘A', 'Stage all changes'],
  ['⌘↩', 'Commit'],
  ['⇧⌘F · ⇧⌘L · ⇧⌘P', 'Fetch · pull · push'],
  ['⌘B', 'New branch'],
  ['⇧⌘S · ⌥⇧⌘S', 'Stash · pop'],
  ['⌃` · ⌃⇧`', 'Toggle terminal · new terminal'],
  ['⇧⌘E · ⌥⌘T · ⌥⌘F', () => `Open in editor · ${isMac ? 'Terminal.app' : 'a terminal window'} · ${fileManager()}`],
  ['⌘J · ⇧⌘J', 'Toggle sidebar · details panel'],
  ['⌘R', 'Refresh'],
  ['Esc', 'Close diff / dialog'],
  ['p r s f e d', 'Interactive rebase: pick · reword · squash · fixup · edit · drop'],
  ['⌘0 · ⌘= · ⌘-', 'Actual size · zoom in · zoom out'],
];

// ---------------------------------------------------------------- git

const GIT_KEYS = ['user.name', 'user.email', 'commit.gpgsign', 'gpg.format', 'user.signingkey', 'fetch.prune', 'init.defaultBranch', 'push.autoSetupRemote', 'merge.conflictStyle'];

function TextSetting({ value, placeholder, onSave, width = 240, mono }) {
  const [v, setV] = useState(value || '');
  useEffect(() => setV(value || ''), [value]);
  const save = () => (v.trim() !== (value || '') ? onSave(v.trim()) : null);
  return (
    <input
      className={`pref-input${mono ? ' mono' : ''}`}
      style={{ width }}
      value={v}
      placeholder={placeholder}
      spellCheck={false}
      onChange={(e) => setV(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  );
}

function GitSettings() {
  const repo = current.repo ? current.repo.root : null;
  const [g, setG] = useState(null);
  const [local, setLocal] = useState(null);
  const load = () => {
    git.getConfig(null, GIT_KEYS.map((k) => `global:${k}`)).then((c) => setG(Object.fromEntries(GIT_KEYS.map((k) => [k, c[`global:${k}`]]))), () => setG({}));
    if (repo) git.getConfig(repo, ['local:user.name', 'local:user.email']).then(setLocal, () => setLocal({}));
  };
  useEffect(load, [repo]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = async (scope, key, value) => {
    try {
      await git.setConfig(scope === 'local' ? repo : null, scope, key, value == null || value === '' ? null : String(value));
      ui.toast('Saved to your git config', { kind: 'success', timeout: 1800 });
    } catch (e) {
      ui.error('Couldn’t save that setting', e);
    }
    load();
  };
  if (!g) return <Spinner />;
  const signing = g['commit.gpgsign'] === 'true';
  const format = g['gpg.format'] || 'openpgp';
  return (
    <>
      <h2>Git</h2>
      <p className="pref-hint">These are your own git settings (~/.gitconfig), the same ones git uses in {isMac ? 'Terminal' : 'a terminal'}. Burl has no separate copy.</p>
      <h3 className="pref-sub">You</h3>
      <Row label="Name" hint="On every commit you make.">
        <TextSetting value={g['user.name']} placeholder="Your Name" onSave={(v) => set('global', 'user.name', v)} />
      </Row>
      <Row label="Email" hint="Use the address your Git host knows, so commits link to your account.">
        <TextSetting value={g['user.email']} placeholder="you@example.com" onSave={(v) => set('global', 'user.email', v)} />
      </Row>
      {repo && local && (
        <Row label={`Only in ${repo.split('/').pop()}`} hint="Use a different name and email for this repository (for example a work address). Leave empty to use the ones above.">
          <div className="pref-stack">
            <TextSetting value={local['local:user.name']} placeholder={g['user.name'] || 'Name'} onSave={(v) => set('local', 'user.name', v)} width={200} />
            <TextSetting value={local['local:user.email']} placeholder={g['user.email'] || 'Email'} onSave={(v) => set('local', 'user.email', v)} width={200} />
          </div>
        </Row>
      )}
      <h3 className="pref-sub">Signing</h3>
      <Row label="Sign commits" hint={`Adds a verified signature to every commit. GPG keys ask for their passphrase through ${PINENTRY()}; SSH keys use your ssh-agent, and Burl asks for the passphrase if the key isn’t loaded.`}>
        <Toggle checked={signing} onChange={(on) => set('global', 'commit.gpgsign', on ? 'true' : null)} />
      </Row>
      <Row label="Signature type">
        <Select
          value={format}
          width={200}
          onChange={(v) => set('global', 'gpg.format', v === 'openpgp' ? null : v)}
          options={[
            { value: 'openpgp', label: 'GPG (OpenPGP)' },
            { value: 'ssh', label: 'SSH key' },
            { value: 'x509', label: 'X.509 (S/MIME)' },
          ]}
        />
      </Row>
      <Row label="Signing key" hint={format === 'ssh' ? 'The path to your public key, e.g. ~/.ssh/id_ed25519.pub' : 'Your GPG key ID. Leave empty to pick it by your email.'}>
        <TextSetting value={g['user.signingkey']} placeholder={format === 'ssh' ? '~/.ssh/id_ed25519.pub' : 'Key ID'} onSave={(v) => set('global', 'user.signingkey', v)} mono />
      </Row>
      <h3 className="pref-sub">Defaults</h3>
      <Row label="Clean up deleted remote branches" hint="When fetching, forget remote branches that were deleted on the server (fetch.prune).">
        <Toggle checked={g['fetch.prune'] === 'true'} onChange={(on) => set('global', 'fetch.prune', on ? 'true' : null)} />
      </Row>
      <Row label="Push new branches automatically" hint="The first push of a new branch creates it on the remote (push.autoSetupRemote).">
        <Toggle checked={g['push.autoSetupRemote'] === 'true'} onChange={(on) => set('global', 'push.autoSetupRemote', on ? 'true' : null)} />
      </Row>
      <Row label="Show the original in conflicts" hint="Conflicts also show the text from before both changes (merge.conflictStyle = zdiff3), so the conflict editor can offer it.">
        <Toggle checked={/diff3/.test(g['merge.conflictStyle'] || '')} onChange={(on) => set('global', 'merge.conflictStyle', on ? 'zdiff3' : null)} />
      </Row>
      <Row label="First branch in new repositories" hint="init.defaultBranch">
        <TextSetting value={g['init.defaultBranch']} placeholder="main" onSave={(v) => set('global', 'init.defaultBranch', v)} width={140} />
      </Row>
    </>
  );
}

// ---------------------------------------------------------------- updates

function Updates({ settings, update }) {
  const u = settings.updates || { auto: true };
  const [state, setState] = useState(null);
  const check = async () => {
    setState({ busy: true });
    try {
      setState(await app.checkForUpdates());
    } catch (e) {
      setState({ error: e.message });
    }
  };
  return (
    <>
      <Row label="Check for updates automatically" hint="Once a day. Updates are signed, and checked before they’re installed.">
        <Toggle checked={u.auto !== false} onChange={(on) => update({ updates: { ...u, auto: on } })} />
      </Row>
      <Row
        label="Updates"
        hint={
          state?.busy
            ? 'Checking…'
            : state?.error
              ? state.error
              : state?.disabled
                ? state.message
                : state?.available
                  ? `Burl ${state.version} is available.`
                  : state
                    ? `Burl ${state.current} is the latest version.`
                    : null
        }
      >
        {state?.available ? (
          <button className="btn primary" onClick={() => app.installUpdate().catch((e) => setState({ error: e.message }))}>
            Install and Relaunch
          </button>
        ) : (
          <button className="btn" onClick={check} disabled={state?.busy}>
            Check for Updates…
          </button>
        )}
      </Row>
    </>
  );
}

// ---------------------------------------------------------------- about

const LINKS = [
  { label: 'Burl on GitHub', icon: 'github', url: 'https://github.com/vadimegorov13/burl' },
  { label: 'Report an Issue…', icon: 'alert', url: 'https://github.com/vadimegorov13/burl/issues/new/choose' },
  { label: 'Sponsor Burl…', icon: 'star', url: 'https://github.com/sponsors/vadimegorov13' },
];

function AboutBurl() {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    app.appInfo().then(setInfo, () => {});
  }, []);
  return (
    <Row label={info ? `Burl ${info.version}` : 'Burl'} hint="Free and open source under the MIT licence. If Burl helps you, sponsoring it on GitHub keeps it going.">
      <div className="row-gap">
        {LINKS.map((l) => (
          <button key={l.url} className="btn btn-sm" onClick={() => app.openExternal(l.url)}>
            <Icon name={l.icon} size={12} /> {l.label}
          </button>
        ))}
      </div>
    </Row>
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

// ---------------------------------------------------------------- appearance

function ThemePreview({ seed, accent }) {
  const t = derive(seed, accent);
  const v = t.vars;
  const bar = (w, c) => <span style={{ width: w, background: c }} />;
  return (
    <div className="tp" style={{ background: v['--bg'], borderColor: v['--border'] }}>
      <div className="tp-rail" style={{ background: v['--bg-deep'], borderColor: v['--border'] }}>
        <i style={{ background: '#ff5f57' }} />
        <i style={{ background: '#febc2e' }} />
        <i style={{ background: '#28c840' }} />
        <b style={{ background: t.accent }} />
      </div>
      <div className="tp-side" style={{ background: v['--bg-elev'], borderColor: v['--border'] }}>
        {bar('64%', v['--text-faint'])}
        {bar('78%', v['--text-dim'])}
        {bar('56%', t.accent)}
        {bar('70%', v['--text-dim'])}
        {bar('48%', v['--text-faint'])}
      </div>
      <div className="tp-main">
        <svg className="tp-graph" viewBox="0 0 40 64" preserveAspectRatio="none">
          <path d="M12 0 V64" stroke={t.lanes[0]} strokeWidth="2.4" fill="none" />
          <path d="M12 40 Q12 34 22 30 Q28 28 28 20 V0" stroke={t.lanes[1]} strokeWidth="2.4" fill="none" />
          <path d="M12 58 Q12 52 20 50 Q28 48 28 42" stroke={t.lanes[2]} strokeWidth="2.4" fill="none" />
          <circle cx="12" cy="8" r="4" fill={t.lanes[0]} />
          <circle cx="28" cy="16" r="4" fill={t.lanes[1]} />
          <circle cx="12" cy="30" r="4" fill={t.lanes[0]} />
          <circle cx="28" cy="42" r="4" fill={t.lanes[2]} />
        </svg>
        <div className="tp-rows">
          {bar('80%', v['--text'])}
          {bar('64%', v['--text-dim'])}
          {bar('72%', v['--text-dim'])}
          {bar('52%', v['--text-faint'])}
        </div>
      </div>
    </div>
  );
}

function ColorField({ label, value, onChange }) {
  return (
    <label className="color-field">
      <span className="color-swatch" style={{ background: value }}>
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} />
      </span>
      <span>{label}</span>
      <code>{value}</code>
    </label>
  );
}

const MODE_DEFAULTS = {
  dark: { bg: '#17191f', surface: '#1d2027', text: '#dde1e8' },
  light: { bg: '#f4f5f8', surface: '#ffffff', text: '#1d2230' },
};

function Appearance({ settings, update }) {
  const follow = !!settings.themeFollowSystem;
  const active = currentTheme();
  const custom = settings.customTheme;
  const [editing, setEditing] = useState(settings.theme === 'custom');

  const pick = (id) => {
    const seed = findTheme(id, settings);
    if (follow) update(seed.mode === 'light' ? { themeLight: id } : { themeDark: id });
    else update({ theme: id });
  };

  const startCustom = () => {
    const seed = findTheme(follow ? (active.dark ? settings.themeDark : settings.themeLight) : settings.theme, settings);
    const base = { mode: seed.mode || 'dark', bg: seed.bg, surface: seed.surface, text: seed.text, accent: settings.accent || seed.accent };
    // the custom theme carries its own accent, so drop any accent override
    update({ customTheme: base, accent: null, ...(follow ? (base.mode === 'light' ? { themeLight: 'custom' } : { themeDark: 'custom' }) : { theme: 'custom' }) });
    setEditing(true);
  };
  const editCustom = (patch) => {
    const next = { ...(custom || { mode: 'dark', ...MODE_DEFAULTS.dark, accent: '#35c4a6' }), ...patch };
    update({ customTheme: next, ...('accent' in patch ? { accent: null } : {}), ...(follow ? (next.mode === 'light' ? { themeLight: 'custom' } : { themeDark: 'custom' }) : { theme: 'custom' }) });
  };

  const isSelected = (id) => (follow ? settings.themeLight === id || settings.themeDark === id : (settings.theme || 'dark-modern') === id);
  const cards = [...THEMES, ...(custom ? [{ id: 'custom', name: 'Custom', ...custom }] : [])];

  return (
    <>
      <h2>Appearance</h2>
      <Row label={`Match ${systemName()} light / dark`} hint={`Switch themes automatically when ${systemName()} changes between light and dark mode.`}>
        <Toggle checked={follow} onChange={(on) => update({ themeFollowSystem: on })} />
      </Row>
      {follow && (
        <div className="follow-pickers">
          <div>
            <span className="pref-hint">Light mode uses</span>
            <Select value={settings.themeLight || 'light-modern'} width={200} onChange={(v) => update({ themeLight: v })} options={cards.map((t) => ({ value: t.id, label: t.name }))} />
          </div>
          <div>
            <span className="pref-hint">Dark mode uses</span>
            <Select value={settings.themeDark || 'dark-modern'} width={200} onChange={(v) => update({ themeDark: v })} options={cards.map((t) => ({ value: t.id, label: t.name }))} />
          </div>
        </div>
      )}

      <div className="theme-grid">
        {cards.map((t) => {
          const on = isSelected(t.id);
          return (
            <button key={t.id} className={`theme-card${on ? ' on' : ''}`} onClick={() => pick(t.id)}>
              <ThemePreview seed={t} accent={settings.accent} />
              <div className="theme-meta">
                <span className="theme-name">{t.name}</span>
                {follow && on && <span className="theme-tag">{t.mode === 'light' ? 'Light mode' : 'Dark mode'}</span>}
                {!follow && on && <Icon name="checkCircle" size={14} className="theme-check" />}
                {!on && <span className="theme-mode">{t.mode === 'light' ? 'Light' : 'Dark'}</span>}
              </div>
            </button>
          );
        })}
      </div>

      <div className="pref-block">
        <div className="pref-block-head">
          <div>
            <div className="pref-block-title">Accent color</div>
            <div className="pref-hint">Buttons, selection, the active tab and highlights.</div>
          </div>
        </div>
        <div className="accent-row">
          <button className={`accent-swatch default${!settings.accent ? ' on' : ''}`} onClick={() => update({ accent: null })} title="Use the theme's own accent">
            <span style={{ background: findTheme(settings.theme, settings).accent }} />
            Theme
          </button>
          {ACCENTS.map((c) => (
            <button key={c} className={`accent-swatch${settings.accent === c ? ' on' : ''}`} style={{ '--sw': c }} onClick={() => update({ accent: c })} title={c} />
          ))}
          <label className={`accent-swatch custom${settings.accent && !ACCENTS.includes(settings.accent) ? ' on' : ''}`} title="Pick any color" style={settings.accent && !ACCENTS.includes(settings.accent) ? { '--sw': settings.accent } : undefined}>
            <input type="color" value={settings.accent || active.accent} onChange={(e) => update({ accent: e.target.value })} />
            <Icon name="plus" size={12} />
          </label>
        </div>
      </div>

      <div className="pref-block">
        <div className="pref-block-head">
          <div>
            <div className="pref-block-title">Custom theme</div>
            <div className="pref-hint">Pick a few colors; borders, hovers, dimmed text and tints are worked out for you.</div>
          </div>
          {!custom ? (
            <button className="btn btn-sm" onClick={startCustom}>
              <Icon name="edit" size={12} /> Start from current theme
            </button>
          ) : (
            <button className="btn btn-sm" onClick={() => setEditing((e) => !e)}>
              {editing ? 'Done' : 'Edit'}
            </button>
          )}
        </div>
        {custom && editing && (
          <div className="custom-editor">
            <div className="seg mode-seg">
              {['dark', 'light'].map((m) => (
                <button key={m} className={custom.mode === m ? 'on' : ''} onClick={() => custom.mode !== m && editCustom({ mode: m, ...MODE_DEFAULTS[m] })}>
                  {m === 'dark' ? 'Dark' : 'Light'}
                </button>
              ))}
            </div>
            <div className="color-fields">
              <ColorField label="Background" value={custom.bg} onChange={(c) => editCustom({ bg: c })} />
              <ColorField label="Panels" value={custom.surface} onChange={(c) => editCustom({ surface: c })} />
              <ColorField label="Text" value={custom.text} onChange={(c) => editCustom({ text: c })} />
              <ColorField label="Accent" value={custom.accent} onChange={(c) => editCustom({ accent: c })} />
            </div>
            <div className="custom-actions">
              <button className="link-btn" onClick={() => update({ customTheme: null, theme: active.dark ? 'dark-modern' : 'light-modern' })}>
                Delete custom theme
              </button>
            </div>
          </div>
        )}
      </div>

      <Row label="Interface size" hint="Scales all text and controls.">
        <Select
          value={Number(settings.uiZoom) || 1}
          width={160}
          onChange={(v) => update({ uiZoom: v })}
          options={[
            { value: 0.9, label: 'Small (90%)' },
            { value: 1, label: 'Default (100%)' },
            { value: 1.1, label: 'Large (110%)' },
            { value: 1.2, label: 'Larger (120%)' },
          ]}
        />
      </Row>
    </>
  );
}

export function GitHubAccount({ gh, onChanged, compact }) {
  const [ghUser, setGhUser] = useState(undefined);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (gh && !gh.signedIn) app.githubGhAccount().then(setGhUser).catch(() => setGhUser(null));
  }, [gh && gh.signedIn]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (label, fn) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
      setToken('');
      onChanged();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  if (!gh) return <Spinner />;

  if (gh.signedIn) {
    const u = gh.user || {};
    const missingRepo = gh.scopes && gh.scopes.length > 0 && !gh.scopes.includes('repo');
    return (
      <div className="gh-account">
        <div className="gh-card">
          {u.avatarUrl ? <img className="gh-avatar" src={u.avatarUrl} alt="" /> : <Icon name="user" size={36} />}
          <div className="gh-who">
            <b>{u.name || u.login}</b>
            <span>@{u.login}</span>
            <span className="gh-src">
              <Icon name="checkCircle" size={12} /> Signed in {gh.source === 'gh' ? 'through the GitHub CLI' : 'with a personal access token'}
              {gh.offline ? ' (offline)' : ''}
            </span>
          </div>
          <button className="btn btn-sm" disabled={!!busy} onClick={() => run('out', () => app.githubSignOut())}>
            <Icon name="logout" size={13} /> Sign out
          </button>
        </div>
        {missingRepo && (
          <div className="help-box">
            <Icon name="alert" size={16} />
            <div>This login doesn’t have the <code>repo</code> scope, so private repositories won’t show up. Sign in with a token that includes it.</div>
          </div>
        )}
        {!compact && (
          <Row label="Use this account for git" hint="Pushes, pulls and clones over HTTPS to github.com use this login, so you won’t get password prompts.">
            <Toggle checked={gh.useForGit} onChange={(on) => run('git', () => app.githubSetUseForGit(on))} />
          </Row>
        )}
      </div>
    );
  }

  return (
    <div className="gh-account">
      {ghUser && (
        <>
          <button className="gh-continue" disabled={!!busy} onClick={() => run('gh', () => app.githubSignInGh())}>
            {ghUser.avatarUrl ? <img src={ghUser.avatarUrl} alt="" /> : <Icon name="github" size={22} />}
            <div>
              <b>Continue as @{ghUser.login}</b>
              <span>Use the account you’re signed into in the GitHub CLI</span>
            </div>
            {busy === 'gh' ? <Spinner /> : <Icon name="chevronRight" size={16} />}
          </button>
          <div className="gh-or">
            <span>or use a personal access token</span>
          </div>
        </>
      )}
      <ol className="gh-steps">
        <li>
          <button className="btn btn-sm" onClick={() => app.openExternal(gh.tokenUrl)}>
            <Icon name="external" size={12} /> Create a token on GitHub
          </button>
          <span className="pref-hint">The scopes Burl needs are pre-selected. Pick an expiration and click “Generate token”.</span>
        </li>
        <li>
          <form
            className="gh-token-form"
            onSubmit={(e) => {
              e.preventDefault();
              run('token', () => app.githubSignInToken(token));
            }}
          >
            <input type="password" value={token} placeholder="Paste the token (ghp_…)" spellCheck={false} onChange={(e) => setToken(e.target.value)} />
            <button className="btn primary" disabled={!token.trim() || !!busy} type="submit">
              {busy === 'token' ? 'Checking…' : 'Sign in'}
            </button>
          </form>
        </li>
      </ol>
      <p className="pref-hint">The token is encrypted with your macOS Keychain and only ever sent to GitHub.</p>
      {error && (
        <div className="gh-error">
          <Icon name="alert" size={14} /> {error}
        </div>
      )}
    </div>
  );
}

export default function Preferences({ settings, update, gh, onGhChanged, initialSection = 'general', onClose }) {
  const [section, setSection] = useState(initialSection);
  const [editors, setEditors] = useState([]);
  const cols = resolveColumns(settings.columns);

  useEffect(() => {
    app.editors().then(setEditors).catch(() => {});
    const onKey = (e) => {
      if (e.key === 'Escape' && !document.querySelector('.popover')) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="prefs" role="dialog" aria-modal="true">
        <nav className="prefs-nav">
          <div className="prefs-title">Settings</div>
          {SECTIONS.map((s) => (
            <button key={s.id} className={`prefs-tab${section === s.id ? ' on' : ''}`} onClick={() => setSection(s.id)}>
              <Icon name={s.icon} size={14} /> {s.label}
            </button>
          ))}
        </nav>
        <div className="prefs-body">
          <button className="icon-btn prefs-close" onClick={onClose} title="Close (Esc)">
            <Icon name="x" size={15} />
          </button>

          {section === 'appearance' && <Appearance settings={settings} update={update} />}

          {section === 'general' && (
            <>
              <h2>General</h2>
              <Row label="Auto-fetch" hint="Fetch the open repository in the background so ahead/behind counts stay current. It never prompts for passwords.">
                <Select
                  value={Number(settings.autoFetch) || 0}
                  onChange={(v) => update({ autoFetch: v })}
                  options={[
                    { value: 0, label: 'Off' },
                    { value: 1, label: 'Every minute' },
                    { value: 5, label: 'Every 5 minutes' },
                    { value: 10, label: 'Every 10 minutes' },
                    { value: 30, label: 'Every 30 minutes' },
                  ]}
                />
              </Row>
              <Row label="Pull button" hint="What the Pull button does. The dropdown next to it always has every option.">
                <Select
                  value={settings.pullMode || 'ff'}
                  onChange={(v) => update({ pullMode: v })}
                  options={[
                    { value: 'ff', label: 'Merge (fast-forward if possible)' },
                    { value: 'ff-only', label: 'Fast-forward only' },
                    { value: 'rebase', label: 'Rebase' },
                  ]}
                  width={260}
                />
              </Row>
              <Row label="Editor / IDE" hint={`The Editor button and ${keys('⇧⌘E')} open repositories here. Files you open from a diff use it too.`}>
                <Select
                  value={settings.editor || 'default'}
                  width={240}
                  onChange={async (v) => {
                    if (v === '__choose') {
                      const c = await app.chooseEditorApp();
                      if (c) update({ editor: 'custom', editorCustom: c });
                    } else update({ editor: v });
                  }}
                  options={[
                    { value: 'default', label: 'Not set (ask me)' },
                    ...editors.map((e) => ({ value: e.id, label: e.name })),
                    ...(settings.editorCustom ? [{ value: 'custom', label: settings.editorCustom.name }] : []),
                    { value: '__choose', label: 'Choose another app…' },
                  ]}
                />
              </Row>
              <Row label="Profile pictures" hint="Show authors’ pictures on commits: from GitHub for repositories there.">
                <Toggle checked={settings.avatars !== false} onChange={(on) => update({ avatars: on })} />
              </Row>
              <Row label="Gravatar for everyone else" hint="For authors not on GitHub, ask Gravatar for a picture. It receives a hash of the email address, never the address itself.">
                <Toggle checked={settings.gravatar !== false} disabled={settings.avatars === false} onChange={(on) => update({ gravatar: on })} />
              </Row>
              <h3 className="pref-sub">Updates</h3>
              <Updates settings={settings} update={update} />
              <h3 className="pref-sub">About</h3>
              <AboutBurl />
            </>
          )}

          {section === 'git' && <GitSettings />}

          {section === 'github' && (
            <>
              <h2>GitHub</h2>
              <p className="pref-hint">
                Signing in powers Radar (your pull requests and issues), profile pictures for private repositories, and password-free
                push/pull over HTTPS.
              </p>
              <GitHubAccount gh={gh} onChanged={onGhChanged} />
            </>
          )}

          {section === 'graph' && (
            <>
              <h2>Commit graph</h2>
              <p className="pref-hint">You can also drag column edges in the graph header to resize, or use the ⚙ button there.</p>
              {COLUMN_DEFS.filter((d) => !d.flex).map((d) => (
                <Row key={d.id} label={`${d.label} column`}>
                  <Toggle checked={cols[d.id].show} onChange={(on) => update({ columns: { ...cols, [d.id]: { ...cols[d.id], show: on } } })} />
                </Row>
              ))}
              <Row label="Commit description" hint="Show the first line of the commit body next to the summary, dimmed.">
                <Toggle checked={settings.showDescription !== false} onChange={(on) => update({ showDescription: on })} />
              </Row>
              <Row label="Dates">
                <Select
                  value={settings.dateFormat === 'absolute' ? 'absolute' : 'relative'}
                  onChange={(v) => update({ dateFormat: v })}
                  options={[
                    { value: 'relative', label: 'Relative (3 days ago)' },
                    { value: 'absolute', label: 'Absolute (Nov 9, 11:08 AM)' },
                  ]}
                />
              </Row>
              <Row label="Column widths">
                <button
                  className="btn btn-sm"
                  onClick={() =>
                    update({ columns: Object.fromEntries(Object.keys(DEFAULT_COLUMNS).map((id) => [id, { ...cols[id], width: DEFAULT_COLUMNS[id].width }])) })
                  }
                >
                  Reset widths
                </button>
              </Row>
            </>
          )}

          {section === 'shortcuts' && (
            <>
              <h2>Keyboard shortcuts</h2>
              <div className="shortcuts">
                {SHORTCUTS.map(([k, d]) => (
                  <div key={k} className="shortcut">
                    <kbd>{keys(k)}</kbd>
                    <span>{typeof d === 'function' ? d() : d}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
