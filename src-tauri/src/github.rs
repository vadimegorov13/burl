//! The GitHub account: the GitHub CLI's existing login, or a personal access
//! token kept in the macOS Keychain. Tokens are only ever sent to api.github.com
//! (and to git, for github.com remotes, when the user allows it).

use crate::settings::Settings;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const API: &str = "https://api.github.com";
pub const UA: &str = "Burl-Git-Client";
pub const TOKEN_URL: &str = "https://github.com/settings/tokens/new?scopes=repo,read:org,workflow,read:user,user:email&description=Burl%20Git%20client";
const KEYCHAIN_SERVICE: &str = "com.macutilities.Burl.github";

#[derive(Clone)]
pub struct Account {
    pub token: String,
    pub source: String,
    pub user: Value,
    pub scopes: Vec<String>,
    pub offline: bool,
}

pub struct GitHub {
    settings: Arc<Settings>,
    state: Mutex<Option<Option<Account>>>,
    loading: Mutex<()>,
    on_change: Box<dyn Fn() + Send + Sync>,
}

pub fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout(Duration::from_secs(20)).user_agent(UA).build()
}

/// `gh auth token`, when the GitHub CLI is installed and signed in.
pub fn gh_token() -> Option<String> {
    let out = std::process::Command::new("gh").args(["auth", "token", "--hostname", "github.com"]).env("PATH", crate::git::search_path()).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let t = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if t.is_empty() { None } else { Some(t) }
}

fn keychain() -> Option<keyring::Entry> {
    keyring::Entry::new(KEYCHAIN_SERVICE, "token").ok()
}

pub enum Validation {
    Ok(Value, Vec<String>),
    Rejected,
    Offline,
}

pub fn validate(token: &str) -> Validation {
    let r = agent().get(&format!("{API}/user")).set("Accept", "application/vnd.github+json").set("Authorization", &format!("Bearer {token}")).call();
    match r {
        Ok(resp) => {
            let scopes = resp.header("x-oauth-scopes").unwrap_or("").split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
            match resp.into_json::<Value>() {
                Ok(u) => Validation::Ok(json!({ "login": u["login"], "name": if u["name"].is_string() { u["name"].clone() } else { u["login"].clone() }, "avatarUrl": u["avatar_url"] }), scopes),
                Err(_) => Validation::Offline,
            }
        }
        Err(ureq::Error::Status(401, _)) => Validation::Rejected,
        Err(_) => Validation::Offline,
    }
}

impl GitHub {
    pub fn new(settings: Arc<Settings>, on_change: Box<dyn Fn() + Send + Sync>) -> Self {
        GitHub { settings, state: Mutex::new(None), loading: Mutex::new(()), on_change }
    }

    fn prefs(&self) -> Value {
        let g = self.settings.value("github");
        if g.is_object() { g } else { json!({}) }
    }

    fn set_prefs(&self, patch: Value) {
        let mut p = self.prefs();
        if let (Some(o), Value::Object(pt)) = (p.as_object_mut(), patch) {
            for (k, v) in pt {
                o.insert(k, v);
            }
        }
        self.settings.update(&json!({ "github": p }));
    }

    fn accept(&self, token: String, source: &str) -> Option<Account> {
        match validate(&token) {
            Validation::Rejected => None,
            Validation::Offline => Some(Account { token, source: source.into(), user: self.prefs()["user"].clone(), scopes: vec![], offline: true }),
            Validation::Ok(user, scopes) => {
                self.set_prefs(json!({ "user": user }));
                Some(Account { token, source: source.into(), user, scopes, offline: false })
            }
        }
    }

    fn load(&self) -> Option<Account> {
        let pref = self.prefs()["source"].as_str().unwrap_or("auto").to_string();
        if pref == "none" {
            return None;
        }
        if pref == "token" || pref == "auto" {
            if let Some(t) = keychain().and_then(|k| k.get_password().ok()) {
                if let Some(a) = self.accept(t, "token") {
                    return Some(a);
                }
            }
        }
        if pref == "gh" || pref == "auto" {
            if let Some(t) = gh_token() {
                if let Some(a) = self.accept(t, "gh") {
                    return Some(a);
                }
            }
        }
        None
    }

