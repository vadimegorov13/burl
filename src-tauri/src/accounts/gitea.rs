//! Gitea, Forgejo and Codeberg (they share one API): who a token belongs to,
//! and Radar's pull requests and issues (`/repos/issues/search`). Tokens go
//! only to `https://<host>/api/v1`.

use super::http::{self, ApiError, Auth};
use super::Profile;
use serde_json::{json, Value};

pub fn api_base(host: &str) -> String {
    format!("https://{host}/api/v1")
}

pub fn validate(host: &str, token: &str) -> Result<Profile, ApiError> {
    let r = http::get(&format!("{}/user", api_base(host)), Auth::Token(token), &[])?;
    profile(&r.body)
}

/// From `GET /api/v1/user`.
pub fn profile(u: &Value) -> Result<Profile, ApiError> {
    let login = u["login"].as_str().filter(|l| !l.is_empty()).ok_or_else(|| ApiError::Bad("no login".into()))?.to_string();
    Ok(Profile {
        name: u["full_name"].as_str().filter(|n| !n.is_empty()).unwrap_or(&login).to_string(),
        login,
        avatar_url: u["avatar_url"].as_str().map(String::from),
        email: u["email"].as_str().filter(|e| !e.is_empty()).map(String::from),
        user_id: u["id"].as_u64().map(|i| i.to_string()),
        scopes: vec![],
    })
}

/// Open pull requests you opened, review or are assigned; open issues assigned to you or opened by you.
pub fn radar(host: &str, token: &str) -> Result<(Vec<Value>, Vec<Value>), ApiError> {
    let base = api_base(host);
    let q = "/repos/issues/search?state=open&limit=50";
    let queries: Vec<(&str, &str, String)> = vec![
        ("pr", "author", format!("{q}&type=pulls&created=true")),
        ("pr", "reviewer", format!("{q}&type=pulls&review_requested=true")),
        ("pr", "assignee", format!("{q}&type=pulls&assigned=true")),
        ("issue", "assignee", format!("{q}&type=issues&assigned=true")),
        ("issue", "author", format!("{q}&type=issues&created=true")),
    ];
    let answers = super::gitlab::parallel(&queries, |path| http::get(&format!("{base}{path}"), Auth::Token(token), &[]).map(|r| r.body));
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

/// Radar rows from `/repos/issues/search` answers (issues and pull requests share one shape).
pub fn normalize(host: &str, parts: &[(&str, &str, Value)]) -> (Vec<Value>, Vec<Value>) {
    let mut prs: Vec<Value> = vec![];
    let mut issues: Vec<Value> = vec![];
    for (_, role, answer) in parts {
        for n in answer.as_array().cloned().unwrap_or_default() {
            let Some(gid) = n["id"].as_u64() else { continue };
            let is_pr = n["pull_request"].is_object();
            let id = format!("gitea:{host}:{gid}");
            let list = if is_pr { &mut prs } else { &mut issues };
            if let Some(cur) = list.iter_mut().find(|p| p["id"] == id.as_str()) {
                let roles = cur["roles"].as_array_mut().unwrap();
                if !roles.iter().any(|r| r == role) {
                    roles.push(json!(role));
                }
                continue;
            }
            let labels: Vec<Value> = n["labels"].as_array().cloned().unwrap_or_default().iter().map(|l| json!({ "name": l["name"], "color": format!("#{}", l["color"].as_str().unwrap_or("888888").trim_start_matches('#')) })).collect();
            let draft = n["pull_request"]["draft"].as_bool() == Some(true);
            list.push(json!({
                "id": id, "kind": if is_pr { "pr" } else { "issue" }, "number": n["number"], "title": n["title"], "url": n["html_url"],
                "repo": n["repository"]["full_name"].as_str().unwrap_or(""),
                "author": n["user"]["login"].as_str().unwrap_or("ghost"), "avatarUrl": n["user"]["avatar_url"],
                "createdAt": n["created_at"], "updatedAt": n["updated_at"], "comments": n["comments"].as_i64().unwrap_or(0),
                "labels": labels, "roles": [role],
                "status": if is_pr { if draft { json!({ "label": "Draft", "tone": "dim" }) } else { json!({ "label": "Open", "tone": "info" }) } } else { json!({ "label": "Open", "tone": "ok" }) },
            }));
        }
    }
    (prs, issues)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_answers() {
        // Shaped like GET /api/v1/repos/issues/search (Forgejo/Gitea "Issue" objects).
        let pull = json!({
            "id": 9001, "url": "https://codeberg.org/api/v1/repos/me/app/issues/4", "html_url": "https://codeberg.org/me/app/pulls/4",
            "number": 4, "user": { "id": 5, "login": "me", "full_name": "", "avatar_url": "https://codeberg.org/avatars/abc" },
            "title": "Faster startup", "labels": [{ "id": 1, "name": "perf", "color": "e11d21" }], "state": "open", "comments": 2,
            "created_at": "2026-12-01T09:00:00+01:00", "updated_at": "2026-12-04T09:00:00+01:00",
            "pull_request": { "merged": false, "merged_at": null, "draft": true, "html_url": "https://codeberg.org/me/app/pulls/4" },
            "repository": { "id": 77, "name": "app", "owner": "me", "full_name": "me/app" }
        });
        let issue = json!({
            "id": 9002, "html_url": "https://codeberg.org/me/app/issues/5", "number": 5, "user": { "login": "you", "avatar_url": "x" },
            "title": "Crash", "labels": [], "state": "open", "comments": 0, "created_at": "2026-12-02T00:00:00Z", "updated_at": "2026-12-03T00:00:00Z",
            "pull_request": null, "repository": { "full_name": "me/app" }
        });
        let parts = vec![("pr", "author", json!([pull.clone()])), ("pr", "assignee", json!([pull])), ("issue", "assignee", json!([issue]))];
        let (prs, issues) = normalize("codeberg.org", &parts);
        assert_eq!(prs.len(), 1);
        assert_eq!(prs[0]["id"], "gitea:codeberg.org:9001");
        assert_eq!(prs[0]["roles"], json!(["author", "assignee"]));
        assert_eq!(prs[0]["status"]["label"], "Draft");
        assert_eq!(prs[0]["labels"], json!([{ "name": "perf", "color": "#e11d21" }]));
        assert_eq!(prs[0]["repo"], "me/app");
        assert_eq!(issues[0]["kind"], "issue");
        assert_eq!(issues[0]["url"], "https://codeberg.org/me/app/issues/5");
    }

    #[test]
    fn user() {
        let p = profile(&json!({ "id": 5, "login": "me", "full_name": "Me Myself", "email": "me@noreply.codeberg.org", "avatar_url": "https://codeberg.org/avatars/abc" })).unwrap();
        assert_eq!((p.login.as_str(), p.name.as_str()), ("me", "Me Myself"));
    }
}
