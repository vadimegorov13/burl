//! Accounts on Git hosts: GitHub (and GitHub Enterprise Server), GitLab
//! (gitlab.com and self-managed), Bitbucket Cloud, Gitea / Forgejo / Codeberg
//! and Azure DevOps. Any number at once, several per host (work and personal).
//!
//! The list (no secrets) lives in settings under `accounts`. Every token is in
//! the operating system's keychain (`store`), one entry per account id.
//! Logins borrowed from the GitHub or GitLab CLI aren't copied: the CLI is
//! asked when the token is needed. A token is only ever sent to its own host's
//! API and, when the account is used for git, to git for that host.
//!
//! Used by git over HTTPS (`answer_git_prompt`, from the askpass relay), Radar
//! (`radar`) and profile pictures (`github_token`, `gitlab_tokens`).

pub mod azure;
pub mod bitbucket;
pub mod cli;
pub mod device;
pub mod gitea;
pub mod github;
pub mod gitlab;
pub mod http;
pub mod prompt;
pub mod repos;
pub mod store;

use crate::settings::Settings;
use cli::Cli;
use http::ApiError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use store::{Secret, SecretStore};

/// The reply that means "use this account" in the account chooser (anything else is typed by hand).
pub const CHOICE_PREFIX: &str = "@account:";
const CLI_TOKEN_TTL: Duration = Duration::from_secs(300);
const RECENT_TTL: Duration = Duration::from_secs(120);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Github,
    Gitlab,
    Bitbucket,
    /// Gitea, Forgejo and Codeberg.
    Gitea,
    Azure,
}

impl Kind {
    pub fn parse(s: &str) -> Option<Kind> {
        match s.to_ascii_lowercase().as_str() {
            "github" => Some(Kind::Github),
            "gitlab" => Some(Kind::Gitlab),
            "bitbucket" => Some(Kind::Bitbucket),
            "gitea" | "forgejo" | "codeberg" => Some(Kind::Gitea),
            "azure" => Some(Kind::Azure),
            _ => None,
        }
    }

    pub fn default_host(self) -> &'static str {
        match self {
            Kind::Github => "github.com",
            Kind::Gitlab => "gitlab.com",
            Kind::Bitbucket => bitbucket::HOST,
            Kind::Gitea => "codeberg.org",
            Kind::Azure => "dev.azure.com",
        }
    }
}

/// What a host told us about the owner of a token.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Profile {
    pub login: String,
    pub name: String,
    pub avatar_url: Option<String>,
    pub email: Option<String>,
    pub user_id: Option<String>,
    pub scopes: Vec<String>,
}

fn yes() -> bool {
    true
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub kind: Kind,
    /// `github.com`, an Enterprise Server host, `gitlab.com` or a self-managed one,
    /// `bitbucket.org`, `codeberg.org` or a Gitea/Forgejo host (with `:port` if any),
    /// `dev.azure.com/<organization>`.
    pub host: String,
    pub login: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
    /// `token` (kept in the keychain), `oauth` (signed in with the browser; keychain), `gh` or `glab` (asked from the CLI).
    pub source: String,
    #[serde(default)]
    pub scopes: Vec<String>,
    /// Answers git's prompts for its host when the URL doesn't name a user.
    #[serde(default)]
    pub default_for_host: bool,
    #[serde(default = "yes")]
    pub use_for_git: bool,
    /// Bitbucket: the Atlassian account's email (the API's user name). Elsewhere: informational.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    /// The host's id for the user (GitLab's number, Bitbucket's UUID, Azure DevOps' identity id).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_id: Option<String>,
    #[serde(default)]
    pub added_at: u64,
}

impl Account {
    /// The host git talks to.
    pub fn git_host(&self) -> String {
        match self.kind {
            Kind::Azure => "dev.azure.com".into(),
            _ => self.host.clone(),
        }
    }

    pub fn org(&self) -> Option<String> {
        if self.kind == Kind::Azure { azure::org_of(&self.host) } else { None }
    }

    /// How to name the host in a sentence.
    pub fn site(&self) -> String {
        site_name(self.kind, &self.host)
    }

    /// The username git is given with this account's token.
    pub fn git_username(&self) -> String {
        match (self.kind, self.source.as_str()) {
            (Kind::Gitlab, "oauth") => "oauth2".into(),
            (Kind::Azure, _) => self.org().unwrap_or_else(|| "burl".into()),
            _ => self.login.clone(),
        }
    }

    /// Accounts that compete for the same git prompts.
    pub fn same_target(&self, o: &Account) -> bool {
        self.kind == o.kind && self.git_host().eq_ignore_ascii_case(&o.git_host()) && self.org() == o.org()
    }

    pub fn missing_scopes(&self) -> Vec<String> {
        match self.kind {
            Kind::Github => github::missing_scopes(&self.scopes),
            Kind::Gitlab => gitlab::missing_scopes(&self.scopes),
            _ => vec![],
        }
    }
}

pub fn site_name(kind: Kind, host: &str) -> String {
    match kind {
        Kind::Github if github::is_dotcom(host) => "GitHub".into(),
        Kind::Gitlab if host.eq_ignore_ascii_case("gitlab.com") => "GitLab".into(),
        Kind::Gitea if host.eq_ignore_ascii_case("codeberg.org") => "Codeberg".into(),
        Kind::Bitbucket => "Bitbucket".into(),
        Kind::Azure => match azure::org_of(host) {
            Some(org) => format!("Azure DevOps ({org})"),
            None => "Azure DevOps".into(),
        },
        _ => host.to_string(),
    }
}

