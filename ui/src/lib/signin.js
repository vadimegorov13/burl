// What git asks and what to do when a server says no, in words that fit the server and
// the system. `sys` is { isMac, isWindows, isLinux } (platform.js).
import { hostFor } from './hosting.js';
import { kindInfo, tokenUrl, siteName } from './accounts.js';

export function hostOf(url) {
  try {
    return new URL(url).host.replace(/^[^@]*@/, '');
  } catch {
    return String(url || '').replace(/^[a-z]+:\/\//i, '').replace(/^[^@/]*@/, '').split(/[/:]/)[0];
  }
}

/** { kind, name, url } of the page that makes tokens for this server, or null when Burl doesn't know it. */
export function tokenPage(host) {
  const h = hostOf(host);
  if (!h) return null;
  const known = h === 'codeberg.org' || /(^|\.)(gitea|forgejo)\./.test(h) ? 'gitea' : hostFor(`https://${h}/owner/repo`)?.kind || (/(^|\.)dev\.azure\.com$|\.visualstudio\.com$/.test(h) ? 'azure' : null);
  if (!known || !kindInfo(known)) return null;
  return { kind: known, name: siteName(known, h), url: tokenUrl(known, h) };
}

/** The server an error or a remote is about: from git's own text, else from the remote's address. */
export function hostInError(text, remoteUrl) {
  const m = /(?:for|access|to) '(https?:\/\/[^']+)'/i.exec(text || '') || /(?:^|\s)(?:git|[\w.-]+)@([\w.-]+): Permission denied/i.exec(text || '');
  return m ? hostOf(m[1]) : remoteUrl ? hostOf(remoteUrl) : null;
}

export const sshAddCommand = (sys) => (sys.isMac ? 'ssh-add --apple-use-keychain ~/.ssh/id_ed25519' : 'ssh-add ~/.ssh/id_ed25519');

/** git's own question → what the dialog shows. `repo` names what is being pushed or pulled, when known. */
export function describePrompt(prompt, { repo, doing } = {}) {
  const p = (prompt || '').trim();
  const why = repo ? ` to ${doing || 'reach'} ${repo}` : '';
  let m;
  if ((m = /^Username for '([^']+)'/i.exec(p))) {
    const host = hostOf(m[1]);
    return { title: `Sign in to ${host}`, message: `${host} needs a username${why}.`, label: 'Username', secret: false, host };
  }
  if ((m = /^Password for '([^']+)'/i.exec(p))) {
    const host = hostOf(m[1]);
    const page = tokenPage(host);
    return page
      ? { title: `Sign in to ${host}`, message: `${host} needs a token${why}.`, label: 'Personal access token', secret: true, host, page }
      : { title: `Sign in to ${host}`, message: `${host} needs a password or token${why}.`, label: 'Password or personal access token', secret: true, host };
  }
  if ((m = /passphrase for (?:key )?(?:'([^']+)'|"([^"]+)"|(.+?)):?\s*$/i.exec(p))) {
    const file = (m[1] || m[2] || m[3]).replace(/^.*[/\\]\.ssh[/\\]/, '~/.ssh/');
    return { title: 'Unlock your SSH key', message: `Your key is locked with a passphrase, and git needs it${why}.`, label: `Passphrase for ${file}`, secret: true };
  }
  if (/\(yes\/no/i.test(p)) return { title: 'Trust this server?', yesNo: true };
  return { title: 'Git needs input', message: p.length > 2 && !/^[^\n]{1,60}:$/.test(p) ? p : null, label: /^[^\n]{1,60}:$/.test(p) ? p.slice(0, -1) : 'Answer', secret: /password|token|passphrase|\bpin\b/i.test(p) };
}
