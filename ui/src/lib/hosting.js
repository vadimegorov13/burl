// Web links for the services people host repositories on: pull/merge requests,
// commits and branches, from a remote URL (HTTPS or SSH).

const enc = (b) => b.split('/').map(encodeURIComponent).join('/');

/** Parses `https://host/owner/repo(.git)`, `git@host:owner/repo.git` and `ssh://git@host[:port]/owner/repo`. */
export function parseRemote(url) {
  if (!url) return null;
  let m = /^[\w.+-]+@([^:/]+):(.+?)(?:\.git)?\/?$/.exec(url);
  if (m) return { host: m[1].toLowerCase(), path: m[2] };
  m = /^(?:ssh|git|https?):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/.exec(url);
  if (m) return { host: m[1].toLowerCase(), path: m[2] };
  return null;
}

/** { kind, name, web, slug, prLabel, prUrl(branch, base?), commitUrl(sha), branchUrl(branch) } or null. */
export function hostFor(url) {
  const r = parseRemote(url);
  if (!r) return null;
  const { host } = r;
  let path = r.path.replace(/^\/+/, '');
  if (host === 'github.com' || /(^|\.)github\./.test(host) || /^ghe\./.test(host)) {
    const web = `https://${host}/${path}`;
    return {
      kind: 'github',
      name: 'GitHub',
      web,
      slug: path,
      prLabel: 'pull request',
      prUrl: (b, base) => `${web}/compare/${base ? `${enc(base)}...` : ''}${enc(b)}?expand=1`,
      commitUrl: (h) => `${web}/commit/${h}`,
      branchUrl: (b) => `${web}/tree/${enc(b)}`,
    };
  }
  if (host === 'gitlab.com' || /gitlab/.test(host)) {
    const web = `https://${host}/${path}`;
    return {
      kind: 'gitlab',
      name: 'GitLab',
      web,
      slug: path,
      prLabel: 'merge request',
      prUrl: (b, base) => `${web}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(b)}${base ? `&merge_request%5Btarget_branch%5D=${encodeURIComponent(base)}` : ''}`,
      commitUrl: (h) => `${web}/-/commit/${h}`,
      branchUrl: (b) => `${web}/-/tree/${enc(b)}`,
    };
  }
  if (host === 'bitbucket.org' || /bitbucket/.test(host)) {
    const web = `https://${host}/${path}`;
    return {
      kind: 'bitbucket',
      name: 'Bitbucket',
      web,
      slug: path,
      prLabel: 'pull request',
      prUrl: (b, base) => `${web}/pull-requests/new?source=${encodeURIComponent(b)}${base ? `&dest=${encodeURIComponent(base)}` : ''}`,
      commitUrl: (h) => `${web}/commits/${h}`,
      branchUrl: (b) => `${web}/branch/${enc(b)}`,
    };
  }
  if (host === 'ssh.dev.azure.com' || host === 'dev.azure.com' || /visualstudio\.com$/.test(host)) {
    // ssh: v3/org/project/repo · https: org/project/_git/repo
    let org;
    let project;
    let repo;
    const p = path.split('/');
    if (p[0] === 'v3') [, org, project, repo] = p;
    else if (p.includes('_git')) {
      const i = p.indexOf('_git');
      repo = p[i + 1];
      project = p[i - 1];
      org = host === 'dev.azure.com' ? p[0] : host.split('.')[0];
    }
    if (!org || !project || !repo) return null;
    const web = `https://dev.azure.com/${org}/${project}/_git/${repo}`;
    return {
      kind: 'azure',
      name: 'Azure DevOps',
      web,
      slug: `${org}/${project}/${repo}`,
      prLabel: 'pull request',
      prUrl: (b, base) => `${web}/pullrequestcreate?sourceRef=${encodeURIComponent(b)}${base ? `&targetRef=${encodeURIComponent(base)}` : ''}`,
      commitUrl: (h) => `${web}/commit/${h}`,
      branchUrl: (b) => `${web}?version=GB${encodeURIComponent(b)}`,
    };
  }
  if (host === 'codeberg.org' || /gitea|forgejo/.test(host)) {
    const web = `https://${host}/${path}`;
    return {
      kind: 'gitea',
      name: host === 'codeberg.org' ? 'Codeberg' : 'Gitea',
      web,
      slug: path,
      prLabel: 'pull request',
      prUrl: (b, base) => `${web}/compare/${encodeURIComponent(base || 'main')}...${encodeURIComponent(b)}`,
      commitUrl: (h) => `${web}/commit/${h}`,
      branchUrl: (b) => `${web}/src/branch/${enc(b)}`,
    };
  }
  return null;
}
