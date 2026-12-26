//! Profile pictures for commit authors.
//!
//! Commits carry only a name and an email, so each email is matched to a
//! picture, in this order:
//!   1. GitHub "noreply" emails name the account directly.
//!   2. Your own emails (git config user.email) map to your github.com account.
//!   3. Anyone else on a GitHub remote: one of their pushed commits is looked up
//!      (GET /repos/{owner}/{repo}/commits/{sha}), which names the author's account.
//!      Signed in, up to fifty are looked up with one request (GraphQL) instead.
//!   4. On a GitLab remote whose host you have an account on: GitLab's picture
//!      for the email (GET /api/v4/avatar). The email only goes to that host,
//!      which has the commits already.
//!   5. Otherwise Gravatar, when allowed (it gets a hash of the email, never the email).
//! Pictures are cached on disk; lookups that find nothing are retried after two days.

use crate::accounts::github::Author;
use crate::git::{self, read};
use serde_json::{json, Map, Value};
use sha1::{Digest, Sha1};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const SIZE: u32 = 80;
const DAY: u64 = 86_400_000;
const FOUND_TTL: u64 = 7 * DAY;
const MISS_TTL: u64 = 2 * DAY;

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn noreply_avatar(email: &str) -> Option<String> {
    static WITH_ID: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)^(\d+)\+[^@]+@users\.noreply\.github\.com$").unwrap());
    static WITH_NAME: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)^([^@+]+)@users\.noreply\.github\.com$").unwrap());
    if let Some(c) = WITH_ID.captures(email) {
        return Some(format!("https://avatars.githubusercontent.com/u/{}?v=4", &c[1]));
    }
    WITH_NAME.captures(email).map(|c| format!("https://github.com/{}.png", &c[1]))
}

pub fn with_size(url: &str) -> String {
    let sep = if url.contains('?') { '&' } else { '?' };
    if url.starts_with("https://github.com/") {
        format!("{url}{sep}size={SIZE}")
    } else {
        format!("{url}{sep}s={SIZE}")
    }
}

/// The host of a remote URL (`https://host/…`, `ssh://git@host:22/…`, `git@host:owner/repo`), lowercase, with a port only for HTTPS.
pub fn remote_host(url: &str) -> Option<String> {
    static HOST: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"^(?:(https?|ssh|git)://)?(?:[^@/]+@)?([^/:]+)(?::(\d+))?[:/]").unwrap());
    let c = HOST.captures(url.trim())?;
    let host = c[2].to_lowercase();
    Some(match (c.get(1).map(|m| m.as_str()), c.get(3)) {
        (Some("https"), Some(port)) => format!("{host}:{}", port.as_str()),
        _ => host,
    })
}

struct RepoCtx {
    slugs: Vec<String>,
    hash_of: HashMap<String, String>,
    my_emails: HashSet<String>,
    /// (GitLab host, token) for this repository's GitLab remotes that have an account.
    gitlab: Vec<(String, String)>,
    at: Instant,
}

pub struct Avatars {
    dir: PathBuf,
    index: Mutex<Map<String, Value>>,
    busy: Mutex<HashSet<String>>,
    pending: Mutex<Map<String, Value>>,
    flushing: Mutex<bool>,
    blocked_until: Mutex<u64>,
    me: Mutex<Option<Option<Value>>>,
    repos: Mutex<HashMap<String, Arc<RepoCtx>>>,
    emit: Arc<dyn Fn(Value) + Send + Sync>,
    token: Arc<dyn Fn() -> Option<String> + Send + Sync>,
    gitlab: Arc<dyn Fn() -> Vec<(String, String)> + Send + Sync>,
    gravatar: Arc<dyn Fn() -> bool + Send + Sync>,
}

enum Api {
    Ok(Value),
    NotFound,
    Blocked,
}

