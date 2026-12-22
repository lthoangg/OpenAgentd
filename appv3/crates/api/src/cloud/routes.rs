//! `/api/cloud/*`: this server's OpenAgentd Cloud account. Separate from
//! `/api/auth/*`, which is model-provider sign-in.
//!
//! Anyone who may use the API can read the status. Everything else (signing
//! in or out, the recovery step, recovering the account with its recovery
//! code (`recover`, `recovered/ack`), and the signer routes: devices,
//! renaming one (`devices/name`), pending requests, approving, removing)
//! only answers the machine itself: an unproxied loopback caller on the
//! private listener, never a relayed device or a LAN client.
//!
//! The routes that sign a roster, `approve/confirm`, `invite/add`,
//! `devices/remove` and `devices/approver` (let a device approve others
//! too), also need the desktop app's proof that the person
//! approved ([`super::approval`]): a loopback caller alone may be an
//! agent's shell. So do `invite/start` and `invite/poll`, which sign
//! nothing but hand out an invitation link (a bearer secret) and its
//! candidates. Creating the account (`recovery`, the genesis roster of an
//! empty account) does not, and neither do the other routes that sign
//! nothing (cancelling is always safe; naming a device writes no roster;
//! recovering is the person typing the recovery code here).
//!
//! `open`, `close` and `poke` drive this computer's links to the account's
//! other computers ([`super::controller`]). Local only too: a relayed device
//! never hops on to another computer through this one.

use axum::extract::ConnectInfo;
use axum::http::{Extensions, HeaderMap};
use axum::response::Response;
use axum::routing::{get, post};
use axum::Router;

use crate::error::{ApiError, ApiResult};
use crate::middleware::{ConnInfo, Peer, RelayPeer};
use crate::util::json;
use crate::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/status", get(status))
        .route("/login", post(login))
        .route("/login/cancel", post(cancel))
        .route("/number", post(number))
        .route("/join", post(join))
        .route("/logout", post(logout))
        .route("/reload", post(reload))
        .route("/recovery", post(recovery))
        .route("/recover", post(recover))
        .route("/recovered/ack", post(recovered_ack))
        .route("/devices", get(devices))
        .route("/devices/name", post(rename_device))
        .route("/devices/approver", post(make_approver))
        .route("/devices/remove", post(remove_device))
        .route("/pending", get(pending))
        .route("/approve/begin", post(approve_begin))
        .route("/approve/confirm", post(approve_confirm))
        .route("/approve/reject", post(approve_reject))
        .route("/invite/start", post(invite_start))
        .route("/invite/poll", post(invite_poll))
        .route("/invite/add", post(invite_add))
        .route("/invite/cancel", post(invite_cancel))
        .route("/direct", get(direct_answer))
        .route("/direct/setting", get(direct_setting).post(set_direct_setting))
        .route("/open", post(open))
        .route("/close", post(close))
        .route("/poke", post(poke))
        .route("/link/route", post(link_route))
}

/// The roles a computer asks for when it signs in or joins (spec 4):
/// `{ "server": bool, "client": bool }`, both on when absent.
#[derive(serde::Deserialize, Default)]
struct RolesBody {
    server: Option<bool>,
    client: Option<bool>,
    /// The caller opens the sign-in page in a browser on this computer (the
    /// desktop app), so it can return by itself.
    #[serde(default)]
    back: bool,
}

impl RolesBody {
    fn roles(&self) -> ApiResult<openagentd_cloud::keys::Roles> {
        let roles = openagentd_cloud::keys::Roles { server: self.server.unwrap_or(true), client: self.client.unwrap_or(true) };
        if roles.is_valid() {
            Ok(roles)
        } else {
            Err(ApiError::new(400, "Choose at least one: use as server, or use as client."))
        }
    }
}

/// A small JSON body, or the default for an empty one.
fn body_or_default<T: serde::de::DeserializeOwned + Default>(body: &[u8]) -> ApiResult<T> {
    if body.iter().all(u8::is_ascii_whitespace) {
        return Ok(T::default());
    }
    if body.len() > 4096 {
        return Err(ApiError::new(400, "Request too large."));
    }
    serde_json::from_slice(body).map_err(|_| ApiError::new(400, "Malformed request."))
}

