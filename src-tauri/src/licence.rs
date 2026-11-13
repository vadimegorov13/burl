//! Burl's trial and licence, the same scheme as the Mac Utilities Suite
//! (suite-kit `SuiteEntitlements/Licensing`, docs/DISTRIBUTION.md "Licensing"):
//!
//! - A free trial starts on first launch and lasts `TRIAL_DAYS`.
//! - A licence key from the purchase email, `MUS1-<payload>.<signature>` (base64url),
//!   is an Ed25519 signature over a small JSON payload. It is checked here, offline,
//!   against the suite's public key. Nothing is sent anywhere and there's no account.
//! - Keys are issued with `swift run suite-licence issue burl <email>` in suite-kit,
//!   or `make beta-key` in this repository.
//! - The key and the trial's first day are kept in iCloud Keychain when the build
//!   is entitled to it (a Developer ID release with the provisioning profile), so the
//!   licence follows the buyer to their other Macs, and in a file either way.
//! - `burl://activate?key=MUS1-…` (the link in the purchase email) activates in one click.

use base64::Engine;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub const PRODUCT: &str = "burl";
/// The suite's licence public key (`swift run suite-licence public` in suite-kit).
pub const PUBLIC_KEY: &str = "8W/jAbAAldcRiAp5crHasT+ibzSYdcemBvPFqc85PMU=";
pub const PREFIX: &str = "MUS1-";
pub const TRIAL_DAYS: i64 = 14;
/// Where "Buy Burl" goes. Hidden until the store is live.
pub const BUY_URL: Option<&str> = None;
const KEYCHAIN_SERVICE: &str = "com.macutilities.Burl.licence";

const KEY_NAME: &str = "licence";
const TRIAL_NAME: &str = "trialStarted";

#[derive(Debug, PartialEq)]
pub enum LicenceError {
    Malformed,
    BadSignature,
    OtherProduct(String),
}

impl LicenceError {
    pub fn message(&self) -> String {
        match self {
            LicenceError::Malformed => "That doesn’t look like a licence key. Paste the whole key from the email, from MUS1 to the end.".into(),
            LicenceError::BadSignature => "That licence key isn’t valid. Check it was pasted whole, or write to support.".into(),
            LicenceError::OtherProduct(p) => format!("That key is for {p}, not Burl."),
        }
    }
}

fn b64url_decode(s: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(s.trim_end_matches('=')).ok()
}

/// Checks a pasted key against `public_key` (base64) and returns what it says. Whitespace
/// an email client added is ignored.
pub fn verify(text: &str, public_key: &str, product: &str) -> Result<Value, LicenceError> {
    let compact: String = text.chars().filter(|c| !c.is_whitespace()).collect();
    let body = compact.strip_prefix(PREFIX).ok_or(LicenceError::Malformed)?;
    let parts: Vec<&str> = body.split('.').collect();
    if parts.len() != 2 {
        return Err(LicenceError::Malformed);
    }
    let payload = b64url_decode(parts[0]).ok_or(LicenceError::Malformed)?;
    let sig = b64url_decode(parts[1]).ok_or(LicenceError::Malformed)?;
    let key_bytes = base64::engine::general_purpose::STANDARD.decode(public_key).map_err(|_| LicenceError::BadSignature)?;
    let key = VerifyingKey::from_bytes(&key_bytes.try_into().map_err(|_| LicenceError::BadSignature)?).map_err(|_| LicenceError::BadSignature)?;
    let sig = Signature::from_slice(&sig).map_err(|_| LicenceError::Malformed)?;
    key.verify(&payload, &sig).map_err(|_| LicenceError::BadSignature)?;
    let licence: Value = serde_json::from_slice(&payload).map_err(|_| LicenceError::Malformed)?;
    let p = licence["product"].as_str().ok_or(LicenceError::Malformed)?;
    if licence["email"].as_str().is_none() || licence["issued"].as_str().is_none() {
        return Err(LicenceError::Malformed);
    }
    if p != product && p != "suite" {
        return Err(LicenceError::OtherProduct(p.to_string()));
    }
    Ok(licence)
}