impl Avatars {
    /// `token`: the github.com account's token, if any. `gitlab`: (host, token) for each GitLab host with an account.
    pub fn new(
        data_dir: &Path,
        emit: Arc<dyn Fn(Value) + Send + Sync>,
        token: Arc<dyn Fn() -> Option<String> + Send + Sync>,
        gitlab: Arc<dyn Fn() -> Vec<(String, String)> + Send + Sync>,
        gravatar: Arc<dyn Fn() -> bool + Send + Sync>,
    ) -> Arc<Self> {
        let dir = data_dir.join("avatars");
        let _ = std::fs::create_dir_all(&dir);
        let index = std::fs::read(dir.join("index.json")).ok().and_then(|b| serde_json::from_slice::<Map<String, Value>>(&b).ok()).unwrap_or_default();
        Arc::new(Avatars {
            dir,
            index: Mutex::new(index),
            busy: Mutex::new(HashSet::new()),
            pending: Mutex::new(Map::new()),
            flushing: Mutex::new(false),
            blocked_until: Mutex::new(0),
            me: Mutex::new(None),
            repos: Mutex::new(HashMap::new()),
            emit,
            token,
            gitlab,
            gravatar,
        })
    }

    fn data_url(&self, email: &str) -> Option<String> {
        use base64::Engine;
        let (file, mime) = {
            let idx = self.index.lock().unwrap();
            let e = idx.get(email)?;
            if e["status"] != "found" {
                return None;
            }
            (e["file"].as_str()?.to_string(), e["mime"].as_str().unwrap_or("image/png").to_string())
        };
        let bytes = std::fs::read(self.dir.join(file)).ok()?;
        Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
    }

    /// Forget who "me" is (after accounts change); retry misses, which may work with the new login.
    pub fn reset_account(&self) {
        *self.me.lock().unwrap() = None;
        self.repos.lock().unwrap().clear();
        self.index.lock().unwrap().retain(|_, e| e["status"] != "miss");
        self.save();
    }

    /// Cached pictures right away; the rest are looked up in the background and sent as `avatars:update`.
    pub fn get(self: &Arc<Self>, root: &str, emails: &[String]) -> Value {
        let mut out = Map::new();
        let mut todo = vec![];
        let now = now_ms();
        for raw in emails {
            let email = raw.trim().to_lowercase();
            if !email.contains('@') {
                continue;
            }
            let url = self.data_url(&email);
            if let Some(u) = &url {
                out.insert(email.clone(), json!(u));
            }
            let entry = self.index.lock().unwrap().get(&email).cloned();
            let fresh = match &entry {
                Some(e) => {
                    let found = e["status"] == "found";
                    let ttl = if found { FOUND_TTL } else { MISS_TTL };
                    now.saturating_sub(e["checkedAt"].as_u64().unwrap_or(0)) < ttl && (!found || url.is_some())
                }
                None => false,
            };
            if !fresh && self.busy.lock().unwrap().insert(email.clone()) {
                todo.push(email);
            }
        }
        if !todo.is_empty() {
            let me = self.clone();
            let root = root.to_string();
            std::thread::spawn(move || {
                let ctx = me.repo_ctx(&root);
                let batch = me.ask_github(&todo, &ctx);
                let queue = Mutex::new(todo.clone());
                std::thread::scope(|s| {
                    for _ in 0..4 {
                        s.spawn(|| loop {
                            let next = queue.lock().unwrap().pop();
                            let Some(email) = next else { break };
                            me.resolve(&email, &ctx, &batch);
                        });
                    }
                });
                let mut busy = me.busy.lock().unwrap();
                for e in &todo {
                    busy.remove(e);
                }
            });
        }
        Value::Object(out)
    }