    pub fn account(&self) -> Option<Account> {
        if let Some(s) = self.state.lock().unwrap().clone() {
            return s;
        }
        let _guard = self.loading.lock().unwrap();
        if let Some(s) = self.state.lock().unwrap().clone() {
            return s;
        }
        let s = self.load();
        *self.state.lock().unwrap() = Some(s.clone());
        s
    }

    pub fn token(&self) -> Option<String> {
        self.account().map(|a| a.token)
    }

    pub fn status(&self) -> Value {
        let s = self.account();
        json!({
            "signedIn": s.is_some(),
            "source": s.as_ref().map(|a| a.source.clone()),
            "user": s.as_ref().map(|a| a.user.clone()),
            "scopes": s.as_ref().map(|a| a.scopes.clone()).unwrap_or_default(),
            "offline": s.as_ref().map(|a| a.offline).unwrap_or(false),
            "useForGit": self.prefs()["useForGit"].as_bool() != Some(false),
            "tokenUrl": TOKEN_URL,
        })
    }

    pub fn gh_account(&self) -> Value {
        match gh_token().map(|t| validate(&t)) {
            Some(Validation::Ok(u, _)) => u,
            _ => Value::Null,
        }
    }

    pub fn sign_in_with_token(&self, token: &str) -> Result<Value, String> {
        let token = token.trim().to_string();
        if token.is_empty() {
            return Err("Paste a token first.".into());
        }
        match validate(&token) {
            Validation::Offline => Err("Couldn’t reach GitHub. Check your internet connection.".into()),
            Validation::Rejected => Err("GitHub didn’t accept that token. Check that it was copied completely and hasn’t expired.".into()),
            Validation::Ok(user, scopes) => {
                keychain().ok_or("The Keychain isn’t available, so the token can’t be saved safely.")?.set_password(&token).map_err(|e| format!("Couldn’t save the token in the Keychain: {e}"))?;
                self.set_prefs(json!({ "source": "token", "user": user }));
                *self.state.lock().unwrap() = Some(Some(Account { token, source: "token".into(), user, scopes, offline: false }));
                (self.on_change)();
                Ok(self.status())
            }
        }
    }

    pub fn sign_in_with_gh(&self) -> Result<Value, String> {
        let t = gh_token().ok_or("The GitHub CLI isn’t signed in. Run “gh auth login” in Terminal, or use a token instead.")?;
        match validate(&t) {
            Validation::Ok(user, scopes) => {
                self.set_prefs(json!({ "source": "gh", "user": user }));
                *self.state.lock().unwrap() = Some(Some(Account { token: t, source: "gh".into(), user, scopes, offline: false }));
                (self.on_change)();
                Ok(self.status())
            }
            _ => Err("Couldn’t confirm the GitHub CLI login with GitHub.".into()),
        }
    }

    pub fn sign_out(&self) -> Value {
        if let Some(k) = keychain() {
            let _ = k.delete_credential();
        }
        self.set_prefs(json!({ "source": "none", "user": null }));
        *self.state.lock().unwrap() = Some(None);
        (self.on_change)();
        self.status()
    }

    pub fn set_use_for_git(&self, on: bool) -> Value {
        self.set_prefs(json!({ "useForGit": on }));
        self.status()
    }

