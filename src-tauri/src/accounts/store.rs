//! Where account secrets live: the operating system's keychain (the macOS
//! Keychain, Windows Credential Manager, the Secret Service on Linux), through
//! the keyring crate. One entry per account: service `SERVICE`, user = the
//! account's id. Tests use `Memory` instead, so they never touch a real keychain.

use serde_json::{json, Value};

pub const SERVICE: &str = "com.macutilities.Burl.accounts";
/// Where Burl kept its one GitHub token before accounts (moved over once, see `Accounts::migrate`).
pub const LEGACY_SERVICE: &str = "com.macutilities.Burl.github";
pub const LEGACY_USER: &str = "token";

pub trait SecretStore: Send + Sync {
    fn get(&self, id: &str) -> Option<String>;
    fn set(&self, id: &str, secret: &str) -> Result<(), String>;
    fn delete(&self, id: &str);
    fn legacy_get(&self) -> Option<String>;
    fn legacy_delete(&self);
}

pub struct Keychain;

impl SecretStore for Keychain {
    fn get(&self, id: &str) -> Option<String> {
        keyring::Entry::new(SERVICE, id).ok()?.get_password().ok()
    }
    fn set(&self, id: &str, secret: &str) -> Result<(), String> {
        keyring::Entry::new(SERVICE, id).map_err(|e| e.to_string())?.set_password(secret).map_err(|e| e.to_string())
    }
    fn delete(&self, id: &str) {
        if let Ok(e) = keyring::Entry::new(SERVICE, id) {
            let _ = e.delete_credential();
        }
    }
    fn legacy_get(&self) -> Option<String> {
        keyring::Entry::new(LEGACY_SERVICE, LEGACY_USER).ok()?.get_password().ok()
    }
    fn legacy_delete(&self) {
        if let Ok(e) = keyring::Entry::new(LEGACY_SERVICE, LEGACY_USER) {
            let _ = e.delete_credential();
        }
    }
}

/// A token, plus what OAuth hands out with it (GitLab's expire after two hours and come with a refresh token).
#[derive(Clone, Debug, PartialEq)]
pub struct Secret {
    pub token: String,
    pub refresh_token: Option<String>,
    /// Milliseconds since 1970.
    pub expires_at: Option<u64>,
}

impl Secret {
    pub fn plain(token: impl Into<String>) -> Secret {
        Secret { token: token.into(), refresh_token: None, expires_at: None }
    }

    /// A plain token is stored as itself; one with a refresh token as a small JSON object.
    pub fn encode(&self) -> String {
        if self.refresh_token.is_none() && self.expires_at.is_none() {
            return self.token.clone();
        }
        json!({ "token": self.token, "refreshToken": self.refresh_token, "expiresAt": self.expires_at }).to_string()
    }

    pub fn decode(s: &str) -> Secret {
        if s.starts_with('{') {
            if let Ok(v) = serde_json::from_str::<Value>(s) {
                if let Some(t) = v["token"].as_str() {
                    return Secret { token: t.to_string(), refresh_token: v["refreshToken"].as_str().map(String::from), expires_at: v["expiresAt"].as_u64() };
                }
            }
        }
        Secret::plain(s)
    }

    /// Expired, or about to (within a minute).
    pub fn expired(&self, now_ms: u64) -> bool {
        self.expires_at.map(|e| now_ms + 60_000 >= e).unwrap_or(false)
    }
}

#[cfg(test)]
#[derive(Default)]
pub struct Memory {
    pub map: std::sync::Mutex<std::collections::HashMap<String, String>>,
    pub legacy: std::sync::Mutex<Option<String>>,
}

#[cfg(test)]
impl SecretStore for Memory {
    fn get(&self, id: &str) -> Option<String> {
        self.map.lock().unwrap().get(id).cloned()
    }
    fn set(&self, id: &str, secret: &str) -> Result<(), String> {
        self.map.lock().unwrap().insert(id.into(), secret.into());
        Ok(())
    }
    fn delete(&self, id: &str) {
        self.map.lock().unwrap().remove(id);
    }
    fn legacy_get(&self) -> Option<String> {
        self.legacy.lock().unwrap().clone()
    }
    fn legacy_delete(&self) {
        *self.legacy.lock().unwrap() = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secrets_round_trip() {
        let p = Secret::plain("ghp_abc");
        assert_eq!(p.encode(), "ghp_abc");
        assert_eq!(Secret::decode(&p.encode()), p);
        let o = Secret { token: "t".into(), refresh_token: Some("r".into()), expires_at: Some(1000) };
        assert!(o.encode().starts_with('{'));
        assert_eq!(Secret::decode(&o.encode()), o);
        assert!(o.expired(950));
        assert!(!Secret::plain("x").expired(u64::MAX - 100_000));
    }
}
