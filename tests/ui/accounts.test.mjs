import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KINDS, kindInfo, cleanHost, tokenUrl, siteName, hostLabel, gitTargets, cliOffers, forAccount, localKey, remoteKey, itemKey, TOKEN_HELP, TOKEN_PLACEHOLDER } from '../../ui/src/lib/accounts.js';

test('every kind of host has its sign-in details', () => {
  assert.deepEqual(KINDS.map((k) => k.id), ['github', 'gitlab', 'bitbucket', 'gitea', 'azure']);
  for (const k of KINDS) {
    assert.ok(TOKEN_HELP[k.id], `help for ${k.id}`);
    assert.ok(TOKEN_PLACEHOLDER[k.id], `placeholder for ${k.id}`);
  }
  assert.equal(kindInfo('nope').id, 'github');
  assert.ok(kindInfo('bitbucket').email);
  assert.ok(kindInfo('azure').org);
});

test('server addresses are tidied', () => {
  assert.equal(cleanHost(' https://GitLab.Example.com/group/project '), 'gitlab.example.com');
  assert.equal(cleanHost('https://me@codeberg.org/me/app'), 'codeberg.org');
  assert.equal(cleanHost('git.example.com:3000'), 'git.example.com:3000');
  assert.equal(cleanHost(''), '');
});

test('token pages are pre-filled for each host', () => {
  assert.equal(tokenUrl('github', 'github.com'), 'https://github.com/settings/tokens/new?scopes=repo,read:org,workflow,read:user,user:email&description=Burl%20Git%20client');
  assert.ok(tokenUrl('github', 'https://ghe.corp.example/').startsWith('https://ghe.corp.example/settings/tokens/new?'));
  assert.equal(tokenUrl('gitlab', ''), 'https://gitlab.com/-/user_settings/personal_access_tokens?name=Burl&scopes=api,read_user,read_repository,write_repository');
  assert.equal(tokenUrl('gitlab', 'gitlab.example.com'), 'https://gitlab.example.com/-/user_settings/personal_access_tokens?name=Burl&scopes=api,read_user,read_repository,write_repository');
  assert.equal(tokenUrl('bitbucket', 'bitbucket.org'), 'https://id.atlassian.com/manage-profile/security/api-tokens');
  assert.equal(tokenUrl('gitea', 'git.example.com:3000'), 'https://git.example.com:3000/user/settings/applications');
  assert.equal(tokenUrl('azure', '', 'contoso'), 'https://dev.azure.com/contoso/_usersSettings/tokens');
  assert.equal(tokenUrl('azure', '', ''), null, 'Azure needs the organization first');
});

test('hosts are named the way people know them', () => {
  assert.equal(siteName('github', 'github.com'), 'GitHub');
  assert.equal(siteName('github', 'ghe.corp.example'), 'ghe.corp.example');
  assert.equal(siteName('gitea', 'codeberg.org'), 'Codeberg');
  assert.equal(siteName('azure', 'dev.azure.com/contoso'), 'Azure DevOps (contoso)');
  assert.equal(hostLabel('gitlab', 'gitlab.example.com'), 'GitLab');
  assert.equal(hostLabel('github', 'ghe.corp.example'), 'GitHub Enterprise');
});

const acct = (id, kind, host, extra = {}) => ({ id, kind, host, gitHost: kind === 'azure' ? 'dev.azure.com' : host, org: kind === 'azure' ? host.split('/')[1] : null, login: id, ...extra });

test('accounts are grouped by what git signs in to', () => {
  const groups = gitTargets([acct('work', 'github', 'github.com'), acct('lab', 'gitlab', 'gitlab.com'), acct('home', 'github', 'github.com'), acct('a', 'azure', 'dev.azure.com/contoso'), acct('b', 'azure', 'dev.azure.com/fabrikam')]);
  assert.deepEqual(groups.map((g) => [g.label, g.accounts.map((a) => a.id)]), [
    ['github.com', ['work', 'home']],
    ['gitlab.com', ['lab']],
    ['dev.azure.com/contoso', ['a']],
    ['dev.azure.com/fabrikam', ['b']],
  ]);
});

test('CLI logins are offered for the chosen host until added', () => {
  const found = [
    { kind: 'github', host: 'github.com', login: 'octocat', source: 'gh', added: false },
    { kind: 'github', host: 'github.com', login: 'octo-work', source: 'gh', added: true },
    { kind: 'github', host: 'ghe.corp.example', login: 'me', source: 'gh', added: false },
    { kind: 'gitlab', host: 'gitlab.com', login: 'tanuki', source: 'glab', added: false },
  ];
  assert.deepEqual(cliOffers(found, 'github', 'github.com').map((o) => o.login), ['octocat']);
  assert.deepEqual(cliOffers(found, 'github', 'https://ghe.corp.example').map((o) => o.login), ['me']);
  assert.deepEqual(cliOffers(found, 'gitlab', '').map((o) => o.login), ['tanuki']);
  assert.deepEqual(cliOffers(null, 'gitlab', ''), []);
});

test('Radar filters by account', () => {
  const items = [{ id: 1, accountId: 'a' }, { id: 2, accountId: 'b' }, { id: 3 }];
  assert.equal(forAccount(items, null).length, 3);
  assert.deepEqual(forAccount(items, 'b').map((i) => i.id), [2, 3]);
});

test('Radar rows find their local clone on any host', () => {
  assert.equal(itemKey({ host: 'github.com', repo: 'Octo/App' }), remoteKey('git@github.com:octo/app.git'));
  assert.equal(itemKey({ repo: 'octo/app' }), 'github.com/octo/app', 'rows without a host are GitHub (older data)');
  assert.equal(itemKey({ host: 'gitlab.example.com', repo: 'group/sub/app' }), remoteKey('https://gitlab.example.com/group/sub/app.git'));
  assert.equal(itemKey({ host: 'git.example.com:3000', repo: 'me/app' }), remoteKey('https://git.example.com:3000/me/app'));
  assert.equal(itemKey({ host: 'bitbucket.org', repo: 'ws/app' }), remoteKey('https://octo_bb@bitbucket.org/ws/app.git'));
  const azure = itemKey({ host: 'dev.azure.com/contoso', repo: 'Web Site/app' });
  assert.equal(azure, remoteKey('https://contoso@dev.azure.com/contoso/Web Site/_git/app'));
  assert.equal(azure, remoteKey('git@ssh.dev.azure.com:v3/contoso/Web Site/app'));
  assert.equal(remoteKey('https://contoso.visualstudio.com/DefaultCollection/Web Site/_git/app'), azure);
  assert.equal(localKey(null, 'x'), null);
  assert.equal(remoteKey('not a url'), null);
});
