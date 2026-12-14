//! GitLab (gitlab.com and self-managed): who a token belongs to, Radar's merge
//! requests and issues (REST v4), profile pictures by email, and sign-in with
//! the browser. Tokens go only to `https://<host>/api/v4` and the host's OAuth
//! endpoints.

use super::device::Endpoints;
use super::http::{self, enc, ApiError, Auth};
use super::Profile;
use serde_json::{json, Value};

/// "Sign in with the browser" (the OAuth device flow, GitLab 17.2 and later)
/// needs the application ID of an OAuth application on gitlab.com. While it's
/// empty, Settings › Accounts hides the button.
///
/// To turn it on: on gitlab.com, Edit profile › Applications › Add new
/// application. Name it Burl, any redirect URI (the device flow doesn't use
/// it), untick "Confidential", tick the scopes api, read_user,
/// read_repository and write_repository, save, and paste the Application ID
/// here. It isn't a secret. (The README's "Accounts" section says the same.)
pub const OAUTH_CLIENT_ID: &str = "";
pub const OAUTH_SCOPES: &str = "api read_user read_repository write_repository";

pub fn api_base(host: &str) -> String {
    format!("https://{host}/api/v4")
}

pub fn device(host: &str) -> Option<Endpoints> {
    if OAUTH_CLIENT_ID.is_empty() || !host.eq_ignore_ascii_case("gitlab.com") {
        return None;
    }
    Some(Endpoints {
        code_url: format!("https://{host}/oauth/authorize_device"),
        token_url: format!("https://{host}/oauth/token"),
        client_id: OAUTH_CLIENT_ID.into(),
        scope: OAUTH_SCOPES.into(),
    })
}

pub fn validate(host: &str, token: &str) -> Result<Profile, ApiError> {
    let base = api_base(host);
    let r = http::get(&format!("{base}/user"), Auth::Bearer(token), &[])?;
    // Personal access tokens can say which scopes they have; OAuth tokens can't (that's fine).
    let scopes = http::get(&format!("{base}/personal_access_tokens/self"), Auth::Bearer(token), &[])
        .ok()
        .and_then(|r| r.body["scopes"].as_array().map(|a| a.iter().filter_map(|s| s.as_str().map(String::from)).collect()))
        .unwrap_or_default();
    profile(&r.body, scopes)
}

/// From `GET /api/v4/user`.
pub fn profile(u: &Value, scopes: Vec<String>) -> Result<Profile, ApiError> {
    let login = u["username"].as_str().ok_or_else(|| ApiError::Bad("no username".into()))?.to_string();
    let email = [&u["public_email"], &u["email"], &u["commit_email"]].into_iter().find_map(|e| e.as_str().filter(|s| !s.is_empty())).map(String::from);
    Ok(Profile {
        name: u["name"].as_str().filter(|n| !n.is_empty()).unwrap_or(&login).to_string(),
        login,
        avatar_url: u["avatar_url"].as_str().map(String::from),
        email,
        user_id: u["id"].as_u64().map(|i| i.to_string()),
        scopes,
    })
}

/// Radar reads the API (`api` or `read_api`); git needs `write_repository` (or `api`) to push.
pub fn missing_scopes(scopes: &[String]) -> Vec<String> {
    if scopes.is_empty() {
        return vec![];
    }
    let has = |s: &str| scopes.iter().any(|x| x == s);
    let mut m = vec![];
    if !has("api") && !has("read_api") {
        m.push("read_api".to_string());
    }
    if !has("api") && !has("write_repository") {
        m.push("write_repository".to_string());
    }
    m
}

/// Open merge requests you opened, are assigned or review; open issues assigned to you or opened by you.
pub fn radar(host: &str, token: &str, user_id: Option<&str>) -> Result<(Vec<Value>, Vec<Value>), ApiError> {
    let base = api_base(host);
    let mut queries: Vec<(&str, &str, String)> = vec![
        ("mr", "author", "/merge_requests?state=opened&scope=created_by_me&per_page=50".into()),
        ("mr", "assignee", "/merge_requests?state=opened&scope=assigned_to_me&per_page=50".into()),
        ("issue", "assignee", "/issues?state=opened&scope=assigned_to_me&with_labels_details=true&per_page=50".into()),
        ("issue", "author", "/issues?state=opened&scope=created_by_me&with_labels_details=true&per_page=50".into()),
    ];
    if let Some(id) = user_id {
        queries.push(("mr", "reviewer", format!("/merge_requests?state=opened&scope=all&reviewer_id={}&per_page=50", enc(id))));
    }
    let answers = parallel(&queries, |path| http::get(&format!("{base}{path}"), Auth::Bearer(token), &[]).map(|r| r.body));
    let mut parts = vec![];
    let mut first_err = None;
    for ((kind, role, _), a) in queries.iter().zip(answers) {
        match a {
            Ok(v) => parts.push((*kind, *role, v)),
            Err(e) => first_err = first_err.or(Some(e)),
        }
    }
    if parts.is_empty() {
        return Err(first_err.unwrap_or(ApiError::NotFound));
    }
    Ok(normalize(host, &parts))
}

