//! Logins borrowed from the GitHub CLI (`gh`) and the GitLab CLI (`glab`).
//! Burl doesn't copy their tokens: it asks the CLI each time (cached for a few
//! minutes), so signing out of the CLI signs Burl out of that account too.

use super::Kind;
use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use std::process::Stdio;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliLogin {
    pub kind: Kind,
    pub host: String,
    pub login: String,
    /// `gh` or `glab`.
    pub source: String,
    /// The CLI's current account for that host.
    pub active: bool,
}

pub trait Cli: Send + Sync {
    fn gh_logins(&self) -> Vec<CliLogin>;
    fn gh_token(&self, host: &str, login: &str) -> Option<String>;
    fn glab_logins(&self) -> Vec<CliLogin>;
    fn glab_token(&self, host: &str) -> Option<String>;
}

/// Runs the real `gh` and `glab`, if they're installed.
pub struct System;

struct Ran {
    ok: bool,
    stdout: String,
    stderr: String,
}

fn run(program: &str, args: &[&str]) -> Option<Ran> {
    // Found on Burl's search path first: on Windows the PATH given to the child
    // doesn't decide which program starts. No console window there either.
    let exe = crate::process::which(program)?;
    let out = crate::process::command(exe)
        .args(args)
        .env("PATH", crate::git::search_path())
        .env("GH_PROMPT_DISABLED", "1")
        .env("GLAB_NO_PROMPT", "1")
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .output()
        .ok()?;
    Some(Ran { ok: out.status.success(), stdout: String::from_utf8_lossy(&out.stdout).to_string(), stderr: String::from_utf8_lossy(&out.stderr).to_string() })
}

fn first_line(s: &str) -> Option<String> {
    let t = s.lines().next().unwrap_or("").trim().to_string();
    if t.is_empty() { None } else { Some(t) }
}

impl Cli for System {
    fn gh_logins(&self) -> Vec<CliLogin> {
        if let Some(r) = run("gh", &["auth", "status", "--json", "hosts"]) {
            if let Some(list) = parse_gh_status_json(&r.stdout) {
                return list;
            }
        }
        // Older gh has no --json, and some print the status on stderr.
        run("gh", &["auth", "status"]).map(|r| parse_gh_status_text(&format!("{}\n{}", r.stdout, r.stderr))).unwrap_or_default()
    }

    fn gh_token(&self, host: &str, login: &str) -> Option<String> {
        if let Some(r) = run("gh", &["auth", "token", "--hostname", host, "--user", login]) {
            if r.ok {
                return first_line(&r.stdout);
            }
        }
        // gh before 2.40 has one account per host and no --user: only hand out
        // its token when that one account is the login we were asked for.
        let logins = self.gh_logins();
        let on_host: Vec<_> = logins.iter().filter(|l| l.host.eq_ignore_ascii_case(host)).collect();
        if on_host.len() == 1 && on_host[0].login.eq_ignore_ascii_case(login) {
            let r = run("gh", &["auth", "token", "--hostname", host])?;
            if r.ok {
                return first_line(&r.stdout);
            }
        }
        None
    }

    fn glab_logins(&self) -> Vec<CliLogin> {
        run("glab", &["auth", "status"]).map(|r| parse_glab_status(&format!("{}\n{}", r.stdout, r.stderr))).unwrap_or_default()
    }

    fn glab_token(&self, host: &str) -> Option<String> {
        if let Some(r) = run("glab", &["config", "get", "token", "--host", host]) {
            if r.ok {
                if let Some(t) = first_line(&r.stdout) {
                    return Some(t);
                }
            }
        }
        // Tokens kept in the system keyring don't show in the config; the status can print them.
        let r = run("glab", &["auth", "status", "--hostname", host, "--show-token"])?;
        parse_glab_token(&format!("{}\n{}", r.stdout, r.stderr))
    }
}

/// `gh auth status --json hosts` (recent versions of gh).
pub fn parse_gh_status_json(s: &str) -> Option<Vec<CliLogin>> {
    let v: Value = serde_json::from_str(s).ok()?;
    let hosts = v["hosts"].as_object()?;
    let mut out = vec![];
    for (host, list) in hosts {
        for e in list.as_array().cloned().unwrap_or_default() {
            let Some(login) = e["login"].as_str().filter(|l| !l.is_empty()) else { continue };
            if e["state"].as_str() == Some("error") {
                continue;
            }
            out.push(CliLogin { kind: Kind::Github, host: host.to_lowercase(), login: login.into(), source: "gh".into(), active: e["active"].as_bool().unwrap_or(true) });
        }
    }
    Some(out)
}

