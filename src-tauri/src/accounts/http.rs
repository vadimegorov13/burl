//! HTTP for the hosts' APIs: one agent with a timeout, and failures sorted into
//! the few cases people need told apart: offline, token refused, a missing
//! permission, a wrong address.

use serde_json::Value;
use std::sync::LazyLock;
use std::time::Duration;

pub const UA: &str = "Burl-Git-Client";

fn builder() -> ureq::AgentBuilder {
    ureq::AgentBuilder::new().timeout(Duration::from_secs(20)).user_agent(UA)
}

/// For reading: one for the whole app, so the next request to a host goes over the connection
/// that's already open instead of setting up a new one.
pub fn agent() -> ureq::Agent {
    static SHARED: LazyLock<ureq::Agent> = LazyLock::new(|| builder().max_idle_connections_per_host(6).build());
    SHARED.clone()
}

/// For sending. A kept connection the host has closed meanwhile is only tried again for
/// requests that send nothing, so these always start with a new one.
fn sender() -> ureq::Agent {
    builder().build()
}

#[derive(Debug, Clone, PartialEq)]
pub enum ApiError {
    /// No answer: no connection, a wrong address, a timeout.
    Offline(String),
    /// 401: the token (or email and token) wasn't accepted.
    Rejected,
    /// 403: accepted, but not allowed. Usually a missing scope. Carries the host's message.
    Forbidden(String),
    NotFound,
    Status(u16, String),
    /// An answer that isn't the JSON we expected (a sign-in page, a proxy).
    Bad(String),
}

impl ApiError {
    /// What went wrong, in plain English, for `site` ("GitHub", "gitlab.example.com", …).
    pub fn explain(&self, site: &str) -> String {
        let said = |m: &str| if m.is_empty() { String::new() } else { format!(" It said: “{m}”") };
        match self {
            ApiError::Offline(_) => format!("Couldn’t reach {site}. Check your internet connection and the server address."),
            ApiError::Rejected => format!("{site} didn’t accept the token. Check that it was copied completely and hasn’t expired or been revoked."),
            ApiError::Forbidden(m) => format!("{site} accepted the token but refused the request, usually because the token is missing a permission (scope).{}", said(m)),
            ApiError::NotFound => format!("{site} answered “not found”. Check the server address."),
            ApiError::Status(code, m) => format!("{site} answered with an error ({code}).{}", said(m)),
            ApiError::Bad(_) => format!("{site} sent an answer Burl couldn’t read. Check the server address."),
        }
    }
}

#[derive(Clone, Copy)]
pub enum Auth<'a> {
    /// `Authorization: Bearer …` (GitHub, GitLab).
    Bearer(&'a str),
    /// `Authorization: token …` (Gitea, Forgejo).
    Token(&'a str),
    /// `Authorization: Basic …` (Bitbucket: email and API token; Azure DevOps: empty user and PAT).
    Basic(&'a str, &'a str),
}

impl Auth<'_> {
    fn header(&self) -> Option<String> {
        use base64::Engine;
        match self {
            Auth::Bearer(t) => Some(format!("Bearer {t}")),
            Auth::Token(t) => Some(format!("token {t}")),
            Auth::Basic(u, p) => Some(format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("{u}:{p}")))),
        }
    }
}

pub struct Reply {
    pub body: Value,
    pub headers: Vec<(String, String)>,
}

impl Reply {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

pub fn get(url: &str, auth: Auth, extra: &[(&str, &str)]) -> Result<Reply, ApiError> {
    let mut req = agent().get(url).set("Accept", "application/json");
    for (k, v) in extra {
        req = req.set(k, v);
    }
    if let Some(h) = auth.header() {
        req = req.set("Authorization", &h);
    }
    finish(req.call())
}

pub fn post_json(url: &str, auth: Auth, extra: &[(&str, &str)], body: &Value) -> Result<Reply, ApiError> {
    let mut req = sender().post(url).set("Accept", "application/json");
    for (k, v) in extra {
        req = req.set(k, v);
    }
    if let Some(h) = auth.header() {
        req = req.set("Authorization", &h);
    }
    finish(req.send_json(body.clone()))
}

/// A form POST to an OAuth endpoint. Their error answers carry JSON too, so
/// only a failed connection is an `Err`; otherwise the status and the body.
pub fn post_form(url: &str, form: &[(&str, &str)]) -> Result<(u16, Value), ApiError> {
    match sender().post(url).set("Accept", "application/json").send_form(form) {
        Ok(r) => {
            let code = r.status();
            Ok((code, r.into_json().unwrap_or(Value::Null)))
        }
        Err(ureq::Error::Status(code, r)) => Ok((code, r.into_json().unwrap_or(Value::Null))),
        Err(e) => Err(ApiError::Offline(e.to_string())),
    }
}

fn finish(r: Result<ureq::Response, ureq::Error>) -> Result<Reply, ApiError> {
    match r {
        Ok(resp) => {
            let headers = resp.headers_names().into_iter().filter_map(|n| resp.header(&n).map(|v| (n.clone(), v.to_string()))).collect();
            let text = resp.into_string().map_err(|e| ApiError::Offline(e.to_string()))?;
            let body = serde_json::from_str(&text).map_err(|_| ApiError::Bad(text.chars().take(120).collect()))?;
            Ok(Reply { body, headers })
        }
        Err(ureq::Error::Status(code, resp)) => {
            let msg = error_message(&resp.into_string().unwrap_or_default());
            Err(match code {
                401 => ApiError::Rejected,
                403 => ApiError::Forbidden(msg),
                404 => ApiError::NotFound,
                _ => ApiError::Status(code, msg),
            })
        }
        Err(e) => Err(ApiError::Offline(e.to_string())),
    }
}

/// The human part of an error answer, from whichever shape the host uses.
pub fn error_message(text: &str) -> String {
    let Ok(v) = serde_json::from_str::<Value>(text) else { return String::new() };
    let m = [&v["message"], &v["error"]["message"], &v["error_description"], &v["error"], &v["errors"][0]["message"]].into_iter().find_map(|x| x.as_str()).unwrap_or("");
    m.chars().take(200).collect()
}

/// Percent-encodes one URL path segment or query value.
pub fn enc(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>().replace('+', "%20")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_messages_from_each_host() {
        assert_eq!(error_message(r#"{"message":"Bad credentials","documentation_url":"x"}"#), "Bad credentials");
        assert_eq!(error_message(r#"{"type":"error","error":{"message":"Token is invalid"}}"#), "Token is invalid");
        assert_eq!(error_message(r#"{"error":"insufficient_scope","error_description":"The request requires higher privileges"}"#), "The request requires higher privileges");
        assert_eq!(error_message("<html>sign in</html>"), "");
        assert_eq!(enc("{a b}"), "%7Ba%20b%7D");
    }

    #[test]
    fn explanations_are_plain() {
        assert!(ApiError::Rejected.explain("GitLab").starts_with("GitLab didn’t accept the token"));
        assert!(ApiError::Offline("dns".into()).explain("Codeberg").contains("internet connection"));
        assert!(ApiError::Forbidden("insufficient_scope".into()).explain("GitLab").contains("“insufficient_scope”"));
    }
}
