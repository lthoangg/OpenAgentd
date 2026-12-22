// size-ceiling: 2566 — split the relay bridge (links, bridges, direct addresses) from the account flows
//! The phone's optional account for Remote control: sign-in, the account's
//! first roster (genesis) with its recovery code, approving computers with
//! the 6-digit code behind Face ID, the device list, and the relay bridge
//! to a computer.
//!
//! A phone or iPad that is not in an account yet shows a scan-to-add QR
//! code (spec 4.3.1) next to its sign-in code: the person's other phone
//! scans it and adds it, and the person then picks the number that phone
//! shows (`cloud_pick_number`). Until then it is in no account.
//!
//! The phone is a client (spec 3.4: it opens sessions, never serves them)
//! and usually a signer. It may be the account's first device, or join an
//! account a computer started. Guests never reach this module's network code. The protocol is
//! `native/cloud`; the threat model is `appv3/contract/tunnel-threats.md`.
//!
//! Keys: on iOS the Keychain (`ios-widget/App/KeychainBridge.swift`), with
//! the signing seed behind Face ID or the passcode. On Android the Keystore
//! (`android-plugin/.../CloudKeyStore.kt`, through `cloud_android.rs`), with
//! the signing seed behind a strong biometric or the screen lock. Elsewhere
//! (desktop builds of this shell, used for development) a file only the
//! user can read.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use openagentd_cloud::account_state::AccountProblem;
use openagentd_cloud::api::{Cloud, DeviceInfo, Refusal};
use openagentd_cloud::endpoints::Endpoints;
use openagentd_cloud::flows::{
    self, Approval, FlowError, GenesisDraft, JoinStep, Member, Offer, Pace, ScanCode, Session,
    SignIn, Withdraw,
};
use openagentd_cloud::keys::{self, DeviceKeys, Ed25519, Roles, Seed};
use openagentd_cloud::address_book::AddressBook;
use openagentd_cloud::diag::{Diagnostics, Event};
use openagentd_cloud::link::{DownReason, Link, LinkDeps, LinkError, LinkState, Poke, Route, Target};
use openagentd_cloud::names;
use openagentd_cloud::recovery;
use openagentd_cloud::relay::{self, TunnelEnd};
use openagentd_cloud::roster;
use openagentd_cloud::store::Identity;
use serde::Serialize;
use zeroize::Zeroizing;

use crate::cloud_bridge::{app_origin, Bridge, Io, Opener};

// ---- Key storage ---------------------------------------------------------

trait PhoneKeys: Send + Sync {
    /// The stored identity. On iOS its signing seed is kept apart (empty).
    fn load(&self) -> Result<Option<Identity>, String>;
    /// Stores a full identity (signing seed included).
    fn save(&self, id: &Identity) -> Result<(), String>;
    /// Stores a changed roster or account state; keys are unchanged.
    fn update(&self, id: &Identity) -> Result<(), String>;
    /// The signing seed. On iOS this asks for Face ID or the passcode.
    fn unlock_sign(&self, reason: &str) -> Result<Zeroizing<String>, String>;
    fn clear(&self) -> Result<(), String>;
}

#[cfg(target_os = "ios")]
mod ios_keys {
    use super::*;
    use std::ffi::{c_char, CStr, CString};

    extern "C" {
        fn openagentd_keychain_set(item: i32, value: *const c_char) -> i32;
        fn openagentd_keychain_get(item: i32, reason: *const c_char, out: *mut *mut c_char) -> i32;
        fn openagentd_keychain_free(p: *mut c_char);
        fn openagentd_keychain_delete(item: i32) -> i32;
    }

    const IDENTITY: i32 = 0;
    const BOX: i32 = 1;
    const SIGN: i32 = 2;

    fn set(item: i32, value: &str) -> Result<(), String> {
        let c = Zeroizing::new(
            CString::new(value)
                .map_err(|_| "bad key text".to_string())?
                .into_bytes_with_nul(),
        );
        match unsafe { openagentd_keychain_set(item, c.as_ptr() as *const c_char) } {
            0 => Ok(()),
            s => Err(format!("The Keychain refused the account keys ({s}).")),
        }
    }

    fn get(item: i32, reason: &str) -> Result<Option<Zeroizing<String>>, String> {
        let reason = CString::new(reason).unwrap_or_default();
        let mut out: *mut c_char = std::ptr::null_mut();
        let status = unsafe { openagentd_keychain_get(item, reason.as_ptr(), &mut out) };
        match status {
            0 if !out.is_null() => {
                let text = Zeroizing::new(
                    unsafe { CStr::from_ptr(out) }
                        .to_string_lossy()
                        .into_owned(),
                );
                unsafe { openagentd_keychain_free(out) };
                Ok(Some(text))
            }
            -25300 => Ok(None),
            -128 => Err("Cancelled.".to_string()),
            s => Err(format!(
                "The Keychain could not read the account keys ({s})."
            )),
        }
    }

    pub struct Keychain;

    impl PhoneKeys for Keychain {
        fn load(&self) -> Result<Option<Identity>, String> {
            match get(IDENTITY, "")? {
                Some(text) => Identity::from_secret(&text)
                    .map(Some)
                    .map_err(|e| e.to_string()),
                None => Ok(None),
            }
        }
        fn save(&self, id: &Identity) -> Result<(), String> {
            let mut id = id.clone();
            let sign = id.split_sign();
            set(SIGN, &sign)?;
            set(BOX, &id.r#box)?;
            set(IDENTITY, &id.to_secret())
        }
        fn update(&self, id: &Identity) -> Result<(), String> {
            let mut id = id.clone();
            let _ = id.split_sign();
            set(IDENTITY, &id.to_secret())
        }
        fn unlock_sign(&self, reason: &str) -> Result<Zeroizing<String>, String> {
            get(SIGN, reason)?.ok_or_else(|| SIGN_KEY_GONE.to_string())
        }
        fn clear(&self) -> Result<(), String> {
            for item in [SIGN, BOX, IDENTITY] {
                unsafe { openagentd_keychain_delete(item) };
            }
            Ok(())
        }
    }
}

#[cfg(any(target_os = "android", test))]
#[path = "cloud_android.rs"]
mod android_keys;

#[path = "cloud_restore.rs"]
mod restore;

#[cfg(not(any(target_os = "ios", target_os = "android")))]
struct FileKeys(openagentd_cloud::store::FileStore);

/// The signing key is not in the Keychain. iOS deletes it when the
/// passcode is turned off (`kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly`),
/// and it does not come back with a new passcode.
#[cfg(not(target_os = "android"))]
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
const SIGN_KEY_GONE: &str = "This iPhone can't add devices any more: its key was removed when the passcode was turned off. Use another phone that can add devices.";
/// Android permanently invalidates a key that needs the user when the
/// screen lock is turned off; a new screen lock does not bring it back.
#[cfg(target_os = "android")]
const SIGN_KEY_GONE: &str = "This phone can't add devices any more: its key was removed when the screen lock was turned off. Use another phone that can add devices.";

/// Tests: the next `unlock_sign` fails as if the person cancelled Face ID.
#[cfg(all(test, not(any(target_os = "ios", target_os = "android"))))]
pub(crate) static CANCEL_NEXT_UNLOCK: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(not(any(target_os = "ios", target_os = "android")))]
impl PhoneKeys for FileKeys {
    fn load(&self) -> Result<Option<Identity>, String> {
        openagentd_cloud::store::load(&self.0).map_err(|e| e.to_string())
    }
    fn save(&self, id: &Identity) -> Result<(), String> {
        openagentd_cloud::store::save(&self.0, id).map_err(|e| e.to_string())
    }
    /// Keys never change here: the stored signing seed is kept whatever
    /// `id` holds (in memory the member may hold a stand-in, see
    /// `Identity::keys_without_sign`).
    fn update(&self, id: &Identity) -> Result<(), String> {
        let mut next = id.clone();
        let stored = self.load()?.ok_or("Not signed in.")?;
        next.sign = stored.sign.clone();
        self.save(&next)
    }
    fn unlock_sign(&self, _reason: &str) -> Result<Zeroizing<String>, String> {
        #[cfg(test)]
        if CANCEL_NEXT_UNLOCK.swap(false, std::sync::atomic::Ordering::SeqCst) {
            return Err("Cancelled.".to_string());
        }
        let id = self.load()?.ok_or("Not signed in.")?;
        Ok(Zeroizing::new(id.sign.clone()))
    }
    fn clear(&self) -> Result<(), String> {
        use openagentd_cloud::store::SecretStore;
        self.0.clear().map_err(|e| e.to_string())
    }
}

// ---- State ---------------------------------------------------------------

/// Why the phone is a guest again, or an attempt ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Notice {
    Denied,
    Expired,
    Revoked,
    Deleted,
    JoinEnded,
    CommitMismatch,
    /// The cloud's answer did not match the invitation's `confirm`.
    ConfirmMismatch,
    /// Scan to add: the person picked a number the other phone did not show.
    WrongNumber,
    /// The scanned or pasted text is not an invitation link.
    InviteInvalid,
    SignedOut,
    /// Too many requests from this network; `retry_after` says how long to wait.
    RateLimited,
    /// The account has 3 devices waiting to join already.
    TooManyPending,
    /// The account has the most devices it may have (10).
    DeviceLimit,
    /// This device is already in the account or waiting to join.
    DeviceExists,
    /// The account waits to be deleted.
    AccountClosing,
    /// The cloud cannot serve the account for now.
    AccountUnavailable,
    /// No answer from the cloud.
    Unreachable,
    /// Recovery: the code typed is not this account's recovery code.
    WrongRecoveryCode,
    Failed,
}

/// What the phone's Settings → Account shows (the plan's state machine).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Status {
    /// `supported`: false where this build cannot keep account keys, and
    /// then `unsupported` says why (Android: too old, or no secure hardware).
    Guest {
        notice: Option<Notice>,
        supported: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        unsupported: Option<&'static str>,
        /// Seconds to wait before trying again (`rate_limited`).
        #[serde(skip_serializing_if = "Option::is_none")]
        retry_after: Option<u64>,
    },
    SigningIn {
        user_code: String,
        url: String,
        /// The page for the system's sign-in window (`cloud_open_sign_in`).
        #[serde(skip_serializing_if = "Option::is_none")]
        return_url: Option<String>,
        fingerprint: String,
        expires_in: u64,
        /// True while this sign-in ends in recovery with the recovery
        /// code (`cloud_recover`) rather than in joining.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        recovering: bool,
        /// The scan-to-add QR code's content (spec 4.3.1), for a sign-in
        /// that is not a recovery. A bearer secret until it is used: shown
        /// on this step only, never logged.
        #[serde(skip_serializing_if = "Option::is_none")]
        add_link: Option<String>,
    },
    /// A new account: show the recovery code once, then ask for two groups.
    Recovery {
        code: String,
        check: [usize; 2],
    },
    /// Joining an account another phone approves.
    Joining {
        fingerprint: String,
        code: Option<String>,
    },
    /// Claimed an invitation; the other phone adds this one once the
    /// person compares the fingerprint and kind.
    Invited {
        fingerprint: String,
        kind: Option<String>,
    },
    /// Scan to add: another phone scanned this device's code; the person
    /// taps Add there.
    Scanned {
        fingerprint: String,
    },
    /// Scan to add: the other phone added this device. The person picks the
    /// number it shows among `choices` (`cloud_pick_number`) within two
    /// minutes; until then nothing is stored.
    Confirming {
        choices: [String; 3],
    },
    Connected {
        fingerprint: String,
        signer: bool,
        /// True after this phone recovered the account, until
        /// `cloud_recovered_ack` or the app restarts: the page tells the
        /// person that every other device was signed out.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        recovered: bool,
    },
    Closing {
        fingerprint: String,
        deletes_at: Option<u64>,
    },
    Unavailable {
        fingerprint: String,
    },
}

