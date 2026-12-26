//! Git's credential prompts, and which account answers them.
//!
//! git asks `Username for 'https://host'` and then `Password for
//! 'https://user@host'` (with the repository path too when
//! credential.useHttpPath is set). The account must be for the same host;
//! when the URL names a user, it must be that user's account; otherwise the
//! only account for the host, the one chosen a moment ago for the username,
//! or the host's default. With several and no default, the person picks.

use super::{Account, Kind};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Field {
    Username,
    Password,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitPrompt {
    pub field: Field,
    /// Lowercase host, with `:port` when it isn't the default.
    pub host: String,
    /// The user named in the URL, decoded.
    pub user: Option<String>,
    /// The repository path, when git includes it.
    pub path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Pick {
    One(usize),
    Choose(Vec<usize>),
    None,
}

/// Usernames that say "a token follows" rather than naming anyone.
const TOKEN_USERS: [&str; 7] = ["x-access-token", "oauth2", "x-token-auth", "x-bitbucket-api-token-auth", "git", "token", "pat"];

/// Only HTTPS prompts: Burl doesn't hand tokens to plain-HTTP remotes.
pub fn parse(text: &str) -> Option<GitPrompt> {
    static RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"(?i)^\s*(Username|Password) for '([^']+)'").unwrap());
    let re = &*RE;
    let c = re.captures(text)?;
    let field = if c[1].eq_ignore_ascii_case("username") { Field::Username } else { Field::Password };
    let url = url::Url::parse(&c[2]).ok()?;
    if url.scheme() != "https" {
        return None;
    }
    let host = url.host_str()?.to_lowercase();
    let host = match url.port() {
        Some(p) => format!("{host}:{p}"),
        None => host,
    };
    let user = Some(percent_decode(url.username())).filter(|u| !u.is_empty());
    Some(GitPrompt { field, host, user, path: url.path().trim_matches('/').to_string() })
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    let hex = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push(h * 16 + l);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn is_token_user(u: &str) -> bool {
    TOKEN_USERS.iter().any(|t| t.eq_ignore_ascii_case(u))
}

/// Whether `a` signs in to git at `host`.
pub fn serves(a: &Account, host: &str) -> bool {
    match a.kind {
        Kind::Azure => {
            host == "dev.azure.com" || host.strip_suffix(".visualstudio.com").map(|org| a.org().map(|o| o.eq_ignore_ascii_case(org)).unwrap_or(false)).unwrap_or(false)
        }
        _ => a.git_host().eq_ignore_ascii_case(host),
    }
}

/// The Azure DevOps organization a prompt is for: from `org.visualstudio.com`,
/// the URL's user (Azure's own clone URLs are `https://org@dev.azure.com/org/…`)
/// or the first part of the path.
fn azure_org(p: &GitPrompt) -> Option<String> {
    if let Some(org) = p.host.strip_suffix(".visualstudio.com") {
        return Some(org.to_string());
    }
    if let Some(u) = p.user.as_deref().filter(|u| !u.contains('@') && !is_token_user(u)) {
        return Some(u.to_string());
    }
    p.path.split('/').next().filter(|s| !s.is_empty()).map(String::from)
}

/// Which of `list` answers `p`. `recent` is the account picked for this host's username a moment ago.
pub fn pick(list: &[Account], p: &GitPrompt, recent: Option<&str>) -> Pick {
    let mut cands: Vec<usize> = (0..list.len()).filter(|&i| list[i].use_for_git && serves(&list[i], &p.host)).collect();
    if cands.is_empty() {
        return Pick::None;
    }
    let user = p.user.as_deref();
    if cands.iter().all(|&i| list[i].kind == Kind::Azure) {
        let org = azure_org(p);
        if let Some(org) = &org {
            cands.retain(|&i| list[i].org().map(|o| o.eq_ignore_ascii_case(org)).unwrap_or(false));
        }
        if let Some(u) = user.filter(|u| org.as_deref().map(|o| !o.eq_ignore_ascii_case(u)).unwrap_or(true) && !is_token_user(u)) {
            cands.retain(|&i| list[i].login.eq_ignore_ascii_case(u));
        }
        return choose(list, &cands, recent);
    }
    if let Some(u) = user.filter(|u| !is_token_user(u)) {
        // A named user gets their own token or nothing: never someone else's.
        return match cands.iter().find(|&&i| list[i].login.eq_ignore_ascii_case(u) || list[i].email.as_deref().map(|e| e.eq_ignore_ascii_case(u)).unwrap_or(false)) {
            Some(&i) => Pick::One(i),
            None => Pick::None,
        };
    }
    choose(list, &cands, recent)
}

fn choose(list: &[Account], cands: &[usize], recent: Option<&str>) -> Pick {
    if cands.is_empty() {
        return Pick::None;
    }
    if let Some(&i) = recent.and_then(|r| cands.iter().find(|&&i| list[i].id == r)) {
        return Pick::One(i);
    }
    if cands.len() == 1 {
        return Pick::One(cands[0]);
    }
    if let Some(&i) = cands.iter().find(|&&i| list[i].default_for_host) {
        return Pick::One(i);
    }
    Pick::Choose(cands.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn acct(id: &str, kind: Kind, host: &str, login: &str, default: bool) -> Account {
        Account {
            id: id.into(),
            kind,
            host: host.into(),
            login: login.into(),
            name: login.into(),
            avatar_url: None,
            source: "token".into(),
            scopes: vec![],
            default_for_host: default,
            use_for_git: true,
            email: None,
            user_id: None,
            added_at: 0,
        }
    }

    #[test]
    fn parses_git_prompts() {
        let p = parse("Username for 'https://github.com': ").unwrap();
        assert_eq!(p, GitPrompt { field: Field::Username, host: "github.com".into(), user: None, path: "".into() });
        let p = parse("Password for 'https://octo%40corp@GitLab.Example.com:8443/group/app.git': ").unwrap();
        assert_eq!((p.field, p.host.as_str(), p.user.as_deref(), p.path.as_str()), (Field::Password, "gitlab.example.com:8443", Some("octo@corp"), "group/app.git"));
        assert!(parse("Password for 'http://intranet/repo.git': ").is_none(), "plain HTTP is never answered");
        assert!(parse("Enter passphrase for key '/Users/me/.ssh/id_ed25519': ").is_none());
        assert!(parse("Are you sure you want to continue connecting (yes/no/[fingerprint])?").is_none());
    }

    #[test]
    fn one_account_per_host() {
        let list = vec![acct("a", Kind::Github, "github.com", "octocat", true), acct("b", Kind::Gitlab, "gitlab.com", "tanuki", true)];
        let p = parse("Username for 'https://github.com': ").unwrap();
        assert_eq!(pick(&list, &p, None), Pick::One(0));
        let p = parse("Password for 'https://tanuki@gitlab.com': ").unwrap();
        assert_eq!(pick(&list, &p, None), Pick::One(1));
        let p = parse("Username for 'https://bitbucket.org': ").unwrap();
        assert_eq!(pick(&list, &p, None), Pick::None);
    }

    #[test]
    fn several_accounts_on_one_host() {
        let mut list = vec![acct("w", Kind::Github, "github.com", "octo-work", false), acct("p", Kind::Github, "github.com", "octocat", false)];
        let user = parse("Username for 'https://github.com': ").unwrap();
        assert_eq!(pick(&list, &user, None), Pick::Choose(vec![0, 1]), "no default: ask");
        assert_eq!(pick(&list, &user, Some("p")), Pick::One(1), "the account just picked for the username");
        list[0].default_for_host = true;
        assert_eq!(pick(&list, &user, None), Pick::One(0), "the default");
        let named = parse("Password for 'https://octocat@github.com': ").unwrap();
        assert_eq!(pick(&list, &named, None), Pick::One(1), "the user in the URL wins over the default");
        let stranger = parse("Password for 'https://someone-else@github.com': ").unwrap();
        assert_eq!(pick(&list, &stranger, None), Pick::None, "never hand one user's token to another");
        let token_user = parse("Password for 'https://x-access-token@github.com': ").unwrap();
        assert_eq!(pick(&list, &token_user, None), Pick::One(0));
        list[0].use_for_git = false;
        assert_eq!(pick(&list, &user, None), Pick::One(1), "accounts switched off for git are skipped");
    }

    #[test]
    fn hosts_must_match_exactly() {
        let list = vec![acct("e", Kind::Github, "ghe.example.com", "me", true), acct("g", Kind::Gitea, "git.example.com:3000", "me", true)];
        assert_eq!(pick(&list, &parse("Username for 'https://github.com': ").unwrap(), None), Pick::None);
        assert_eq!(pick(&list, &parse("Username for 'https://ghe.example.com': ").unwrap(), None), Pick::One(0));
        assert_eq!(pick(&list, &parse("Username for 'https://git.example.com:3000': ").unwrap(), None), Pick::One(1));
        assert_eq!(pick(&list, &parse("Username for 'https://git.example.com': ").unwrap(), None), Pick::None);
    }

    #[test]
    fn azure_organizations() {
        let list = vec![acct("a", Kind::Azure, "dev.azure.com/contoso", "me@contoso.com", true), acct("b", Kind::Azure, "dev.azure.com/fabrikam", "me@fabrikam.com", true)];
        // Azure's clone URLs carry the organization as the user.
        assert_eq!(pick(&list, &parse("Password for 'https://fabrikam@dev.azure.com': ").unwrap(), None), Pick::One(1));
        assert_eq!(pick(&list, &parse("Username for 'https://dev.azure.com/contoso/web/_git/web': ").unwrap(), None), Pick::One(0));
        assert_eq!(pick(&list, &parse("Username for 'https://contoso.visualstudio.com': ").unwrap(), None), Pick::One(0));
        assert_eq!(pick(&list, &parse("Username for 'https://dev.azure.com': ").unwrap(), None), Pick::One(0), "both defaults of their org: the first");
        assert_eq!(pick(&list, &parse("Password for 'https://other@dev.azure.com': ").unwrap(), None), Pick::None);
    }

    #[test]
    fn bitbucket_urls_name_the_user() {
        let list = vec![acct("b", Kind::Bitbucket, "bitbucket.org", "octo_bb", true)];
        assert_eq!(pick(&list, &parse("Password for 'https://octo_bb@bitbucket.org': ").unwrap(), None), Pick::One(0));
        assert_eq!(pick(&list, &parse("Password for 'https://x-bitbucket-api-token-auth@bitbucket.org': ").unwrap(), None), Pick::One(0));
    }
}
