//! Bitbucket Cloud. Bitbucket retired app passwords; Burl uses an Atlassian
//! API token with scopes. The REST API takes it as Basic auth with the
//! Atlassian account's email; git over HTTPS takes it with the Bitbucket
//! username (case-sensitive), which `GET /2.0/user` tells us
//! (https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/).
//! Tokens go only to api.bitbucket.org (and to git, for bitbucket.org).

use super::http::{self, enc, ApiError, Auth};
use super::Profile;
use serde_json::{json, Value};

pub const API: &str = "https://api.bitbucket.org/2.0";
pub const HOST: &str = "bitbucket.org";
// The token page and the scopes to tick are in ui/src/lib/accounts.js (tokenUrl, TOKEN_HELP):
// read:user, read:workspace, read:repository, write:repository and read:pullrequest (all :bitbucket).
const MAX_WORKSPACES: usize = 25;

pub fn validate(email: &str, token: &str) -> Result<Profile, ApiError> {
    let r = http::get(&format!("{API}/user"), Auth::Basic(email, token), &[])?;
    let mut p = profile(&r.body)?;
    p.email = Some(email.to_string());
    Ok(p)
}

/// From `GET /2.0/user`.
pub fn profile(u: &Value) -> Result<Profile, ApiError> {
    let login = u["username"].as_str().or(u["nickname"].as_str()).filter(|l| !l.is_empty()).ok_or_else(|| ApiError::Bad("no username".into()))?.to_string();
    Ok(Profile {
        name: u["display_name"].as_str().filter(|n| !n.is_empty()).unwrap_or(&login).to_string(),
        login,
        avatar_url: u["links"]["avatar"]["href"].as_str().map(String::from),
        email: None,
        user_id: u["uuid"].as_str().map(String::from),
        scopes: vec![],
    })
}

/// Your open pull requests in every workspace you belong to. Bitbucket can
/// only list pull requests to review repository by repository, which is too
/// slow for Radar, so those aren't included.
pub fn radar(email: &str, token: &str, uuid: &str) -> Result<(Vec<Value>, Vec<Value>), ApiError> {
    let auth = Auth::Basic(email, token);
    let ws = http::get(&format!("{API}/user/workspaces?pagelen=100"), auth, &[])?.body;
    let slugs = workspace_slugs(&ws);
    let queries: Vec<(&str, &str, String)> = slugs.iter().take(MAX_WORKSPACES).map(|s| ("pr", "author", format!("/workspaces/{}/pullrequests/{}?state=OPEN&pagelen=50", enc(s), enc(uuid)))).collect();
    let answers = super::gitlab::parallel(&queries, |path| http::get(&format!("{API}{path}"), auth, &[]).map(|r| r.body));
    let mut prs = vec![];
    let mut first_err = None;
    let mut any = queries.is_empty();
    for a in answers {
        match a {
            Ok(v) => {
                any = true;
                for n in v["values"].as_array().cloned().unwrap_or_default() {
                    if let Some(row) = normalize_pr(&n, "author") {
                        if !prs.iter().any(|p: &Value| p["id"] == row["id"]) {
                            prs.push(row);
                        }
                    }
                }
            }
            Err(e) => first_err = first_err.or(Some(e)),
        }
    }
    match (any, first_err) {
        (false, Some(e)) => Err(e),
        _ => Ok((prs, vec![])),
    }
}

/// From `GET /2.0/user/workspaces`.
pub fn workspace_slugs(v: &Value) -> Vec<String> {
    v["values"].as_array().cloned().unwrap_or_default().iter().filter_map(|w| w["workspace"]["slug"].as_str().map(String::from)).collect()
}