fn body_of<T: serde::de::DeserializeOwned>(body: &[u8]) -> ApiResult<T> {
    if body.len() > 4096 {
        return Err(ApiError::new(400, "Request too large."));
    }
    serde_json::from_slice(body).map_err(|_| ApiError::new(400, "Malformed request."))
}

/// Whether the caller is this machine's own user: not relayed, not
/// proxied, a loopback peer on the private listener.
pub fn is_local_caller(ext: &Extensions) -> bool {
    if ext.get::<RelayPeer>().is_some() {
        return false;
    }
    if ext.get::<Peer>().is_some_and(|p| p.proxied) {
        return false;
    }
    let Some(conn) = ext.get::<ConnectInfo<ConnInfo>>().map(|c| c.0) else { return false };
    let loopback = conn.remote.is_some_and(|a| a.ip().to_canonical().is_loopback());
    // Before `install` (no server listening yet) nothing is local.
    let private = super::private_port().is_some_and(|p| conn.local.is_some_and(|a| a.port() == p));
    loopback && private
}

fn local_only(ext: &Extensions) -> ApiResult<()> {
    if is_local_caller(ext) {
        Ok(())
    } else {
        tracing::warn!("cloud_account_route_refused relayed={}", ext.get::<RelayPeer>().is_some());
        Err(ApiError::new(403, "Only this computer can change its account."))
    }
}

fn status_json() -> ApiResult<Response> {
    Ok(json(serde_json::to_value(super::status()).map_err(ApiError::internal)?))
}

/// Anyone who may use the API sees the state; only this computer sees a
/// sign-in code in progress (it would let another device finish it) or
/// the 6-digit code of a join (a relayed device must not read it off), and
/// the scan code (a bearer secret) and the numbers to pick from.
async fn status(ext: Extensions) -> ApiResult<Response> {
    let mut v = serde_json::to_value(super::status()).map_err(ApiError::internal)?;
    redact_for_remote(&mut v, is_local_caller(&ext));
    Ok(json(v))
}

fn redact_for_remote(v: &mut serde_json::Value, local: bool) {
    if local {
        return;
    }
    let state = v["state"].as_str().unwrap_or_default().to_string();
    if let Some(o) = v.as_object_mut() {
        match state.as_str() {
            "signing_in" => o.retain(|k, _| k == "state" || k == "fingerprint"),
            // The recovery code is for the person at this computer only.
            "recovery" => o.retain(|k, _| k == "state"),
            "joining" => {
                o.remove("code");
            }
            "confirming" => o.retain(|k, _| k == "state" || k == "fingerprint"),
            _ => {}
        }
    }
}