    fn graphql(&self, query: &str, variables: Value) -> Result<Value, String> {
        let token = self.token().ok_or("Sign in to GitHub first.")?;
        let r = agent()
            .post(&format!("{API}/graphql"))
            .set("Accept", "application/vnd.github+json")
            .set("Authorization", &format!("Bearer {token}"))
            .send_json(json!({ "query": query, "variables": variables }));
        let body: Value = match r {
            Ok(resp) => resp.into_json().map_err(|e| e.to_string())?,
            Err(ureq::Error::Status(401, _)) => return Err("GitHub rejected the saved login. Sign in again from Preferences › GitHub.".into()),
            Err(ureq::Error::Status(_, resp)) => resp.into_json().map_err(|e| e.to_string())?,
            Err(e) => return Err(format!("Couldn’t reach GitHub: {e}")),
        };
        if body["data"].is_null() {
            if let Some(errs) = body["errors"].as_array() {
                return Err(errs.iter().filter_map(|e| e["message"].as_str()).collect::<Vec<_>>().join("; "));
            }
        }
        Ok(body["data"].clone())
    }

    pub fn launchpad(&self) -> Result<Value, String> {
        let acct = self.account().ok_or("Sign in to GitHub to see your pull requests and issues.")?;
        let me = acct.user["login"].as_str().ok_or("Sign in to GitHub to see your pull requests and issues.")?.to_string();
        let base = "is:open archived:false";
        let data = self.graphql(
            &launchpad_query(),
            json!({
                "authored": format!("is:pr {base} author:{me}"),
                "review": format!("is:pr {base} review-requested:{me}"),
                "assignedPr": format!("is:pr {base} assignee:{me}"),
                "assigned": format!("is:issue {base} assignee:{me}"),
                "created": format!("is:issue {base} author:{me}"),
            }),
        )?;
        let mut v = normalize_launchpad(&data);
        v["login"] = json!(me);
        v["fetchedAt"] = json!(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0));
        Ok(v)
    }

    /// Answers a git credential prompt for github.com with the signed-in account.
    pub fn answer_git_prompt(&self, prompt: &str) -> Option<String> {
        if self.prefs()["useForGit"].as_bool() == Some(false) {
            return None;
        }
        let user_re = regex::Regex::new(r"(?i)^Username for 'https://([^@']*@)?github\.com'").unwrap();
        let pass_re = regex::Regex::new(r"(?i)^Password for 'https://([^@']*@)?github\.com'").unwrap();
        if !user_re.is_match(prompt) && !pass_re.is_match(prompt) {
            return None;
        }
        let acct = self.account()?;
        let login = acct.user["login"].as_str()?.to_string();
        if user_re.is_match(prompt) {
            return Some(login);
        }
        Some(acct.token)
    }
}

const PR_FIELDS: &str = "id number title url isDraft createdAt updatedAt reviewDecision mergeable
  headRefName baseRefName additions deletions
  comments { totalCount }
  author { login avatarUrl(size: 64) }
  repository { nameWithOwner }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }";

const ISSUE_FIELDS: &str = "id number title url createdAt updatedAt
  comments { totalCount }
  author { login avatarUrl(size: 64) }
  repository { nameWithOwner }
  labels(first: 6) { nodes { name color } }";

fn launchpad_query() -> String {
    format!(
        "query($authored: String!, $review: String!, $assignedPr: String!, $assigned: String!, $created: String!) {{
  authored: search(query: $authored, type: ISSUE, first: 50) {{ nodes {{ ... on PullRequest {{ {PR_FIELDS} }} }} }}
  review: search(query: $review, type: ISSUE, first: 50) {{ nodes {{ ... on PullRequest {{ {PR_FIELDS} }} }} }}
  assignedPr: search(query: $assignedPr, type: ISSUE, first: 50) {{ nodes {{ ... on PullRequest {{ {PR_FIELDS} }} }} }}
  assigned: search(query: $assigned, type: ISSUE, first: 50) {{ nodes {{ ... on Issue {{ {ISSUE_FIELDS} }} }} }}
  created: search(query: $created, type: ISSUE, first: 50) {{ nodes {{ ... on Issue {{ {ISSUE_FIELDS} }} }} }}
}}"
    )
}

