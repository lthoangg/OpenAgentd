//! What a host does as a signer (spec 4.2, 4.5): lists the account's
//! devices and pending requests, approves a new device after the person
//! compares the 6-digit code, and removes devices.
//!
//! Only this computer's own user reaches these (`routes.rs`, local callers
//! only, never a relayed device or the LAN). The signing key is in the
//! user-only identity file (`tunnel-threats.md`, "Computer signers: the
//! trade-off"): the page asks the person to click, and the desktop app adds
//! Touch ID where the Mac has it, before it calls the confirm route.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use openagentd_cloud::api::{Cloud, DeviceInfo};
use openagentd_cloud::endpoints::Endpoints;
use openagentd_cloud::flows::{self, Approval, FlowError, Grant, Member, Pace};
use openagentd_cloud::keys::{self, Roles};
use openagentd_cloud::roster;
use openagentd_cloud::store as idstore;
use serde::Serialize;

/// Why a signer route did nothing.
#[derive(Debug)]
pub enum SignerError {
    NotSignedIn,
    /// Confirm or reject without a begun approval (or after it ended).
    NoApproval,
    Flow(FlowError),
}

impl From<FlowError> for SignerError {
    fn from(e: FlowError) -> Self {
        SignerError::Flow(e)
    }
}

impl From<openagentd_cloud::api::ApiError> for SignerError {
    fn from(e: openagentd_cloud::api::ApiError) -> Self {
        SignerError::Flow(e.into())
    }
}

/// One device of the account, from the verified roster.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DeviceRow {
    pub device_id: String,
    pub fingerprint: String,
    pub signer: bool,
    pub server: bool,
    pub client: bool,
    pub me: bool,
    /// Self-reported by the device ("macos", "ios", …); a label only.
    pub kind: Option<String>,
    /// The name the account keeps for the device (plain text, never
    /// trusted); `None` when it has none.
    pub name: Option<String>,
    /// For a server: whether its presence socket is open now (the cloud's
    /// relay usage view; a server it does not list is offline). `None` for
    /// other devices, or when the cloud could not say.
    pub online: Option<bool>,
}

/// A device asking to join, with the roles it asked for.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PendingRow {
    pub enrollment_id: String,
    pub fingerprint: String,
    pub country: Option<String>,
    pub created_at: Option<u64>,
    pub expires_at: Option<u64>,
    pub kind: Option<String>,
    pub server: bool,
    pub client: bool,
}

/// What the approval sheet shows once both codes are known.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ApprovalView {
    pub code: String,
    pub fingerprint: String,
    pub kind: Option<String>,
    /// The roles it asked for: the approver may turn one off, never on.
    pub server: bool,
    pub client: bool,
}

/// Begun approvals, by enrollment id, with when each began. A few at most:
/// each is one sheet.
fn approvals() -> &'static Mutex<HashMap<String, (Instant, Approval)>> {
    static APPROVALS: OnceLock<Mutex<HashMap<String, (Instant, Approval)>>> = OnceLock::new();
    APPROVALS.get_or_init(|| Mutex::new(HashMap::new()))
}

const MAX_OPEN_APPROVALS: usize = 4;

/// Makes room for `key` among `open` entries (each with when it began): when
/// `max` are open and `key` is not one of them, the one open longest, a sheet
/// that was left behind, is dropped.
fn make_room<V>(open: &mut HashMap<String, (Instant, V)>, key: &str, max: usize) {
    if open.len() < max || open.contains_key(key) {
        return;
    }
    if let Some(oldest) = open.iter().min_by_key(|(_, (at, _))| *at).map(|(k, _)| k.clone()) {
        open.remove(&oldest);
    }
}

/// The client the signer routes share: the routes build a [`Member`] per
/// call, and a new client per call threw away the nonce the last answer
/// brought, so each call began with a nonce fetch. Each call now takes a
/// client that shares the held nonce (single-use: calls at the same time take
/// turns, and one that finds none fetches its own). Kept for the device and
/// account it was made for, and dropped when no account is signed in.
fn client() -> &'static Mutex<Option<Cloud>> {
    static CLIENT: OnceLock<Mutex<Option<Cloud>>> = OnceLock::new();
    CLIENT.get_or_init(|| Mutex::new(None))
}

/// A client for `keys` and `account` that shares the held nonce of the
/// previous call's, when it was for the same device, account and cloud.
fn shared_client(keys: keys::DeviceKeys, account: Option<String>) -> Cloud {
    let endpoints = Endpoints::current();
    let mut held = client().lock().expect("signer client");
    if let Some(c) = held.as_ref().filter(|c| c.device_id() == keys.id() && c.account_id == account && c.endpoints == endpoints) {
        return c.sharing_nonce();
    }
    let fresh = Cloud::new(super::http(), endpoints, keys, account);
    let out = fresh.sharing_nonce();
    *held = Some(fresh);
    out
}