    fn repo_ctx(&self, root: &str) -> Arc<RepoCtx> {
        if let Some(c) = self.repos.lock().unwrap().get(root) {
            if c.at.elapsed() < Duration::from_secs(60) {
                return c.clone();
            }
        }
        let p = Path::new(root);
        let mut urls = read::remote_urls(p);
        urls.sort_by(|a, b| (a.0 != "origin").cmp(&(b.0 != "origin")).then(a.0.cmp(&b.0)));
        let mut slugs: Vec<String> = vec![];
        for (_, u) in &urls {
            if let Some(s) = read::parse_github_slug(u) {
                if !slugs.contains(&s) {
                    slugs.push(s);
                }
            }
        }
        let remote_hosts: Vec<String> = urls.iter().filter_map(|(_, u)| remote_host(u)).collect();
        let gitlab: Vec<(String, String)> = if remote_hosts.is_empty() { vec![] } else { (self.gitlab)().into_iter().filter(|(h, _)| remote_hosts.iter().any(|r| r == h)).collect() };
        let mut hash_of = HashMap::new();
        if !slugs.is_empty() {
            if let Ok(o) = git::out(p, &["log", "--remotes", "-n", "30000", "--format=%H%x1f%ae"]) {
                for line in o.lines() {
                    if let Some((h, e)) = line.split_once('\x1f') {
                        hash_of.entry(e.trim().to_lowercase()).or_insert_with(|| h.to_string());
                    }
                }
            }
        }
        let my_emails = git::out_ok(p, &["config", "--get-all", "user.email"], &[0, 1]).map(|r| r.stdout.lines().map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()).collect()).unwrap_or_default();
        let ctx = Arc::new(RepoCtx { slugs, hash_of, my_emails, gitlab, at: Instant::now() });
        self.repos.lock().unwrap().insert(root.to_string(), ctx.clone());
        ctx
    }

    fn api(&self, path: &str) -> Api {
        let token = (self.token)();
        let mut req = crate::accounts::http::agent().get(&format!("{}{path}", crate::accounts::github::API)).set("Accept", "application/vnd.github+json").set("X-GitHub-Api-Version", "2022-11-28");
        if let Some(t) = &token {
            req = req.set("Authorization", &format!("Bearer {t}"));
        }
        match req.call() {
            Ok(r) => r.into_json().map(Api::Ok).unwrap_or(Api::Blocked),
            Err(ureq::Error::Status(code, r)) => {
                if code == 429 || (code == 403 && r.header("x-ratelimit-remaining") == Some("0")) {
                    let reset = r.header("x-ratelimit-reset").and_then(|x| x.parse::<u64>().ok()).map(|s| s * 1000).unwrap_or(0);
                    *self.blocked_until.lock().unwrap() = if reset > now_ms() { reset } else { now_ms() + 3_600_000 };
                    Api::Blocked
                } else if [401, 403, 404, 409, 422].contains(&code) {
                    Api::NotFound
                } else {
                    Api::Blocked
                }
            }
            Err(_) => Api::Blocked,
        }
    }

    fn me(&self) -> Option<Value> {
        if let Some(m) = self.me.lock().unwrap().clone() {
            return m;
        }
        let v = if (self.token)().is_some() {
            match self.api("/user") {
                Api::Ok(u) if u["avatar_url"].is_string() => Some(u),
                _ => None,
            }
        } else {
            None
        };
        *self.me.lock().unwrap() = Some(v.clone());
        v
    }

    /// Asks github.com about all these authors at once: whose account each one's commit belongs to
    /// (`None`: nobody's). Whoever isn't in the answer is looked up one by one, as is everyone
    /// when nobody is signed in or the request fails.
    fn ask_github(&self, emails: &[String], ctx: &RepoCtx) -> HashMap<String, Option<Author>> {
        let mut found = HashMap::new();
        let mut left: Vec<(&str, &str)> = emails
            .iter()
            .filter(|e| noreply_avatar(e).is_none() && !ctx.my_emails.contains(*e))
            .filter_map(|e| Some((e.as_str(), ctx.hash_of.get(e)?.as_str())))
            .collect();
        if left.len() < 2 || ctx.slugs.is_empty() || now_ms() < *self.blocked_until.lock().unwrap() {
            return found;
        }
        let Some(token) = (self.token)() else { return found };
        for slug in &ctx.slugs {
            for some in left.chunks(50) {
                let hashes: Vec<&str> = some.iter().map(|(_, h)| *h).collect();
                let Ok(answers) = crate::accounts::github::authors_of(&token, slug, &hashes, SIZE) else { return found };
                for ((email, _), a) in some.iter().zip(answers) {
                    if let Some(author) = a {
                        found.insert(email.to_string(), author);
                    }
                }
            }
            left.retain(|(e, _)| !found.contains_key(*e));
            if left.is_empty() {
                break;
            }
        }
        found
    }

    fn resolve(&self, email: &str, ctx: &RepoCtx, batch: &HashMap<String, Option<Author>>) {
        let mut url = noreply_avatar(email);
        let mut login = Value::Null;
        if url.is_none() && ctx.my_emails.contains(email) {
            if let Some(me) = self.me() {
                url = me["avatar_url"].as_str().map(String::from);
                login = me["login"].clone();
            }
        }
        if let (None, Some(answer)) = (&url, batch.get(email)) {
            // already asked: an author without an account has no picture there
            if let Some(a) = answer {
                url = Some(a.url.clone());
                login = json!(a.login);
            }
        } else if url.is_none() {
            if let Some(hash) = ctx.hash_of.get(email) {
                if now_ms() < *self.blocked_until.lock().unwrap() {
                    return;
                }
                for slug in &ctx.slugs {
                    match self.api(&format!("/repos/{slug}/commits/{hash}")) {
                        Api::Blocked => return,
                        Api::Ok(d) => {
                            if let Some(a) = d["author"]["avatar_url"].as_str() {
                                url = Some(a.to_string());
                                login = d["author"]["login"].clone();
                            }
                            break;
                        }
                        Api::NotFound => {}
                    }
                }
            }
        }
        if url.is_none() {
            url = ctx.gitlab.iter().find_map(|(host, token)| crate::accounts::gitlab::avatar_for_email(host, token, email));
        }
        if url.is_none() && (self.gravatar)() {
            let hash = format!("{:x}", md5::compute(email.as_bytes()));
            url = Some(format!("https://www.gravatar.com/avatar/{hash}?d=404"));
        }
        match url {
            Some(u) => self.download(email, &u, login),
            None => {
                if !ctx.slugs.is_empty() || !ctx.gitlab.is_empty() || (self.gravatar)() {
                    self.mark(email, "miss");
                }
            }
        }
    }

    fn download(&self, email: &str, url: &str, login: Value) {
        use base64::Engine;
        let r = match crate::accounts::http::agent().get(&with_size(url)).call() {
            Ok(r) => r,
            Err(ureq::Error::Status(404, _)) => return self.mark(email, "miss"),
            Err(_) => return,
        };
        let mime = r.content_type().to_string();
        if !mime.starts_with("image/") {
            return;
        }
        let mut buf = vec![];
        use std::io::Read;
        if r.into_reader().take(2_000_000).read_to_end(&mut buf).is_err() {
            return;
        }
        let file = format!("{:x}", Sha1::digest(email.as_bytes()));
        if std::fs::write(self.dir.join(&file), &buf).is_err() {
            return;
        }
        self.index.lock().unwrap().insert(email.into(), json!({ "status": "found", "file": file, "mime": mime, "login": login, "checkedAt": now_ms() }));
        self.save();
        let data = format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&buf));
        self.queue_emit(email, data);
    }

    fn mark(&self, email: &str, status: &str) {
        self.index.lock().unwrap().insert(email.into(), json!({ "status": status, "checkedAt": now_ms() }));
        self.save();
    }

    fn queue_emit(&self, email: &str, data: String) {
        self.pending.lock().unwrap().insert(email.into(), json!(data));
        let mut f = self.flushing.lock().unwrap();
        if *f {
            return;
        }
        *f = true;
        drop(f);
        std::thread::sleep(Duration::from_millis(250));
        *self.flushing.lock().unwrap() = false;
        let payload = std::mem::take(&mut *self.pending.lock().unwrap());
        if !payload.is_empty() {
            (self.emit)(Value::Object(payload));
        }
    }

    pub fn save(&self) {
        let data = serde_json::to_vec(&*self.index.lock().unwrap()).unwrap_or_default();
        let tmp = self.dir.join("index.json.tmp");
        if std::fs::write(&tmp, data).is_ok() {
            let _ = std::fs::rename(tmp, self.dir.join("index.json"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_hosts() {
        assert_eq!(remote_host("https://gitlab.com/group/app.git").as_deref(), Some("gitlab.com"));
        assert_eq!(remote_host("git@gitlab.example.com:group/app.git").as_deref(), Some("gitlab.example.com"));
        assert_eq!(remote_host("ssh://git@GitLab.example.com:2222/group/app.git").as_deref(), Some("gitlab.example.com"));
        assert_eq!(remote_host("https://me@git.example.com:8443/group/app.git").as_deref(), Some("git.example.com:8443"));
        assert_eq!(remote_host("/local/path/repo"), None);
    }
}