pub fn pr_status(pr: &Value) -> Value {
    let checks = pr["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["state"].as_str();
    let rd = pr["reviewDecision"].as_str();
    let (label, tone) = if pr["isDraft"].as_bool() == Some(true) {
        ("Draft", "dim")
    } else if pr["mergeable"].as_str() == Some("CONFLICTING") {
        ("Conflicts", "danger")
    } else if matches!(checks, Some("FAILURE") | Some("ERROR")) {
        ("Checks failing", "danger")
    } else if rd == Some("CHANGES_REQUESTED") {
        ("Changes requested", "warn")
    } else if rd == Some("APPROVED") {
        (if checks == Some("PENDING") { "Approved · checks running" } else { "Approved" }, "ok")
    } else if matches!(checks, Some("PENDING") | Some("EXPECTED")) {
        ("Checks running", "info")
    } else if rd == Some("REVIEW_REQUIRED") {
        ("Needs review", "info")
    } else {
        ("Open", "info")
    };
    json!({ "label": label, "tone": tone })
}

pub fn normalize_launchpad(data: &Value) -> Value {
    let mut prs: Vec<Value> = vec![];
    let mut add_pr = |node: &Value, role: &str| {
        let Some(id) = node["id"].as_str() else { return };
        if let Some(cur) = prs.iter_mut().find(|p| p["id"].as_str() == Some(id)) {
            let roles = cur["roles"].as_array_mut().unwrap();
            if !roles.iter().any(|r| r == role) {
                roles.push(json!(role));
            }
            return;
        }
        prs.push(json!({
            "id": id, "kind": "pr", "number": node["number"], "title": node["title"], "url": node["url"],
            "repo": node["repository"]["nameWithOwner"].as_str().unwrap_or(""),
            "author": node["author"]["login"].as_str().unwrap_or("ghost"), "avatarUrl": node["author"]["avatarUrl"],
            "createdAt": node["createdAt"], "updatedAt": node["updatedAt"], "branch": node["headRefName"], "base": node["baseRefName"],
            "additions": node["additions"], "deletions": node["deletions"], "comments": node["comments"]["totalCount"].as_i64().unwrap_or(0),
            "status": pr_status(node), "roles": [role],
        }));
    };
    for (k, role) in [("authored", "author"), ("review", "reviewer"), ("assignedPr", "assignee")] {
        for n in data[k]["nodes"].as_array().cloned().unwrap_or_default() {
            add_pr(&n, role);
        }
    }
    let mut issues: Vec<Value> = vec![];
    let mut add_issue = |node: &Value, role: &str| {
        let Some(id) = node["id"].as_str() else { return };
        if let Some(cur) = issues.iter_mut().find(|p| p["id"].as_str() == Some(id)) {
            let roles = cur["roles"].as_array_mut().unwrap();
            if !roles.iter().any(|r| r == role) {
                roles.push(json!(role));
            }
            return;
        }
        let labels: Vec<Value> = node["labels"]["nodes"].as_array().cloned().unwrap_or_default().iter().map(|l| json!({ "name": l["name"], "color": format!("#{}", l["color"].as_str().unwrap_or("888888")) })).collect();
        issues.push(json!({
            "id": id, "kind": "issue", "number": node["number"], "title": node["title"], "url": node["url"],
            "repo": node["repository"]["nameWithOwner"].as_str().unwrap_or(""),
            "author": node["author"]["login"].as_str().unwrap_or("ghost"), "avatarUrl": node["author"]["avatarUrl"],
            "createdAt": node["createdAt"], "updatedAt": node["updatedAt"], "comments": node["comments"]["totalCount"].as_i64().unwrap_or(0),
            "labels": labels, "status": { "label": "Open", "tone": "ok" }, "roles": [role],
        }));
    };
    for (k, role) in [("assigned", "assignee"), ("created", "author")] {
        for n in data[k]["nodes"].as_array().cloned().unwrap_or_default() {
            add_issue(&n, role);
        }
    }
    let by_updated = |a: &Value, b: &Value| b["updatedAt"].as_str().unwrap_or("").cmp(a["updatedAt"].as_str().unwrap_or(""));
    prs.sort_by(by_updated);
    issues.sort_by(by_updated);
    json!({ "prs": prs, "issues": issues })
}
