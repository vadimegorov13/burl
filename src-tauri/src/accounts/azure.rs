//! Azure DevOps Services: a personal access token for one organization. The
//! REST API takes it as Basic auth with an empty user; git over HTTPS takes it
//! with any username (Burl uses the organization's name, like Azure's own
//! clone URLs). Tokens go only to dev.azure.com and app.vssps.visualstudio.com.

use super::http::{self, enc, ApiError, Auth};
use super::Profile;
use serde_json::{json, Value};

const MAX_PROJECTS: usize = 30;
const API_VERSION: &str = "api-version=7.1";

/// "dev.azure.com/<org>" → "<org>".
pub fn org_of(host: &str) -> Option<String> {
    host.strip_prefix("dev.azure.com/").map(|o| o.trim_matches('/').to_string()).filter(|o| !o.is_empty() && !o.contains('/'))
}

fn org_url(org: &str) -> String {
    format!("https://dev.azure.com/{}", enc(org))
}

/// Who the token belongs to (the Profiles API), and that it reaches the organization
/// (`_apis/connectionData`). Tokens limited to one organization may not read the
/// profile; then the organization's answer says who it is.
pub fn validate(org: &str, token: &str) -> Result<Profile, ApiError> {
    let auth = Auth::Basic("", token);
    let me = http::get(&format!("https://app.vssps.visualstudio.com/_apis/profile/profiles/me?{API_VERSION}"), auth, &[]);
    let conn = match http::get(&format!("{}/_apis/connectionData", org_url(org)), auth, &[]) {
        Ok(r) => r.body,
        // Without a valid token, Azure DevOps answers with a sign-in page.
        Err(ApiError::Bad(_)) => return Err(ApiError::Rejected),
        Err(e) => return Err(e),
    };
    let from_conn = profile_from_connection(&conn).ok_or(ApiError::Rejected)?;
    Ok(match me.ok().and_then(|r| profile_from_profile(&r.body)) {
        Some(mut p) => {
            p.user_id = from_conn.user_id.or(p.user_id);
            p
        }
        None => from_conn,
    })
}

/// From `GET app.vssps.visualstudio.com/_apis/profile/profiles/me`.
pub fn profile_from_profile(v: &Value) -> Option<Profile> {
    let email = v["emailAddress"].as_str().filter(|e| !e.is_empty())?.to_string();
    Some(Profile {
        name: v["displayName"].as_str().unwrap_or(&email).to_string(),
        login: email.clone(),
        avatar_url: None,
        email: Some(email),
        user_id: v["id"].as_str().map(String::from),
        scopes: vec![],
    })
}

/// From `GET dev.azure.com/<org>/_apis/connectionData`: `authenticatedUser`.
pub fn profile_from_connection(v: &Value) -> Option<Profile> {
    let u = &v["authenticatedUser"];
    let id = u["id"].as_str()?.to_string();
    let email = u["properties"]["Account"]["$value"].as_str().filter(|e| !e.is_empty())?.to_string();
    Some(Profile { name: u["providerDisplayName"].as_str().unwrap_or(&email).to_string(), login: email.clone(), avatar_url: None, email: Some(email), user_id: Some(id), scopes: vec![] })
}