struct Genesis {
    member: Member,
    session: Session,
    draft: GenesisDraft,
}

struct Phone {
    keys: Box<dyn PhoneKeys>,
    status: Mutex<Status>,
    /// The account, once signed in. Held across network calls.
    member: tokio::sync::Mutex<Option<Member>>,
    sign_in: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    /// Scan to add: where the number the person picks goes.
    number: Mutex<Option<tokio::sync::oneshot::Sender<String>>>,
    genesis: Mutex<Option<Genesis>>,
    approvals: tokio::sync::Mutex<HashMap<String, Approval>>,
    /// The one open invitation, while the Add a device sheet shows it.
    invite: tokio::sync::Mutex<Option<flows::Invite>>,
    /// Cancels an offer still in flight when the sheet closes or another scan starts.
    invite_generation: std::sync::atomic::AtomicU64,
    /// This phone recovered the account in this app run and the page has
    /// not acknowledged it yet (`Status::Connected.recovered`).
    recovered: std::sync::atomic::AtomicBool,
    /// Whether the account stored on this phone has been read since the
    /// app started (`cloud_restore.rs`).
    restored: tokio::sync::watch::Sender<bool>,
    /// Relay links and their bridges, by computer device id.
    links: tokio::sync::Mutex<HashMap<String, AccountLink>>,
    /// Where each computer may be reached directly (spec 5.5), by device
    /// id and network; kept in `cloud/direct.json`. Never filled from a
    /// saved server.
    addresses: Mutex<AddressBook>,
    /// Each computer's bridge port, kept in `cloud/bridges.json`, so its
    /// origin stays the same across launches.
    bridge_ports: Mutex<HashMap<String, u16>>,
    /// Where those two files live.
    data_dir: std::path::PathBuf,
    /// What a link needs to connect, copied from the member whenever its
    /// roster changes, so no link waits on `member` (held across network
    /// calls, up to minutes while an approval waits).
    relay: Mutex<Option<RelayContext>>,
    /// The one HTTP/1.1 client for relay sockets: its TLS sessions resume.
    http1: reqwest::Client,
    /// Held per computer while its bridge opens, so two opens at once
    /// share one (and a slow computer doesn't hold up the others).
    opening: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// Bridge origin → its key (for `secure_get_access_key`) and the
    /// computer it reaches (for the backend status).
    bridge_keys: Mutex<HashMap<String, BridgeEntry>>,
    /// Each computer's bridge key for this app run, by device id: a bridge
    /// that starts again keeps the key the page holds. Memory only;
    /// forgotten with the account or the computer.
    bridge_secrets: Mutex<HashMap<String, Zeroizing<String>>>,
    /// The kind the cloud last reported for each device, for labels.
    kinds: Mutex<HashMap<String, Option<String>>>,
    /// The last connection events, for "Copy diagnostics" (no secrets).
    diag: Diagnostics,
}

struct BridgeEntry {
    key: String,
    device_id: String,
}

/// The account computer an account bridge reaches, as the shell knows it:
/// enough for the web UI to name it like its row under "Your computers".
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AccountDevice {
    pub device_id: String,
    pub fingerprint: String,
    /// "macos", … when the cloud said (a label, never a check).
    pub kind: Option<String>,
}

/// A phone only opens sessions: it has no host to serve (spec 3.4).
const PHONE_ROLES: Roles = Roles::CLIENT;

/// A fresh identity's cloud, asking for the phone's roles.
fn new_cloud() -> (Cloud, String) {
    let keys = DeviceKeys::generate();
    let fingerprint = keys.fingerprint();
    let mut cloud = Cloud::new(http(), Endpoints::current(), keys, None);
    cloud.roles = PHONE_ROLES;
    (cloud, fingerprint)
}

/// A computer's relay link and the loopback bridge in front of it.
struct AccountLink {
    link: Link,
    bridge: Bridge,
}

/// The member's relay client and the box keys of the account's servers,
/// from its verified roster.
struct RelayContext {
    cloud: Arc<Cloud>,
    client: bool,
    servers: HashMap<String, [u8; 32]>,
}

static PHONE: OnceLock<Phone> = OnceLock::new();

/// Why this build or phone can never hold an account's keys, if it
/// cannot (Android: older than Android 11, or a Keystore without secure
/// hardware in a release build). The account controls then show this line.
fn unsupported_reason() -> Option<&'static str> {
    #[cfg(target_os = "android")]
    return android_keys::unsupported();
    #[cfg(not(target_os = "android"))]
    None
}

fn supported() -> bool {
    unsupported_reason().is_none()
}

/// Why this device cannot hold an account's keys now, if it cannot: the
/// signing key needs a passcode or screen lock (iOS Keychain
/// `.userPresence`, only while a passcode is set; an Android Keystore key
/// that needs the user), so a phone without one is told before it signs in
/// rather than after the recovery code.
fn keys_unavailable() -> Option<String> {
    if let Some(why) = unsupported_reason() {
        return Some(why.into());
    }
    #[cfg(target_os = "android")]
    if android_keys::no_screen_lock() {
        return Some(NO_PASSCODE.into());
    }
    #[cfg(target_os = "ios")]
    {
        extern "C" {
            fn openagentd_device_has_passcode() -> bool;
        }
        if !unsafe { openagentd_device_has_passcode() } {
            return Some(NO_PASSCODE.into());
        }
    }
    None
}

/// Shown when a phone without a passcode tries to sign in or join.
#[cfg(not(target_os = "android"))]
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
const NO_PASSCODE: &str = "Set a passcode on this iPhone to use an OpenAgentd account. It protects the key that adds and removes devices.";
/// Shown when a phone without a screen lock tries to sign in or join.
#[cfg(target_os = "android")]
const NO_PASSCODE: &str = "Set a screen lock on this phone to use an OpenAgentd account. It protects the key that adds and removes devices.";

/// Called once at startup with the app's data directory. On Android the
/// account keys go through the shell plugin's Keystore store.
pub fn init(
    data_dir: std::path::PathBuf,
    #[cfg(target_os = "android")] shell: tauri_plugin_openagentd_android::AndroidShell<tauri::Wry>,
) {
    #[cfg(target_os = "ios")]
    let keys: Box<dyn PhoneKeys> = Box::new(ios_keys::Keychain);
    #[cfg(all(target_os = "android", debug_assertions))]
    android_keys::load_dev_env(&data_dir);
    #[cfg(target_os = "android")]
    crate::sign_in_window::init(shell.clone());
    #[cfg(target_os = "android")]
    let keys: Box<dyn PhoneKeys> = android_keys::install(shell);
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    let keys: Box<dyn PhoneKeys> = Box::new(FileKeys(openagentd_cloud::store::FileStore::new(
        data_dir.join("cloud").join("identity.json"),
    )));
    let phone = Phone {
        keys,
        status: Mutex::new(guest(None)),
        member: tokio::sync::Mutex::new(None),
        sign_in: Mutex::new(None),
        number: Mutex::new(None),
        genesis: Mutex::new(None),
        approvals: tokio::sync::Mutex::new(HashMap::new()),
        invite: tokio::sync::Mutex::new(None),
        invite_generation: std::sync::atomic::AtomicU64::new(0),
        recovered: std::sync::atomic::AtomicBool::new(false),
        restored: tokio::sync::watch::Sender::new(false),
        links: tokio::sync::Mutex::new(HashMap::new()),
        addresses: Mutex::new(read_json(&data_dir.join("cloud").join("direct.json"))),
        bridge_ports: Mutex::new(read_json(&data_dir.join("cloud").join("bridges.json"))),
        data_dir: data_dir.clone(),
        relay: Mutex::new(None),
        http1: relay::http1_client(),
        opening: Mutex::new(HashMap::new()),
        bridge_keys: Mutex::new(HashMap::new()),
        bridge_secrets: Mutex::new(HashMap::new()),
        kinds: Mutex::new(HashMap::new()),
        diag: Diagnostics::default(),
    };
    if PHONE.set(phone).is_err() {
        return;
    }
    tauri::async_runtime::spawn(restore::run());
}

fn phone() -> Result<&'static Phone, String> {
    PHONE
        .get()
        .ok_or_else(|| "Accounts are not available in this build.".to_string())
}

fn set_status(s: Status) {
    if let Some(p) = PHONE.get() {
        *p.status.lock().expect("cloud status") = s;
    }
}

/// Whether this phone recovered the account and the page has not been told.
fn set_recovered(on: bool) {
    if let Some(p) = PHONE.get() {
        p.recovered.store(on, std::sync::atomic::Ordering::SeqCst);
    }
}

fn status() -> Status {
    PHONE
        .get()
        .map(|p| p.status.lock().expect("cloud status").clone())
        .unwrap_or(Status::Guest {
            notice: None,
            supported: false,
            unsupported: None,
            retry_after: None,
        })
}

fn guest(notice: Option<Notice>) -> Status {
    Status::Guest {
        notice,
        supported: supported(),
        unsupported: unsupported_reason(),
        retry_after: None,
    }
}

/// Back to guest after a sign-in or join that ended with `e`.
fn guest_after(e: &FlowError) -> Status {
    Status::Guest {
        notice: Some(notice_of(e)),
        supported: supported(),
        unsupported: unsupported_reason(),
        retry_after: retry_after(e),
    }
}

fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(30))
        .build()
        .unwrap_or_default()
}

/// The bridge key for a bridge origin (the web UI's access key for it).
pub fn bridge_key(origin: &str) -> Option<String> {
    PHONE
        .get()?
        .bridge_keys
        .lock()
        .ok()?
        .get(origin.trim_end_matches('/'))
        .map(|b| b.key.clone())
}

/// The account computer behind `origin`, when it is an open bridge.
pub fn account_device(origin: &str) -> Option<AccountDevice> {
    let p = PHONE.get()?;
    let bridges = p.bridge_keys.lock().ok()?;
    let kinds = p.kinds.lock().ok()?;
    account_device_in(&bridges, &kinds, origin)
}

fn account_device_in(
    bridges: &HashMap<String, BridgeEntry>,
    kinds: &HashMap<String, Option<String>>,
    origin: &str,
) -> Option<AccountDevice> {
    let entry = bridges.get(origin.trim_end_matches('/'))?;
    Some(AccountDevice {
        device_id: entry.device_id.clone(),
        fingerprint: keys::fingerprint(&entry.device_id).unwrap_or_default(),
        kind: kinds.get(&entry.device_id).cloned().flatten(),
    })
}

