//! GitHub and GitHub Enterprise Server: who a token belongs to, Radar's pull
//! requests and issues (one GraphQL query), and sign-in with the browser.
//! Tokens are only sent to the account's own host (api.github.com, or
//! `https://<host>/api` for Enterprise Server).

use super::device::Endpoints;
use super::http::{self, ApiError, Auth};
use super::Profile;
use serde_json::{json, Value};

pub const API: &str = "https://api.github.com";

/// "Sign in with the browser" (the OAuth device flow) needs the client ID of an
/// OAuth app registered on github.com. While it's empty, Settings › Accounts
/// hides the button and people use the GitHub CLI or a personal access token.
///
/// To turn it on: on github.com, Settings › Developer settings › OAuth Apps ›
/// New OAuth App. Name it Burl, homepage the Burl website, callback URL the
/// same (the device flow doesn't use it), tick "Enable Device Flow", register,
/// and paste the Client ID here. It isn't a secret, and the device flow uses no
/// client secret. (The README's "Accounts" section says the same.)
pub const OAUTH_CLIENT_ID: &str = "";
pub const OAUTH_SCOPES: &str = "repo read:org workflow read:user user:email";

pub fn is_dotcom(host: &str) -> bool {
    host.eq_ignore_ascii_case("github.com")
}

pub fn api_base(host: &str) -> String {
    if is_dotcom(host) { API.into() } else { format!("https://{host}/api/v3") }
}

pub fn graphql_url(host: &str) -> String {
    if is_dotcom(host) { format!("{API}/graphql") } else { format!("https://{host}/api/graphql") }
}

pub fn device(host: &str) -> Option<Endpoints> {
    if OAUTH_CLIENT_ID.is_empty() || !is_dotcom(host) {
        return None;
    }
    Some(Endpoints {
        code_url: "https://github.com/login/device/code".into(),
        token_url: "https://github.com/login/oauth/access_token".into(),
        client_id: OAUTH_CLIENT_ID.into(),
        scope: OAUTH_SCOPES.into(),
    })
}

pub(super) const HEADERS: [(&str, &str); 2] = [("Accept", "application/vnd.github+json"), ("X-GitHub-Api-Version", "2022-11-28")];

pub fn validate(host: &str, token: &str) -> Result<Profile, ApiError> {
    let r = http::get(&format!("{}/user", api_base(host)), Auth::Bearer(token), &HEADERS)?;
    let scopes = r.header("x-oauth-scopes").map(split_scopes).unwrap_or_default();
    profile(&r.body, scopes)
}

pub fn split_scopes(s: &str) -> Vec<String> {
    s.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect()
}

/// From `GET /user`.
pub fn profile(u: &Value, scopes: Vec<String>) -> Result<Profile, ApiError> {
    let login = u["login"].as_str().ok_or_else(|| ApiError::Bad("no login".into()))?.to_string();
    Ok(Profile {
        name: u["name"].as_str().filter(|n| !n.is_empty()).unwrap_or(&login).to_string(),
        login,
        avatar_url: u["avatar_url"].as_str().map(String::from),
        email: u["email"].as_str().map(String::from),
        user_id: u["id"].as_u64().map(|i| i.to_string()),
        scopes,
    })
}

/// Classic tokens list their scopes; Radar and private repositories need `repo`.
/// Fine-grained tokens and GitHub App tokens list none, so nothing is flagged.
pub fn missing_scopes(scopes: &[String]) -> Vec<String> {
    if scopes.is_empty() || scopes.iter().any(|s| s == "repo") {
        vec![]
    } else {
        vec!["repo".into()]
    }
}

/// Open pull requests you wrote, review or are assigned, and issues assigned to you or opened by you.
pub fn radar(host: &str, token: &str, login: &str) -> Result<(Vec<Value>, Vec<Value>), ApiError> {
    search(host, token, login, "is:open archived:false")
}

