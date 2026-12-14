//! "Sign in with the browser": the OAuth 2.0 device authorization grant
//! (RFC 8628), which GitHub and GitLab both offer. Burl shows a short code,
//! the person enters it on the host's site, and Burl polls until the host
//! hands over a token. No client secret is involved; the client ID is public.

use super::http::{self, ApiError};
use super::store::Secret;
use serde_json::Value;

#[derive(Clone, Debug)]
pub struct Endpoints {
    pub code_url: String,
    pub token_url: String,
    pub client_id: String,
    pub scope: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Started {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub verification_uri_complete: Option<String>,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Poll {
    Pending,
    SlowDown,
    Done(Secret),
    Expired,
    Denied,
    Failed(String),
}

pub fn start(ep: &Endpoints) -> Result<Started, ApiError> {
    let (code, body) = http::post_form(&ep.code_url, &[("client_id", &ep.client_id), ("scope", &ep.scope)])?;
    parse_start(code, &body)
}

pub fn parse_start(code: u16, body: &Value) -> Result<Started, ApiError> {
    let (Some(device_code), Some(user_code), Some(uri)) = (body["device_code"].as_str(), body["user_code"].as_str(), body["verification_uri"].as_str()) else {
        let msg = body["error_description"].as_str().or(body["error"].as_str()).unwrap_or("").to_string();
        return Err(ApiError::Status(code, msg));
    };
    Ok(Started {
        device_code: device_code.into(),
        user_code: user_code.into(),
        verification_uri: uri.into(),
        verification_uri_complete: body["verification_uri_complete"].as_str().map(String::from),
        expires_in: body["expires_in"].as_u64().unwrap_or(900),
        interval: body["interval"].as_u64().unwrap_or(5).max(1),
    })
}

pub fn poll(ep: &Endpoints, device_code: &str, now_ms: u64) -> Poll {
    let form = [("client_id", ep.client_id.as_str()), ("device_code", device_code), ("grant_type", "urn:ietf:params:oauth:grant-type:device_code")];
    match http::post_form(&ep.token_url, &form) {
        Ok((code, body)) => parse_poll(code, &body, now_ms),
        Err(_) => Poll::Pending, // a dropped connection: try again at the next tick
    }
}

/// GitHub answers 200 with `{error}` while waiting; GitLab answers 400. Both are handled the same way.
pub fn parse_poll(code: u16, body: &Value, now_ms: u64) -> Poll {
    if let Some(t) = body["access_token"].as_str() {
        return Poll::Done(secret_from(body, t, now_ms));
    }
    match body["error"].as_str() {
        Some("authorization_pending") => Poll::Pending,
        Some("slow_down") => Poll::SlowDown,
        Some("expired_token") => Poll::Expired,
        Some("access_denied") => Poll::Denied,
        Some(e) => Poll::Failed(body["error_description"].as_str().unwrap_or(e).to_string()),
        None => Poll::Failed(format!("The sign-in answered with an error ({code}).")),
    }
}

fn secret_from(body: &Value, token: &str, now_ms: u64) -> Secret {
    Secret {
        token: token.to_string(),
        refresh_token: body["refresh_token"].as_str().map(String::from),
        expires_at: body["expires_in"].as_u64().map(|s| now_ms + s * 1000),
    }
}

/// A fresh token from a refresh token (GitLab's OAuth tokens last two hours).
pub fn refresh(ep: &Endpoints, refresh_token: &str, now_ms: u64) -> Result<Secret, ApiError> {
    let form = [("client_id", ep.client_id.as_str()), ("grant_type", "refresh_token"), ("refresh_token", refresh_token)];
    let (code, body) = http::post_form(&ep.token_url, &form)?;
    match body["access_token"].as_str() {
        Some(t) => Ok(secret_from(&body, t, now_ms)),
        None if code == 400 || code == 401 => Err(ApiError::Rejected),
        None => Err(ApiError::Status(code, http::error_message(&body.to_string()))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn start_answers() {
        // GitHub: https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow
        let gh = json!({ "device_code": "3584d83530557fdd1f46af8289938c8ef79f9dc5", "user_code": "WDJB-MJHT", "verification_uri": "https://github.com/login/device", "expires_in": 900, "interval": 5 });
        let s = parse_start(200, &gh).unwrap();
        assert_eq!(s.user_code, "WDJB-MJHT");
        assert_eq!(s.verification_uri_complete, None);
        // GitLab: https://docs.gitlab.com/api/oauth2/#device-authorization-grant-flow
        let gl = json!({ "device_code": "GmRhm_DnyEy", "user_code": "0A44L90H", "verification_uri": "https://gitlab.com/oauth/device", "verification_uri_complete": "https://gitlab.com/oauth/device?user_code=0A44L90H", "expires_in": 300, "interval": 5 });
        assert_eq!(parse_start(200, &gl).unwrap().verification_uri_complete.as_deref(), Some("https://gitlab.com/oauth/device?user_code=0A44L90H"));
        assert!(matches!(parse_start(401, &json!({ "error": "invalid_client" })), Err(ApiError::Status(401, m)) if m == "invalid_client"));
    }

    #[test]
    fn poll_answers() {
        assert_eq!(parse_poll(200, &json!({ "error": "authorization_pending" }), 0), Poll::Pending);
        assert_eq!(parse_poll(400, &json!({ "error": "authorization_pending", "error_description": "…" }), 0), Poll::Pending);
        assert_eq!(parse_poll(200, &json!({ "error": "slow_down", "interval": 10 }), 0), Poll::SlowDown);
        assert_eq!(parse_poll(400, &json!({ "error": "expired_token" }), 0), Poll::Expired);
        assert_eq!(parse_poll(400, &json!({ "error": "access_denied" }), 0), Poll::Denied);
        assert_eq!(parse_poll(200, &json!({ "access_token": "gho_x", "token_type": "bearer", "scope": "repo" }), 0), Poll::Done(Secret::plain("gho_x")));
        let gl = parse_poll(200, &json!({ "access_token": "a", "refresh_token": "r", "expires_in": 7200, "token_type": "Bearer" }), 1000);
        assert_eq!(gl, Poll::Done(Secret { token: "a".into(), refresh_token: Some("r".into()), expires_at: Some(7_201_000) }));
    }
}