/// Runs `f` on every query at once (each is one HTTPS request).
pub(super) fn parallel<T: Send, F: Fn(&str) -> T + Sync>(queries: &[(&str, &str, String)], f: F) -> Vec<T> {
    std::thread::scope(|s| {
        let handles: Vec<_> = queries.iter().map(|(_, _, path)| s.spawn(|| f(path))).collect();
        handles.into_iter().map(|h| h.join().expect("request thread")).collect()
    })
}

/// `group/project` from `references.full` ("group/project!12", "group/project#3").
fn repo_of(v: &Value) -> String {
    if let Some(full) = v["references"]["full"].as_str() {
        if let Some(i) = full.rfind(['!', '#']) {
            return full[..i].to_string();
        }
    }
    v["web_url"].as_str().and_then(|u| u.split("/-/").next()).and_then(|u| u.splitn(4, '/').nth(3)).unwrap_or("").to_string()
}

pub fn mr_status(mr: &Value) -> Value {
    let dms = mr["detailed_merge_status"].as_str().unwrap_or("");
    let (label, tone) = if mr["draft"].as_bool() == Some(true) || mr["work_in_progress"].as_bool() == Some(true) || dms == "draft_status" {
        ("Draft", "dim")
    } else if mr["has_conflicts"].as_bool() == Some(true) || dms == "conflict" {
        ("Conflicts", "danger")
    } else {
        match dms {
            "ci_must_pass" => ("Pipeline must pass", "danger"),
            "ci_still_running" => ("Pipeline running", "info"),
            "requested_changes" => ("Changes requested", "warn"),
            "discussions_not_resolved" => ("Unresolved threads", "warn"),
            "need_rebase" => ("Needs rebase", "warn"),
            "not_approved" => ("Needs approval", "info"),
            "mergeable" => ("Ready to merge", "ok"),
            _ => ("Open", "info"),
        }
    };
    json!({ "label": label, "tone": tone })
}

fn labels(v: &Value) -> Vec<Value> {
    v["labels"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|l| match l {
            Value::String(name) => json!({ "name": name, "color": "#888888" }),
            o => json!({ "name": o["name"], "color": o["color"].as_str().unwrap_or("#888888") }),
        })
        .collect()
}

/// Radar rows from the answers, in the shape Launchpad uses (see `github::normalize_launchpad`).
pub fn normalize(host: &str, parts: &[(&str, &str, Value)]) -> (Vec<Value>, Vec<Value>) {
    let mut prs: Vec<Value> = vec![];
    let mut issues: Vec<Value> = vec![];
    for (kind, role, answer) in parts {
        for n in answer.as_array().cloned().unwrap_or_default() {
            let Some(gid) = n["id"].as_u64() else { continue };
            let id = format!("gitlab:{host}:{kind}:{gid}");
            let list = if *kind == "mr" { &mut prs } else { &mut issues };
            if let Some(cur) = list.iter_mut().find(|p| p["id"] == id.as_str()) {
                let roles = cur["roles"].as_array_mut().unwrap();
                if !roles.iter().any(|r| r == role) {
                    roles.push(json!(role));
                }
                continue;
            }
            let common = json!({
                "id": id, "number": n["iid"], "title": n["title"], "url": n["web_url"], "repo": repo_of(&n),
                "author": n["author"]["username"].as_str().unwrap_or("ghost"), "avatarUrl": n["author"]["avatar_url"],
                "createdAt": n["created_at"], "updatedAt": n["updated_at"], "comments": n["user_notes_count"].as_i64().unwrap_or(0), "roles": [role],
            });
            let mut row = common;
            if *kind == "mr" {
                row["kind"] = json!("pr");
                row["branch"] = n["source_branch"].clone();
                row["base"] = n["target_branch"].clone();
                row["status"] = mr_status(&n);
                row["labels"] = json!(labels(&n));
            } else {
                row["kind"] = json!("issue");
                row["labels"] = json!(labels(&n));
                row["status"] = json!({ "label": "Open", "tone": "ok" });
            }
            list.push(row);
        }
    }
    (prs, issues)
}

/// The picture GitLab has for a commit email (`GET /api/v4/avatar`), unless it's only Gravatar's
/// (Burl asks Gravatar itself, with a hash, when allowed).
pub fn avatar_for_email(host: &str, token: &str, email: &str) -> Option<String> {
    let r = http::get(&format!("{}/avatar?email={}&size=80", api_base(host), enc(email)), Auth::Bearer(token), &[]).ok()?;
    avatar_from(&r.body)
}