/// Active pull requests you created or review, in every project of the organization.
pub fn radar(org: &str, token: &str, me: &str) -> Result<(Vec<Value>, Vec<Value>), ApiError> {
    let auth = Auth::Basic("", token);
    let projects = http::get(&format!("{}/_apis/projects?$top=100&{API_VERSION}", org_url(org)), auth, &[])?.body;
    let names: Vec<String> = projects["value"].as_array().cloned().unwrap_or_default().iter().filter_map(|p| p["name"].as_str().map(String::from)).take(MAX_PROJECTS).collect();
    let mut queries: Vec<(&str, &str, String)> = vec![];
    for p in &names {
        let base = format!("/{}/_apis/git/pullrequests?searchCriteria.status=active&$top=50&{API_VERSION}", enc(p));
        queries.push(("pr", "author", format!("{base}&searchCriteria.creatorId={}", enc(me))));
        queries.push(("pr", "reviewer", format!("{base}&searchCriteria.reviewerId={}", enc(me))));
    }
    let root = org_url(org);
    let answers = super::gitlab::parallel(&queries, |path| http::get(&format!("{root}{path}"), auth, &[]).map(|r| r.body));
    let mut prs: Vec<Value> = vec![];
    let mut first_err = None;
    let mut any = queries.is_empty();
    for ((_, role, _), a) in queries.iter().zip(answers) {
        match a {
            Ok(v) => {
                any = true;
                for n in v["value"].as_array().cloned().unwrap_or_default() {
                    let Some(row) = normalize_pr(org, &n, me) else { continue };
                    match prs.iter_mut().find(|p| p["id"] == row["id"]) {
                        Some(cur) => {
                            let roles = cur["roles"].as_array_mut().unwrap();
                            if !roles.iter().any(|r| r == role) {
                                roles.push(json!(role));
                            }
                        }
                        None => prs.push(row),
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

pub fn pr_status(pr: &Value) -> Value {
    let votes: Vec<i64> = pr["reviewers"].as_array().cloned().unwrap_or_default().iter().filter_map(|r| r["vote"].as_i64()).collect();
    let (label, tone) = if pr["isDraft"].as_bool() == Some(true) {
        ("Draft", "dim")
    } else if pr["mergeStatus"].as_str() == Some("conflicts") {
        ("Conflicts", "danger")
    } else if votes.contains(&-10) {
        ("Rejected", "danger")
    } else if votes.contains(&-5) {
        ("Waiting for author", "warn")
    } else if votes.iter().any(|v| *v >= 5) {
        ("Approved", "ok")
    } else {
        ("Needs review", "info")
    };
    json!({ "label": label, "tone": tone })
}

/// One `GitPullRequest` as a Radar row. Azure's list has no "updated" time, comment count or line counts.
pub fn normalize_pr(org: &str, n: &Value, me: &str) -> Option<Value> {
    let num = n["pullRequestId"].as_u64()?;
    let repo = n["repository"]["name"].as_str().unwrap_or("");
    let project = n["repository"]["project"]["name"].as_str().unwrap_or("");
    let mut web = url::Url::parse("https://dev.azure.com").ok()?;
    web.path_segments_mut().ok()?.extend([org, project, "_git", repo, "pullrequest", &num.to_string()]);
    let mut roles = vec![];
    if n["createdBy"]["id"].as_str() == Some(me) {
        roles.push("author");
    }
    if n["reviewers"].as_array().map(|r| r.iter().any(|x| x["id"].as_str() == Some(me))).unwrap_or(false) {
        roles.push("reviewer");
    }
    let branch = |k: &str| n[k].as_str().map(|r| r.strip_prefix("refs/heads/").unwrap_or(r).to_string());
    Some(json!({
        "id": format!("azure:{org}:{}:{num}", n["repository"]["id"].as_str().unwrap_or(repo)), "kind": "pr", "number": num, "title": n["title"], "url": web.to_string(),
        "repo": format!("{project}/{repo}"), "author": n["createdBy"]["displayName"].as_str().or(n["createdBy"]["uniqueName"].as_str()).unwrap_or("someone"),
        "avatarUrl": null, "createdAt": n["creationDate"], "updatedAt": n["creationDate"],
        "branch": branch("sourceRefName"), "base": branch("targetRefName"), "comments": 0, "status": pr_status(n), "roles": roles,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn organizations() {
        assert_eq!(org_of("dev.azure.com/contoso").as_deref(), Some("contoso"));
        assert_eq!(org_of("dev.azure.com/"), None);
        assert_eq!(org_of("github.com"), None);
    }

    #[test]
    fn who_the_token_is() {
        // https://learn.microsoft.com/en-us/rest/api/azure/devops/profile/profiles/get
        let me = json!({ "displayName": "Normal Paulk", "publicAlias": "d6245f20-2af8-44f4-9451-8107cb2767db", "emailAddress": "fabrikamfiber16@hotmail.com", "coreRevision": 1647, "timeStamp": "2014-05-12T22:23:07.727+00:00", "id": "d6245f20-2af8-44f4-9451-8107cb2767db", "revision": 1647 });
        let p = profile_from_profile(&me).unwrap();
        assert_eq!((p.login.as_str(), p.name.as_str()), ("fabrikamfiber16@hotmail.com", "Normal Paulk"));
        let conn = json!({ "authenticatedUser": { "id": "d6245f20-2af8-44f4-9451-8107cb2767db", "descriptor": "Microsoft.IdentityModel.Claims.ClaimsIdentity;x", "subjectDescriptor": "aad.x", "providerDisplayName": "Normal Paulk", "isActive": true, "properties": { "Account": { "$type": "System.String", "$value": "fabrikamfiber16@hotmail.com" } } }, "authorizedUser": {}, "instanceId": "x", "deploymentType": "hosted" });
        assert_eq!(profile_from_connection(&conn).unwrap().user_id.as_deref(), Some("d6245f20-2af8-44f4-9451-8107cb2767db"));
        assert!(profile_from_connection(&json!({ "authenticatedUser": { "id": "aa", "providerDisplayName": "Anonymous", "properties": {} } })).is_none());
    }

    #[test]
    fn pull_requests() {
        // https://learn.microsoft.com/en-us/rest/api/azure/devops/git/pull-requests/get-pull-requests-by-project (sample response)
        let pr = json!({
            "repository": { "id": "3411ebc1-d5aa-464f-9615-0b527bc66719", "name": "2016_10_31", "project": { "id": "a7573007", "name": "2016 Q4" } },
            "pullRequestId": 22, "status": "active",
            "createdBy": { "id": "d6245f20", "displayName": "Normal Paulk", "uniqueName": "fabrikamfiber16@hotmail.com" },
            "creationDate": "2016-11-01T16:30:31.6655471Z", "title": "A new feature",
            "sourceRefName": "refs/heads/npaulk/my_work", "targetRefName": "refs/heads/new_feature", "mergeStatus": "succeeded",
            "reviewers": [{ "vote": 5, "id": "d6245f20", "displayName": "Normal Paulk" }]
        });
        let row = normalize_pr("fabrikam", &pr, "d6245f20").unwrap();
        assert_eq!(row["url"], "https://dev.azure.com/fabrikam/2016%20Q4/_git/2016_10_31/pullrequest/22");
        assert_eq!(row["repo"], "2016 Q4/2016_10_31");
        assert_eq!((row["branch"].as_str(), row["base"].as_str()), (Some("npaulk/my_work"), Some("new_feature")));
        assert_eq!(row["roles"], json!(["author", "reviewer"]));
        assert_eq!(row["status"]["label"], "Approved");
        let mut waiting = pr.clone();
        waiting["reviewers"][0]["vote"] = json!(-5);
        assert_eq!(pr_status(&waiting)["label"], "Waiting for author");
        waiting["mergeStatus"] = json!("conflicts");
        assert_eq!(pr_status(&waiting)["label"], "Conflicts");
    }
}