/// Radar's query with another filter (the real-login test uses closed items, which always exist).
pub(super) fn search(host: &str, token: &str, login: &str, base: &str) -> Result<(Vec<Value>, Vec<Value>), ApiError> {
    let variables = json!({
        "authored": format!("is:pr {base} author:{login}"),
        "review": format!("is:pr {base} review-requested:{login}"),
        "assignedPr": format!("is:pr {base} assignee:{login}"),
        "assigned": format!("is:issue {base} assignee:{login}"),
        "created": format!("is:issue {base} author:{login}"),
    });
    let r = http::post_json(&graphql_url(host), Auth::Bearer(token), &HEADERS, &json!({ "query": launchpad_query(), "variables": variables }))?;
    // Partial answers (some results hidden by an organization's SSO, say) still carry data.
    if r.body["data"].is_null() {
        let msg = r.body["errors"].as_array().map(|e| e.iter().filter_map(|x| x["message"].as_str()).collect::<Vec<_>>().join("; ")).unwrap_or_default();
        return Err(ApiError::Status(200, msg));
    }
    let v = normalize_launchpad(&r.body["data"]);
    Ok((v["prs"].as_array().cloned().unwrap_or_default(), v["issues"].as_array().cloned().unwrap_or_default()))
}

/// The account behind a commit.
#[derive(Debug, Clone, PartialEq)]
pub struct Author {
    pub login: String,
    pub url: String,
}

/// Whose account each of these commits in `slug` ("owner/name" on github.com) belongs to, with one
/// request. For each: `None` when the commit isn't there, `Some(None)` when it's nobody's.
pub fn authors_of(token: &str, slug: &str, hashes: &[&str], size: u32) -> Result<Vec<Option<Option<Author>>>, ApiError> {
    let (owner, name) = slug.split_once('/').unwrap_or((slug, ""));
    let body = json!({ "query": authors_query(hashes, size), "variables": { "owner": owner, "name": name } });
    let r = http::post_json(&graphql_url("github.com"), Auth::Bearer(token), &HEADERS, &body)?;
    if r.body["data"].is_null() {
        return Err(ApiError::Status(200, String::new()));
    }
    Ok(read_authors(&r.body["data"], hashes.len()))
}

/// The hashes come from git and are checked, so they can stand in the query itself.
fn authors_query(hashes: &[&str], size: u32) -> String {
    let asks: String = hashes
        .iter()
        .enumerate()
        .filter(|(_, h)| crate::git::cache::is_hash(h))
        .map(|(i, h)| format!(" c{i}: object(oid: \"{h}\") {{ ...who }}"))
        .collect();
    format!("query($owner: String!, $name: String!) {{ repository(owner: $owner, name: $name) {{{asks} }} }} fragment who on Commit {{ author {{ user {{ login avatarUrl(size: {size}) }} }} }}")
}

