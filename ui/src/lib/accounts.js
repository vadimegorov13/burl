// Accounts on Git hosts: what each kind of host needs to sign in, where its
// tokens are made, and small helpers for Settings › Accounts and Radar.

import { parseRemote } from './hosting.js';

export const KINDS = [
  { id: 'github', label: 'GitHub', icon: 'github', host: 'github.com', hostField: true, hostHint: 'github.com, or your GitHub Enterprise Server' },
  { id: 'gitlab', label: 'GitLab', icon: 'gitlab', host: 'gitlab.com', hostField: true, hostHint: 'gitlab.com, or your own GitLab server' },
  { id: 'bitbucket', label: 'Bitbucket Cloud', icon: 'bitbucket', host: 'bitbucket.org', email: true },
  { id: 'gitea', label: 'Gitea, Forgejo or Codeberg', icon: 'gitea', host: 'codeberg.org', hostField: true, hostHint: 'codeberg.org, or your Gitea or Forgejo server' },
  { id: 'azure', label: 'Azure DevOps', icon: 'azure', host: 'dev.azure.com', org: true },
];

export const kindInfo = (id) => KINDS.find((k) => k.id === id) || KINDS[0];

export const BITBUCKET_SCOPES = ['read:user', 'read:workspace', 'read:repository', 'write:repository', 'read:pullrequest'];

/** The host as typed, tidied: no scheme, user, path or trailing slash. */
export function cleanHost(input) {
  let h = String(input || '').trim().replace(/^[a-z]+:\/\//i, '');
  h = h.replace(/^[^@/]*@/, '');
  return h.split('/')[0].toLowerCase();
}

/** The page where a token for this host is made, pre-filled where the host allows it. */
export function tokenUrl(kind, host, org) {
  const h = cleanHost(host) || kindInfo(kind).host;
  switch (kind) {
    case 'github':
      return `https://${h}/settings/tokens/new?scopes=repo,read:org,workflow,read:user,user:email&description=Burl%20Git%20client`;
    case 'gitlab':
      return `https://${h}/-/user_settings/personal_access_tokens?name=Burl&scopes=api,read_user,read_repository,write_repository`;
    case 'bitbucket':
      return 'https://id.atlassian.com/manage-profile/security/api-tokens';
    case 'gitea':
      return `https://${h}/user/settings/applications`;
    case 'azure': {
      const o = String(org || '').trim();
      return o ? `https://dev.azure.com/${encodeURIComponent(o)}/_usersSettings/tokens` : null;
    }
    default:
      return null;
  }
}

/** What to do on the token page, in plain words. */
export const TOKEN_HELP = {
  github: 'The scopes Burl needs are already ticked. Pick an expiration and click “Generate token”.',
  gitlab: 'The name and scopes (api, read_user, read_repository, write_repository) are filled in. Pick an expiry date and click “Create personal access token”.',
  bitbucket: `Click “Create API token with scopes”, choose Bitbucket, and tick ${BITBUCKET_SCOPES.join(', ')}. Bitbucket no longer accepts app passwords.`,
  gitea: 'Under “Generate new token”, name it Burl and give it read access to user and issue, and read and write access to repository.',
  azure: 'Click “New Token”, keep this organization, and give it Code (Read & write), Project and Team (Read) and User Profile (Read).',
};

export const TOKEN_PLACEHOLDER = {
  github: 'Paste the token (ghp_… or github_pat_…)',
  gitlab: 'Paste the token (glpat-…)',
  bitbucket: 'Paste the API token',
  gitea: 'Paste the access token',
  azure: 'Paste the personal access token',
};

/** How to name a host in a sentence ("GitHub", "Codeberg", "gitlab.example.com"). */
export function siteName(kind, host) {
  const h = String(host || '');
  if (kind === 'github' && h === 'github.com') return 'GitHub';
  if (kind === 'gitlab' && h === 'gitlab.com') return 'GitLab';
  if (kind === 'gitea' && h === 'codeberg.org') return 'Codeberg';
  if (kind === 'bitbucket') return 'Bitbucket';
  if (kind === 'azure') {
    const org = h.split('/')[1];
    return org ? `Azure DevOps (${org})` : 'Azure DevOps';
  }
  return h;
}

/** Where the "Open on …" link goes, by the host's kind. */
export function hostLabel(kind, host) {
  if (kind === 'github') return host === 'github.com' ? 'GitHub' : 'GitHub Enterprise';
  if (kind === 'gitlab') return 'GitLab';
  if (kind === 'bitbucket') return 'Bitbucket';
  if (kind === 'azure') return 'Azure DevOps';
  if (kind === 'gitea') return host === 'codeberg.org' ? 'Codeberg' : 'the server';
  return 'the web';
}

export const SOURCE_LABEL = {
  token: 'with a token',
  oauth: 'signed in with the browser',
  gh: 'from the GitHub CLI',
  glab: 'from the GitLab CLI',
};

/** Accounts grouped by what git signs in to (host, and organization for Azure DevOps), in list order. */
export function gitTargets(list) {
  const groups = [];
  for (const a of list || []) {
    const key = `${a.kind}|${a.gitHost || a.host}|${a.org || ''}`;
    let g = groups.find((x) => x.key === key);
    if (!g) {
      g = { key, kind: a.kind, host: a.gitHost || a.host, label: a.org ? `${a.gitHost}/${a.org}` : a.gitHost || a.host, accounts: [] };
      groups.push(g);
    }
    g.accounts.push(a);
  }
  return groups;
}

/** CLI logins found on this computer that fit the chosen kind and host and aren't in Burl yet. */
export function cliOffers(detected, kind, host) {
  const h = cleanHost(host) || kindInfo(kind).host;
  return (detected || []).filter((d) => d.kind === kind && !d.added && d.host === h);
}

/** Radar rows for one account, or all (accountId null). */
export function forAccount(items, accountId) {
  return accountId ? items.filter((i) => !i.accountId || i.accountId === accountId) : items;
}

/** A key that matches a Radar row's repository to a local clone's remote: "host/owner/repo" (no port, no .git, no Azure "_git"). */
export function localKey(host, path) {
  if (!host || !path) return null;
  const h = String(host).toLowerCase().replace(/:\d+(?=\/|$)/, '');
  const p = String(path).replace(/\.git$/, '').replace(/^\/+|\/+$/g, '').replace(/\/_git\//, '/').toLowerCase();
  return `${h}/${p}`;
}

/** The key for a remote URL (HTTPS or SSH; Azure DevOps' SSH and visualstudio.com forms too). */
export function remoteKey(url) {
  const r = parseRemote(url);
  if (!r) return null;
  let { host, path } = r;
  if (host === 'ssh.dev.azure.com' || host === 'vs-ssh.visualstudio.com') {
    host = 'dev.azure.com';
    path = path.replace(/^v3\//, '');
  } else if (/\.visualstudio\.com$/.test(host)) {
    path = `${host.split('.')[0]}/${path.replace(/^DefaultCollection\//i, '')}`;
    host = 'dev.azure.com';
  }
  return localKey(host, path);
}

/** The key for a Radar row (its account's host and its repository). */
export function itemKey(item) {
  return localKey(item.host || 'github.com', item.repo);
}
