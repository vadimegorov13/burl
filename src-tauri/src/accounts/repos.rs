//! The repositories an account can clone, for the Clone dialog's search. Asked
//! for only when that dialog is open, from the account's own service, and kept
//! nowhere. The address is the HTTPS one, so git signs in with the same account.

use super::http::{self, enc, ApiError, Auth};
use super::{bitbucket, gitea, github, gitlab, Account, Accounts, Kind};
use serde_json::{json, Value};

const PAGE: usize = 100;
const MAX_PAGES: usize = 5;

type Rows = Result<Vec<Value>, ApiError>;

/// Asks page after page until one comes back short.
fn pages(size: usize, ask: impl Fn(usize) -> Result<Value, ApiError>, row: impl Fn(&Value) -> Option<Value>) -> Rows {
    let mut out = vec![];
    for n in 1..=MAX_PAGES {
        let body = match ask(n) {
            Ok(b) => b,
            Err(e) if n == 1 => return Err(e),
            Err(_) => break, // what's already here is still useful
        };
        let list = body.as_array().cloned().unwrap_or_default();
        out.extend(list.iter().filter_map(&row));
        if list.len() < size {
            break;
        }
    }
    Ok(out)
}

/// GitHub's and Gitea's shape of a repository (they share it).
pub fn github_row(v: &Value) -> Option<Value> {
    Some(json!({ "name": v["full_name"].as_str()?, "url": v["clone_url"].as_str()?, "private": v["private"].as_bool().unwrap_or(false), "about": v["description"].as_str().unwrap_or("") }))
}

pub fn gitlab_row(v: &Value) -> Option<Value> {
    Some(json!({ "name": v["path_with_namespace"].as_str()?, "url": v["http_url_to_repo"].as_str()?, "private": v["visibility"].as_str().is_some_and(|x| x != "public"), "about": v["description"].as_str().unwrap_or("") }))
}

pub fn bitbucket_row(v: &Value) -> Option<Value> {
    let name = v["full_name"].as_str()?;
    // The address they give has a username in it; git asks Burl for one anyway.
    Some(json!({ "name": name, "url": format!("https://{}/{name}.git", bitbucket::HOST), "private": v["is_private"].as_bool().unwrap_or(false), "about": v["description"].as_str().unwrap_or("") }))
}

pub fn azure_row(v: &Value) -> Option<Value> {
    if v["isDisabled"].as_bool() == Some(true) {
        return None;
    }
    let url = v["remoteUrl"].as_str()?;
    let url = match (url.strip_prefix("https://"), url.find('@')) {
        (Some(_), Some(at)) => format!("https://{}", &url[at + 1..]),
        _ => url.to_string(),
    };
    Some(json!({ "name": format!("{}/{}", v["project"]["name"].as_str()?, v["name"].as_str()?), "url": url, "private": true, "about": "" }))
}

fn ask(a: &Account, token: &str) -> Rows {
    let body = |url: String, auth: Auth, extra: &[(&str, &str)]| http::get(&url, auth, extra).map(|r| r.body);
    match a.kind {
        Kind::Github => {
            let base = github::api_base(&a.host);
            pages(PAGE, |n| body(format!("{base}/user/repos?per_page={PAGE}&sort=pushed&page={n}"), Auth::Bearer(token), &github::HEADERS), github_row)
        }
        Kind::Gitlab => {
            let base = gitlab::api_base(&a.host);
            pages(PAGE, |n| body(format!("{base}/projects?membership=true&order_by=last_activity_at&per_page={PAGE}&page={n}"), Auth::Bearer(token), &[]), gitlab_row)
        }
        Kind::Gitea => {
            let base = gitea::api_base(&a.host);
            pages(50, |n| body(format!("{base}/user/repos?limit=50&page={n}"), Auth::Token(token), &[]), github_row)
        }
        Kind::Bitbucket => {
            let auth = Auth::Basic(a.email.as_deref().unwrap_or(""), token);
            let ws = body(format!("{}/user/workspaces?pagelen=100", bitbucket::API), auth, &[])?;
            let slugs = bitbucket::workspace_slugs(&ws);
            let queries: Vec<(&str, &str, String)> = slugs.iter().take(25).map(|s| ("", "", format!("/repositories/{}?role=member&sort=-updated_on&pagelen=100", enc(s)))).collect();
            let mut out = vec![];
            let mut failed = None;
            for r in gitlab::parallel(&queries, |path| body(format!("{}{path}", bitbucket::API), auth, &[])) {
                match r {
                    Ok(v) => out.extend(v["values"].as_array().cloned().unwrap_or_default().iter().filter_map(bitbucket_row)),
                    Err(e) => failed = failed.or(Some(e)),
                }
            }
            match failed {
                Some(e) if out.is_empty() => Err(e),
                _ => Ok(out),
            }
        }
        Kind::Azure => {
            let v = body(format!("https://dev.azure.com/{}/_apis/git/repositories?api-version=7.1", enc(&a.org().unwrap_or_default())), Auth::Basic("", token), &[])?;
            Ok(v["value"].as_array().cloned().unwrap_or_default().iter().filter_map(azure_row).collect())
        }
    }
}