fn read_authors(data: &Value, count: usize) -> Vec<Option<Option<Author>>> {
    (0..count)
        .map(|i| {
            let c = &data["repository"][format!("c{i}")];
            if c.is_null() {
                return None;
            }
            let u = &c["author"]["user"];
            Some(u["avatarUrl"].as_str().map(|url| Author { login: u["login"].as_str().unwrap_or("").to_string(), url: url.to_string() }))
        })
        .collect()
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

#[cfg(test)]
mod tests {
    use super::*;

    fn pr(id: &str, title: &str, updated: &str, extra: Value) -> Value {
        let mut v = json!({
            "id": id, "number": 7, "title": title, "url": format!("https://github.com/octo/app/pull/7"), "isDraft": false,
            "createdAt": "2026-12-01T10:00:00Z", "updatedAt": updated, "reviewDecision": "REVIEW_REQUIRED", "mergeable": "MERGEABLE",
            "headRefName": "feature", "baseRefName": "main", "additions": 12, "deletions": 3,
            "comments": { "totalCount": 2 }, "author": { "login": "octocat", "avatarUrl": "https://avatars.githubusercontent.com/u/1?s=64&v=4" },
            "repository": { "nameWithOwner": "octo/app" },
            "commits": { "nodes": [{ "commit": { "statusCheckRollup": { "state": "SUCCESS" } } }] }
        });
        if let (Some(o), Value::Object(e)) = (v.as_object_mut(), extra) {
            o.extend(e);
        }
        v
    }

    #[test]
    fn graphql_answer_becomes_radar_rows() {
        // Shaped like api.github.com/graphql's answer to launchpad_query().
        let data = json!({
            "authored": { "nodes": [pr("PR_1", "Mine", "2026-12-02T10:00:00Z", json!({}))] },
            "review": { "nodes": [pr("PR_2", "Theirs", "2026-12-03T10:00:00Z", json!({ "author": { "login": "hubot", "avatarUrl": null } })), {}] },
            "assignedPr": { "nodes": [pr("PR_1", "Mine", "2026-12-02T10:00:00Z", json!({}))] },
            "assigned": { "nodes": [{ "id": "I_1", "number": 3, "title": "Bug", "url": "https://github.com/octo/app/issues/3", "createdAt": "2026-11-01T00:00:00Z", "updatedAt": "2026-12-01T00:00:00Z", "comments": { "totalCount": 0 }, "author": { "login": "octocat", "avatarUrl": "x" }, "repository": { "nameWithOwner": "octo/app" }, "labels": { "nodes": [{ "name": "bug", "color": "d73a4a" }] } }] },
            "created": { "nodes": [] }
        });
        let v = normalize_launchpad(&data);
        let prs = v["prs"].as_array().unwrap();
        assert_eq!(prs.len(), 2, "the same pull request found twice is one row");
        assert_eq!(prs[0]["id"], "PR_2", "newest first");
        assert_eq!(prs[0]["roles"], json!(["reviewer"]));
        assert_eq!(prs[1]["roles"], json!(["author", "assignee"]));
        assert_eq!(prs[1]["status"], json!({ "label": "Needs review", "tone": "info" }));
        assert_eq!(prs[1]["branch"], "feature");
        let issues = v["issues"].as_array().unwrap();
        assert_eq!(issues[0]["labels"], json!([{ "name": "bug", "color": "#d73a4a" }]));
    }

    #[test]
    fn many_authors_with_one_request() {
        let (a, b) = ("a1".repeat(20), "b2".repeat(20));
        let q = authors_query(&[&a, &b, "main\") { x }"], 80);
        assert!(q.contains(&format!("c0: object(oid: \"{a}\")")) && q.contains(&format!("c1: object(oid: \"{b}\")")));
        assert!(!q.contains("c2") && !q.contains("main"), "only whole hashes go in the query");
        assert_eq!(q.matches('{').count(), q.matches('}').count());
        let data = json!({ "repository": {
            "c0": { "author": { "user": { "login": "octocat", "avatarUrl": "https://avatars.githubusercontent.com/u/1?s=80&v=4" } } },
            "c1": { "author": { "user": null } },
            "c2": null
        } });
        let got = read_authors(&data, 3);
        assert_eq!(got[0], Some(Some(Author { login: "octocat".into(), url: "https://avatars.githubusercontent.com/u/1?s=80&v=4".into() })));
        assert_eq!(got[1], Some(None), "the commit is there, but nobody has claimed its email");
        assert_eq!(got[2], None, "not in this repository: ask the next one");
        assert_eq!(read_authors(&json!({ "repository": null }), 2), vec![None, None]);
    }

    #[test]
    fn pull_request_status() {
        let st = |extra: Value| pr_status(&pr("x", "t", "u", extra))["label"].as_str().unwrap().to_string();
        assert_eq!(st(json!({ "isDraft": true })), "Draft");
        assert_eq!(st(json!({ "mergeable": "CONFLICTING" })), "Conflicts");
        assert_eq!(st(json!({ "commits": { "nodes": [{ "commit": { "statusCheckRollup": { "state": "FAILURE" } } }] } })), "Checks failing");
        assert_eq!(st(json!({ "reviewDecision": "CHANGES_REQUESTED" })), "Changes requested");
        assert_eq!(st(json!({ "reviewDecision": "APPROVED" })), "Approved");
    }

    #[test]
    fn user_and_scopes() {
        // GET https://api.github.com/user
        let u = json!({ "login": "octocat", "id": 1, "avatar_url": "https://avatars.githubusercontent.com/u/1?v=4", "name": null, "email": null });
        let p = profile(&u, split_scopes("gist, read:org, repo")).unwrap();
        assert_eq!((p.login.as_str(), p.name.as_str(), p.user_id.as_deref()), ("octocat", "octocat", Some("1")));
        assert_eq!(p.scopes, vec!["gist", "read:org", "repo"]);
        assert!(missing_scopes(&p.scopes).is_empty());
        assert_eq!(missing_scopes(&["read:user".to_string()]), vec!["repo"]);
        assert!(missing_scopes(&[]).is_empty(), "fine-grained tokens list no scopes");
        assert_eq!(api_base("ghe.example.com"), "https://ghe.example.com/api/v3");
        assert_eq!(graphql_url("github.com"), "https://api.github.com/graphql");
        assert!(device("github.com").is_none() || !OAUTH_CLIENT_ID.is_empty());
    }
}