pub fn pr_status(pr: &Value) -> Value {
    let parts = pr["participants"].as_array().cloned().unwrap_or_default();
    let (label, tone) = if pr["draft"].as_bool() == Some(true) {
        ("Draft", "dim")
    } else if parts.iter().any(|p| p["state"].as_str() == Some("changes_requested")) {
        ("Changes requested", "warn")
    } else if parts.iter().any(|p| p["approved"].as_bool() == Some(true) || p["state"].as_str() == Some("approved")) {
        ("Approved", "ok")
    } else {
        ("Open", "info")
    };
    json!({ "label": label, "tone": tone })
}

/// One pull request object (`values[]` of the pull request lists) as a Radar row.
pub fn normalize_pr(n: &Value, role: &str) -> Option<Value> {
    let num = n["id"].as_u64()?;
    let repo = n["destination"]["repository"]["full_name"].as_str().unwrap_or("").to_string();
    Some(json!({
        "id": format!("bitbucket:{repo}#{num}"), "kind": "pr", "number": num, "title": n["title"], "url": n["links"]["html"]["href"],
        "repo": repo, "author": n["author"]["nickname"].as_str().or(n["author"]["display_name"].as_str()).unwrap_or("someone"),
        "avatarUrl": n["author"]["links"]["avatar"]["href"], "createdAt": n["created_on"], "updatedAt": n["updated_on"],
        "branch": n["source"]["branch"]["name"], "base": n["destination"]["branch"]["name"],
        "comments": n["comment_count"].as_i64().unwrap_or(0), "status": pr_status(n), "roles": [role],
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_workspaces_and_pull_requests() {
        // GET https://api.bitbucket.org/2.0/user
        let u = json!({ "display_name": "Octo Cat", "links": { "avatar": { "href": "https://avatar-management--avatars.us-west-2.prod.public.atl-paas.net/abc/128" } }, "type": "user", "uuid": "{d301aafa-d676-4ee0-88be-962be7417567}", "account_id": "557058:abc", "nickname": "Octo", "username": "octo_bb" });
        let p = profile(&u).unwrap();
        assert_eq!((p.login.as_str(), p.name.as_str(), p.user_id.as_deref()), ("octo_bb", "Octo Cat", Some("{d301aafa-d676-4ee0-88be-962be7417567}")));
        // GET /2.0/user/workspaces
        let ws = json!({ "pagelen": 25, "page": 1, "size": 1, "values": [{ "administrator": true, "type": "workspace_access", "workspace": { "slug": "bbworkspace1", "type": "workspace_base", "uuid": "{470c176d}" } }] });
        assert_eq!(workspace_slugs(&ws), vec!["bbworkspace1"]);
        // GET /2.0/workspaces/{workspace}/pullrequests/{selected_user}: values[]
        let pr = json!({
            "type": "pullrequest", "id": 5, "title": "Fix login", "state": "OPEN", "draft": false,
            "links": { "html": { "href": "https://bitbucket.org/bbworkspace1/app/pull-requests/5" } },
            "author": { "display_name": "Octo Cat", "nickname": "Octo", "links": { "avatar": { "href": "https://avatar.example/a.png" } } },
            "source": { "branch": { "name": "fix-login" }, "repository": { "full_name": "bbworkspace1/app" } },
            "destination": { "branch": { "name": "main" }, "repository": { "full_name": "bbworkspace1/app" } },
            "comment_count": 3, "task_count": 0, "created_on": "2026-12-01T10:00:00.000000+00:00", "updated_on": "2026-12-02T10:00:00.000000+00:00",
            "participants": [{ "type": "participant", "role": "REVIEWER", "approved": false, "state": "changes_requested" }]
        });
        let row = normalize_pr(&pr, "author").unwrap();
        assert_eq!(row["id"], "bitbucket:bbworkspace1/app#5");
        assert_eq!(row["repo"], "bbworkspace1/app");
        assert_eq!((row["branch"].as_str(), row["base"].as_str()), (Some("fix-login"), Some("main")));
        assert_eq!(row["status"]["label"], "Changes requested");
        assert_eq!(row["comments"], 3);
        assert_eq!(row["url"], "https://bitbucket.org/bbworkspace1/app/pull-requests/5");
    }
}