impl Accounts {
    /// Every account's repositories, newest first within an account: `{ repos, errors }`.
    /// An account that fails is listed in `errors` and doesn't hide the others.
    pub fn repos(&self) -> Value {
        let list = self.list();
        let results: Vec<Result<Vec<Value>, String>> = std::thread::scope(|s| {
            let handles: Vec<_> = list.iter().map(|a| s.spawn(move || self.token(a).and_then(|t| ask(a, &t).map_err(|e| e.explain(&a.site()))))).collect();
            handles.into_iter().map(|h| h.join().unwrap_or_else(|_| Err("Something went wrong while loading.".into()))).collect()
        });
        let mut repos: Vec<Value> = vec![];
        let mut seen = std::collections::HashSet::new();
        let mut errors = vec![];
        for (a, r) in list.iter().zip(results) {
            match r {
                Ok(rows) => {
                    for mut row in rows {
                        if !seen.insert(row["url"].as_str().unwrap_or("").to_string()) {
                            continue;
                        }
                        row["kind"] = json!(a.kind);
                        row["site"] = json!(a.site());
                        repos.push(row);
                    }
                }
                Err(m) => errors.push(json!({ "site": a.site(), "login": a.login, "message": m })),
            }
        }
        json!({ "repos": repos, "errors": errors })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_each_services_answer() {
        let g = github_row(&json!({ "full_name": "you/lumen", "clone_url": "https://github.com/you/lumen.git", "private": true, "description": null })).unwrap();
        assert_eq!(g, json!({ "name": "you/lumen", "url": "https://github.com/you/lumen.git", "private": true, "about": "" }));
        let l = gitlab_row(&json!({ "path_with_namespace": "group/sub/app", "http_url_to_repo": "https://gitlab.com/group/sub/app.git", "visibility": "public", "description": "An app" })).unwrap();
        assert_eq!((l["name"].as_str(), l["private"].as_bool()), (Some("group/sub/app"), Some(false)));
        let b = bitbucket_row(&json!({ "full_name": "team/site", "is_private": true })).unwrap();
        assert_eq!(b["url"], "https://bitbucket.org/team/site.git");
        let z = azure_row(&json!({ "name": "api", "project": { "name": "Shop" }, "remoteUrl": "https://acme@dev.azure.com/acme/Shop/_git/api" })).unwrap();
        assert_eq!((z["name"].as_str(), z["url"].as_str()), (Some("Shop/api"), Some("https://dev.azure.com/acme/Shop/_git/api")));
        assert!(github_row(&json!({ "message": "Not Found" })).is_none());
    }

    #[test]
    fn stops_at_a_short_page_and_keeps_what_it_has() {
        let page = |n: usize| -> Vec<Value> { (0..n).map(|i| json!({ "full_name": format!("a/{i}"), "clone_url": "u" })).collect() };
        assert_eq!(pages(3, |n| Ok(json!(page(if n == 1 { 3 } else { 1 }))), github_row).unwrap().len(), 4);
        assert_eq!(pages(3, |n| if n == 1 { Ok(json!(page(3))) } else { Err(ApiError::NotFound) }, github_row).unwrap().len(), 3);
        assert!(pages(3, |_| Err(ApiError::Rejected), github_row).is_err());
        assert_eq!(pages(1, |_| Ok(json!(page(1))), github_row).unwrap().len(), MAX_PAGES, "never more than a few requests");
    }
}