/// This host's account as a member with its full keys and verified roster.
pub(super) fn member() -> Result<Member, SignerError> {
    let member = signed_in_member();
    if member.is_err() {
        // Signed out: its nonce is not kept.
        *client().lock().expect("signer client") = None;
    }
    member
}

fn signed_in_member() -> Result<Member, SignerError> {
    let id = idstore::load(&super::identity_store()).ok().flatten().filter(|i| i.account_id.is_some()).ok_or(SignerError::NotSignedIn)?;
    let keys = id.keys().map_err(|_| SignerError::NotSignedIn)?;
    let known = id.roster.as_deref().and_then(|b| roster::parse(b).ok()).ok_or(SignerError::NotSignedIn)?;
    Ok(Member::new(shared_client(keys, id.account_id.clone()), Some(known)))
}

/// Notes which devices the cloud lists as departed, so a roster written
/// next leaves them out. A failed read never fails the write: the devices
/// are then left in, as before.
pub(super) async fn note_departed(m: &mut Member) {
    if let Ok(devices) = m.cloud.devices().await {
        m.note_departed(&devices);
    }
}

/// Brings `K` up to date and stores it; the connection loop hears of it.
pub(super) async fn synced() -> Result<Member, SignerError> {
    let mut m = member()?;
    let sync = m.sync().await;
    if let Some(r) = m.roster.as_ref() {
        super::persist_roster(r);
    }
    match sync {
        Ok(s) => {
            note_departed(&mut m).await;
            // Links out see a computer added a moment ago.
            super::controller::publish(Some(&m));
            if s.changed {
                super::poke_roster();
            }
            Ok(m)
        }
        Err(e) => {
            super::poke_roster();
            Err(e.into())
        }
    }
}

/// After a roster write here: store it and tell the connection loop.
pub(super) fn wrote(r: &roster::Roster) {
    super::persist_roster(r);
    super::poke_roster();
}

/// The rows of the devices the roster lists, from the cloud's device list
/// `infos` (kinds and names). A device the cloud lists as departed is left
/// out; one it does not list at all stays (an older cloud or a failed read
/// hides nothing).
pub fn device_rows(r: &roster::Roster, me: &str, infos: &[DeviceInfo], online: Option<&HashMap<String, bool>>) -> Vec<DeviceRow> {
    let info = |id: &str| infos.iter().find(|i| i.device_id == id);
    flows::active_devices(r, infos)
        .into_iter()
        .map(|d| DeviceRow {
            device_id: d.id.clone(),
            fingerprint: keys::fingerprint(&d.id).unwrap_or_default(),
            signer: d.signer,
            server: d.server,
            client: d.client,
            me: d.id == me,
            kind: info(&d.id).and_then(|i| i.kind.clone()),
            name: info(&d.id).and_then(|i| i.name.as_deref().and_then(openagentd_cloud::names::clean)),
            online: if d.server { online.map(|o| o.get(&d.id).copied().unwrap_or(false)) } else { None },
        })
        .collect()
}

/// The account's devices, from the verified roster (kinds and whether each
/// server is online from the cloud; a failed call there never fails the
/// list, the dots are only a hint). The cloud allows 60 usage reads per
/// device per 10 minutes: the desktop reads every 30 s while the list shows.
pub async fn devices() -> Result<Vec<DeviceRow>, SignerError> {
    let mut m = synced().await?;
    let (devices, usage) = tokio::join!(m.cloud.devices(), m.cloud.relay_usage());
    let infos = devices.unwrap_or_default();
    m.note_departed(&infos);
    let kinds: HashMap<String, Option<String>> = infos.iter().map(|d| (d.device_id.clone(), d.kind.clone())).collect();
    super::controller::set_kinds(&kinds);
    let online = usage.ok().and_then(|u| u.online());
    Ok(m.roster.as_ref().map(|r| device_rows(r, &m.cloud.device_id(), &infos, online.as_ref())).unwrap_or_default())
}

/// Names `device_id` in the account (`None` clears it) and answers the name
/// the account stored. Any device may name itself; naming another needs a
/// signer (the cloud checks). Naming this computer also names it here.
/// Nothing is signed: no roster is written, so no approval is asked.
pub async fn rename(device_id: &str, name: Option<&str>) -> Result<Option<String>, SignerError> {
    let m = member()?;
    let stored = m.cloud.set_device_name(device_id, name).await?;
    if device_id == m.cloud.device_id() {
        if let Err(e) = super::names::adopt(stored.clone()) {
            // The next contact merges the two again.
            tracing::warn!("cloud_name_adopt_failed error={e}");
        }
        super::names::store_synced(stored.clone());
    }
    Ok(stored)
}