async fn login(ext: Extensions, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    let asked = body_or_default::<RolesBody>(&body)?;
    super::begin_sign_in(asked.roles()?, asked.back);
    // The first answer (the user code) usually arrives within a second.
    for _ in 0..30 {
        if !matches!(super::status(), super::Status::Guest { .. }) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    status_json()
}

/// Longest invitation link accepted (the real ones are about 150 bytes).
const MAX_LINK: usize = 512;

/// Joins by invitation link, `{ "link": "agentd://invite?…" }`. The link is
/// a bearer secret: it is held only for the claim, and never logged.
async fn join(ext: Extensions, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    #[derive(serde::Deserialize)]
    struct Body {
        link: String,
        #[serde(flatten)]
        roles: RolesBody,
    }
    if body.len() > MAX_LINK + 64 {
        return Err(ApiError::new(400, "That is not an invitation link."));
    }
    let parsed: Body = serde_json::from_slice(&body).map_err(|_| ApiError::new(400, "That is not an invitation link."))?;
    let roles = parsed.roles.roles()?;
    let link = zeroize::Zeroizing::new(parsed.link);
    if link.len() > MAX_LINK {
        return Err(ApiError::new(400, "That is not an invitation link."));
    }
    super::begin_join(link, roles).map_err(|_| ApiError::new(400, "That is not an invitation link."))?;
    // The claim usually answers within a second.
    for _ in 0..30 {
        if !matches!(super::status(), super::Status::Guest { .. }) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    status_json()
}

async fn cancel(ext: Extensions) -> ApiResult<Response> {
    local_only(&ext)?;
    super::cancel_sign_in().await;
    status_json()
}

/// `{ "number": "47" }`: the number the person picked on the confirming
/// step (scan to add). One answer: the right one keeps the account, any
/// other leaves it. Answers once the sign-in has ended either way.
async fn number(ext: Extensions, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    #[derive(serde::Deserialize)]
    struct Body {
        number: String,
    }
    let b: Body = body_of(&body)?;
    if b.number.len() > 8 || !super::pick_number(b.number) {
        return Err(ApiError::new(409, "This computer is not asking for a number."));
    }
    for _ in 0..50 {
        if !matches!(super::status(), super::Status::Confirming { .. }) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    status_json()
}

async fn logout(ext: Extensions) -> ApiResult<Response> {
    local_only(&ext)?;
    super::sign_out().await;
    status_json()
}

async fn reload(ext: Extensions) -> ApiResult<Response> {
    local_only(&ext)?;
    super::reload().await;
    status_json()
}

/// `{ "first": "ABCD", "second": "EFGH" }`: two groups of the recovery
/// code typed back. Creates the account with this computer as its first
/// device.
async fn recovery(ext: Extensions, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    #[derive(serde::Deserialize)]
    struct Body {
        first: String,
        second: String,
    }
    let b: Body = body_of(&body)?;
    match super::confirm_recovery(&b.first, &b.second).await {
        Ok(_) => status_json(),
        Err(super::RecoveryError::NotAsked) => Err(ApiError::new(409, "Sign in again to set up the account.")),
        Err(super::RecoveryError::Mismatch { first, second }) => Err(ApiError::new(400, format!("Those are not groups {first} and {second}. Check the code you saved."))),
        Err(super::RecoveryError::Failed(e)) => Err(signer_error(super::signer::SignerError::Flow(e))),
    }
}

/// What a signer route's failure says to the person.
fn signer_error(e: super::signer::SignerError) -> ApiError {
    use super::signer::SignerError;
    use openagentd_cloud::flows::FlowError;
    match e {
        SignerError::NotSignedIn => ApiError::new(409, "This computer is not signed in."),
        SignerError::NoApproval => ApiError::new(409, "Start the approval again."),
        SignerError::Flow(f) => {
            tracing::info!("cloud_signer_route_failed reason={}", super::engine::reason(&f));
            // Refusals with their own wording (account full, rate limited, …).
            if let Some(text) = super::engine::message(&f) {
                let status = match &f {
                    FlowError::Api(a) if a.status == 429 => 429,
                    FlowError::Api(a) if a.status == 0 => 502,
                    _ => 409,
                };
                return ApiError::new(status, text);
            }
            match f {
                FlowError::NotSigner => ApiError::new(403, "This computer cannot approve devices."),
                FlowError::Roles => ApiError::new(400, "A device can only get the roles it asked for, and needs at least one."),
                FlowError::JoinEnded | FlowError::TimedOut => ApiError::new(409, "The request was cancelled or expired."),
                // A stable code beside the words, for a page that acts on it.
                FlowError::NotInAccount => {
                    ApiError::with_detail(409, serde_json::json!({ "code": "device_not_in_account", "message": "That device is no longer in your account." }))
                }
                FlowError::InviteCompromised => ApiError::new(409, "Someone else has this invitation, so nobody was added. Show a new one."),
                FlowError::CommitMismatch => ApiError::new(409, "Request cancelled. If you didn't start it, someone may be trying to join your account."),
                FlowError::Roster(rule) => ApiError::new(502, format!("The account's device list failed a check ({rule}). Nothing was changed.")),
                FlowError::Problem(_) => ApiError::new(409, "Your account is not available right now."),
                FlowError::Api(a) if a.status == 0 => ApiError::new(502, "No connection to OpenAgentd. Check your network."),
                FlowError::Api(a) => ApiError::new(502, format!("OpenAgentd answered {} ({}).", a.status, a.code)),
                other => ApiError::new(502, other.to_string()),
            }
        }
    }
}

fn json_of<T: serde::Serialize>(v: &T) -> ApiResult<Response> {
    Ok(json(serde_json::to_value(v).map_err(ApiError::internal)?))
}

/// Longest recovery code accepted (a code is 52 characters with its dashes).
const MAX_RECOVERY_CODE: usize = 128;

const NOT_A_RECOVERY_CODE: &str = "That is not a recovery code. Check it and type it again.";

/// `{ "code": "ABCD-…", "server"?: bool, "client"?: bool }`: signs this
/// computer in and recovers the account with its recovery code, for when no
/// device that approves is left. The status becomes `signing_in` with
/// `recovering: true` (the person approves its code in the browser); once
/// it is approved, this computer is the account's only device and it
/// approves others, the rest are signed out. The code is a secret:
/// zeroized after use and never logged. A mistyped one is refused here
/// before any sign-in.
async fn recover(ext: Extensions, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    #[derive(serde::Deserialize)]
    struct Body {
        code: String,
        #[serde(flatten)]
        roles: RolesBody,
    }
    if body.len() > MAX_RECOVERY_CODE + 80 {
        return Err(ApiError::new(400, NOT_A_RECOVERY_CODE));
    }
    let parsed: Body = serde_json::from_slice(&body).map_err(|_| ApiError::new(400, NOT_A_RECOVERY_CODE))?;
    let code = zeroize::Zeroizing::new(parsed.code);
    if code.len() > MAX_RECOVERY_CODE || openagentd_cloud::recovery::decode(&code).is_err() {
        return Err(ApiError::new(400, NOT_A_RECOVERY_CODE));
    }
    let roles = parsed.roles.roles()?;
    super::begin_recover(code, roles, parsed.roles.back);
    // The first answer (the user code) usually arrives within a second.
    for _ in 0..30 {
        if !matches!(super::status(), super::Status::Guest { .. }) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    status_json()
}

/// The person saw that the account was recovered here: `recovered` leaves
/// the status.
async fn recovered_ack(ext: Extensions) -> ApiResult<Response> {
    local_only(&ext)?;
    super::ack_recovered();
    status_json()
}

async fn devices(ext: Extensions) -> ApiResult<Response> {
    local_only(&ext)?;
    json_of(&super::signer::devices().await.map_err(signer_error)?)
}

/// `{ "device_id": string, "name": string | null }`: names a device of the
/// account (an empty name or null clears it) and answers `{ device_id, name
/// }` with the name the account stored. Any device may name itself; naming
/// another needs this computer to be one that approves. Naming this computer
/// also names it here (its server name). Nothing is signed, so no approval.
async fn rename_device(ext: Extensions, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    #[derive(serde::Deserialize)]
    struct Body {
        device_id: String,
        name: Option<String>,
    }
    let b: Body = body_of(&body)?;
    if !openagentd_cloud::keys::is_device_id(&b.device_id) {
        return Err(ApiError::new(400, "Malformed request."));
    }
    let name = b.name.as_deref().and_then(openagentd_cloud::names::clean);
    let stored = super::signer::rename(&b.device_id, name.as_deref()).await.map_err(rename_error)?;
    Ok(json(serde_json::json!({ "device_id": b.device_id, "name": stored })))
}

/// What a rename's failure says to the person.
fn rename_error(e: super::signer::SignerError) -> ApiError {
    use super::signer::SignerError;
    use openagentd_cloud::flows::FlowError;
    if let SignerError::Flow(FlowError::Api(a)) = &e {
        if a.is("not_signer") {
            return ApiError::new(403, "Only a device that approves others can rename this device.");
        }
        if a.is("unknown_device") {
            return ApiError::new(409, "That device is no longer in your account.");
        }
        if a.is("rate_limited") {
            return ApiError::new(429, "Too many renames. Try again in a few minutes.");
        }
        if a.is("invalid_request") {
            return ApiError::new(400, "Use 1 to 40 characters, on one line.");
        }
    }
    signer_error(e)
}

/// Where a session's device reaches this host directly (spec 5.5). Only
/// a device of the account, inside a session (relay or direct), gets it:
/// never a local, LAN or browser caller, so addresses reach nobody else.
async fn direct_answer(ext: Extensions) -> ApiResult<Response> {
    if ext.get::<RelayPeer>().is_none() {
        return Err(ApiError::new(403, "Only devices of the account can ask."));
    }
    json_of(&super::direct::answer())
}

/// The switch in Settings → Switch computer: `{ "on": bool, "port": u16 | null }`,
/// `port` while direct sessions are accepted. Only this computer reads or
/// changes it.
async fn direct_setting(ext: Extensions) -> ApiResult<Response> {
    local_only(&ext)?;
    json_of(&direct_setting_view(super::direct::setting().on))
}

fn direct_setting_view(on: bool) -> serde_json::Value {
    let port = super::direct::listening_port().filter(|_| on);
    serde_json::json!({ "on": on, "port": port })
}

#[derive(serde::Deserialize)]
struct DirectSettingBody {
    on: bool,
}

async fn set_direct_setting(ext: Extensions, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    let b: DirectSettingBody = body_of(&body)?;
    let s = super::direct::set_enabled(b.on);
    json_of(&direct_setting_view(s.on))
}

async fn pending(ext: Extensions) -> ApiResult<Response> {
    local_only(&ext)?;
    json_of(&super::signer::pending().await.map_err(signer_error)?)
}

#[derive(serde::Deserialize)]
struct EnrollmentBody {
    enrollment_id: String,
}

fn enrollment_id(body: &[u8]) -> ApiResult<String> {
    let b: EnrollmentBody = body_of(body)?;
    // Ids go into a URL path: the shape is checked before anything else.
    if !openagentd_cloud::api::valid_enrollment_id(&b.enrollment_id) {
        return Err(ApiError::new(400, "Malformed request."));
    }
    Ok(b.enrollment_id)
}

async fn approve_begin(ext: Extensions, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    let id = enrollment_id(&body)?;
    json_of(&super::signer::approve_begin(&id).await.map_err(signer_error)?)
}

/// `{ enrollment_id, signer, server, client }`: the codes matched and the
/// person approved in the desktop app (after Touch ID where available),
/// which sends its proof for exactly this request.
async fn approve_confirm(ext: Extensions, headers: HeaderMap, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    #[derive(serde::Deserialize)]
    struct Body {
        enrollment_id: String,
        signer: bool,
        server: bool,
        client: bool,
    }
    let b: Body = body_of(&body)?;
    if !openagentd_cloud::api::valid_enrollment_id(&b.enrollment_id) {
        return Err(ApiError::new(400, "Malformed request."));
    }
    // Before the open approval is touched: a refused confirm leaves it open.
    let action = openagentd_cloud::approval::Action::Approve { signer: b.signer, server: b.server, client: b.client };
    super::approval::require(&headers, action, &b.enrollment_id)?;
    super::signer::approve_confirm(&b.enrollment_id, super::signer::grant(b.signer, b.server, b.client)).await.map_err(signer_error)?;
    status_json()
}

async fn approve_reject(ext: Extensions, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    let id = enrollment_id(&body)?;
    super::signer::approve_reject(&id).await.map_err(signer_error)?;
    status_json()
}

/// Opens an invitation and answers its link (a bearer secret: never
/// logged). Needs the app's proof for `invite` on `start`.
async fn invite_start(ext: Extensions, headers: HeaderMap) -> ApiResult<Response> {
    local_only(&ext)?;
    super::approval::require(&headers, openagentd_cloud::approval::Action::Invite, "start")?;
    json_of(&super::invite::start().await.map_err(signer_error)?)
}

/// `{ slot_id }`: the open invitation's candidates. Needs the app's proof
/// for `invite` on that slot id.
async fn invite_poll(ext: Extensions, headers: HeaderMap, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    #[derive(serde::Deserialize)]
    struct Body {
        slot_id: String,
    }
    let b: Body = body_of(&body)?;
    if !openagentd_cloud::api::valid_slot_id(&b.slot_id) {
        return Err(ApiError::new(400, "Malformed request."));
    }
    super::approval::require(&headers, openagentd_cloud::approval::Action::Invite, &b.slot_id)?;
    json_of(&super::invite::poll(&b.slot_id).await.map_err(signer_error)?)
}

/// `{ enrollment_id, signer, server, client }`: the person checked the
/// candidate's kind and fingerprint and clicked Add (after Touch ID where
/// available); the same proof as `approve/confirm`.
async fn invite_add(ext: Extensions, headers: HeaderMap, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    #[derive(serde::Deserialize)]
    struct Body {
        enrollment_id: String,
        signer: bool,
        server: bool,
        client: bool,
    }
    let b: Body = body_of(&body)?;
    if !openagentd_cloud::api::valid_enrollment_id(&b.enrollment_id) {
        return Err(ApiError::new(400, "Malformed request."));
    }
    // Before the open invitation is touched: a refused add leaves it open.
    let action = openagentd_cloud::approval::Action::Approve { signer: b.signer, server: b.server, client: b.client };
    super::approval::require(&headers, action, &b.enrollment_id)?;
    super::invite::add(&b.enrollment_id, super::signer::grant(b.signer, b.server, b.client)).await.map_err(signer_error)?;
    status_json()
}

async fn invite_cancel(ext: Extensions) -> ApiResult<Response> {
    local_only(&ext)?;
    super::invite::cancel().await;
    status_json()
}

async fn remove_device(ext: Extensions, headers: HeaderMap, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    #[derive(serde::Deserialize)]
    struct Body {
        device_id: String,
    }
    let b: Body = body_of(&body)?;
    if !openagentd_cloud::keys::is_device_id(&b.device_id) {
        return Err(ApiError::new(400, "Malformed request."));
    }
    super::approval::require(&headers, openagentd_cloud::approval::Action::Remove, &b.device_id)?;
    super::signer::remove(&b.device_id).await.map_err(signer_error)?;
    status_json()
}

#[derive(serde::Deserialize)]
struct DeviceBody {
    device_id: String,
}

fn device_id(body: &[u8]) -> ApiResult<String> {
    let b: DeviceBody = body_of(body)?;
    if !openagentd_cloud::keys::is_device_id(&b.device_id) {
        return Err(ApiError::new(400, "Malformed request."));
    }
    Ok(b.device_id)
}

/// `{ device_id }`: lets a device of the account approve others too. Writes
/// a roster, so it needs the app's proof for `promote` on that device id.
async fn make_approver(ext: Extensions, headers: HeaderMap, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    let id = device_id(&body)?;
    super::approval::require(&headers, openagentd_cloud::approval::Action::Promote, &id)?;
    super::signer::make_approver(&id).await.map_err(signer_error)?;
    status_json()
}

/// `{ device_id }`: opens a computer of the account through its link and
/// answers `{ origin, key, device }`, the loopback bridge the desktop app
/// switches a window to. `key` is a bearer secret for that origin.
async fn open(ext: Extensions, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    let id = device_id(&body)?;
    if !matches!(super::status(), super::Status::Connected { .. }) {
        return Err(ApiError::new(409, "This computer is not signed in."));
    }
    let opened = super::controller::open(&id).await.map_err(|text| ApiError::new(409, text))?;
    json_of(&opened)
}

/// `{ device_id }`: no window uses that computer any more.
async fn close(ext: Extensions, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    let id = device_id(&body)?;
    super::controller::close(&id).await;
    Ok(json(serde_json::json!({ "ok": true })))
}

/// `{ device_id }`: the route this computer's link to it is on, for its
/// row (`{ "route": "direct" | "relay" | "connecting" | "down" | "none" }`).
async fn link_route(ext: Extensions, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    let id = device_id(&body)?;
    Ok(json(serde_json::json!({ "route": super::controller::route(&id).await })))
}

/// `{ why: "resumed" | "network_changed" | "user_retry" }`: the app came
/// back or the network changed; every link checks itself now. (A desktop
/// app in the background still shows its notch, so it never stops them.)
async fn poke(ext: Extensions, body: axum::body::Bytes) -> ApiResult<Response> {
    local_only(&ext)?;
    #[derive(serde::Deserialize)]
    struct Body {
        why: String,
    }
    let b: Body = body_of(&body)?;
    let why = match b.why.as_str() {
        "resumed" => openagentd_cloud::link::Poke::Resumed,
        "network_changed" => openagentd_cloud::link::Poke::NetworkChanged,
        "user_retry" => openagentd_cloud::link::Poke::UserRetry,
        _ => return Err(ApiError::new(400, "Unknown reason.")),
    };
    super::controller::poke(why);
    Ok(json(serde_json::json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::super::{RelayState, Status};
    use super::redact_for_remote;

    fn seen(s: Status, local: bool) -> serde_json::Value {
        let mut v = serde_json::to_value(s).unwrap();
        redact_for_remote(&mut v, local);
        v
    }

    #[test]
    fn a_remote_caller_never_sees_a_code() {
        let joining = || Status::Joining { fingerprint: "3F9A 21C4".into(), code: Some("123456".into()) };
        assert_eq!(seen(joining(), true)["code"], "123456");
        let v = seen(joining(), false);
        assert!(v.get("code").is_none(), "{v}");
        assert_eq!((v["state"].as_str(), v["fingerprint"].as_str()), (Some("joining"), Some("3F9A 21C4")));
        let signing = || Status::SigningIn {
            user_code: "ABCD-EFGH".into(),
            url: "https://account.openagentd.dev/device?code=ABCD-EFGH".into(),
            return_url: Some("https://account.openagentd.dev/device?code=ABCD-EFGH&back=50123".into()),
            fingerprint: "3F9A".into(),
            expires_in: 600,
            add_link: Some("agentd://add?c=ABCDEFGH&d=x&k=y".into()),
            recovering: false,
        };
        assert_eq!(seen(signing(), true)["add_link"], "agentd://add?c=ABCDEFGH&d=x&k=y");
        let v = seen(signing(), false);
        assert!(v.get("user_code").is_none() && v.get("url").is_none() && v.get("return_url").is_none() && v.get("add_link").is_none(), "{v}");
        // The numbers to pick from stay on this computer too.
        let confirming = || Status::Confirming { fingerprint: "3F9A".into(), choices: ["12".into(), "47".into(), "83".into()] };
        assert_eq!(seen(confirming(), true)["choices"], serde_json::json!(["12", "47", "83"]));
        assert_eq!(seen(confirming(), false), serde_json::json!({"state": "confirming", "fingerprint": "3F9A"}));
        // Other states are unchanged.
        let connected = Status::Connected { fingerprint: "3F9A".into(), signer: false, server: true, client: true, relay: RelayState::Online, sessions: 1, recovered: false };
        assert_eq!(seen(connected.clone(), false), serde_json::to_value(&connected).unwrap());
        // The two flags show only when set, so an older page reads the same status.
        assert!(serde_json::to_value(&connected).unwrap().get("recovered").is_none());
        let back = Status::Connected { fingerprint: "3F9A".into(), signer: true, server: true, client: true, relay: RelayState::Online, sessions: 0, recovered: true };
        assert_eq!(serde_json::to_value(back).unwrap()["recovered"], true);
        let recovering = || Status::SigningIn {
            user_code: "ABCD-EFGH".into(),
            url: "https://account.openagentd.dev/device?code=ABCD-EFGH".into(),
            return_url: Some("https://account.openagentd.dev/device?code=ABCD-EFGH&back=50123".into()),
            fingerprint: "3F9A".into(),
            expires_in: 600,
            add_link: None,
            recovering: true,
        };
        assert_eq!(seen(recovering(), true)["recovering"], true);
        assert_eq!(seen(recovering(), false), serde_json::json!({"state": "signing_in", "fingerprint": "3F9A"}), "no code or page for another device");
        // The recovery code never leaves this computer.
        let recovery = Status::Recovery { code: "AAAA-BBBB".into(), check: [1, 2] };
        assert_eq!(seen(recovery.clone(), true)["code"], "AAAA-BBBB");
        assert_eq!(seen(recovery, false), serde_json::json!({"state": "recovery"}));
    }

    #[test]
    fn roles_default_to_both_and_need_one() {
        use super::RolesBody;
        use openagentd_cloud::keys::Roles;
        assert_eq!(RolesBody::default().roles().unwrap(), Roles::BOTH);
        assert_eq!(RolesBody { server: Some(false), client: None, back: false }.roles().unwrap(), Roles::CLIENT);
        assert!(RolesBody { server: Some(false), client: Some(false), back: false }.roles().is_err());
    }

    #[test]
    fn a_refused_rename_says_why_in_plain_words() {
        use super::super::signer::SignerError;
        use super::rename_error;
        use openagentd_cloud::api::ApiError as Cloud;
        use openagentd_cloud::flows::FlowError;
        let refused = |status: u16, code: &str| rename_error(SignerError::Flow(FlowError::Api(Cloud { status, code: code.into(), body: None, retry_after: None })));
        let text = |e: crate::error::ApiError| (e.status.as_u16(), e.detail.as_str().unwrap_or_default().to_string());
        assert_eq!(text(refused(403, "not_signer")), (403, "Only a device that approves others can rename this device.".to_string()));
        assert_eq!(text(refused(409, "unknown_device")), (409, "That device is no longer in your account.".to_string()));
        assert_eq!(text(refused(429, "rate_limited")), (429, "Too many renames. Try again in a few minutes.".to_string()));
        assert_eq!(text(refused(400, "invalid_request")), (400, "Use 1 to 40 characters, on one line.".to_string()));
        assert_eq!(refused(0, "network").status.as_u16(), 502, "no connection is not a refusal of the name");
        assert_eq!(rename_error(SignerError::NotSignedIn).status.as_u16(), 409);
    }
}