fn connected_status(member: &Member) -> Status {
    Status::Connected {
        fingerprint: member.cloud.keys.fingerprint(),
        signer: member.is_signer(),
        recovered: PHONE
            .get()
            .is_some_and(|p| p.recovered.load(std::sync::atomic::Ordering::SeqCst)),
    }
}

fn identity_of(member: &Member) -> Identity {
    let mut id = Identity::new(&member.cloud.keys);
    id.account_id = member.cloud.account_id.clone();
    id.roster = member.roster.as_ref().map(|r| r.blob.clone());
    id
}

/// What the Notification Service Extension needs to open letters: the
/// account, this phone's id, and the public box keys of the other devices
/// in the verified roster. Not secret.
fn push_context(member: &Member) -> Option<serde_json::Value> {
    let me = member.cloud.device_id();
    let r = member.roster.as_ref()?;
    let senders: serde_json::Map<String, serde_json::Value> = r
        .body
        .devices
        .iter()
        .filter(|d| d.id != me)
        .map(|d| (d.id.clone(), serde_json::Value::String(d.r#box.clone())))
        .collect();
    Some(serde_json::json!({ "account_id": member.account_id()?, "me": me, "senders": senders }))
}

/// Copies what links need from `member` (`None`: signed out). The relay
/// client is a separate one for the same device, so its token is shared
/// by every link and dropped with the account.
fn publish_relay(member: Option<&Member>) {
    let Some(p) = PHONE.get() else { return };
    let mut slot = p.relay.lock().expect("relay context");
    let old = slot.take();
    *slot = member.map(|m| {
        let servers = m
            .roster
            .as_ref()
            .map(|r| {
                r.body
                    .servers()
                    .map(|d| (d.id.clone(), d.box_key()))
                    .collect()
            })
            .unwrap_or_default();
        // Keep the client (and its token) while the account is the same.
        let cloud = match old {
            Some(old)
                if old.cloud.device_id() == m.cloud.device_id()
                    && old.cloud.account_id == m.cloud.account_id =>
            {
                old.cloud
            }
            _ => Arc::new(Cloud::new(
                http(),
                m.cloud.endpoints.clone(),
                m.cloud.keys.clone(),
                m.cloud.account_id.clone(),
            )
            // The cloud stores this only for servers; a phone's is ignored.
            .with_app_version(env!("CARGO_PKG_VERSION"))),
        };
        RelayContext {
            cloud,
            client: m.is_client(),
            servers,
        }
    });
    // Addresses only for computers still in the account (none signed out;
    // a member without a verified roster yet changes nothing).
    if member.is_some_and(|m| m.roster.is_none()) {
        return;
    }
    let keep: Vec<String> = slot.as_ref().map(|c| c.servers.keys().cloned().collect()).unwrap_or_default();
    drop(slot);
    let mut book = p.addresses.lock().expect("addresses");
    let before = book.clone();
    book.retain(|d| keep.iter().any(|k| k == d));
    if *book != before {
        write_json(&p.data_dir.join("cloud").join("direct.json"), &*book);
    }
}

/// Shares the push context with the extension (`None`: remove it), and
/// the relay context with the links.
fn publish_push_context(member: Option<&Member>) {
    publish_relay(member);
    #[cfg(target_os = "ios")]
    {
        extern "C" {
            fn openagentd_cloud_push_context(json: *const std::ffi::c_char) -> bool;
        }
        let text = member
            .and_then(push_context)
            .and_then(|v| std::ffi::CString::new(v.to_string()).ok());
        unsafe {
            openagentd_cloud_push_context(text.as_ref().map_or(std::ptr::null(), |c| c.as_ptr()))
        };
    }
    // The push service opens letters with it (`push_android.rs`).
    #[cfg(target_os = "android")]
    android_keys::set_push_context(member.and_then(push_context));
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    let _ = member.map(push_context);
}

/// Applies an account problem. `Err` carries the message to show.
pub(crate) async fn on_problem(problem: AccountProblem) -> String {
    let Ok(p) = phone() else { return String::new() };
    let fingerprint = match status() {
        Status::Connected { fingerprint, .. }
        | Status::Closing { fingerprint, .. }
        | Status::Unavailable { fingerprint } => fingerprint,
        _ => String::new(),
    };
    match problem {
        AccountProblem::Closing { deletes_at } => {
            close_links().await;
            set_status(Status::Closing {
                fingerprint,
                deletes_at,
            });
            "Account scheduled for deletion. Remote control is paused; servers on your network still work.".into()
        }
        AccountProblem::Unavailable => {
            close_links().await;
            set_status(Status::Unavailable { fingerprint });
            "Account unavailable. Remote control is paused; servers on your network still work."
                .into()
        }
        AccountProblem::RemovalSignal => {
            // Unsigned (a 4001 close, a refused relay token): close the
            // relay sessions, then ask with one signed roster fetch. Only a
            // signed answer erases the keys.
            close_links().await;
            let removal = {
                let mut guard = p.member.lock().await;
                let Some(m) = guard.as_mut() else {
                    return String::new();
                };
                let removal = m.confirm_removal().await;
                if matches!(&removal, flows::Removal::NotRemoved(s) if s.changed) {
                    let _ = p.keys.update(&identity_of(m));
                    publish_push_context(Some(m));
                }
                removal
            };
            match removal {
                flows::Removal::Removed => erase(AccountProblem::Revoked).await,
                flows::Removal::NotRemoved(_) => {
                    "This computer cannot be reached through your account right now.".into()
                }
                // Another account problem (closing, unavailable, deleted).
                flows::Removal::Unsure(FlowError::Problem(q))
                    if q != AccountProblem::RemovalSignal =>
                {
                    Box::pin(on_problem(q)).await
                }
                flows::Removal::Unsure(_) => {
                    "This computer cannot be reached through your account right now.".into()
                }
            }
        }
        AccountProblem::Deleted | AccountProblem::Revoked => erase(problem).await,
    }
}

/// Erases the account on this phone after a signed answer said it ended
/// (`Deleted`, or `Revoked`: `device_revoked` or a verified roster without
/// this phone).
async fn erase(problem: AccountProblem) -> String {
    let Ok(p) = phone() else { return String::new() };
    close_links().await;
    forget_bridge_secrets(None);
    *p.member.lock().await = None;
    let _ = p.keys.clear();
    set_recovered(false);
    publish_push_context(None);
    let notice = if problem == AccountProblem::Deleted {
        Notice::Deleted
    } else {
        Notice::Revoked
    };
    set_status(guest(Some(notice)));
    if problem == AccountProblem::Deleted {
        "Account deleted. This phone was signed out; servers on your network still work.".into()
    } else {
        "This phone was removed from your account. It was signed out; servers on your network still work.".into()
    }
}

async fn flow_error(e: FlowError) -> String {
    match e {
        FlowError::Problem(p) => on_problem(p).await,
        FlowError::NotSigner => CANT_ADD.into(),
        FlowError::JoinEnded => CODE_TIMED_OUT.into(),
        FlowError::NotInAccount => "That device is no longer in your account.".into(),
        FlowError::CommitMismatch => NOT_ADDED.into(),
        FlowError::InviteCompromised => {
            "Someone else has this invitation, so nobody was added. Show a new one.".into()
        }
        FlowError::ConfirmMismatch => {
            "Not added: the answer didn't match. Nothing was changed. Try again.".into()
        }
        FlowError::Roles => {
            "It can only get the uses it asked for, and needs at least one.".into()
        }
        FlowError::Roster(rule) => {
            format!("Your account's list of devices failed a check ({rule}). Nothing was changed.")
        }
        FlowError::Api(a) if refusal_message(&a).is_some() => {
            refusal_message(&a).unwrap_or_default()
        }
        FlowError::Api(a) if a.status == 0 => {
            "No connection to OpenAgentd. Check your network.".into()
        }
        FlowError::Api(a) => format!("OpenAgentd answered {} ({}).", a.status, a.code),
        other => other.to_string(),
    }
}

/// The one expiry wording, everywhere a code ran out.
pub const CODE_TIMED_OUT: &str = "This code timed out. Show a new one.";
/// A phone without the key that adds devices.
#[cfg(not(target_os = "android"))]
pub const CANT_ADD: &str = "This iPhone can't add devices. Add it from a device that can, or use your recovery code.";
#[cfg(target_os = "android")]
pub const CANT_ADD: &str = "This phone can't add devices. Add it from a device that can, or use your recovery code.";
/// The codes did not match: nothing was added. Calm on purpose; the person
/// most likely mistyped or started over.
pub const NOT_ADDED: &str = "Not added. Try again on the device you're adding.";

/// Syncs the roster; keeps the stored copy current.
async fn refresh() -> Result<(), String> {
    let p = phone()?;
    let mut guard = p.member.lock().await;
    let Some(member) = guard.as_mut() else {
        return Ok(());
    };
    match member.sync().await {
        Ok(sync) => {
            if sync.changed {
                let _ = p.keys.update(&identity_of(member));
                publish_push_context(Some(member));
                let removed = sync.removed;
                drop(guard);
                let mut links = p.links.lock().await;
                for d in removed {
                    if let Some(l) = links.remove(&d) {
                        l.link.close();
                        p.bridge_keys
                            .lock()
                            .expect("bridge keys")
                            .remove(&l.bridge.origin);
                    }
                    forget_bridge_secrets(Some(&d));
                }
                guard = p.member.lock().await;
            }
            if let Some(m) = guard.as_ref() {
                set_status(connected_status(m));
            }
            Ok(())
        }
        Err(e) => {
            drop(guard);
            Err(flow_error(e).await)
        }
    }
}

async fn close_links() {
    if let Ok(p) = phone() {
        let mut links = p.links.lock().await;
        for (_, link) in links.drain() {
            link.link.close();
            p.bridge_keys
                .lock()
                .expect("bridge keys")
                .remove(&link.bridge.origin);
        }
    }
}

// ---- Sign-in, genesis, joining -------------------------------------------

fn notice_of(e: &FlowError) -> Notice {
    match e {
        FlowError::Denied => Notice::Denied,
        FlowError::Expired | FlowError::TimedOut => Notice::Expired,
        FlowError::JoinEnded => Notice::JoinEnded,
        FlowError::CommitMismatch => Notice::CommitMismatch,
        FlowError::ConfirmMismatch => Notice::ConfirmMismatch,
        FlowError::WrongNumber => Notice::WrongNumber,
        FlowError::WrongRecoveryCode => Notice::WrongRecoveryCode,
        FlowError::Protocol(openagentd_cloud::Error::Invite) => Notice::InviteInvalid,
        FlowError::Problem(AccountProblem::Deleted) => Notice::Deleted,
        FlowError::Problem(AccountProblem::Closing { .. }) => Notice::AccountClosing,
        FlowError::Problem(AccountProblem::Unavailable) => Notice::AccountUnavailable,
        FlowError::Api(a) => match a.refusal() {
            Some(Refusal::RateLimited { .. }) => Notice::RateLimited,
            Some(Refusal::TooManyPending) => Notice::TooManyPending,
            Some(Refusal::DeviceLimit) => Notice::DeviceLimit,
            Some(Refusal::DeviceExists) => Notice::DeviceExists,
            Some(Refusal::Unreachable) => Notice::Unreachable,
            None => Notice::Failed,
        },
        _ => Notice::Failed,
    }
}

/// Seconds the cloud asked to wait (`rate_limited`), for the notice.
fn retry_after(e: &FlowError) -> Option<u64> {
    match e {
        FlowError::Api(a) => match a.refusal() {
            Some(Refusal::RateLimited { retry_after }) => retry_after,
            _ => None,
        },
        _ => None,
    }
}

/// What a refusal says on the phone's sheets (approving, adding). No em
/// or en dashes.
fn refusal_message(a: &openagentd_cloud::api::ApiError) -> Option<String> {
    Some(match a.refusal()? {
        Refusal::RateLimited { .. } => {
            "OpenAgentd is getting too many requests from this network. Try again in a few minutes."
                .into()
        }
        Refusal::TooManyPending => "3 devices are already waiting to join; wait a few minutes or turn them down on a phone that can add devices.".into(),
        Refusal::DeviceLimit => "Your account has 10 devices; remove one first.".into(),
        Refusal::DeviceExists => {
            "This device is already in your account or waiting to join.".into()
        }
        Refusal::Unreachable => "No connection to OpenAgentd. Check your network.".into(),
    })
}

/// Ends once a started sign-in or join has set its first state. The commands
/// wait for it: the page polls only a state that waits, never a `Guest`.
type First = tokio::sync::oneshot::Receiver<()>;

/// Joins with an invitation another phone shows (scanned or pasted). The
/// link is a bearer secret: it is dropped once claimed.
fn spawn_join(link: Zeroizing<String>) -> First {
    let (known, first) = tokio::sync::oneshot::channel::<()>();
    let task = tauri::async_runtime::spawn(async move {
        let (cloud, fingerprint) = new_cloud();
        let mut member = Member::new(cloud, None);
        let end = |e: FlowError| set_status(guest_after(&e));
        let claim = match flows::claim_invite(&mut member, &link).await {
            Ok(c) => c,
            Err(e) => return end(e),
        };
        drop(link);
        // Withdrawn unless this phone ends up in the account (also when
        // the sheet closes and this task is aborted).
        let withdraw = Withdraw::arm(&member.cloud, &claim.enrollment_id);
        set_status(Status::Invited {
            fingerprint,
            kind: openagentd_cloud::api::this_kind().map(String::from),
        });
        drop(known);
        if let Err(e) = flows::await_invited(&mut member, claim, Pace::default()).await {
            withdraw.now().await;
            return end(e);
        }
        withdraw.keep();
        if let Err(e) = finish(member).await {
            eprintln!("cloud: could not store the account keys: {e}");
            set_status(guest(Some(Notice::Failed)));
        }
    });
    if let Ok(p) = phone() {
        if let Some(old) = p.sign_in.lock().expect("sign-in").replace(task) {
            old.abort();
        }
    }
    first
}

/// Joins with an invitation link (the default way for a second phone).
#[tauri::command]
pub async fn cloud_join_invite(link: String) -> Result<Status, String> {
    let link = Zeroizing::new(link);
    if let Some(why) = keys_unavailable() {
        return Err(why);
    }
    phone()?;
    if link.len() > 512 || openagentd_cloud::invite::parse_link(&link).is_err() {
        return Err("That is not an invitation link. Scan or copy it again.".into());
    }
    match status() {
        Status::Guest { .. } => {
            let _ = spawn_join(link).await;
            Ok(status())
        }
        s => Ok(s),
    }
}

/// Signs in through the browser. `recover`: the account's recovery code;
/// the phone then takes the account over with it instead of joining (every
/// other device is signed out). The code stays in this task and is wiped
/// with it; it is never logged.
fn spawn_sign_in(recover: Option<Zeroizing<String>>) -> First {
    let (known, first) = tokio::sync::oneshot::channel::<()>();
    let task = tauri::async_runtime::spawn(async move {
        let (cloud, fingerprint) = new_cloud();
        let end = |e: FlowError| set_status(guest_after(&e));
        let code = match cloud.device_code().await {
            Ok(c) => c,
            Err(e) => return end(e.into()),
        };
        // Not a recovery: the same code also shows as a QR code another
        // phone of the account scans (spec 4.3.1). A recovery shows none:
        // the person is here because no such phone is left.
        let scan = recover.is_none().then(|| flows::scan_code(&cloud, &code));
        let (back, return_url) = crate::sign_in_window::way_back(&cloud, &code).await;
        set_status(Status::SigningIn {
            user_code: code.user_code.clone(),
            url: code.url.clone(),
            return_url,
            fingerprint: fingerprint.clone(),
            expires_in: code.expires_in,
            recovering: recover.is_some(),
            add_link: scan.as_ref().map(|s| s.link().to_string()),
        });
        drop(known);
        let session = match &scan {
            None => flows::wait_for_session_at(&cloud, &code, back).await,
            Some(scan) => match flows::wait_for_sign_in_at(&cloud, &code, back).await {
                Ok(SignIn::Session(s)) => Ok(s),
                Ok(SignIn::Offered(offer)) => {
                    return join_scanned(cloud, scan, offer, fingerprint).await;
                }
                Err(e) => Err(e),
            },
        };
        drop(scan);
        let session = match session {
            Ok(s) => s,
            Err(e) => return end(e),
        };
        let mut member = Member::new(cloud, None);
        let recovering = recover.is_some();
        let outcome = match &recover {
            Some(code) => flows::recover(&mut member, &session, code)
                .await
                .map(|_| ()),
            // A request that does not end in joining is withdrawn (also
            // when the sheet closes and this task is aborted).
            None => flows::join_with_code(&mut member, &session, Pace::default(), |step| {
                set_status(Status::Joining {
                    fingerprint: fingerprint.clone(),
                    code: match step {
                        JoinStep::Requested => None,
                        JoinStep::Code(c) => Some(c.to_string()),
                    },
                })
            })
            .await
            .map(|_| ()),
        };
        drop(recover);
        match outcome {
            Ok(()) => {}
            Err(FlowError::EmptyAccount) => {
                // This phone sets the account up: show the recovery code first.
                let draft = GenesisDraft::new();
                let (a, b) = draft.check_groups();
                set_status(Status::Recovery {
                    code: draft.code.to_string(),
                    check: [a, b],
                });
                if let Ok(p) = phone() {
                    *p.genesis.lock().expect("genesis") = Some(Genesis {
                        member,
                        session,
                        draft,
                    });
                }
                return;
            }
            Err(e) => return end(e),
        }
        if recovering {
            set_recovered(true);
        }
        if let Err(e) = finish(member).await {
            eprintln!("cloud: could not store the account keys: {e}");
            set_recovered(false);
            set_status(guest(Some(Notice::Failed)));
        }
    });
    if let Ok(p) = phone() {
        if let Some(old) = p.sign_in.lock().expect("sign-in").replace(task) {
            old.abort();
        }
    }
    first
}

/// Scan to add on this device (spec 4.3.1): another phone scanned its code
/// and offered an invitation. Claim it, wait until that phone adds this one,
/// then keep the account only if the person picks the number it shows.
/// Until then nothing is stored and no link starts; a wrong pick, Cancel
/// (the task is aborted) or two minutes without a pick leave the account,
/// and the keys go with the dropped member.
async fn join_scanned(cloud: Cloud, scan: &ScanCode, offer: Offer, fingerprint: String) {
    let end = |e: FlowError| set_status(guest_after(&e));
    let mut member = Member::new(cloud, None);
    let claim = match flows::claim_offer(&mut member, scan, offer).await {
        Ok(c) => c,
        Err(e) => return end(e),
    };
    let withdraw = Withdraw::scanned(&member.cloud, &claim.enrollment_id);
    set_status(Status::Scanned { fingerprint });
    let scanned = match flows::await_scanned(&mut member, claim, Pace::default()).await {
        Ok(s) => {
            withdraw.keep();
            s
        }
        Err(e) => {
            withdraw.now().await;
            return end(e);
        }
    };
    let leave = Withdraw::leave(&member.cloud);
    let (pick, picked) = tokio::sync::oneshot::channel();
    if let Ok(p) = phone() {
        *p.number.lock().expect("number") = Some(pick);
    }
    set_status(Status::Confirming {
        choices: openagentd_cloud::invite::number_choices(&scanned.number),
    });
    let answer = tokio::time::timeout(flows::NUMBER_TIMEOUT, picked).await;
    if let Ok(p) = phone() {
        p.number.lock().expect("number").take();
    }
    let outcome = match answer {
        Ok(Ok(n)) if n.trim() == scanned.number => Ok(()),
        Ok(Ok(_)) => Err(FlowError::WrongNumber),
        // No pick in two minutes: not added, like a cancel.
        Ok(Err(_)) | Err(_) => Err(FlowError::JoinEnded),
    };
    if let Err(e) = outcome {
        leave.now().await;
        return end(e);
    }
    leave.keep();
    if let Err(e) = finish(member).await {
        eprintln!("cloud: could not store the account keys: {e}");
        set_status(guest(Some(Notice::Failed)));
    }
}

/// Scan to add: the number the person picked on this device. One answer
/// only: a wrong one leaves the account. Answers the status once the join
/// has settled (connected, or guest with `wrong_number`).
#[tauri::command]
pub async fn cloud_pick_number(number: String) -> Result<Status, String> {
    let p = phone()?;
    let pick = p
        .number
        .lock()
        .expect("number")
        .take()
        .ok_or("No number to pick. Show a new code.")?;
    let _ = pick.send(number);
    // Storing the keys (or leaving) takes a moment; the page then shows
    // the result without waiting for its next poll.
    for _ in 0..200 {
        if !matches!(status(), Status::Confirming { .. }) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    Ok(status())
}

/// Stores the keys of a member that just joined or set up the account.
///
/// The phone's own name in the account stays unset: iOS does not give an
/// app the device's name, so it is not guessed (the person may name this
/// phone from Settings → Account, `cloud_rename_device`).
async fn finish(member: Member) -> Result<(), String> {
    let p = phone()?;
    let id = identity_of(&member);
    tauri::async_runtime::spawn_blocking(move || phone().and_then(|p| p.keys.save(&id)))
        .await
        .map_err(|e| e.to_string())??;
    set_status(connected_status(&member));
    publish_push_context(Some(&member));
    *p.member.lock().await = Some(member);
    Ok(())
}

#[tauri::command]
pub async fn cloud_status() -> Status {
    restore::finished(restore::WAIT).await;
    // A screen lock set or removed while the app was away counts at once.
    #[cfg(target_os = "android")]
    android_keys::refresh();
    status()
}

#[tauri::command]
pub async fn cloud_sign_in() -> Result<Status, String> {
    if let Some(why) = keys_unavailable() {
        return Err(why);
    }
    phone()?;
    match status() {
        Status::Guest { .. } => {
            let _ = spawn_sign_in(None).await;
            Ok(status())
        }
        s => Ok(s),
    }
}

/// Signs in and takes the account over with its recovery code, for a person
/// who has no device that approves any more: this phone becomes the
/// account's only device and an approver, and every other device is signed
/// out. The code is checked for its shape first (nothing is sent for a
/// mistyped one) and is never logged. A wrong one ends as the guest notice
/// `wrong_recovery_code`.
#[tauri::command]
pub async fn cloud_recover(code: String) -> Result<Status, String> {
    let code = Zeroizing::new(code);
    if let Some(why) = keys_unavailable() {
        return Err(why);
    }
    phone()?;
    if code.len() > 256 || recovery::decode(&code).is_err() {
        return Err("That is not a recovery code. Check it and type it again.".into());
    }
    match status() {
        Status::Guest { .. } => {
            let _ = spawn_sign_in(Some(code)).await;
            Ok(status())
        }
        s => Ok(s),
    }
}

/// The page told the person about the recovery: `recovered` goes away.
#[tauri::command]
pub fn cloud_recovered_ack() -> Result<Status, String> {
    let p = phone()?;
    set_recovered(false);
    let mut slot = p.status.lock().expect("cloud status");
    if let Status::Connected { recovered, .. } = &mut *slot {
        *recovered = false;
    }
    Ok(slot.clone())
}

#[tauri::command]
pub fn cloud_cancel() -> Result<Status, String> {
    let p = phone()?;
    if let Some(h) = p.sign_in.lock().expect("sign-in").take() {
        h.abort();
    }
    // Aborting drops the scanned member: its armed leave goes out.
    p.number.lock().expect("number").take();
    p.genesis.lock().expect("genesis").take();
    if matches!(
        status(),
        Status::SigningIn { .. }
            | Status::Joining { .. }
            | Status::Invited { .. }
            | Status::Scanned { .. }
            | Status::Confirming { .. }
            | Status::Recovery { .. }
    ) {
        set_status(guest(None));
    }
    Ok(status())
}

/// The person typed two groups of the recovery code back: create the
/// account. The recovery key is wiped once its public half is registered.
#[tauri::command]
pub async fn cloud_confirm_recovery(first: String, second: String) -> Result<Status, String> {
    let p = phone()?;
    let Status::Recovery { check: [a, b], .. } = status() else {
        return Err("Nothing to confirm.".into());
    };
    let mut g = p
        .genesis
        .lock()
        .expect("genesis")
        .take()
        .ok_or("Sign in again to set up the account.")?;
    if !recovery::group_matches(&g.draft.code, a, &first)
        || !recovery::group_matches(&g.draft.code, b, &second)
    {
        let msg = format!("Those are not groups {a} and {b}. Check the code you saved.");
        *p.genesis.lock().expect("genesis") = Some(g);
        return Err(msg);
    }
    match flows::genesis(&mut g.member, &g.session, g.draft).await {
        Ok(_) => {
            finish(g.member).await?;
            Ok(status())
        }
        Err(e) => {
            set_status(guest(Some(Notice::Failed)));
            Err(flow_error(e).await)
        }
    }
}

// ---- Devices and approvals -----------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct DeviceRow {
    pub device_id: String,
    pub fingerprint: String,
    pub signer: bool,
    /// Its roles in the verified roster: other devices open sessions to a
    /// server; a client opens them.
    pub server: bool,
    pub client: bool,
    pub me: bool,
    /// "macos", "linux", "windows", "ios", "android" when the cloud says.
    pub kind: Option<String>,
    /// The name the account keeps for the device (plain text, never
    /// trusted); `None` when unnamed.
    pub name: Option<String>,
    /// For a server: whether its presence socket is open now (the cloud's
    /// relay usage view; a server it does not list is offline). `None` for
    /// other devices, or when the cloud could not say.
    pub online: Option<bool>,
}

/// The device list: the verified roster, less the devices the cloud lists as
/// departed (a device it does not list stays, and so does this one),
/// labelled with the cloud's kinds and names and its online flags (`online`:
/// `None` when that call failed or did not say).
fn device_rows(
    devices: &[roster::Device],
    me: &str,
    infos: &[DeviceInfo],
    online: Option<&HashMap<String, bool>>,
) -> Vec<DeviceRow> {
    let info = |id: &str| infos.iter().find(|i| i.device_id == id);
    devices
        .iter()
        .filter(|d| d.id == me || !info(&d.id).is_some_and(DeviceInfo::departed))
        .map(|d| DeviceRow {
            device_id: d.id.clone(),
            fingerprint: keys::fingerprint(&d.id).unwrap_or_default(),
            signer: d.signer,
            server: d.server,
            client: d.client,
            me: d.id == me,
            kind: info(&d.id).and_then(|i| i.kind.clone()),
            name: info(&d.id).and_then(|i| i.name.clone()),
            online: if d.server {
                online.map(|o| o.get(&d.id).copied().unwrap_or(false))
            } else {
                None
            },
        })
        .collect()
}

#[tauri::command]
pub async fn cloud_devices() -> Result<Vec<DeviceRow>, String> {
    refresh().await?;
    let p = phone()?;
    let mut guard = p.member.lock().await;
    let member = guard.as_mut().ok_or("Not signed in.")?;
    // A failed usage call never fails the list: the dots are only a hint.
    let (devices, usage) = tokio::join!(member.cloud.devices(), member.cloud.relay_usage());
    let infos = devices.unwrap_or_default();
    // The next roster this phone writes (an approval, an added or removed
    // device: each asks Face ID anyway) leaves departed devices out. The
    // phone never asks Face ID just for that; a computer that approves
    // drops them in the background.
    if !infos.is_empty() {
        member.note_departed(&infos);
    }
    let online = usage.ok().and_then(|u| u.online());
    let me = member.cloud.device_id();
    let rows = member
        .roster
        .as_ref()
        .map(|r| device_rows(&r.body.devices, &me, &infos, online.as_ref()))
        .unwrap_or_default();
    if !infos.is_empty() {
        let kinds = infos.into_iter().map(|d| (d.device_id, d.kind)).collect();
        *p.kinds.lock().expect("kinds") = kinds;
    }
    Ok(rows)
}

/// Names a device in the account (`None` or an empty name clears it).
/// This phone may name itself with no more than its own key (no Face ID);
/// another device needs this phone to approve devices. Answers
/// `{ "device_id", "name" }`, the name as the account keeps it.
#[tauri::command]
pub async fn cloud_rename_device(
    device_id: String,
    name: Option<String>,
) -> Result<serde_json::Value, String> {
    let p = phone()?;
    let name = name.as_deref().and_then(names::clean);
    let guard = p.member.lock().await;
    let member = guard.as_ref().ok_or("Not signed in.")?;
    match member
        .cloud
        .set_device_name(&device_id, name.as_deref())
        .await
    {
        Ok(stored) => Ok(serde_json::json!({ "device_id": device_id, "name": stored })),
        Err(e) => {
            drop(guard);
            Err(match rename_refusal(&e) {
                Some(words) => words.to_string(),
                None => flow_error(e.into()).await,
            })
        }
    }
}

/// What a refused rename says, in plain words.
fn rename_refusal(e: &openagentd_cloud::api::ApiError) -> Option<&'static str> {
    if e.is("not_signer") {
        Some("Only a phone that can add devices can rename this device.")
    } else if e.is("unknown_device") {
        Some("That device is no longer in your account.")
    } else if e.is("rate_limited") {
        Some("Too many renames. Try again in a few minutes.")
    } else if e.is("invalid_request") {
        Some("Use 1 to 40 characters, on one line.")
    } else {
        None
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PendingRow {
    pub enrollment_id: String,
    pub fingerprint: String,
    pub country: Option<String>,
    pub created_at: Option<u64>,
    pub expires_at: Option<u64>,
    /// The joining device's self-reported kind; a label, never a check.
    pub kind: Option<String>,
    /// The roles it asked for (inside the code it shows).
    pub server: bool,
    pub client: bool,
}

#[tauri::command]
pub async fn cloud_pending() -> Result<Vec<PendingRow>, String> {
    let p = phone()?;
    let guard = p.member.lock().await;
    let member = guard.as_ref().ok_or("Not signed in.")?;
    if !member.is_signer() {
        return Ok(vec![]);
    }
    let list = match member.cloud.pending_list().await {
        Ok(l) => l,
        Err(e) => {
            drop(guard);
            return Err(flow_error(e.into()).await);
        }
    };
    Ok(list
        .into_iter()
        .filter(|r| r.commit.is_some() && r.auth_pub.is_some() && r.invite_slot.is_none())
        .filter_map(|r| {
            let roles = r.requested()?.roles;
            Some(PendingRow {
                fingerprint: keys::fingerprint(&r.device_id).unwrap_or_default(),
                enrollment_id: r.enrollment_id,
                country: r.country,
                created_at: r.created_at,
                expires_at: r.expires_at,
                kind: r.kind,
                server: roles.server,
                client: roles.client,
            })
        })
        .collect())
}

/// What the approval sheet shows once both codes are known.
#[derive(Debug, Clone, Serialize)]
pub struct ApprovalView {
    pub code: String,
    /// The roles the device asked for: the person may turn one off.
    pub server: bool,
    pub client: bool,
}

/// Starts approving a request and waits for the code both screens show.
#[tauri::command]
pub async fn cloud_approve_begin(enrollment_id: String) -> Result<ApprovalView, String> {
    let p = phone()?;
    let mut guard = p.member.lock().await;
    let member = guard.as_mut().ok_or("Not signed in.")?;
    let pending = match member.cloud.pending(&enrollment_id).await {
        Ok(r) => r,
        Err(e) => {
            drop(guard);
            return Err(flow_error(e.into()).await);
        }
    };
    let pace = Pace {
        every: Duration::from_secs(1),
        timeout: Duration::from_secs(180),
    };
    let result = async {
        let mut approval = flows::begin_approval(member, pending).await?;
        let code = flows::await_reveal(member, &mut approval, pace).await?;
        Ok::<_, FlowError>((approval, code))
    }
    .await;
    drop(guard);
    match result {
        Ok((approval, code)) => {
            p.approvals.lock().await.insert(enrollment_id, approval);
            Ok(ApprovalView {
                code: code.code,
                server: code.roles.server,
                client: code.roles.client,
            })
        }
        Err(e) => Err(flow_error(e).await),
    }
}

/// Runs `write` with the signing key, unlocked by Face ID or the passcode.
async fn with_sign_key<T>(
    reason: &'static str,
    write: impl AsyncFnOnce(&mut Member) -> Result<T, FlowError>,
) -> Result<T, String> {
    let p = phone()?;
    let seed = tauri::async_runtime::spawn_blocking(move || {
        phone().and_then(|p| p.keys.unlock_sign(reason))
    })
    .await
    .map_err(|e| e.to_string())??;
    let key = Ed25519::from_seed(
        Seed::from_b64(&seed).map_err(|_| "The approval key is unreadable.".to_string())?,
    );
    drop(seed);
    let mut guard = p.member.lock().await;
    let member = guard.as_mut().ok_or("Not signed in.")?;
    let locked = member.set_sign_key(key);
    let result = write(member).await;
    member.set_sign_key(locked);
    if result.is_ok() {
        let _ = p.keys.update(&identity_of(member));
        publish_push_context(Some(member));
        set_status(connected_status(member));
    }
    drop(guard);
    match result {
        Ok(v) => Ok(v),
        Err(e) => Err(flow_error(e).await),
    }
}

/// The grant for a device that asked for `asked`: the person's choices,
/// defaulting to what it asked for, and to a signer when it opens sessions
/// (a phone or a desktop app has someone at its screen).
fn grant_of(
    asked: Roles,
    approver: Option<bool>,
    server: Option<bool>,
    client: Option<bool>,
) -> Result<flows::Grant, String> {
    let roles = Roles {
        server: server.unwrap_or(asked.server),
        client: client.unwrap_or(asked.client),
    };
    if !roles.is_valid() || !roles.within(asked) {
        return Err("A device can only get the roles it asked for, and needs at least one.".into());
    }
    Ok(flows::Grant {
        signer: approver.unwrap_or(asked.client),
        roles,
    })
}

/// The codes match: add the device (after Face ID). `approver`: it may
/// approve others too. `server` / `client`: its roles, those it asked for
/// or fewer (a role it did not ask for is refused before Face ID).
#[tauri::command]
pub async fn cloud_approve_confirm(
    enrollment_id: String,
    approver: Option<bool>,
    server: Option<bool>,
    client: Option<bool>,
) -> Result<Status, String> {
    let p = phone()?;
    let grant = {
        let open = p.approvals.lock().await;
        let asked = open
            .get(&enrollment_id)
            .ok_or("Start the approval again.")?
            .requested();
        grant_of(asked, approver, server, client)?
    };
    with_sign_key(
        "Add this device to your account",
        async move |m: &mut Member| {
            // Take it only after Face ID unlocked the key: cancelling
            // authentication must leave the approval there to retry.
            let approval = p
                .approvals
                .lock()
                .await
                .remove(&enrollment_id)
                .ok_or(FlowError::JoinEnded)?;
            flows::confirm_approval(m, approval, grant)
                .await
                .map(|_| ())
        },
    )
    .await?;
    Ok(status())
}

/// The codes differ, or the person said no.
#[tauri::command]
pub async fn cloud_approve_reject(enrollment_id: String) -> Result<(), String> {
    let p = phone()?;
    let approval = p.approvals.lock().await.remove(&enrollment_id);
    let guard = p.member.lock().await;
    let member = guard.as_ref().ok_or("Not signed in.")?;
    let result = match approval {
        Some(a) => flows::reject_approval(member, a).await,
        None => member
            .cloud
            .cancel_pending(&enrollment_id)
            .await
            .map_err(FlowError::from),
    };
    drop(guard);
    result
        .or_else(|e| match e {
            FlowError::Api(a) if a.is("not_found") => Ok(()),
            e => Err(e),
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn cloud_remove_device(device_id: String) -> Result<Status, String> {
    let id = device_id.clone();
    with_sign_key(
        "Remove this device from your account",
        async move |m: &mut Member| m.remove(&id).await.map(|_| ()),
    )
    .await?;
    let p = phone()?;
    if let Some(link) = p.links.lock().await.remove(&device_id) {
        link.link.close();
        p.bridge_keys
            .lock()
            .expect("bridge keys")
            .remove(&link.bridge.origin);
    }
    forget_bridge_secrets(Some(&device_id));
    Ok(status())
}

/// Lets a device approve others (its roles are unchanged), after Face ID.
/// An unknown device is refused as "The request was cancelled or expired."
#[tauri::command]
pub async fn cloud_make_approver(device_id: String) -> Result<Status, String> {
    with_sign_key(
        "Let this device approve others",
        async move |m: &mut Member| m.make_approver(&device_id).await.map(|_| ()),
    )
    .await?;
    Ok(status())
}

// ---- Invitations (spec section 4.3) -----------------------------------------
//
// The phone shows a QR code only while the Add a device sheet is open. It
// shows each candidate whose proof checks out with its fingerprint and
// kind, and adds one only when the person taps Add (after Face ID). Two
// valid proofs mean someone else has the secret: nobody is added and the
// invitation is cancelled.

/// What the sheet shows for an open invitation. `link` is a bearer secret:
/// rendered as the QR code, or shown after the password-style warning.
#[derive(Serialize)]
pub struct InviteView {
    link: String,
    expires_at: u64,
}

impl std::fmt::Debug for InviteView {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "InviteView([redacted], {})", self.expires_at)
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct CandidateRow {
    pub enrollment_id: String,
    pub fingerprint: String,
    pub kind: Option<String>,
    /// The roles it asked for (covered by its proof).
    pub server: bool,
    pub client: bool,
}

/// One look at the open invitation.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum InvitePoll {
    Waiting,
    Candidate {
        candidate: CandidateRow,
    },
    /// Two devices proved the secret; the invitation was cancelled.
    Compromised,
    /// Expired, cancelled, or no invitation open.
    Ended,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Opens an invitation (cancelling any earlier one) and returns its link.
#[tauri::command]
pub async fn cloud_invite_start() -> Result<InviteView, String> {
    let p = phone()?;
    let _ = cloud_invite_cancel(None).await;
    let mut guard = p.member.lock().await;
    let member = guard.as_mut().ok_or("Not signed in.")?;
    match flows::start_invite(member).await {
        Ok(invite) => {
            let view = InviteView {
                link: invite.link().to_string(),
                expires_at: invite.expires_at,
            };
            *p.invite.lock().await = Some(invite);
            Ok(view)
        }
        Err(e) => {
            drop(guard);
            Err(flow_error(e).await)
        }
    }
}

/// Scan to add (spec 4.3.1): opens an invitation with the scanned
/// computer's secret and offers it to its sign-in code. It adds nothing;
/// the existing poll and Add commands drive the rest, with Face ID on Add.
#[tauri::command]
pub async fn cloud_add_scanned(link: String) -> Result<u64, String> {
    if link.len() > 512 || openagentd_cloud::invite::parse_add_link(&link).is_err() {
        return Err("That is not an OpenAgentd code. Scan it again.".into());
    }
    let link = zeroize::Zeroizing::new(link);
    let p = phone()?;
    use std::sync::atomic::Ordering;
    let generation = p.invite_generation.fetch_add(1, Ordering::SeqCst) + 1;
    let mut guard = p.member.lock().await;
    let member = guard
        .as_mut()
        .ok_or("Sign in on this phone before adding a device.")?;
    // Serialize replacement with an older offer's eventual store.
    if let Some(old) = p.invite.lock().await.take() {
        flows::cancel_invite(member, old).await.map_err(|e| e.to_string())?;
    }
    if generation != p.invite_generation.load(Ordering::SeqCst) {
        return Err("Cancelled.".into());
    }
    match flows::offer_scanned(member, &link).await {
        Ok(invite) => {
            let mut slot = p.invite.lock().await;
            if generation != p.invite_generation.load(Ordering::SeqCst) {
                drop(slot);
                let _ = flows::cancel_invite(member, invite).await;
                return Err("Cancelled.".into());
            }
            *slot = Some(invite);
            Ok(generation)
        }
        Err(FlowError::Api(e)) if e.is("already_decided") => Err("Someone else answered this code first. Show a new one.".into()),
        Err(e) => {
            drop(guard);
            Err(flow_error(e).await)
        }
    }
}

/// Checks the open invitation's candidates. Never adds anyone.
#[tauri::command]
pub async fn cloud_invite_poll() -> Result<InvitePoll, String> {
    let p = phone()?;
    let guard = p.member.lock().await;
    let member = guard.as_ref().ok_or("Not signed in.")?;
    let mut slot = p.invite.lock().await;
    let Some(invite) = slot.as_ref() else {
        return Ok(InvitePoll::Ended);
    };
    if now_ms() > invite.expires_at {
        let invite = slot.take().expect("checked");
        let _ = flows::cancel_invite(member, invite).await;
        return Ok(InvitePoll::Ended);
    }
    let result = flows::check_candidates(member, invite).await;
    match result {
        Ok(flows::Candidates::Waiting) => Ok(InvitePoll::Waiting),
        Ok(flows::Candidates::One(c)) => Ok(InvitePoll::Candidate {
            candidate: CandidateRow {
                enrollment_id: c.enrollment_id,
                fingerprint: c.fingerprint,
                kind: c.kind,
                server: c.roles.server,
                client: c.roles.client,
            },
        }),
        Err(FlowError::InviteCompromised) => {
            slot.take();
            Ok(InvitePoll::Compromised)
        }
        Err(FlowError::JoinEnded) => {
            slot.take();
            Ok(InvitePoll::Ended)
        }
        Err(e) => {
            drop(slot);
            drop(guard);
            Err(flow_error(e).await)
        }
    }
}

/// The person checked the fingerprint and tapped Add: adds that candidate
/// (after Face ID) and spends the invitation. `approver`, `server`,
/// `client` as for [`cloud_approve_confirm`]; absent, it gets the roles it
/// asked for and approves others when it opens sessions.
#[derive(Serialize)]
pub struct InviteAdded {
    #[serde(flatten)]
    status: Status,
    /// Scan to add only: the number the person picks on the computer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<String>,
}

#[tauri::command]
pub async fn cloud_invite_add(
    enrollment_id: String,
    approver: Option<bool>,
    server: Option<bool>,
    client: Option<bool>,
) -> Result<InviteAdded, String> {
    let p = phone()?;
    let grant = {
        let guard = p.member.lock().await;
        let member = guard.as_ref().ok_or("Not signed in.")?;
        let slot = p.invite.lock().await;
        let invite = slot
            .as_ref()
            .ok_or(CODE_TIMED_OUT)?;
        match flows::check_candidates(member, invite).await {
            Ok(flows::Candidates::One(c)) if c.enrollment_id == enrollment_id => {
                grant_of(c.roles, approver, server, client)?
            }
            _ => return Err(CODE_TIMED_OUT.into()),
        }
    };
    let number = with_sign_key(
        "Add this device to your account",
        async move |m: &mut Member| {
            // Take it only after Face ID unlocked the key: cancelling
            // authentication must leave the invitation available to retry.
            let invite = p.invite.lock().await.take().ok_or(FlowError::JoinEnded)?;
            let slot_id = invite.slot_id.clone();
            let result = if invite.scanned().is_some() {
                flows::add_scanned(m, invite, &enrollment_id, grant)
                    .await
                    .map(|(_, number)| Some(number))
            } else {
                flows::add_invited(m, invite, &enrollment_id, grant)
                    .await
                    .map(|_| None)
            };
            if result.is_err() {
                let _ = m.cloud.invite_cancel(&slot_id).await;
            }
            result
        },
    )
    .await?;
    Ok(InviteAdded {
        status: status(),
        number,
    })
}

/// The sheet closed (or the app went to the background): the QR code and
/// link stop working.
#[tauri::command]
pub async fn cloud_invite_cancel(generation: Option<u64>) -> Result<(), String> {
    let p = phone()?;
    use std::sync::atomic::Ordering;
    let cancelled = if let Some(g) = generation {
        let Some(next) = g.checked_add(1) else { return Ok(()) };
        if p.invite_generation.compare_exchange(g, next, Ordering::SeqCst, Ordering::SeqCst).is_err() {
            return Ok(());
        }
        next
    } else {
        p.invite_generation.fetch_add(1, Ordering::SeqCst) + 1
    };
    let mut slot = p.invite.lock().await;
    // A late completion of an old sheet must not cancel a newer scan.
    if generation.is_some() && p.invite_generation.load(Ordering::SeqCst) != cancelled {
        return Ok(());
    }
    let Some(invite) = slot.take() else {
        return Ok(());
    };
    drop(slot);
    let guard = p.member.lock().await;
    let member = guard.as_ref().ok_or("Not signed in.")?;
    flows::cancel_invite(member, invite)
        .await
        .map_err(|e| e.to_string())
}

/// Leaves the account and erases this phone's keys. Local data stays.
#[tauri::command]
pub async fn cloud_sign_out() -> Result<Status, String> {
    let p = phone()?;
    let _ = cloud_invite_cancel(None).await;
    close_links().await;
    forget_bridge_secrets(None);
    if let Some(member) = p.member.lock().await.take() {
        let _ = member.cloud.leave().await;
    }
    tauri::async_runtime::spawn_blocking(|| phone().and_then(|p| p.keys.clear()))
        .await
        .map_err(|e| e.to_string())??;
    set_recovered(false);
    publish_push_context(None);
    set_status(guest(Some(Notice::SignedOut)));
    Ok(status())
}

/// Sends this phone's APNs registration, so computers can notify it.
pub async fn register_push(registration: serde_json::Value) -> Result<(), String> {
    let p = phone()?;
    let guard = p.member.lock().await;
    let member = guard.as_ref().ok_or("Not signed in.")?;
    match member.cloud.register_push(registration).await {
        Ok(()) => Ok(()),
        // A removed phone learns it here too (`device_revoked`).
        Err(e) if e.problem().is_some() => {
            drop(guard);
            Err(flow_error(e.into()).await)
        }
        Err(e) => Err(format!("OpenAgentd answered {} ({}).", e.status, e.code)),
    }
}

pub fn signed_in() -> bool {
    matches!(status(), Status::Connected { .. })
}

// ---- The relay bridge to a computer --------------------------------------
//
// One `Link` per computer (`openagentd_cloud::link`) keeps its relay session
// up by itself: it reconnects with a backoff, checks itself when the app
// comes back or the network changes (`cloud_poke`), and stops trying in the
// background. The bridge in front of it waits at most `LINK_WAIT` per
// request, then answers 503, which the web UI shows as its "Can't reach …
// · Retrying…" banner.

/// Longest a bridged request waits for its computer's link.
pub const LINK_WAIT: Duration = Duration::from_secs(10);
/// Longest opening a computer waits for its link to come up.
pub const OPEN_WAIT: Duration = Duration::from_secs(15);

/// Why a link has nothing to connect with (`DownReason::Refused`).
const SIGNED_OUT: &str = "signed_out";
const NOT_CLIENT: &str = "not_client";
const NOT_IN_ACCOUNT: &str = "not_in_account";
const UNREACHABLE: &str = "This computer cannot be reached through your account right now.";

fn down_message(reason: &DownReason) -> String {
    match reason {
        DownReason::HostOffline => {
            "This computer is offline, or not signed in to your account.".into()
        }
        DownReason::Paused { .. } => {
            "Today's relay allowance is used up. It resets tomorrow.".into()
        }
        DownReason::Refused(r) if r == "handshake" => {
            "This computer did not prove its identity. Nothing was sent.".into()
        }
        DownReason::Refused(r) if r == NOT_CLIENT => {
            "This phone cannot open computers through your account.".into()
        }
        DownReason::Refused(r) if r == NOT_IN_ACCOUNT => {
            "This computer is not in your account.".into()
        }
        DownReason::Refused(r) if r == SIGNED_OUT => "Not signed in.".into(),
        DownReason::Account(AccountProblem::Closing { .. }) => {
            "Account scheduled for deletion. Remote control is paused; servers on your network still work.".into()
        }
        DownReason::Account(AccountProblem::Unavailable) => {
            "Account unavailable. Remote control is paused; servers on your network still work."
                .into()
        }
        _ => UNREACHABLE.into(),
    }
}

fn link_message(e: &LinkError) -> String {
    match e {
        LinkError::Down(reason) => down_message(reason),
        LinkError::TimedOut => {
            "This computer did not answer in time. Check that it is awake and online.".into()
        }
        _ => UNREACHABLE.into(),
    }
}

/// A small JSON file of the app's own (not secret), or the default.
fn read_json<T: serde::de::DeserializeOwned + Default>(path: &std::path::Path) -> T {
    std::fs::read(path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn write_json<T: serde::Serialize>(path: &std::path::Path, value: &T) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(bytes) = serde_json::to_vec(value) {
        let _ = std::fs::write(path, bytes);
    }
}

/// What a computer's link asks of the phone: no lock is held once
/// `target` returns.
struct PhoneDeps;

impl LinkDeps for PhoneDeps {
    fn target(&self, device_id: &str) -> Result<Target, DownReason> {
        let refused = |r: &str| DownReason::Refused(r.to_string());
        let p = PHONE.get().ok_or_else(|| refused(SIGNED_OUT))?;
        let ctx = p.relay.lock().expect("relay context");
        let ctx = ctx.as_ref().ok_or_else(|| refused(SIGNED_OUT))?;
        // Only a server, from a client (spec 3.4).
        if !ctx.client {
            return Err(refused(NOT_CLIENT));
        }
        let host_box = *ctx
            .servers
            .get(device_id)
            .ok_or_else(|| refused(NOT_IN_ACCOUNT))?;
        // Direct addresses only for the network the phone is on now.
        let direct = p
            .addresses
            .lock()
            .expect("addresses")
            .candidates(device_id, &openagentd_cloud::direct::local_subnets());
        Ok(Target {
            cloud: ctx.cloud.clone(),
            http1: p.http1.clone(),
            host_box,
            direct,
        })
    }

    fn learned(&self, device_id: &str, answer: openagentd_cloud::direct::DirectAnswer) {
        let Some(p) = PHONE.get() else { return };
        let mut book = p.addresses.lock().expect("addresses");
        if book.learned(device_id, &answer, &openagentd_cloud::direct::local_subnets()) {
            write_json(&p.data_dir.join("cloud").join("direct.json"), &*book);
        }
    }

    fn on_up(&self, _device_id: &str, up: &openagentd_cloud::link::Up) {
        eprintln!("cloud: link up {up}");
    }

    fn on_problem(&self, problem: AccountProblem) {
        tauri::async_runtime::spawn(async move {
            let _ = on_problem(problem).await;
        });
    }

    fn on_end(&self, device_id: &str, end: &TunnelEnd) {
        // `cause=deadline` is this phone giving up a socket that went quiet.
        eprintln!("cloud: session ended {end}");
        record(Event::SessionEnded {
            device_id: device_id.to_string(),
            end: *end,
        });
    }
}

/// The route an account computer's link is on, for its row: `direct` ("On
/// your network"), `relay` ("Through your account"), `connecting`, or
/// `down`. `none` when the phone has no link to it.
#[tauri::command]
pub async fn cloud_link_route(device_id: String) -> Result<serde_json::Value, String> {
    let Some(p) = PHONE.get() else {
        return Ok(serde_json::json!({ "route": "none" }));
    };
    let links = p.links.lock().await;
    let Some(l) = links.get(&device_id) else {
        return Ok(serde_json::json!({ "route": "none" }));
    };
    let route = match &*l.link.state().borrow() {
        LinkState::Up { route: Route::Direct { .. }, .. } => "direct",
        LinkState::Up { route: Route::Relay, .. } => "relay",
        LinkState::Connecting => "connecting",
        LinkState::Down { .. } => "down",
    };
    Ok(serde_json::json!({ "route": route }))
}

/// How long a bridge has to answer its own self-check.
const BRIDGE_CHECK_WITHIN: Duration = Duration::from_millis(300);

/// Tells every bridge and link that the app came back, went away, or the
/// network changed. From the web UI (`visibilitychange`, `online`, a failed
/// health check), answered once the bridges are done, so the page can retry
/// at once. iOS may take a suspended app's listening sockets without a word
/// (Apple TN2277), so:
/// - `resumed`: every bridge listens again, whether or not it looks dead;
/// - `background`: every bridge stops listening, so a request is refused at
///   once instead of hanging on a socket the system may take;
/// - `user_retry`, `network_changed`: a bridge that fails its self-check
///   listens again.
///
/// Then each link is poked. The bridges that had to move to another port:
/// (old origin, new origin), for the shell's active base URL.
pub async fn cloud_poke(why: String) -> Result<Vec<(String, String)>, String> {
    let why = match why.as_str() {
        "resumed" => Poke::Resumed,
        "network_changed" => Poke::NetworkChanged,
        "user_retry" => Poke::UserRetry,
        "background" => Poke::Background,
        _ => return Err("Unknown reason.".into()),
    };
    let Some(p) = PHONE.get() else {
        return Ok(Vec::new());
    };
    match why {
        Poke::Resumed => record(Event::AppBack),
        Poke::Background => record(Event::AppAway),
        _ => {}
    }
    let mut moved = Vec::new();
    let mut links = p.links.lock().await;
    for (device_id, l) in links.iter_mut() {
        let id = || device_id.clone();
        match why {
            Poke::Background => {
                l.bridge.pause().await;
                record(Event::BridgePaused { device_id: id() });
            }
            Poke::Resumed | Poke::UserRetry | Poke::NetworkChanged => {
                // Whether it answered before it listens again: what tells
                // a listener iOS took from one that was fine.
                let answering =
                    l.bridge.is_listening() && l.bridge.check(BRIDGE_CHECK_WITHIN).await;
                record(Event::BridgeChecked {
                    device_id: id(),
                    answering,
                });
                if why == Poke::Resumed || !answering {
                    listen_again(p, device_id, &mut l.bridge, &mut moved).await;
                }
                let c = l.bridge.counts();
                record(Event::BridgeRequests {
                    device_id: id(),
                    served: c.served,
                    unauthorized: c.unauthorized,
                    forbidden: c.forbidden,
                });
            }
        }
        l.link.poke(why);
    }
    Ok(moved)
}

/// Makes `bridge` listen again; when it had to move to another port, keeps
/// the new one (`bridges.json`, the key map) and adds the move to `moved`.
async fn listen_again(
    p: &Phone,
    device_id: &str,
    bridge: &mut Bridge,
    moved: &mut Vec<(String, String)>,
) {
    let old = bridge.origin.clone();
    let result = bridge.listen_again().await;
    record(match result {
        Ok(moved) => Event::BridgeReopened {
            device_id: device_id.to_string(),
            moved,
        },
        Err(_) => Event::BridgeFailed {
            device_id: device_id.to_string(),
        },
    });
    match result {
        Ok(false) => {}
        Ok(true) => {
            let new = bridge.origin.clone();
            let port = new.rsplit(':').next().and_then(|p| p.parse::<u16>().ok());
            if let Some(port) = port {
                let mut ports = p.bridge_ports.lock().expect("bridge ports");
                ports.insert(device_id.to_string(), port);
                write_json(&p.data_dir.join("cloud").join("bridges.json"), &*ports);
            }
            let mut keys = p.bridge_keys.lock().expect("bridge keys");
            if let Some(entry) = keys.remove(&old) {
                keys.insert(new.clone(), entry);
            }
            moved.push((old, new));
        }
        // Not listening now; the next poke or open tries again.
        Err(_) => {}
    }
}

/// The origin of `device_id`'s bridge, after making sure it answers (it
/// listens again if not, possibly on another port).
async fn ensure_listening(device_id: &str) -> Option<String> {
    let p = PHONE.get()?;
    let mut links = p.links.lock().await;
    let l = links.get_mut(device_id)?;
    if !l.bridge.check(BRIDGE_CHECK_WITHIN).await {
        record(Event::BridgeChecked {
            device_id: device_id.to_string(),
            answering: false,
        });
        let mut moved = Vec::new();
        listen_again(p, device_id, &mut l.bridge, &mut moved).await;
    }
    Some(l.bridge.origin.clone())
}

/// Starts (or finds) the link and bridge to an account computer, without
/// waiting for the link: its loopback origin and its link.
#[cfg(test)]
pub async fn start_bridge(device_id: &str) -> Result<(String, Link), String> {
    start(device_id)
        .await
        .map(|(origin, link, _)| (origin, link))
}

/// [`start_bridge`], and whether this call created the bridge.
async fn start(device_id: &str) -> Result<(String, Link, bool), String> {
    let p = phone()?;
    // One open at a time: two at once (a tapped notification while the
    // launch falls back to the account) must share one bridge, or the
    // second replaces the first under a caller already using its origin.
    let gate = p
        .opening
        .lock()
        .expect("opening")
        .entry(device_id.to_string())
        .or_default()
        .clone();
    let _opening = gate.lock().await;
    if let Some(l) = p.links.lock().await.get(device_id) {
        return Ok((l.bridge.origin.clone(), l.link.clone(), false));
    }
    let link = Link::start(Arc::new(PhoneDeps), device_id.to_string());
    watch_link(device_id, &link);
    let for_bridge = link.clone();
    let opener: Opener = Arc::new(move || {
        let link = for_bridge.clone();
        Box::pin(async move {
            match link.open_stream(LINK_WAIT).await {
                Ok(stream) => Ok(Box::new(stream) as Box<dyn Io>),
                Err(e) => Err(std::io::Error::new(
                    std::io::ErrorKind::NotConnected,
                    link_message(&e),
                )),
            }
        })
    });
    let port = p.bridge_ports.lock().expect("bridge ports").get(device_id).copied();
    // The key the page may already hold for this origin, this app run.
    let secret = p
        .bridge_secrets
        .lock()
        .expect("bridge secrets")
        .get(device_id)
        .map(|k| k.to_string());
    let bridge = match Bridge::start_keyed(opener, app_origin, port, secret.as_deref()).await {
        Ok(b) => b,
        Err(e) => {
            link.close();
            return Err(format!("Could not open the local bridge: {e}"));
        }
    };
    let origin = bridge.origin.clone();
    if let Some(bound) = origin.rsplit(':').next().and_then(|p| p.parse::<u16>().ok()) {
        let mut ports = p.bridge_ports.lock().expect("bridge ports");
        if ports.get(device_id) != Some(&bound) {
            ports.insert(device_id.to_string(), bound);
            write_json(&p.data_dir.join("cloud").join("bridges.json"), &*ports);
        }
    }
    p.bridge_secrets.lock().expect("bridge secrets").insert(
        device_id.to_string(),
        Zeroizing::new(bridge.key().to_string()),
    );
    p.bridge_keys.lock().expect("bridge keys").insert(
        origin.clone(),
        BridgeEntry {
            key: bridge.key().to_string(),
            device_id: device_id.to_string(),
        },
    );
    p.links.lock().await.insert(
        device_id.to_string(),
        AccountLink {
            link: link.clone(),
            bridge,
        },
    );
    Ok((origin, link, true))
}

/// Writes a link's state changes into the diagnostics, until it closes.
/// A link sends `Down` again while it waits; only a change is written.
fn watch_link(device_id: &str, link: &Link) {
    fn kind(s: &LinkState) -> (u8, Option<DownReason>, bool) {
        match s {
            LinkState::Connecting => (0, None, false),
            LinkState::Up { route, .. } => (1, None, matches!(route, Route::Direct { .. })),
            LinkState::Down { reason, retry_at } => (2, Some(reason.clone()), retry_at.is_some()),
        }
    }
    let mut state = link.state();
    let device_id = device_id.to_string();
    tauri::async_runtime::spawn(async move {
        let mut last = None;
        loop {
            let now = state.borrow_and_update().clone();
            if last.as_ref() != Some(&kind(&now)) {
                last = Some(kind(&now));
                record(Event::Link {
                    device_id: device_id.clone(),
                    state: now,
                });
            }
            if state.changed().await.is_err() {
                return;
            }
        }
    });
}

fn record(event: Event) {
    if let Some(p) = PHONE.get() {
        p.diag.record(event);
    }
}

/// The last connection events, oldest first, for "Copy diagnostics" on the
/// Servers screen: plain lines with no key, token, id, address or URL.
#[tauri::command]
pub fn cloud_diagnostics() -> Vec<openagentd_cloud::diag::Line> {
    PHONE.get().map(|p| p.diag.lines()).unwrap_or_default()
}

/// Forgets the bridge keys kept for this app run: one computer's, or
/// (`None`) all of them, with the account.
fn forget_bridge_secrets(device_id: Option<&str>) {
    let Some(p) = PHONE.get() else { return };
    let mut secrets = p.bridge_secrets.lock().expect("bridge secrets");
    match device_id {
        Some(id) => {
            secrets.remove(id);
        }
        None => secrets.clear(),
    }
}

/// Opens an account computer for the page (`cloud_open_computer`): starts
/// or finds its bridge and waits for its link. Like the desktop's
/// `controller::open()`: on a link that exists it asks for a retry now (an
/// open comes from an app in front, so this also ends a background mode
/// left by a page that reloaded), and a failure closes only a bridge this
/// call created. The page may be on an existing one.
pub async fn open_computer(device_id: &str) -> Result<String, String> {
    open_link(device_id).await.map(|(origin, _)| origin)
}

/// [`open_computer`], and whether this call created the bridge.
async fn open_link(device_id: &str) -> Result<(String, bool), String> {
    let (mut origin, link, created) = start(device_id).await?;
    if !created {
        // Paused, or its listener taken while the app was away.
        if let Some(now) = ensure_listening(device_id).await {
            origin = now;
        }
        let mut state = link.state();
        let was_down = matches!(*state.borrow_and_update(), LinkState::Down { .. });
        link.poke(Poke::UserRetry);
        if was_down {
            // Judge the retry, not the state from before it.
            let _ = tokio::time::timeout(Duration::from_secs(2), state.changed()).await;
        }
    }
    if let Err(e) = wait_up(&link, OPEN_WAIT).await {
        record(Event::OpenFailed {
            device_id: device_id.to_string(),
        });
        if created {
            drop_bridge(device_id).await;
        }
        return Err(e);
    }
    record(Event::Opened {
        device_id: device_id.to_string(),
    });
    Ok((origin, created))
}

/// Renames an account computer without switching the app to it
/// (`cloud_rename_computer`): opens its link, sends `PUT /api/server/name`
/// over the bridge, and closes a bridge this call created. Answers what
/// the computer said (`{name, default, custom}`).
pub async fn rename_computer(device_id: &str, name: &str) -> Result<serde_json::Value, String> {
    let (origin, created) = open_link(device_id).await?;
    let key = phone()?
        .bridge_keys
        .lock()
        .expect("bridge keys")
        .get(&origin)
        .map(|b| b.key.clone());
    let result = match key {
        Some(key) => put_name(&origin, &key, name).await,
        None => Err("This computer's bridge closed. Try again.".to_string()),
    };
    if created {
        drop_bridge(device_id).await;
    }
    result
}

async fn put_name(origin: &str, key: &str, name: &str) -> Result<serde_json::Value, String> {
    let response = reqwest::Client::new()
        .put(format!("{origin}/api/server/name"))
        .bearer_auth(key)
        .json(&serde_json::json!({ "name": name }))
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|_| "That computer did not answer.".to_string())?;
    let status = response.status().as_u16();
    rename_answer(status, &response.text().await.unwrap_or_default())
}

/// Said for a computer whose server predates names (the web UI's `NAME_NEEDS_UPDATE`).
pub const NAME_NEEDS_UPDATE: &str = "Update OpenAgentd on this computer to name it.";

/// What a computer answered a rename: its name, or why not.
fn rename_answer(status: u16, body: &str) -> Result<serde_json::Value, String> {
    if status == 404 || status == 405 {
        return Err(NAME_NEEDS_UPDATE.into());
    }
    if !(200..300).contains(&status) {
        return Err(serde_json::from_str::<serde_json::Value>(body)
            .ok()
            .and_then(|v| v["detail"].as_str().map(str::to_string))
            .unwrap_or_else(|| format!("That computer answered {status}.")));
    }
    serde_json::from_str(body).map_err(|_| "That computer answered something unexpected.".to_string())
}

/// Waits until `link` is up. Fails at once on a refusal that will not
/// change by itself (offline, refused, the account), and after `wait` on
/// a network that does not answer.
pub async fn wait_up(link: &Link, wait: Duration) -> Result<(), String> {
    let mut state = link.state();
    let r = tokio::time::timeout(wait, async {
        loop {
            match &*state.borrow_and_update() {
                LinkState::Up { .. } => return Ok(()),
                LinkState::Down { reason, .. } if *reason != DownReason::Network => {
                    return Err(down_message(reason))
                }
                LinkState::Down {
                    retry_at: None,
                    reason,
                } => return Err(down_message(reason)),
                _ => {}
            }
            if state.changed().await.is_err() {
                return Err(UNREACHABLE.to_string());
            }
        }
    })
    .await;
    r.unwrap_or_else(|_| {
        Err("This computer did not answer in time. Check that it is awake and online.".into())
    })
}

/// Closes a computer's link and bridge (opened for nothing, or failed).
pub async fn drop_bridge(device_id: &str) {
    let Ok(p) = phone() else { return };
    if let Some(l) = p.links.lock().await.remove(device_id) {
        record(Event::BridgeClosed {
            device_id: device_id.to_string(),
        });
        l.link.close();
        p.bridge_keys
            .lock()
            .expect("bridge keys")
            .remove(&l.bridge.origin);
        // Its port is free once this returns: the next start keeps it.
        l.bridge.close().await;
    }
}

/// What `cloud_open_computer` does, for the tests.
#[cfg(test)]
pub async fn open_bridge(device_id: &str) -> Result<String, String> {
    open_computer(device_id).await
}

#[cfg(test)]
#[path = "tests/cloud.rs"]
mod tests;