/// Tidies what someone typed as the server address. Azure DevOps takes the organization instead.
pub fn normalize_host(kind: Kind, input: &str, org: Option<&str>) -> Result<String, String> {
    let raw = input.trim();
    let no_scheme = raw.strip_prefix("https://").or_else(|| raw.strip_prefix("http://")).unwrap_or(raw);
    let no_user = no_scheme.rsplit_once('@').map(|(_, h)| h).unwrap_or(no_scheme);
    let (host, path) = no_user.split_once('/').unwrap_or((no_user, ""));
    let host = host.to_lowercase();
    match kind {
        Kind::Azure => {
            let from_input = if host == "dev.azure.com" {
                path.split('/').next().map(String::from)
            } else {
                host.strip_suffix(".visualstudio.com").map(String::from)
            };
            let org = org.map(|o| o.trim().trim_matches('/').to_string()).filter(|o| !o.is_empty()).or(from_input.filter(|o| !o.is_empty()));
            let org = org.ok_or("Enter your Azure DevOps organization: the name after dev.azure.com/ in its address.")?;
            if org.contains(['/', ' ', '@', '?', '#']) {
                return Err("That doesn’t look like an Azure DevOps organization name.".into());
            }
            Ok(format!("dev.azure.com/{org}"))
        }
        Kind::Bitbucket => {
            if host.is_empty() || host == "bitbucket.org" || host == "api.bitbucket.org" {
                Ok(bitbucket::HOST.into())
            } else {
                Err("Burl works with Bitbucket Cloud (bitbucket.org). Bitbucket Data Center isn’t supported yet.".into())
            }
        }
        _ => {
            if host.is_empty() {
                return Ok(kind.default_host().into());
            }
            if kind == Kind::Github && host == "api.github.com" {
                return Ok("github.com".into());
            }
            let ok = host.split(':').next().map(|h| !h.is_empty() && h.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')).unwrap_or(false)
                && host.split(':').nth(1).map(|p| p.parse::<u16>().is_ok()).unwrap_or(true);
            if !ok {
                return Err("That doesn’t look like a server address. Enter just the host, such as git.example.com.".into());
            }
            Ok(host)
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn new_id() -> String {
    use std::hash::{BuildHasher, Hasher};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    // RandomState is seeded from the operating system's randomness.
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u128(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    h.write_u64(SEQ.fetch_add(1, Ordering::SeqCst));
    h.write_u32(std::process::id());
    format!("acct-{:016x}", h.finish())
}

#[derive(Clone)]
struct Flow {
    kind: Kind,
    host: String,
    ep: device::Endpoints,
    device_code: String,
    expires_at: u64,
    interval: u64,
}

type Radar = Result<(Vec<Value>, Vec<Value>), String>;
pub type Chooser = Box<dyn Fn(&str, Value) -> Option<String> + Send + Sync>;

pub struct Accounts {
    settings: Arc<Settings>,
    store: Box<dyn SecretStore>,
    cli: Box<dyn Cli>,
    list: Mutex<Option<Vec<Account>>>,
    edit: Mutex<()>,
    secrets: Mutex<HashMap<String, Secret>>,
    cli_tokens: Mutex<HashMap<String, (String, Instant)>>,
    flows: Mutex<HashMap<String, Flow>>,
    /// The account picked for a host's username prompt a moment ago: its password prompt follows.
    recent: Mutex<Option<(String, String, Instant)>>,
    on_change: Box<dyn Fn() + Send + Sync>,
    /// Asks the person which account to use: (git's prompt, the accounts) → `CHOICE_PREFIX` + id, a typed answer, or None.
    chooser: Chooser,
}

impl Accounts {
    pub fn new(settings: Arc<Settings>, store: Box<dyn SecretStore>, cli: Box<dyn Cli>, on_change: Box<dyn Fn() + Send + Sync>, chooser: Chooser) -> Self {
        Accounts {
            settings,
            store,
            cli,
            list: Mutex::new(None),
            edit: Mutex::new(()),
            secrets: Mutex::new(HashMap::new()),
            cli_tokens: Mutex::new(HashMap::new()),
            flows: Mutex::new(HashMap::new()),
            recent: Mutex::new(None),
            on_change,
            chooser,
        }
    }

    // ------------------------------------------------------------ the list

    pub fn list(&self) -> Vec<Account> {
        let mut g = self.list.lock().unwrap();
        if let Some(l) = g.as_ref() {
            return l.clone();
        }
        let saved = self.settings.value("accounts");
        let l = if saved.is_array() {
            serde_json::from_value::<Vec<Account>>(saved).unwrap_or_else(|e| {
                eprintln!("accounts: unreadable list in settings ({e})");
                vec![]
            })
        } else {
            let l = self.migrate();
            self.settings.update(&json!({ "accounts": l }));
            l
        };
        *g = Some(l.clone());
        l
    }

    fn save(&self, list: Vec<Account>) {
        self.settings.update(&json!({ "accounts": list }));
        *self.list.lock().unwrap() = Some(list);
    }

    /// Before accounts, Burl had one GitHub login: a token in the keychain
    /// (service `com.macutilities.Burl.github`, user `token`) or the GitHub CLI's,
    /// with `github: { source, user, useForGit }` in settings. It becomes the first
    /// account, without asking. The token moves to the accounts' keychain entry.
    fn migrate(&self) -> Vec<Account> {
        let g = self.settings.value("github");
        let source = g["source"].as_str().unwrap_or("auto");
        if source == "none" {
            return vec![];
        }
        let use_for_git = g["useForGit"].as_bool() != Some(false);
        let cached = g["user"]["login"].as_str().filter(|l| !l.is_empty()).map(|login| Profile {
            login: login.to_string(),
            name: g["user"]["name"].as_str().unwrap_or(login).to_string(),
            avatar_url: g["user"]["avatarUrl"].as_str().map(String::from),
            ..Default::default()
        });
        let make = |p: Profile, source: &str, id: String| Account {
            id,
            kind: Kind::Github,
            host: "github.com".into(),
            login: p.login,
            name: p.name,
            avatar_url: p.avatar_url,
            source: source.into(),
            scopes: p.scopes,
            default_for_host: true,
            use_for_git,
            email: p.email,
            user_id: p.user_id,
            added_at: now_ms(),
        };
        if source == "token" || source == "auto" {
            if let Some(token) = self.store.legacy_get() {
                let profile = cached.clone().or_else(|| github::validate("github.com", &token).ok());
                if let Some(p) = profile {
                    let id = new_id();
                    if self.store.set(&id, &token).is_ok() && self.store.get(&id).as_deref() == Some(token.as_str()) {
                        self.store.legacy_delete();
                        return vec![make(p, "token", id)];
                    }
                }
            }
        }
        if source == "gh" || source == "auto" {
            if let Some(p) = cached {
                let signed_in = self.cli.gh_logins().iter().any(|l| l.host == "github.com" && l.login.eq_ignore_ascii_case(&p.login));
                if source == "gh" || signed_in {
                    return vec![make(p, "gh", new_id())];
                }
            }
        }
        vec![]
    }

    fn describe(&self, a: &Account, list: &[Account]) -> Value {
        let mut v = serde_json::to_value(a).unwrap_or(Value::Null);
        v["site"] = json!(a.site());
        v["gitHost"] = json!(a.git_host());
        v["org"] = json!(a.org());
        v["missingScopes"] = json!(a.missing_scopes());
        v["sharesHost"] = json!(list.iter().filter(|b| b.same_target(a)).count() > 1);
        v
    }

    /// For the interface: the accounts (no secrets) and which sign-in methods exist.
    pub fn status(&self) -> Value {
        let list = self.list();
        json!({
            "accounts": list.iter().map(|a| self.describe(a, &list)).collect::<Vec<_>>(),
            "deviceFlow": { "github": !github::OAUTH_CLIENT_ID.is_empty(), "gitlab": !gitlab::OAUTH_CLIENT_ID.is_empty() },
        })
    }

    /// Logins the GitHub and GitLab CLIs have on this computer, and whether each is in Burl already.
    pub fn detect(&self) -> Value {
        let (mut found, glab) = std::thread::scope(|s| {
            let gl = s.spawn(|| self.cli.glab_logins());
            (self.cli.gh_logins(), gl.join().unwrap_or_default())
        });
        found.extend(glab);
        let list = self.list();
        json!(found
            .iter()
            .map(|c| {
                let mut v = serde_json::to_value(c).unwrap_or(Value::Null);
                v["added"] = json!(list.iter().any(|a| a.kind == c.kind && a.host.eq_ignore_ascii_case(&c.host) && a.login.eq_ignore_ascii_case(&c.login)));
                v
            })
            .collect::<Vec<_>>())
    }

    // ------------------------------------------------------------ adding, removing, changing

    /// `req`: `{ kind, host?, method: "token" | "gh" | "glab", token?, email? (Bitbucket), org? (Azure DevOps), login? (CLI) }`.
    /// The login is checked with the host before anything is saved.
    pub fn add(&self, req: &Value) -> Result<Value, String> {
        let kind = Kind::parse(req["kind"].as_str().unwrap_or("")).ok_or("Choose where the account is.")?;
        let host = normalize_host(kind, req["host"].as_str().unwrap_or(""), req["org"].as_str())?;
        let site = site_name(kind, &host);
        let method = req["method"].as_str().unwrap_or("token");
        let (profile, secret, source) = match method {
            "gh" | "glab" => {
                let login = req["login"].as_str().unwrap_or("").to_string();
                let (token, cli_name) = if method == "gh" { (self.cli.gh_token(&host, &login), "GitHub CLI") } else { (self.cli.glab_token(&host), "GitLab CLI") };
                let token = token.ok_or_else(|| format!("The {cli_name} didn’t hand over a login for {login} on {host}. Check “{method} auth status” in a terminal, or use a token instead."))?;
                let p = validate(kind, &host, &token, None).map_err(|e| explain_add(kind, &site, &e))?;
                if !login.is_empty() && !p.login.eq_ignore_ascii_case(&login) {
                    return Err(format!("The {cli_name} is signed in as {} now, not {login}. Pick that login instead.", p.login));
                }
                (p, None, method)
            }
            _ => {
                let token = req["token"].as_str().unwrap_or("").trim().to_string();
                if token.is_empty() {
                    return Err("Paste a token first.".into());
                }
                let email = req["email"].as_str().map(str::trim).filter(|e| !e.is_empty());
                if kind == Kind::Bitbucket && email.map(|e| !e.contains('@')).unwrap_or(true) {
                    return Err("Enter the email address of your Atlassian account: Bitbucket needs it with the API token.".into());
                }
                let p = validate(kind, &host, &token, email).map_err(|e| explain_add(kind, &site, &e))?;
                (p, Some(Secret::plain(token)), "token")
            }
        };
        let acct = self.insert(kind, &host, source, profile, secret)?;
        (self.on_change)();
        let list = self.list();
        Ok(self.describe(&acct, &list))
    }

    /// Saves a checked login. The same login on the same host replaces the old one (keeping its settings).
    fn insert(&self, kind: Kind, host: &str, source: &str, p: Profile, secret: Option<Secret>) -> Result<Account, String> {
        let _g = self.edit.lock().unwrap();
        let mut list = self.list();
        let existing = list.iter().position(|a| a.kind == kind && a.host.eq_ignore_ascii_case(host) && a.login.eq_ignore_ascii_case(&p.login));
        let id = existing.map(|i| list[i].id.clone()).unwrap_or_else(new_id);
        match &secret {
            Some(s) => {
                self.store.set(&id, &s.encode()).map_err(|e| format!("Couldn’t keep the token in the system keychain: {e}"))?;
                self.secrets.lock().unwrap().insert(id.clone(), s.clone());
            }
            None => {
                self.store.delete(&id);
                self.secrets.lock().unwrap().remove(&id);
            }
        }
        self.cli_tokens.lock().unwrap().remove(&id);
        let mut acct = Account {
            id,
            kind,
            host: host.to_string(),
            login: p.login,
            name: p.name,
            avatar_url: p.avatar_url,
            source: source.into(),
            scopes: p.scopes,
            default_for_host: false,
            use_for_git: true,
            email: p.email,
            user_id: p.user_id,
            added_at: now_ms(),
        };
        match existing {
            Some(i) => {
                acct.default_for_host = list[i].default_for_host;
                acct.use_for_git = list[i].use_for_git;
                acct.added_at = list[i].added_at;
                list[i] = acct.clone();
            }
            None => {
                acct.default_for_host = !list.iter().any(|b| b.same_target(&acct));
                list.push(acct.clone());
            }
        }
        self.save(list);
        Ok(acct)
    }

    pub fn remove(&self, id: &str) -> Result<Value, String> {
        {
            let _g = self.edit.lock().unwrap();
            let mut list = self.list();
            let i = list.iter().position(|a| a.id == id).ok_or("That account isn’t in Burl any more.")?;
            let gone = list.remove(i);
            self.store.delete(id);
            self.secrets.lock().unwrap().remove(id);
            self.cli_tokens.lock().unwrap().remove(id);
            if gone.default_for_host {
                if let Some(next) = list.iter_mut().find(|b| b.same_target(&gone)) {
                    next.default_for_host = true;
                }
            }
            self.save(list);
        }
        (self.on_change)();
        Ok(self.status())
    }

    /// `patch`: `{ useForGit?: bool, defaultForHost?: bool }`. One default per host at most;
    /// none means Burl asks which account to use.
    pub fn update(&self, id: &str, patch: &Value) -> Result<Value, String> {
        {
            let _g = self.edit.lock().unwrap();
            let mut list = self.list();
            let i = list.iter().position(|a| a.id == id).ok_or("That account isn’t in Burl any more.")?;
            if let Some(b) = patch["useForGit"].as_bool() {
                list[i].use_for_git = b;
            }
            if let Some(b) = patch["defaultForHost"].as_bool() {
                let me = list[i].clone();
                for a in list.iter_mut() {
                    if a.id == me.id {
                        a.default_for_host = b;
                    } else if b && a.same_target(&me) {
                        a.default_for_host = false;
                    }
                }
            }
            self.save(list);
        }
        (self.on_change)();
        Ok(self.status())
    }

    // ------------------------------------------------------------ tokens

    /// The account's token: from the keychain (refreshed first if it's an expired OAuth one) or from its CLI.
    pub fn token(&self, a: &Account) -> Result<String, String> {
        match a.source.as_str() {
            "gh" | "glab" => {
                if let Some((t, at)) = self.cli_tokens.lock().unwrap().get(&a.id) {
                    if at.elapsed() < CLI_TOKEN_TTL {
                        return Ok(t.clone());
                    }
                }
                let t = if a.source == "gh" { self.cli.gh_token(&a.host, &a.login) } else { self.cli.glab_token(&a.host) };
                let t = t.ok_or_else(|| {
                    let (cli, cmd) = if a.source == "gh" { ("GitHub CLI", "gh auth login") } else { ("GitLab CLI", "glab auth login") };
                    format!("The {cli} isn’t signed in as {} any more. Run “{cmd}” in a terminal, or add the account with a token.", a.login)
                })?;
                self.cli_tokens.lock().unwrap().insert(a.id.clone(), (t.clone(), Instant::now()));
                Ok(t)
            }
            _ => {
                let cached = self.secrets.lock().unwrap().get(&a.id).cloned();
                let s = match cached {
                    Some(s) => s,
                    None => {
                        let s = self.store.get(&a.id).map(|s| Secret::decode(&s)).ok_or_else(|| format!("The token for {} on {} isn’t in the system keychain any more. Remove the account and add it again.", a.login, a.site()))?;
                        self.secrets.lock().unwrap().insert(a.id.clone(), s.clone());
                        s
                    }
                };
                if !s.expired(now_ms()) {
                    return Ok(s.token);
                }
                let ep = match a.kind {
                    Kind::Gitlab => gitlab::device(&a.host),
                    Kind::Github => github::device(&a.host),
                    _ => None,
                };
                let (Some(ep), Some(rt)) = (ep, s.refresh_token.as_deref()) else { return Ok(s.token) };
                let fresh = device::refresh(&ep, rt, now_ms()).map_err(|e| match e {
                    ApiError::Rejected => format!("{} signed {} out. Sign in again in Settings › Accounts.", a.site(), a.login),
                    e => e.explain(&a.site()),
                })?;
                let _ = self.store.set(&a.id, &fresh.encode());
                self.secrets.lock().unwrap().insert(a.id.clone(), fresh.clone());
                Ok(fresh.token)
            }
        }
    }

    fn preferred(&self, kind: Kind, host: &str) -> Option<Account> {
        let list = self.list();
        let on_host = |a: &&Account| a.kind == kind && a.host.eq_ignore_ascii_case(host);
        list.iter().filter(on_host).find(|a| a.default_for_host).or_else(|| list.iter().find(on_host)).cloned()
    }

    /// For profile pictures on github.com.
    pub fn github_token(&self) -> Option<String> {
        self.preferred(Kind::Github, "github.com").and_then(|a| self.token(&a).ok())
    }

    /// For profile pictures from GitLab: (host, token), one per host.
    pub fn gitlab_tokens(&self) -> Vec<(String, String)> {
        let mut hosts: Vec<String> = self.list().iter().filter(|a| a.kind == Kind::Gitlab).map(|a| a.host.to_lowercase()).collect();
        hosts.dedup();
        hosts.into_iter().filter_map(|h| self.preferred(Kind::Gitlab, &h).and_then(|a| self.token(&a).ok()).map(|t| (h, t))).collect()
    }

    // ------------------------------------------------------------ git over HTTPS

    /// Answers git's `Username for 'https://host'` and `Password for 'https://user@host'`
    /// from the matching account (see `prompt::pick`). `None`: not for an account (ask as
    /// usual); `Some(None)`: the person cancelled; `Some(Some(answer))`.
    pub fn answer_git_prompt(&self, text: &str, background: bool) -> Option<Option<String>> {
        let p = prompt::parse(text)?;
        let list = self.list();
        let recent = self.recent.lock().unwrap().as_ref().filter(|(h, _, at)| *h == p.host && at.elapsed() < RECENT_TTL).map(|(_, id, _)| id.clone());
        let acct = match prompt::pick(&list, &p, recent.as_deref()) {
            prompt::Pick::None => return None,
            prompt::Pick::One(i) => list[i].clone(),
            prompt::Pick::Choose(ix) => {
                if background {
                    return None;
                }
                let choices: Vec<Value> = ix.iter().map(|&i| self.describe(&list[i], &list)).collect();
                match (self.chooser)(text, json!(choices)) {
                    None => return Some(None),
                    Some(r) => match r.strip_prefix(CHOICE_PREFIX) {
                        Some(id) => list.iter().find(|a| a.id == id)?.clone(),
                        None => return Some(Some(r)),
                    },
                }
            }
        };
        match p.field {
            prompt::Field::Username => {
                *self.recent.lock().unwrap() = Some((p.host.clone(), acct.id.clone(), Instant::now()));
                Some(Some(acct.git_username()))
            }
            prompt::Field::Password => self.token(&acct).ok().map(Some),
        }
    }

    // ------------------------------------------------------------ Radar

    /// Pull/merge requests and issues from every account, fetched at once. An account that
    /// fails is listed in `errors` and doesn't hide the others.
    pub fn radar(&self) -> Value {
        let list = self.list();
        let results: Vec<(Account, Radar)> = std::thread::scope(|s| {
            let handles: Vec<_> = list.iter().map(|a| s.spawn(move || self.radar_for(a))).collect();
            list.iter().cloned().zip(handles.into_iter().map(|h| h.join().unwrap_or_else(|_| Err("Something went wrong while loading.".into())))).collect()
        });
        merge_radar(&results, now_ms())
    }

    fn radar_for(&self, a: &Account) -> Radar {
        let token = self.token(a)?;
        let r = match a.kind {
            Kind::Github => github::radar(&a.host, &token, &a.login),
            Kind::Gitlab => gitlab::radar(&a.host, &token, a.user_id.as_deref()),
            Kind::Bitbucket => bitbucket::radar(a.email.as_deref().unwrap_or(""), &token, a.user_id.as_deref().unwrap_or("")),
            Kind::Gitea => gitea::radar(&a.host, &token),
            Kind::Azure => azure::radar(&a.org().unwrap_or_default(), &token, a.user_id.as_deref().unwrap_or("")),
        };
        r.map_err(|e| match e {
            ApiError::Rejected => format!("{} no longer accepts the saved login for {}. Remove the account in Settings › Accounts and add it again.", a.site(), a.login),
            e => e.explain(&a.site()),
        })
    }

    // ------------------------------------------------------------ sign in with the browser

    pub fn device_start(&self, kind: &str, host: &str) -> Result<Value, String> {
        let kind = Kind::parse(kind).ok_or("Choose where the account is.")?;
        let host = normalize_host(kind, host, None)?;
        let ep = match kind {
            Kind::Github => github::device(&host),
            Kind::Gitlab => gitlab::device(&host),
            _ => None,
        }
        .ok_or("Signing in with the browser isn’t available for this server. Use a token instead.")?;
        let st = device::start(&ep).map_err(|e| e.explain(&site_name(kind, &host)))?;
        let flow_id = new_id();
        self.flows.lock().unwrap().insert(flow_id.clone(), Flow { kind, host, ep, device_code: st.device_code, expires_at: now_ms() + st.expires_in * 1000, interval: st.interval });
        Ok(json!({ "flowId": flow_id, "userCode": st.user_code, "verificationUri": st.verification_uri, "verificationUriComplete": st.verification_uri_complete, "interval": st.interval, "expiresIn": st.expires_in }))
    }

    /// `{ status: "pending" | "done" | "expired" | "denied", interval?, account? }`.
    pub fn device_poll(&self, flow_id: &str) -> Result<Value, String> {
        let flow = self.flows.lock().unwrap().get(flow_id).cloned().ok_or("That sign-in has ended. Start again.")?;
        let end = |status: &str| {
            self.flows.lock().unwrap().remove(flow_id);
            Ok(json!({ "status": status }))
        };
        if now_ms() > flow.expires_at {
            return end("expired");
        }
        match device::poll(&flow.ep, &flow.device_code, now_ms()) {
            device::Poll::Pending => Ok(json!({ "status": "pending", "interval": flow.interval })),
            device::Poll::SlowDown => {
                let interval = flow.interval + 5;
                if let Some(f) = self.flows.lock().unwrap().get_mut(flow_id) {
                    f.interval = interval;
                }
                Ok(json!({ "status": "pending", "interval": interval }))
            }
            device::Poll::Expired => end("expired"),
            device::Poll::Denied => end("denied"),
            device::Poll::Failed(m) => {
                self.flows.lock().unwrap().remove(flow_id);
                Err(m)
            }
            device::Poll::Done(secret) => {
                self.flows.lock().unwrap().remove(flow_id);
                let site = site_name(flow.kind, &flow.host);
                let p = validate(flow.kind, &flow.host, &secret.token, None).map_err(|e| explain_add(flow.kind, &site, &e))?;
                let acct = self.insert(flow.kind, &flow.host, "oauth", p, Some(secret))?;
                (self.on_change)();
                let list = self.list();
                Ok(json!({ "status": "done", "account": self.describe(&acct, &list) }))
            }
        }
    }
}

fn validate(kind: Kind, host: &str, token: &str, email: Option<&str>) -> Result<Profile, ApiError> {
    match kind {
        Kind::Github => github::validate(host, token),
        Kind::Gitlab => gitlab::validate(host, token),
        Kind::Bitbucket => bitbucket::validate(email.unwrap_or(""), token),
        Kind::Gitea => gitea::validate(host, token),
        Kind::Azure => azure::validate(&azure::org_of(host).unwrap_or_default(), token),
    }
}

/// Plain-English reasons a new login didn't work, with what to do about it.
fn explain_add(kind: Kind, site: &str, e: &ApiError) -> String {
    match (kind, e) {
        (Kind::Bitbucket, ApiError::Rejected) => "Bitbucket didn’t accept that email and token. Use your Atlassian account’s email and an API token created with scopes (app passwords no longer work).".into(),
        (Kind::Bitbucket, ApiError::Forbidden(_)) => "Bitbucket accepted the token, but it can’t read your profile. Create it with the read:user:bitbucket scope (and the others listed here).".into(),
        (Kind::Gitlab, ApiError::Forbidden(_)) => format!("{site} accepted the token, but it can’t read your profile. Create it with the read_user or api scope."),
        (Kind::Gitea, ApiError::Forbidden(_)) => format!("{site} accepted the token, but it can’t read your profile. Give it the “user: read” permission."),
        (Kind::Azure, ApiError::NotFound) => format!("{site}: that organization doesn’t exist, or the token can’t reach it. Check the organization name."),
        (Kind::Azure, ApiError::Rejected) => format!("{site} didn’t accept that token. Check it was created in this organization and hasn’t expired."),
        (_, ApiError::Bad(_)) | (_, ApiError::NotFound) if kind != Kind::Bitbucket => format!("{site} doesn’t answer like a {} server. Check the address.", match kind {
            Kind::Github => "GitHub",
            Kind::Gitlab => "GitLab",
            Kind::Gitea => "Gitea or Forgejo",
            _ => "Git",
        }),
        _ => e.explain(site),
    }
}

/// Puts every account's rows together: one row per item (roles merged when two accounts
/// see the same one), newest first, each tagged with where it came from.
pub fn merge_radar(results: &[(Account, Radar)], now: u64) -> Value {
    let mut prs: Vec<Value> = vec![];
    let mut issues: Vec<Value> = vec![];
    let mut errors = vec![];
    let tag = |mut item: Value, a: &Account| {
        item["accountId"] = json!(a.id);
        item["host"] = json!(a.host);
        item["hostKind"] = json!(a.kind);
        item["accountLogin"] = json!(a.login);
        item
    };
    let add = |list: &mut Vec<Value>, item: Value| {
        if let Some(cur) = list.iter_mut().find(|x| x["id"] == item["id"]) {
            let more: Vec<Value> = item["roles"].as_array().cloned().unwrap_or_default();
            if let Some(roles) = cur["roles"].as_array_mut() {
                for r in more {
                    if !roles.contains(&r) {
                        roles.push(r);
                    }
                }
            }
            return;
        }
        list.push(item);
    };
    for (a, r) in results {
        match r {
            Ok((p, i)) => {
                for item in p {
                    add(&mut prs, tag(item.clone(), a));
                }
                for item in i {
                    add(&mut issues, tag(item.clone(), a));
                }
            }
            Err(m) => errors.push(json!({ "accountId": a.id, "kind": a.kind, "host": a.host, "login": a.login, "site": a.site(), "message": m })),
        }
    }
    let by_updated = |a: &Value, b: &Value| b["updatedAt"].as_str().unwrap_or("").cmp(a["updatedAt"].as_str().unwrap_or(""));
    prs.sort_by(by_updated);
    issues.sort_by(by_updated);
    json!({ "prs": prs, "issues": issues, "errors": errors, "fetchedAt": now })
}

#[cfg(test)]
mod tests {
    use super::*;
    use cli::CliLogin;
    use store::Memory;

    #[derive(Default)]
    struct FakeCli {
        gh: Vec<CliLogin>,
        tokens: HashMap<String, String>,
    }

    impl Cli for FakeCli {
        fn gh_logins(&self) -> Vec<CliLogin> {
            self.gh.clone()
        }
        fn gh_token(&self, host: &str, login: &str) -> Option<String> {
            self.tokens.get(&format!("{host}/{login}")).cloned()
        }
        fn glab_logins(&self) -> Vec<CliLogin> {
            vec![]
        }
        fn glab_token(&self, _host: &str) -> Option<String> {
            None
        }
    }

    fn gh_login(login: &str) -> CliLogin {
        CliLogin { kind: Kind::Github, host: "github.com".into(), login: login.into(), source: "gh".into(), active: true }
    }

    struct Fixture {
        _dir: tempfile::TempDir,
        accounts: Accounts,
        changes: Arc<AtomicU64>,
    }

    fn fixture(settings: Value, legacy: Option<&str>, cli: FakeCli, chooser: Chooser) -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let s = Arc::new(Settings::load(dir.path()));
        s.update(&settings);
        let store = Memory::default();
        *store.legacy.lock().unwrap() = legacy.map(String::from);
        let changes = Arc::new(AtomicU64::new(0));
        let c2 = changes.clone();
        let accounts = Accounts::new(s, Box::new(store), Box::new(cli), Box::new(move || {
            c2.fetch_add(1, Ordering::SeqCst);
        }), chooser);
        Fixture { _dir: dir, accounts, changes }
    }

    fn no_chooser() -> Chooser {
        Box::new(|_, _| panic!("nobody should be asked"))
    }

    fn profile(login: &str) -> Profile {
        Profile { login: login.into(), name: login.into(), ..Default::default() }
    }

    #[test]
    fn migrates_the_old_token_login() {
        let f = fixture(json!({ "github": { "source": "token", "useForGit": false, "user": { "login": "octocat", "name": "The Octocat", "avatarUrl": "https://avatars.githubusercontent.com/u/1?v=4" } } }), Some("ghp_old"), FakeCli::default(), no_chooser());
        let list = f.accounts.list();
        assert_eq!(list.len(), 1);
        let a = &list[0];
        assert_eq!((a.kind, a.host.as_str(), a.login.as_str(), a.name.as_str(), a.source.as_str()), (Kind::Github, "github.com", "octocat", "The Octocat", "token"));
        assert!(a.default_for_host);
        assert!(!a.use_for_git, "the old “use for git” choice is kept");
        assert_eq!(f.accounts.token(a).unwrap(), "ghp_old", "the token moved to the accounts' keychain entry");
        assert_eq!(f.accounts.store.legacy_get(), None, "and left the old one");
        assert_eq!(f.accounts.settings.value("accounts").as_array().unwrap().len(), 1, "saved");
        // Once there's a list, nothing is migrated again.
        f.accounts.remove(&a.id).unwrap();
        *f.accounts.list.lock().unwrap() = None;
        assert!(f.accounts.list().is_empty());
    }

    #[test]
    fn migrates_the_github_cli_login() {
        let cli = FakeCli { gh: vec![gh_login("octocat")], tokens: HashMap::from([("github.com/octocat".to_string(), "gho_cli".to_string())]) };
        let f = fixture(json!({ "github": { "source": "auto", "useForGit": true, "user": { "login": "octocat", "name": "Octo" } } }), None, cli, no_chooser());
        let list = f.accounts.list();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].source, "gh");
        assert_eq!(f.accounts.token(&list[0]).unwrap(), "gho_cli", "asked from the CLI, not stored");
        assert!(f.accounts.store.get(&list[0].id).is_none());
    }

    #[test]
    fn nothing_to_migrate() {
        // Signed out before.
        let f = fixture(json!({ "github": { "source": "none", "user": null } }), Some("ghp_old"), FakeCli::default(), no_chooser());
        assert!(f.accounts.list().is_empty());
        // A fresh install: the CLI is signed in, but Burl never used it, so it's only offered in Settings.
        let f = fixture(json!({ "github": { "source": "auto", "useForGit": true } }), None, FakeCli { gh: vec![gh_login("octocat")], ..Default::default() }, no_chooser());
        assert!(f.accounts.list().is_empty());
        assert_eq!(f.accounts.detect()[0]["login"], "octocat");
        assert_eq!(f.accounts.detect()[0]["added"], false);
    }

    #[test]
    fn several_accounts_and_defaults() {
        let f = fixture(json!({ "accounts": [] }), None, FakeCli::default(), no_chooser());
        let work = f.accounts.insert(Kind::Github, "github.com", "token", profile("octo-work"), Some(Secret::plain("w"))).unwrap();
        let home = f.accounts.insert(Kind::Github, "github.com", "token", profile("octocat"), Some(Secret::plain("h"))).unwrap();
        let lab = f.accounts.insert(Kind::Gitlab, "gitlab.com", "token", profile("tanuki"), Some(Secret::plain("l"))).unwrap();
        assert!(work.default_for_host && !home.default_for_host && lab.default_for_host, "the first on each host is its default");
        let st = f.accounts.status();
        assert_eq!(st["accounts"][0]["sharesHost"], true);
        assert_eq!(st["accounts"][2]["sharesHost"], false);
        assert!(st["accounts"][0].get("token").is_none(), "no secrets in the list");
        // Make the other one the default.
        f.accounts.update(&home.id, &json!({ "defaultForHost": true })).unwrap();
        let l = f.accounts.list();
        assert!(!l[0].default_for_host && l[1].default_for_host && l[2].default_for_host);
        // Adding the same login again replaces it and keeps its settings.
        f.accounts.update(&home.id, &json!({ "useForGit": false })).unwrap();
        let again = f.accounts.insert(Kind::Github, "github.com", "token", profile("OctoCat"), Some(Secret::plain("h2"))).unwrap();
        assert_eq!(again.id, home.id);
        assert!(again.default_for_host && !again.use_for_git);
        assert_eq!(f.accounts.list().len(), 3);
        assert_eq!(f.accounts.token(&again).unwrap(), "h2");
        // Removing the default hands it on.
        f.accounts.remove(&home.id).unwrap();
        let l = f.accounts.list();
        assert_eq!(l.len(), 2);
        assert!(l[0].default_for_host);
        assert!(f.accounts.store.get(&home.id).is_none(), "the token left the keychain");
        assert_eq!(f.changes.load(Ordering::SeqCst), 3, "the interface hears about both updates and the removal");
    }

    #[test]
    fn answers_git_prompts() {
        let asked = Arc::new(Mutex::new(vec![]));
        let a2 = asked.clone();
        let chooser: Chooser = Box::new(move |prompt, choices| {
            a2.lock().unwrap().push((prompt.to_string(), choices.clone()));
            Some(format!("{CHOICE_PREFIX}{}", choices[1]["id"].as_str().unwrap()))
        });
        let f = fixture(json!({ "accounts": [] }), None, FakeCli::default(), chooser);
        let work = f.accounts.insert(Kind::Github, "github.com", "token", profile("octo-work"), Some(Secret::plain("tok-work"))).unwrap();
        let home = f.accounts.insert(Kind::Github, "github.com", "token", profile("octocat"), Some(Secret::plain("tok-home"))).unwrap();
        // The default answers.
        assert_eq!(f.accounts.answer_git_prompt("Username for 'https://github.com': ", false), Some(Some("octo-work".into())));
        assert_eq!(f.accounts.answer_git_prompt("Password for 'https://octo-work@github.com': ", false), Some(Some("tok-work".into())));
        assert_eq!(f.accounts.answer_git_prompt("Password for 'https://octocat@github.com': ", false), Some(Some("tok-home".into())));
        assert_eq!(f.accounts.answer_git_prompt("Username for 'https://gitlab.com': ", false), None, "no account: git asks the person");
        assert_eq!(f.accounts.answer_git_prompt("Enter passphrase for key '/x/.ssh/id_ed25519': ", false), None);
        // No default: the person picks, and the password follows the pick.
        f.accounts.update(&work.id, &json!({ "defaultForHost": false })).unwrap();
        *f.accounts.recent.lock().unwrap() = None;
        assert_eq!(f.accounts.answer_git_prompt("Username for 'https://github.com': ", true), None, "background fetches never ask");
        assert_eq!(f.accounts.answer_git_prompt("Username for 'https://github.com': ", false), Some(Some("octocat".into())));
        assert_eq!(asked.lock().unwrap().len(), 1);
        assert_eq!(f.accounts.answer_git_prompt("Password for 'https://x-access-token@github.com': ", false), Some(Some("tok-home".into())), "the account just picked");
        assert_eq!(asked.lock().unwrap().len(), 1, "asked once");
        // Switched off for git: not used.
        f.accounts.update(&home.id, &json!({ "useForGit": false })).unwrap();
        f.accounts.update(&work.id, &json!({ "useForGit": false })).unwrap();
        assert_eq!(f.accounts.answer_git_prompt("Password for 'https://octocat@github.com': ", false), None);
    }

    #[test]
    fn chooser_cancel_and_typed_answers() {
        let replies = Arc::new(Mutex::new(vec![None, Some("typed-by-hand".to_string())]));
        let r2 = replies.clone();
        let chooser: Chooser = Box::new(move |_, _| r2.lock().unwrap().remove(0));
        let f = fixture(json!({ "accounts": [] }), None, FakeCli::default(), chooser);
        let a = f.accounts.insert(Kind::Gitea, "codeberg.org", "token", profile("me"), Some(Secret::plain("t1"))).unwrap();
        f.accounts.insert(Kind::Gitea, "codeberg.org", "token", profile("me2"), Some(Secret::plain("t2"))).unwrap();
        f.accounts.update(&a.id, &json!({ "defaultForHost": false })).unwrap();
        assert_eq!(f.accounts.answer_git_prompt("Username for 'https://codeberg.org': ", false), Some(None), "cancelled");
        assert_eq!(f.accounts.answer_git_prompt("Username for 'https://codeberg.org': ", false), Some(Some("typed-by-hand".into())));
    }

    #[test]
    fn git_usernames() {
        let mut a = Account { id: "x".into(), kind: Kind::Gitlab, host: "gitlab.com".into(), login: "tanuki".into(), name: "".into(), avatar_url: None, source: "oauth".into(), scopes: vec![], default_for_host: true, use_for_git: true, email: None, user_id: None, added_at: 0 };
        assert_eq!(a.git_username(), "oauth2");
        a.source = "token".into();
        assert_eq!(a.git_username(), "tanuki");
        a.kind = Kind::Azure;
        a.host = "dev.azure.com/contoso".into();
        assert_eq!((a.git_username().as_str(), a.git_host().as_str(), a.site().as_str()), ("contoso", "dev.azure.com", "Azure DevOps (contoso)"));
    }

    #[test]
    fn server_addresses() {
        assert_eq!(normalize_host(Kind::Github, "", None).unwrap(), "github.com");
        assert_eq!(normalize_host(Kind::Github, "https://GHE.example.com/", None).unwrap(), "ghe.example.com");
        assert_eq!(normalize_host(Kind::Gitlab, "https://gitlab.example.com/group/project", None).unwrap(), "gitlab.example.com");
        assert_eq!(normalize_host(Kind::Gitea, "git.example.com:3000", None).unwrap(), "git.example.com:3000");
        assert_eq!(normalize_host(Kind::Gitea, "", None).unwrap(), "codeberg.org");
        assert_eq!(normalize_host(Kind::Bitbucket, "", None).unwrap(), "bitbucket.org");
        assert!(normalize_host(Kind::Bitbucket, "bitbucket.corp.example", None).is_err());
        assert_eq!(normalize_host(Kind::Azure, "", Some("contoso")).unwrap(), "dev.azure.com/contoso");
        assert_eq!(normalize_host(Kind::Azure, "https://dev.azure.com/fabrikam/web", None).unwrap(), "dev.azure.com/fabrikam");
        assert_eq!(normalize_host(Kind::Azure, "fabrikam.visualstudio.com", None).unwrap(), "dev.azure.com/fabrikam");
        assert!(normalize_host(Kind::Azure, "", None).is_err());
        assert!(normalize_host(Kind::Gitlab, "not a host", None).is_err());
        assert!(normalize_host(Kind::Gitea, "host:notaport", None).is_err());
    }

    /// The real thing, read-only: this computer's GitHub CLI login, checked with api.github.com,
    /// used for git prompts and Radar. Secrets stay in memory (no keychain), nothing is changed
    /// on GitHub. Run with `cargo test real_github_cli -- --ignored --nocapture`.
    #[test]
    #[ignore = "uses the GitHub CLI's login and api.github.com"]
    fn real_github_cli_login() {
        let logins = cli::System.gh_logins();
        let l = logins.iter().find(|l| l.host == "github.com").expect("the GitHub CLI is signed in to github.com").clone();
        eprintln!("gh logins found: {:?}", logins.iter().map(|l| format!("{}@{} active={}", l.login, l.host, l.active)).collect::<Vec<_>>());
        let f = fixture(json!({ "accounts": [] }), None, FakeCli::default(), no_chooser());
        let f = Fixture { accounts: Accounts::new(f.accounts.settings.clone(), Box::new(Memory::default()), Box::new(cli::System), Box::new(|| {}), no_chooser()), ..f };
        let detected = f.accounts.detect();
        assert!(detected.as_array().unwrap().iter().any(|d| d["login"] == l.login.as_str() && d["added"] == false));
        let added = f.accounts.add(&json!({ "kind": "github", "host": "github.com", "method": "gh", "login": l.login })).expect("validated with api.github.com");
        eprintln!("added: {} ({}) source={} scopes={:?} missing={:?}", added["login"], added["name"], added["source"], added["scopes"], added["missingScopes"]);
        assert_eq!(added["login"], l.login.as_str());
        assert!(f.accounts.store.get(added["id"].as_str().unwrap()).is_none(), "a CLI login isn't copied");
        assert_eq!(f.accounts.answer_git_prompt("Username for 'https://github.com': ", false), Some(Some(l.login.clone())));
        let pass = f.accounts.answer_git_prompt(&format!("Password for 'https://{}@github.com': ", l.login), false).unwrap().unwrap();
        assert!(!pass.is_empty());
        assert_eq!(f.accounts.github_token().as_deref(), Some(pass.as_str()));
        let started = Instant::now();
        let radar = f.accounts.radar();
        assert_eq!(radar["errors"], json!([]), "Radar's GitHub fetch worked");
        let (prs, issues) = (radar["prs"].as_array().unwrap(), radar["issues"].as_array().unwrap());
        eprintln!("radar: {} pull requests, {} issues in {:?}", prs.len(), issues.len(), started.elapsed());
        for it in prs.iter().chain(issues.iter()).take(5) {
            eprintln!("  {} {}#{} {:?} [{}] roles={} from {}@{}", it["kind"], it["repo"], it["number"], it["title"].as_str().unwrap_or(""), it["status"]["label"], it["roles"], it["accountLogin"], it["host"]);
            assert_eq!(it["hostKind"], "github");
            assert_eq!(it["accountId"], added["id"]);
        }
        // Open items may be none; closed ones show the query and the rows work on real data.
        let token = cli::System.gh_token("github.com", &l.login).unwrap();
        let (closed_prs, closed_issues) = github::search("github.com", &token, &l.login, "is:closed archived:false").expect("closed items");
        eprintln!("closed: {} pull requests, {} issues", closed_prs.len(), closed_issues.len());
        for it in closed_prs.iter().chain(closed_issues.iter()).take(3) {
            eprintln!("  {} {}#{} {:?} [{}] roles={} {}→{} +{} −{}", it["kind"], it["repo"], it["number"], it["title"].as_str().unwrap_or(""), it["status"]["label"], it["roles"], it["branch"], it["base"], it["additions"], it["deletions"]);
            assert!(it["url"].as_str().unwrap().starts_with("https://github.com/"));
            assert!(it["updatedAt"].is_string() && it["repo"].as_str().unwrap().contains('/'));
        }
    }

    #[test]
    fn radar_merges_accounts_and_keeps_failures_apart() {
        let acct = |id: &str, kind: Kind, host: &str| Account { id: id.into(), kind, host: host.into(), login: format!("{id}-login"), name: "".into(), avatar_url: None, source: "token".into(), scopes: vec![], default_for_host: true, use_for_git: true, email: None, user_id: None, added_at: 0 };
        let row = |id: &str, updated: &str, role: &str| json!({ "id": id, "kind": "pr", "title": id, "updatedAt": updated, "roles": [role], "status": { "label": "Open", "tone": "info" } });
        let results = vec![
            (acct("work", Kind::Github, "github.com"), Ok((vec![row("PR_shared", "2026-12-01", "reviewer"), row("PR_a", "2026-12-03", "author")], vec![]))),
            (acct("home", Kind::Github, "github.com"), Ok((vec![row("PR_shared", "2026-12-01", "author")], vec![json!({ "id": "I_1", "kind": "issue", "updatedAt": "2026-12-02", "roles": ["assignee"] })]))),
            (acct("lab", Kind::Gitlab, "gitlab.example.com"), Err("Couldn’t reach gitlab.example.com.".to_string())),
        ];
        let v = merge_radar(&results, 42);
        let prs = v["prs"].as_array().unwrap();
        assert_eq!(prs.iter().map(|p| p["id"].as_str().unwrap()).collect::<Vec<_>>(), vec!["PR_a", "PR_shared"]);
        assert_eq!(prs[1]["roles"], json!(["reviewer", "author"]));
        assert_eq!((prs[0]["accountId"].as_str(), prs[0]["hostKind"].as_str(), prs[0]["host"].as_str()), (Some("work"), Some("github"), Some("github.com")));
        assert_eq!(v["issues"][0]["accountLogin"], "home-login");
        assert_eq!(v["errors"].as_array().unwrap().len(), 1);
        assert_eq!((v["errors"][0]["accountId"].as_str(), v["errors"][0]["site"].as_str()), (Some("lab"), Some("gitlab.example.com")));
        assert_eq!(v["fetchedAt"], 42);
    }
}