pub fn avatar_from(body: &Value) -> Option<String> {
    body["avatar_url"].as_str().filter(|u| !u.is_empty() && !u.contains("gravatar.com")).map(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Shaped like GET /api/v4/merge_requests (https://docs.gitlab.com/api/merge_requests/).
    fn mr(id: u64, iid: u64, extra: Value) -> Value {
        let mut v = json!({
            "id": id, "iid": iid, "project_id": 3, "title": "Add the thing", "state": "opened",
            "created_at": "2026-12-01T10:00:00.000Z", "updated_at": "2026-12-05T10:00:00.000Z",
            "target_branch": "main", "source_branch": "thing", "user_notes_count": 4,
            "author": { "id": 1, "username": "tanuki", "name": "Tanuki", "avatar_url": "https://gitlab.com/uploads/-/system/user/avatar/1/avatar.png", "web_url": "https://gitlab.com/tanuki" },
            "labels": ["backend"], "draft": false, "work_in_progress": false, "merge_status": "can_be_merged",
            "detailed_merge_status": "not_approved", "has_conflicts": false,
            "web_url": "https://gitlab.com/group/sub/app/-/merge_requests/12",
            "references": { "short": "!12", "relative": "!12", "full": "group/sub/app!12" }
        });
        if let (Some(o), Value::Object(e)) = (v.as_object_mut(), extra) {
            o.extend(e);
        }
        v
    }

    #[test]
    fn merge_requests_and_issues() {
        // GET /api/v4/issues?with_labels_details=true (https://docs.gitlab.com/api/issues/)
        let issue = json!({
            "id": 76, "iid": 6, "project_id": 3, "title": "It breaks", "state": "opened",
            "created_at": "2026-11-01T00:00:00.000Z", "updated_at": "2026-12-06T00:00:00.000Z",
            "author": { "username": "someone", "avatar_url": null }, "user_notes_count": 1,
            "labels": [{ "id": 1, "name": "bug", "color": "#dc143c", "text_color": "#FFFFFF" }],
            "web_url": "https://gitlab.example.com/group/app/-/issues/6",
            "references": { "full": "group/app#6" }
        });
        let parts = vec![
            ("mr", "author", json!([mr(101, 12, json!({}))])),
            ("mr", "reviewer", json!([mr(101, 12, json!({})), mr(102, 13, json!({ "draft": true, "references": { "full": "other/app!13" } }))])),
            ("issue", "assignee", json!([issue])),
        ];
        let (prs, issues) = normalize("gitlab.com", &parts);
        assert_eq!(prs.len(), 2);
        assert_eq!(prs[0]["id"], "gitlab:gitlab.com:mr:101");
        assert_eq!(prs[0]["roles"], json!(["author", "reviewer"]));
        assert_eq!(prs[0]["repo"], "group/sub/app");
        assert_eq!(prs[0]["number"], 12);
        assert_eq!((prs[0]["branch"].as_str(), prs[0]["base"].as_str()), (Some("thing"), Some("main")));
        assert_eq!(prs[0]["status"]["label"], "Needs approval");
        assert_eq!(prs[0]["comments"], 4);
        assert_eq!(prs[1]["status"]["label"], "Draft");
        assert_eq!(issues[0]["kind"], "issue");
        assert_eq!(issues[0]["repo"], "group/app");
        assert_eq!(issues[0]["labels"], json!([{ "name": "bug", "color": "#dc143c" }]));
    }

    #[test]
    fn statuses() {
        let st = |e: Value| mr_status(&mr(1, 1, e))["label"].as_str().unwrap().to_string();
        assert_eq!(st(json!({ "has_conflicts": true })), "Conflicts");
        assert_eq!(st(json!({ "detailed_merge_status": "ci_must_pass" })), "Pipeline must pass");
        assert_eq!(st(json!({ "detailed_merge_status": "mergeable" })), "Ready to merge");
        assert_eq!(st(json!({ "detailed_merge_status": "requested_changes" })), "Changes requested");
    }

    #[test]
    fn user_scopes_and_avatars() {
        // GET /api/v4/user and /api/v4/personal_access_tokens/self
        let u = json!({ "id": 42, "username": "tanuki", "name": "Tanuki", "avatar_url": "https://gitlab.com/uploads/-/system/user/avatar/42/a.png", "public_email": "", "email": "t@example.com" });
        let p = profile(&u, vec!["read_user".into(), "read_repository".into()]).unwrap();
        assert_eq!((p.login.as_str(), p.user_id.as_deref(), p.email.as_deref()), ("tanuki", Some("42"), Some("t@example.com")));
        assert_eq!(missing_scopes(&p.scopes), vec!["read_api", "write_repository"]);
        assert!(missing_scopes(&["api".to_string()]).is_empty());
        assert!(profile(&json!({ "message": "401 Unauthorized" }), vec![]).is_err());
        assert_eq!(avatar_from(&json!({ "avatar_url": "https://gitlab.com/uploads/-/system/user/avatar/1/a.png" })).as_deref(), Some("https://gitlab.com/uploads/-/system/user/avatar/1/a.png"));
        assert_eq!(avatar_from(&json!({ "avatar_url": "https://secure.gravatar.com/avatar/abc?s=80&d=identicon" })), None);
    }
}