/// Requests to join that a signer can approve: sign-ins that committed
/// (invitation claims are for the signer that showed the invitation).
pub fn pending_rows(list: Vec<openagentd_cloud::api::Pending>) -> Vec<PendingRow> {
    list.into_iter()
        .filter(|p| p.commit.is_some() && p.auth_pub.is_some() && p.invite_slot.is_none())
        .filter_map(|p| {
            let roles = p.requested()?.roles;
            Some(PendingRow {
                fingerprint: keys::fingerprint(&p.device_id)?,
                enrollment_id: p.enrollment_id,
                country: p.country,
                created_at: p.created_at,
                expires_at: p.expires_at,
                kind: p.kind,
                server: roles.server,
                client: roles.client,
            })
        })
        .collect()
}

/// Pending requests, or none when this host is not a signer. Mostly the
/// kept answer ([`super::waiting`] says when the cloud is asked).
pub async fn pending() -> Result<Vec<PendingRow>, SignerError> {
    let m = member()?;
    if !m.is_signer() {
        return Ok(vec![]);
    }
    let connected = matches!(super::status(), super::Status::Connected { relay: super::RelayState::Online, .. });
    let by = (m.cloud.device_id(), m.cloud.account_id.clone());
    Ok(super::waiting::rows(by, connected, async || Ok(pending_rows(m.cloud.pending_list().await?))).await?)
}

/// Starts approving `enrollment_id` and waits (up to 3 minutes) for the
/// other device to reveal, so both screens show the code.
pub async fn approve_begin(enrollment_id: &str) -> Result<ApprovalView, SignerError> {
    let mut m = synced().await?;
    if !m.is_signer() {
        return Err(FlowError::NotSigner.into());
    }
    let pending = m.cloud.pending(enrollment_id).await?;
    let mut approval = flows::begin_approval(&mut m, pending).await?;
    let pace = super::engine::paced(Pace { every: Duration::from_secs(1), timeout: Duration::from_secs(180) });
    let revealed = flows::await_reveal(&mut m, &mut approval, pace).await;
    // One that failed may have been cancelled.
    super::waiting::changed();
    let code = revealed?;
    let mut open = approvals().lock().expect("approvals");
    make_room(&mut open, enrollment_id, MAX_OPEN_APPROVALS);
    open.insert(enrollment_id.to_string(), (Instant::now(), approval));
    Ok(ApprovalView { code: code.code, fingerprint: code.fingerprint, kind: code.kind, server: code.roles.server, client: code.roles.client })
}

/// The person compared the codes and approved: write the roster that adds
/// the device with `grant` (its requested roles or fewer).
pub async fn approve_confirm(enrollment_id: &str, grant: Grant) -> Result<(), SignerError> {
    let approval = {
        let mut open = approvals().lock().expect("approvals");
        let asked = open.get(enrollment_id).ok_or(SignerError::NoApproval)?.1.requested();
        // A role it did not ask for: refused, and the approval stays open
        // so the person can confirm with the right roles.
        if !grant.roles.is_valid() || !grant.roles.within(asked) {
            return Err(FlowError::Roles.into());
        }
        open.remove(enrollment_id).expect("checked").1
    };
    let mut m = member()?;
    note_departed(&mut m).await;
    let confirmed = flows::confirm_approval(&mut m, approval, grant).await;
    super::waiting::changed();
    let r = confirmed?;
    tracing::info!("cloud_device_approved version={}", r.version());
    wrote(&r);
    Ok(())
}

/// The codes differ, or the person said no: cancel the request.
pub async fn approve_reject(enrollment_id: &str) -> Result<(), SignerError> {
    let approval = approvals().lock().expect("approvals").remove(enrollment_id).map(|(_, a)| a);
    let m = member()?;
    let result = match approval {
        Some(a) => flows::reject_approval(&m, a).await,
        None => m.cloud.cancel_pending(enrollment_id).await.map_err(FlowError::from),
    };
    super::waiting::changed();
    match result {
        Ok(()) => Ok(()),
        Err(FlowError::Api(a)) if a.is("not_found") => Ok(()),
        Err(e) => Err(e.into()),
    }
}

/// Removes another device from the account.
pub async fn remove(device_id: &str) -> Result<(), SignerError> {
    let mut m = synced().await?;
    if device_id == m.cloud.device_id() {
        return Err(FlowError::NotSigner.into());
    }
    let r = m.remove(device_id).await?;
    tracing::info!("cloud_device_removed version={}", r.version());
    wrote(&r);
    Ok(())
}

/// Lets `device_id` approve others too (the route checked the app's proof).
/// Its keys and roles stay as they are.
pub async fn make_approver(device_id: &str) -> Result<(), SignerError> {
    let mut m = synced().await?;
    let r = m.make_approver(device_id).await?;
    tracing::info!("cloud_device_made_approver version={}", r.version());
    wrote(&r);
    Ok(())
}