/// The key in an activation link (`burl://activate?key=…`), or None when the link is something else.
pub fn key_from_url(url: &str) -> Option<String> {
    let rest = url.strip_prefix("burl://")?;
    let (host, query) = rest.split_once('?').unwrap_or((rest, ""));
    if !host.trim_end_matches('/').eq_ignore_ascii_case("activate") {
        return None;
    }
    for pair in query.split('&') {
        if let Some(v) = pair.strip_prefix("key=") {
            let decoded = percent_decode(v);
            if !decoded.is_empty() {
                return Some(decoded);
            }
        }
    }
    None
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(if b[i] == b'+' { b' ' } else { b[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

// ---------------------------------------------------------------- storage

pub trait Storage: Send + Sync {
    fn read(&self, name: &str) -> Option<String>;
    fn write(&self, name: &str, value: Option<&str>);
}

/// A small JSON file in Burl's folder.
pub struct FileStorage {
    file: PathBuf,
    lock: Mutex<()>,
}

impl FileStorage {
    pub fn new(file: PathBuf) -> Self {
        FileStorage { file, lock: Mutex::new(()) }
    }
    fn load(&self) -> Map<String, Value> {
        std::fs::read(&self.file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }
}

impl Storage for FileStorage {
    fn read(&self, name: &str) -> Option<String> {
        let _g = self.lock.lock().unwrap();
        self.load().get(name).and_then(|v| v.as_str().map(String::from))
    }
    fn write(&self, name: &str, value: Option<&str>) {
        let _g = self.lock.lock().unwrap();
        let mut m = self.load();
        match value {
            Some(v) => m.insert(name.into(), json!(v)),
            None => m.remove(name),
        };
        if let Some(p) = self.file.parent() {
            let _ = std::fs::create_dir_all(p);
        }
        let _ = std::fs::write(&self.file, serde_json::to_vec(&m).unwrap_or_default());
    }
}

pub struct MemoryStorage(pub Mutex<Map<String, Value>>);

impl Storage for MemoryStorage {
    fn read(&self, name: &str) -> Option<String> {
        self.0.lock().unwrap().get(name).and_then(|v| v.as_str().map(String::from))
    }
    fn write(&self, name: &str, value: Option<&str>) {
        let mut m = self.0.lock().unwrap();
        match value {
            Some(v) => m.insert(name.into(), json!(v)),
            None => m.remove(name),
        };
    }
}

/// The licence in two places: iCloud Keychain when the build may use it, and always a
/// local file. Reading prefers the synced copy (copying a local-only value up);
/// writing goes to both; clearing is this Mac only (a local marker hides the synced copy here).
pub struct SyncedStorage {
    synced: Option<Box<dyn Storage>>,
    local: Box<dyn Storage>,
    lock: Mutex<()>,
}

impl SyncedStorage {
    pub fn new(synced: Option<Box<dyn Storage>>, local: Box<dyn Storage>) -> Self {
        SyncedStorage { synced, local, lock: Mutex::new(()) }
    }
    pub fn syncs(&self) -> bool {
        self.synced.is_some()
    }
    fn marker(name: &str) -> String {
        format!("{name}.hiddenHere")
    }
}

impl Storage for SyncedStorage {
    fn read(&self, name: &str) -> Option<String> {
        let _g = self.lock.lock().unwrap();
        if self.local.read(&Self::marker(name)).is_some() {
            return None;
        }
        let Some(synced) = &self.synced else { return self.local.read(name) };
        if let Some(v) = synced.read(name) {
            if self.local.read(name).as_deref() != Some(v.as_str()) {
                self.local.write(name, Some(&v));
            }
            return Some(v);
        }
        let v = self.local.read(name)?;
        synced.write(name, Some(&v));
        Some(v)
    }
    fn write(&self, name: &str, value: Option<&str>) {
        let _g = self.lock.lock().unwrap();
        self.local.write(name, value);
        match value {
            Some(v) => {
                self.local.write(&Self::marker(name), None);
                if let Some(s) = &self.synced {
                    s.write(name, Some(v));
                }
            }
            None => {
                if self.synced.is_some() {
                    self.local.write(&Self::marker(name), Some("1"));
                }
            }
        }
    }
}

#[cfg(target_os = "macos")]
pub mod icloud {
    //! Items in iCloud Keychain: the data-protection Keychain, synchronizable. Needs the
    //! `keychain-access-groups` entitlement (a Developer ID provisioning profile); without
    //! it `available()` is false and nothing is stored.
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::boolean::CFBoolean;
    use core_foundation::data::CFData;
    use core_foundation::dictionary::CFDictionary;
    use core_foundation::string::{CFString, CFStringRef};
    use core_foundation_sys::base::{CFTypeRef, OSStatus};
    use core_foundation_sys::dictionary::CFDictionaryRef;

    #[link(name = "Security", kind = "framework")]
    extern "C" {
        static kSecClass: CFStringRef;
        static kSecClassGenericPassword: CFStringRef;
        static kSecAttrService: CFStringRef;
        static kSecAttrAccount: CFStringRef;
        static kSecAttrLabel: CFStringRef;
        static kSecAttrSynchronizable: CFStringRef;
        static kSecAttrSynchronizableAny: CFStringRef;
        static kSecAttrAccessible: CFStringRef;
        static kSecAttrAccessibleAfterFirstUnlock: CFStringRef;
        static kSecUseDataProtectionKeychain: CFStringRef;
        static kSecReturnData: CFStringRef;
        static kSecReturnAttributes: CFStringRef;
        static kSecMatchLimit: CFStringRef;
        static kSecMatchLimitOne: CFStringRef;
        static kSecValueData: CFStringRef;
        fn SecItemCopyMatching(query: CFDictionaryRef, result: *mut CFTypeRef) -> OSStatus;
        fn SecItemAdd(attributes: CFDictionaryRef, result: *mut CFTypeRef) -> OSStatus;
        fn SecItemUpdate(query: CFDictionaryRef, attributes: CFDictionaryRef) -> OSStatus;
        fn SecItemDelete(query: CFDictionaryRef) -> OSStatus;
    }

    const NOT_FOUND: OSStatus = -25300;

    fn s(r: CFStringRef) -> CFString {
        unsafe { CFString::wrap_under_get_rule(r) }
    }

    pub struct ICloudStorage {
        service: String,
        pub available: bool,
    }

    impl ICloudStorage {
        pub fn new(service: &str) -> Self {
            let probe = unsafe {
                CFDictionary::from_CFType_pairs(&[
                    (s(kSecClass).as_CFType(), s(kSecClassGenericPassword).as_CFType()),
                    (s(kSecAttrService).as_CFType(), CFString::new(service).as_CFType()),
                    (s(kSecUseDataProtectionKeychain).as_CFType(), CFBoolean::true_value().as_CFType()),
                    (s(kSecAttrSynchronizable).as_CFType(), s(kSecAttrSynchronizableAny).as_CFType()),
                    (s(kSecMatchLimit).as_CFType(), s(kSecMatchLimitOne).as_CFType()),
                    (s(kSecReturnAttributes).as_CFType(), CFBoolean::true_value().as_CFType()),
                ])
            };
            let mut out: CFTypeRef = std::ptr::null();
            let st = unsafe { SecItemCopyMatching(probe.as_concrete_TypeRef(), &mut out) };
            if !out.is_null() {
                unsafe { core_foundation_sys::base::CFRelease(out) };
            }
            ICloudStorage { service: service.into(), available: st == 0 || st == NOT_FOUND }
        }

        fn query(&self, name: &str) -> Vec<(CFType, CFType)> {
            unsafe {
                vec![
                    (s(kSecClass).as_CFType(), s(kSecClassGenericPassword).as_CFType()),
                    (s(kSecAttrService).as_CFType(), CFString::new(&self.service).as_CFType()),
                    (s(kSecAttrAccount).as_CFType(), CFString::new(name).as_CFType()),
                    (s(kSecUseDataProtectionKeychain).as_CFType(), CFBoolean::true_value().as_CFType()),
                    (s(kSecAttrSynchronizable).as_CFType(), CFBoolean::true_value().as_CFType()),
                ]
            }
        }
    }

    impl super::Storage for ICloudStorage {
        fn read(&self, name: &str) -> Option<String> {
            if !self.available {
                return None;
            }
            let mut q = self.query(name);
            unsafe {
                q.push((s(kSecReturnData).as_CFType(), CFBoolean::true_value().as_CFType()));
                q.push((s(kSecMatchLimit).as_CFType(), s(kSecMatchLimitOne).as_CFType()));
            }
            let dict = CFDictionary::from_CFType_pairs(&q);
            let mut out: CFTypeRef = std::ptr::null();
            let st = unsafe { SecItemCopyMatching(dict.as_concrete_TypeRef(), &mut out) };
            if st != 0 || out.is_null() {
                return None;
            }
            let data = unsafe { CFData::wrap_under_create_rule(out as _) };
            String::from_utf8(data.bytes().to_vec()).ok()
        }

        fn write(&self, name: &str, value: Option<&str>) {
            if !self.available {
                return;
            }
            let q = CFDictionary::from_CFType_pairs(&self.query(name));
            let Some(v) = value else {
                unsafe { SecItemDelete(q.as_concrete_TypeRef()) };
                return;
            };
            let data = CFData::from_buffer(v.as_bytes());
            let attrs = unsafe { CFDictionary::from_CFType_pairs(&[(s(kSecValueData).as_CFType(), data.as_CFType())]) };
            let st = unsafe { SecItemUpdate(q.as_concrete_TypeRef(), attrs.as_concrete_TypeRef()) };
            if st == NOT_FOUND {
                let mut item = self.query(name);
                unsafe {
                    item.push((s(kSecValueData).as_CFType(), data.as_CFType()));
                    item.push((s(kSecAttrAccessible).as_CFType(), s(kSecAttrAccessibleAfterFirstUnlock).as_CFType()));
                    item.push((s(kSecAttrLabel).as_CFType(), CFString::new(&format!("{} licence", self.service)).as_CFType()));
                }
                let d = CFDictionary::from_CFType_pairs(&item);
                unsafe { SecItemAdd(d.as_concrete_TypeRef(), std::ptr::null_mut()) };
            }
        }
    }
}

// ---------------------------------------------------------------- the licence store

pub struct Licensing {
    storage: Box<dyn Storage>,
    pub syncs: bool,
    pub just_activated: Mutex<bool>,
}

fn now_secs() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

impl Licensing {
    /// The app's own store: iCloud Keychain (when entitled) and `<data>/licence.json`.
    /// `BURL_DATA_DIR` builds (tests, the harness) never touch the Keychain.
    pub fn open(data_dir: &Path) -> Self {
        let local: Box<dyn Storage> = Box::new(FileStorage::new(data_dir.join("licence.json")));
        #[cfg(target_os = "macos")]
        {
            if std::env::var("BURL_DATA_DIR").is_err() {
                let ic = icloud::ICloudStorage::new(KEYCHAIN_SERVICE);
                if ic.available {
                    let s = SyncedStorage::new(Some(Box::new(ic)), local);
                    return Licensing { storage: Box::new(s), syncs: true, just_activated: Mutex::new(false) };
                }
            }
        }
        let _ = KEYCHAIN_SERVICE;
        Licensing { storage: Box::new(SyncedStorage::new(None, local)), syncs: false, just_activated: Mutex::new(false) }
    }

    pub fn with_storage(storage: Box<dyn Storage>) -> Self {
        Licensing { storage, syncs: false, just_activated: Mutex::new(false) }
    }

    fn trial_start(&self, now: f64) -> f64 {
        if let Some(t) = self.storage.read(TRIAL_NAME).and_then(|t| t.parse::<f64>().ok()) {
            return t;
        }
        self.storage.write(TRIAL_NAME, Some(&format!("{now}")));
        now
    }

    /// Where Burl stands now. The first call starts the trial.
    pub fn status_at(&self, now: f64) -> Value {
        if let Some(key) = self.storage.read(KEY_NAME) {
            if let Ok(l) = verify(&key, PUBLIC_KEY, PRODUCT) {
                return json!({ "state": "licensed", "licence": l });
            }
        }
        let started = self.trial_start(now);
        let ends = started + (TRIAL_DAYS as f64) * 86_400.0;
        if now >= ends {
            return json!({ "state": "ended", "ended": (ends * 1000.0) as i64 });
        }
        let left = ((ends - now) / 86_400.0).ceil().max(1.0) as i64;
        json!({ "state": "trial", "daysLeft": left, "ends": (ends * 1000.0) as i64 })
    }

    pub fn status(&self) -> Value {
        let mut v = self.status_at(now_secs());
        let forced_end = std::env::var("BURL_DEBUG_LICENCE").map(|s| s == "ended").unwrap_or(false);
        if forced_end && v["state"] != "licensed" {
            v = json!({ "state": "ended", "ended": (now_secs() * 1000.0) as i64 });
        }
        // Debug builds are for working on Burl and never lock, unless asked to.
        let locked = v["state"] == "ended" && (!cfg!(debug_assertions) || forced_end);
        v["locked"] = json!(locked);
        v["trialDays"] = json!(TRIAL_DAYS);
        v["syncs"] = json!(self.syncs);
        v["buyUrl"] = json!(BUY_URL);
        v["justActivated"] = json!(*self.just_activated.lock().unwrap());
        v
    }

    pub fn activate(&self, key: &str) -> Result<Value, String> {
        let l = verify(key, PUBLIC_KEY, PRODUCT).map_err(|e| e.message())?;
        let compact: String = key.chars().filter(|c| !c.is_whitespace()).collect();
        self.storage.write(KEY_NAME, Some(&compact));
        *self.just_activated.lock().unwrap() = true;
        let _ = l;
        Ok(self.status())
    }

    /// Forgets the key on this Mac (to move it to another). The trial doesn't start again.
    pub fn deactivate(&self) -> Value {
        self.storage.write(KEY_NAME, None);
        *self.just_activated.lock().unwrap() = false;
        self.status()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn issue(sk: &SigningKey, payload: &str) -> String {
        let sig = sk.sign(payload.as_bytes());
        let e = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        format!("{PREFIX}{}.{}", e.encode(payload), e.encode(sig.to_bytes()))
    }

    fn test_key() -> (SigningKey, String) {
        let sk = SigningKey::from_bytes(&[7u8; 32]);
        let pk = base64::engine::general_purpose::STANDARD.encode(sk.verifying_key().to_bytes());
        (sk, pk)
    }

    #[test]
    fn verifies_keys_and_products() {
        let (sk, pk) = test_key();
        let key = issue(&sk, r#"{"email":"a@b.c","id":"o-1","issued":"2026-11-09T10:00:00Z","macs":2,"product":"burl"}"#);
        let l = verify(&key, &pk, "burl").unwrap();
        assert_eq!(l["email"], "a@b.c");
        // Line breaks from an email client don't matter.
        let wrapped = format!("{}\n  {}", &key[..30], &key[30..]);
        assert!(verify(&wrapped, &pk, "burl").is_ok());
        // A suite key unlocks Burl; another app's key doesn't.
        let suite = issue(&sk, r#"{"email":"a@b.c","id":"o-2","issued":"2026-11-09T10:00:00Z","macs":2,"product":"suite"}"#);
        assert!(verify(&suite, &pk, "burl").is_ok());
        let other = issue(&sk, r#"{"email":"a@b.c","id":"o-3","issued":"2026-11-09T10:00:00Z","macs":2,"product":"visorpro"}"#);
        assert_eq!(verify(&other, &pk, "burl"), Err(LicenceError::OtherProduct("visorpro".into())));
        // Tampering breaks the signature.
        let mut bad = key.clone();
        bad.replace_range(10..11, if &key[10..11] == "A" { "B" } else { "A" });
        assert!(verify(&bad, &pk, "burl").is_err());
        assert_eq!(verify("hello", &pk, "burl"), Err(LicenceError::Malformed));
    }

    #[test]
    fn real_suite_key_format() {
        // A key the Swift tool issued must verify here. Uses the owner's key when present.
        let file = dirs::home_dir().unwrap().join(".config/mac-utilities/owner-visorpro-licence.txt");
        let Ok(text) = std::fs::read_to_string(file) else { return };
        let key = text.lines().find(|l| l.starts_with(PREFIX)).unwrap_or("");
        assert_eq!(verify(key, PUBLIC_KEY, "visorpro").map(|l| l["product"].as_str().map(String::from)).ok().flatten().as_deref(), Some("visorpro"));
        assert!(matches!(verify(key, PUBLIC_KEY, "burl"), Err(LicenceError::OtherProduct(_))));
    }

    #[test]
    fn trial_counts_days_and_ends() {
        let l = Licensing::with_storage(Box::new(MemoryStorage(Mutex::new(Map::new()))));
        let t0 = 1_800_000_000.0;
        assert_eq!(l.status_at(t0)["daysLeft"], 14);
        assert_eq!(l.status_at(t0 + 86_400.0 * 13.5)["daysLeft"], 1);
        assert_eq!(l.status_at(t0 + 86_400.0 * 14.0)["state"], "ended");
        // Deactivating doesn't restart it.
        l.deactivate();
        assert_eq!(l.status_at(t0 + 86_400.0 * 20.0)["state"], "ended");
    }

    #[test]
    fn synced_storage_rules() {
        let synced = Box::new(MemoryStorage(Mutex::new(Map::new())));
        let local = Box::new(MemoryStorage(Mutex::new(Map::new())));
        local.write("licence", Some("K"));
        let s = SyncedStorage::new(Some(synced), local);
        assert_eq!(s.read("licence").as_deref(), Some("K")); // copied up
        s.write("licence", None); // this Mac only
        assert_eq!(s.read("licence"), None);
        s.write("licence", Some("K2"));
        assert_eq!(s.read("licence").as_deref(), Some("K2"));
    }

    #[test]
    fn activation_links() {
        assert_eq!(key_from_url("burl://activate?key=MUS1-abc.def").as_deref(), Some("MUS1-abc.def"));
        assert_eq!(key_from_url("burl://activate/?key=MUS1-a%2Db.c").as_deref(), Some("MUS1-a-b.c"));
        assert_eq!(key_from_url("burl://open?key=x"), None);
        assert_eq!(key_from_url("visorpro://activate?key=x"), None);
    }
}