/// `gh auth status` as text: "Logged in to github.com account octocat (keyring)"
/// followed by "Active account: true" (gh 2.40+), or "Logged in to github.com as octocat" (older).
pub fn parse_gh_status_text(s: &str) -> Vec<CliLogin> {
    let login_re = Regex::new(r"Logged in to (\S+) (?:account|as) (\S+)").unwrap();
    let active_re = Regex::new(r"Active account: (true|false)").unwrap();
    let mut out: Vec<CliLogin> = vec![];
    for line in s.lines() {
        if let Some(c) = login_re.captures(line) {
            out.push(CliLogin { kind: Kind::Github, host: c[1].to_lowercase(), login: c[2].to_string(), source: "gh".into(), active: true });
        } else if let (Some(c), Some(last)) = (active_re.captures(line), out.last_mut()) {
            last.active = &c[1] == "true";
        }
    }
    out
}

/// `glab auth status`: "✓ Logged in to gitlab.com as octocat (/path/config.yml)".
pub fn parse_glab_status(s: &str) -> Vec<CliLogin> {
    let re = Regex::new(r"Logged in to (\S+) as (\S+)").unwrap();
    s.lines()
        .filter_map(|l| re.captures(l))
        .map(|c| CliLogin { kind: Kind::Gitlab, host: c[1].to_lowercase(), login: c[2].to_string(), source: "glab".into(), active: true })
        .collect()
}

/// The "Token: …" line of `glab auth status --show-token` (not the starred-out one).
pub fn parse_glab_token(s: &str) -> Option<String> {
    let re = Regex::new(r"Token: (\S+)").unwrap();
    s.lines().filter_map(|l| re.captures(l)).map(|c| c[1].to_string()).find(|t| !t.chars().all(|ch| ch == '*'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gh_status_json() {
        // The shape `gh auth status --json hosts` prints (gh 2.100).
        let s = r#"{"hosts":{"github.com":[{"state":"success","active":true,"host":"github.com","login":"octocat","tokenSource":"keyring","scopes":"gist, read:org, repo","gitProtocol":"https"},{"state":"success","active":false,"host":"github.com","login":"octo-work","tokenSource":"keyring","scopes":"repo","gitProtocol":"https"}],"ghe.example.com":[{"state":"error","active":true,"host":"ghe.example.com","login":"me","tokenSource":"keyring","error":"bad token"}]}}"#;
        let l = parse_gh_status_json(s).unwrap();
        assert_eq!(l.len(), 2);
        assert_eq!((l[0].login.as_str(), l[0].active), ("octocat", true));
        assert_eq!((l[1].login.as_str(), l[1].active), ("octo-work", false));
        assert!(parse_gh_status_json("unknown flag: --json").is_none());
    }

    #[test]
    fn gh_status_text_new_and_old() {
        let new = "github.com\n  ✓ Logged in to github.com account octocat (keyring)\n  - Active account: true\n  - Git operations protocol: https\n  - Token: gho_************************************\n\n  ✓ Logged in to github.com account octo-work (keyring)\n  - Active account: false\n";
        let l = parse_gh_status_text(new);
        assert_eq!(l.iter().map(|x| (x.login.as_str(), x.active)).collect::<Vec<_>>(), vec![("octocat", true), ("octo-work", false)]);
        let old = "github.com\n  ✓ Logged in to github.com as octocat (oauth_token)\n  ✓ Git operations for github.com configured to use https protocol.\n";
        assert_eq!(parse_gh_status_text(old)[0].login, "octocat");
        assert!(parse_gh_status_text("You are not logged into any GitHub hosts. To log in, run: gh auth login").is_empty());
    }

    #[test]
    fn glab_status() {
        let s = "gitlab.com\n  ✓ Logged in to gitlab.com as octocat (/Users/me/Library/Application Support/glab-cli/config.yml)\n  ✓ Git operations for gitlab.com configured to use https protocol.\n  ✓ API calls for gitlab.com are made over https protocol\n  ✓ REST API Endpoint: https://gitlab.com/api/v4/\n  ✓ Token: **************************\ngitlab.example.com\n  ✓ Logged in to gitlab.example.com as me (/x)\n";
        let l = parse_glab_status(s);
        assert_eq!(l.iter().map(|x| (x.host.as_str(), x.login.as_str())).collect::<Vec<_>>(), vec![("gitlab.com", "octocat"), ("gitlab.example.com", "me")]);
        assert_eq!(parse_glab_token(s), None);
        assert_eq!(parse_glab_token("  ✓ Token: glpat-abc123\n").as_deref(), Some("glpat-abc123"));
    }
}