/// The grant a confirm asks for, checked by `flows::confirm_approval`.
pub fn grant(signer: bool, server: bool, client: bool) -> Grant {
    Grant { signer, roles: Roles { server, client } }
}

#[cfg(test)]
mod tests {
    use super::*;
    use openagentd_cloud::api::Pending;
    use openagentd_cloud::encoding::b64;
    use openagentd_cloud::keys::DeviceKeys;

    fn pending(k: &DeviceKeys, roles: Roles, slot: Option<&str>) -> Pending {
        Pending {
            enrollment_id: "e".repeat(22),
            device_id: k.id(),
            auth_pub: Some(b64(&k.auth.public())),
            pubs: b64(&k.pubs(roles)),
            commit: Some(b64(&[1; 32])),
            n_a: None,
            n_a_by: None,
            n_n: None,
            country: Some("VN".into()),
            created_at: Some(1),
            expires_at: Some(2),
            invite_slot: slot.map(String::from),
            proof: None,
            kind: Some("linux".into()),
        }
    }

    #[test]
    fn a_full_set_drops_the_approval_open_longest() {
        let start = Instant::now();
        let mut open: HashMap<String, (Instant, u8)> = (0..4u8).map(|i| (format!("e{i}"), (start + Duration::from_secs(u64::from(i)), i))).collect();
        // The third began first of all: it goes, wherever the map keeps it.
        open.insert("e2".into(), (start - Duration::from_secs(60), 2));
        make_room(&mut open, "new", 4);
        assert_eq!(open.len(), 3);
        assert!(!open.contains_key("e2"));
        // One already open is replaced in place: nothing is dropped for it.
        make_room(&mut open, "e0", 3);
        assert_eq!(open.len(), 3);
    }

    #[test]
    fn pending_rows_show_the_requested_roles_and_skip_invitations() {
        let a = DeviceKeys::generate();
        let rows = pending_rows(vec![pending(&a, Roles::SERVER, None), pending(&DeviceKeys::generate(), Roles::BOTH, Some("slot"))]);
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].server, rows[0].client), (true, false));
        assert_eq!(rows[0].fingerprint, a.fingerprint());
        // A request whose pubs do not parse is not shown at all.
        let mut bad = pending(&a, Roles::BOTH, None);
        bad.pubs = b64(br#"{"v":1}"#);
        assert!(pending_rows(vec![bad]).is_empty());
    }

    fn info(k: &DeviceKeys, name: Option<&str>, revoked_at: Option<u64>) -> DeviceInfo {
        DeviceInfo { device_id: k.id(), signer: false, added_at: Some(0), revoked_at, kind: Some("macos".into()), name: name.map(String::from) }
    }

    #[test]
    fn rows_hide_departed_devices_and_carry_names() {
        use openagentd_cloud::roster::{sign, Body, Device};
        let (me, phone, left, unlisted) = (DeviceKeys::generate(), DeviceKeys::generate(), DeviceKeys::generate(), DeviceKeys::generate());
        let body = Body::genesis("acct", &[7; 32], Device::of(&me, true, Roles::BOTH));
        let devices =
            vec![Device::of(&me, true, Roles::BOTH), Device::of(&phone, true, Roles::CLIENT), Device::of(&left, false, Roles::BOTH), Device::of(&unlisted, false, Roles::SERVER)];
        let r = sign(&Body { devices, ..body }, &me.id(), &me.sign);
        let infos = [info(&me, Some("studio"), None), info(&phone, Some("  Hoang's\u{202e} iPhone "), None), info(&left, Some("old"), Some(1))];
        let rows = device_rows(&r, &me.id(), &infos, None);
        let ids: Vec<&str> = rows.iter().map(|d| d.device_id.as_str()).collect();
        assert_eq!(ids, [me.id().as_str(), phone.id().as_str(), unlisted.id().as_str()], "the one that left is hidden; the one the cloud does not list stays");
        assert_eq!(rows[0].name.as_deref(), Some("studio"));
        assert!(rows[0].me && !rows[1].me);
        assert_eq!(rows[1].name.as_deref(), Some("Hoang's iPhone"), "a name is cleaned as it is read");
        assert_eq!((rows[2].name.as_deref(), rows[2].kind.as_deref()), (None, None));
        // A failed device read hides nothing and names nothing.
        let rows = device_rows(&r, &me.id(), &[], None);
        assert_eq!(rows.len(), 4);
        assert!(rows.iter().all(|d| d.name.is_none()));
        assert_eq!(serde_json::to_value(&rows[0]).unwrap()["name"], serde_json::Value::Null, "the key is always there");
    }
}
