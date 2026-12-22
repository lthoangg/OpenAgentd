//! Joining an account for a host, shared by the routes and the CLI: by
//! signing in and having a device already in the account approve this one
//! with the 6-digit code (`POST /api/cloud/login`, `agentd cloud login`),
//! or by showing a code a signer's phone scans (spec 4.3.1, the same
//! sign-in step), or by invitation link (`POST /api/cloud/join`,
//! `agentd cloud join`). An empty account ends in [`Outcome::EmptyAccount`]
//! with the session unspent: the caller shows the recovery code and runs
//! genesis (spec 4.1), so any computer can be the first device. With the
//! account's recovery code a computer takes the account over when no device
//! that approves is left (`POST /api/cloud/recover`, `agentd cloud recover`).

use openagentd_cloud::account_state::AccountProblem;
use openagentd_cloud::api::{Cloud, DeviceCode, Refusal};
use openagentd_cloud::endpoints::Endpoints;
use openagentd_cloud::flows::{self, FlowError, JoinStep, Member, Offer, Pace, ScanCode, Session, SignIn, Withdraw};
use openagentd_cloud::keys::{DeviceKeys, Roles};
use openagentd_cloud::signed_in::Listener;
use openagentd_cloud::store::Identity;
use tokio::sync::oneshot;

use super::Notice;

/// `pace`, polling every `OPENAGENTD_CLOUD_POLL_MS` ms instead when that
/// is set: debug builds only, so a test against a local fake cloud need not
/// wait out the real interval (release builds compile it out).
pub(crate) fn paced(pace: Pace) -> Pace {
    #[cfg(debug_assertions)]
    if let Some(ms) = std::env::var("OPENAGENTD_CLOUD_POLL_MS").ok().and_then(|v| v.parse().ok()) {
        return Pace { every: std::time::Duration::from_millis(ms), ..pace };
    }
    pace
}

/// Progress a UI shows.
pub enum Event<'a> {
    /// Show the user code, the page and this device's fingerprint, and the
    /// scan code as a QR code when there is one. The scan code is a bearer
    /// secret: shown on this step only, never logged.
    /// `return_url` is the same page for a browser on this computer: it
    /// comes back by itself after sign-in ([`Listener`]).
    Code { code: &'a DeviceCode, add_link: Option<&'a str>, return_url: Option<&'a str> },
    /// Waiting for a phone to approve; `code` once the 6 digits are known.
    Joining { fingerprint: String, code: Option<String> },
    /// Claimed an invitation: the phone shows this fingerprint and kind, and
    /// the person adds it there.
    Invited { fingerprint: String, kind: Option<&'static str> },
    /// A phone scanned the code: the person taps Add on it.
    Scanned { fingerprint: String },
    /// The phone added this computer: the person picks the number it shows
    /// among `choices` (or types it), within [`flows::NUMBER_TIMEOUT`].
    Number { choices: [String; 3] },
}

pub enum Outcome {
    /// Joined: the identity to store.
    Joined(Identity),
    /// The account has no devices yet. The session is unspent, so the
    /// caller can create the account with this device (genesis).
    EmptyAccount { member: Box<Member>, session: Session },
}

/// A short, non-secret reason for logs.
pub fn reason(e: &FlowError) -> String {
    match e {
        FlowError::Api(a) => format!("api:{}:{}", a.status, a.code),
        FlowError::Problem(p) => format!("problem:{p:?}"),
        FlowError::Roster(r) => format!("roster:{r}"),
        other => format!("{other:?}").split_whitespace().next().unwrap_or("error").to_string(),
    }
}

pub fn notice(e: &FlowError) -> Notice {
    match e {
        FlowError::Denied => Notice::Denied,
        FlowError::Expired | FlowError::TimedOut => Notice::Expired,
        FlowError::JoinEnded => Notice::JoinEnded,
        FlowError::CommitMismatch => Notice::CommitMismatch,
        FlowError::ConfirmMismatch => Notice::ConfirmMismatch,
        FlowError::WrongNumber => Notice::WrongNumber,
        FlowError::WrongRecoveryCode => Notice::WrongRecoveryCode,
        FlowError::Protocol(openagentd_cloud::Error::Invite) => Notice::InviteInvalid,
        FlowError::EmptyAccount => Notice::EmptyAccount,
        FlowError::Roles => Notice::Roles,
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
pub fn retry_after(e: &FlowError) -> Option<u64> {
    match e {
        FlowError::Api(a) => match a.refusal() {
            Some(Refusal::RateLimited { retry_after }) => retry_after,
            _ => None,
        },
        _ => None,
    }
}

/// What the person reads when signing in or joining ended with `e`, for
/// the CLI (the web UI words the same notices in `account-copy.tsx`). No
/// em or en dashes.
pub fn message(e: &FlowError) -> Option<String> {
    Some(match notice(e) {
        Notice::RateLimited => match retry_after(e) {
            Some(s) => format!("OpenAgentd is getting too many requests from this network. Try again in {}.", wait_text(s)),
            None => "OpenAgentd is getting too many requests from this network. Try again in a few minutes.".to_string(),
        },
        Notice::TooManyPending => "3 devices are already waiting to join; wait a few minutes or reject them on a device that approves.".to_string(),
        Notice::DeviceLimit => "Your account has 10 devices; remove one first.".to_string(),
        Notice::DeviceExists => "This device is already in your account or waiting to join. Sign in again to start over.".to_string(),
        Notice::Unreachable => "Could not reach OpenAgentd. Check your network and try again.".to_string(),
        Notice::WrongRecoveryCode => "That is not the recovery code of the account you signed in to. Nothing was changed.".to_string(),
        _ => return None,
    })
}

/// `45` → `45 seconds`, `60` → `1 minute`, `600` → `10 minutes`.
pub fn wait_text(secs: u64) -> String {
    match secs {
        0..=1 => "a moment".to_string(),
        2..=59 => format!("{secs} seconds"),
        60..=119 => "1 minute".to_string(),
        _ => format!("{} minutes", secs.div_ceil(60)),
    }
}

/// The listener the browser returns to and the page that sends it there;
/// neither when nothing asked for it or no port opened (the code works).
async fn way_back(back: bool, cloud: &Cloud, code: &DeviceCode) -> (Option<Listener>, Option<String>) {
    if !back {
        return (None, None);
    }
    match Listener::bind().await {
        Ok(l) => {
            let page = cloud.endpoints.return_page(&code.user_code, l.port());
            (Some(l), page)
        }
        Err(e) => {
            tracing::warn!(error = %e, "cloud: no port for the browser to return to; the sign-in code still works");
            (None, None)
        }
    }
}

/// Signs in a fresh device identity asking for `roles`, and joins the
/// account through a signer. With `number` (a person can answer), the
/// sign-in step also shows a scan code; when a phone scans it, the number
/// the person picks arrives on `number`. Without, only the browser way.
/// `back`: the caller opens a browser on this computer, so it may return here.
pub async fn sign_in(
    endpoints: Endpoints,
    http: reqwest::Client,
    roles: Roles,
    number: Option<oneshot::Receiver<String>>,
    back: bool,
    mut on: impl FnMut(Event<'_>),
) -> Result<Outcome, FlowError> {
    let keys = DeviceKeys::generate();
    let fingerprint = keys.fingerprint();
    let mut cloud = Cloud::new(http, endpoints, keys, None);
    cloud.roles = roles;
    let code = cloud.device_code().await?;
    let (listener, return_url) = way_back(back, &cloud, &code).await;
    let return_url = return_url.as_deref();
    let Some(number) = number else {
        on(Event::Code { code: &code, add_link: None, return_url });
        let session = flows::wait_for_session_at(&cloud, &code, listener).await?;
        return join_signed_in(cloud, session, &fingerprint, &mut on).await;
    };
    let scan = flows::scan_code(&cloud, &code);
    {
        let link = scan.link();
        on(Event::Code { code: &code, add_link: Some(&link), return_url });
    }
    match flows::wait_for_sign_in_at(&cloud, &code, listener).await? {
        SignIn::Session(session) => join_signed_in(cloud, session, &fingerprint, &mut on).await,
        SignIn::Offered(offer) => join_scanned(cloud, &scan, offer, number, &fingerprint, &mut on).await,
    }
}

/// Signed in on the account page: join with the 6-digit code.
async fn join_signed_in(cloud: Cloud, session: Session, fingerprint: &str, on: &mut impl FnMut(Event<'_>)) -> Result<Outcome, FlowError> {
    let mut member = Member::new(cloud, None);
    // A request that does not end in joining is withdrawn (also when this
    // future is dropped: the person closed the sheet).
    let joined = flows::join_with_code(&mut member, &session, paced(Pace::default()), |step| match step {
        JoinStep::Requested => on(Event::Joining { fingerprint: fingerprint.to_string(), code: None }),
        JoinStep::Code(code) => on(Event::Joining { fingerprint: fingerprint.to_string(), code: Some(code.to_string()) }),
    })
    .await;
    let roster = match joined {
        Ok(r) => r,
        Err(FlowError::EmptyAccount) => return Ok(Outcome::EmptyAccount { member: Box::new(member), session }),
        Err(e) => return Err(e),
    };
    Ok(Outcome::Joined(identity_of(&member, &roster)))
}

/// Signs in a fresh device identity in the browser, then recovers the
/// account with its recovery `code` (spec 4.4): this device becomes the
/// account's only device, one that approves, and the others are signed
/// out. No scan code: a phone of the account would only add this device,
/// and the person is here because none is left. A code that is not this
/// account's ends in [`FlowError::WrongRecoveryCode`] with nothing changed;
/// an account with no devices yet in [`Outcome::EmptyAccount`]. The code
/// is never logged or kept.
pub async fn recover(endpoints: Endpoints, http: reqwest::Client, roles: Roles, code: &str, back: bool, mut on: impl FnMut(Event<'_>)) -> Result<Outcome, FlowError> {
    // The shape first: a mistyped code needs no sign-in.
    if openagentd_cloud::recovery::decode(code).is_err() {
        return Err(FlowError::WrongRecoveryCode);
    }
    let mut cloud = Cloud::new(http, endpoints, DeviceKeys::generate(), None);
    cloud.roles = roles;
    let device = cloud.device_code().await?;
    let (listener, return_url) = way_back(back, &cloud, &device).await;
    on(Event::Code { code: &device, add_link: None, return_url: return_url.as_deref() });
    let session = flows::wait_for_session_at(&cloud, &device, listener).await?;
    let mut member = Member::new(cloud, None);
    match flows::recover(&mut member, &session, code).await {
        Ok(roster) => Ok(Outcome::Joined(identity_of(&member, &roster))),
        Err(FlowError::EmptyAccount) => Ok(Outcome::EmptyAccount { member: Box::new(member), session }),
        Err(e) => Err(e),
    }
}

/// A phone scanned the code (spec 4.3.1): claim its invitation, wait to be
/// added, then keep the account only if the person picks the phone's
/// number. Until then nothing is stored and no connector runs (the caller
/// stores the identity in [`Outcome::Joined`]); a wrong pick, a timeout,
/// or dropping this future (Cancel, Ctrl-C) leaves the account, and the
/// keys go with the dropped member.
async fn join_scanned(
    cloud: Cloud,
    scan: &ScanCode,
    offer: Offer,
    number: oneshot::Receiver<String>,
    fingerprint: &str,
    on: &mut impl FnMut(Event<'_>),
) -> Result<Outcome, FlowError> {
    let mut member = Member::new(cloud, None);
    let claim = flows::claim_offer(&mut member, scan, offer).await?;
    let withdraw = Withdraw::scanned(&member.cloud, &claim.enrollment_id);
    on(Event::Scanned { fingerprint: fingerprint.to_string() });
    let scanned = match flows::await_scanned(&mut member, claim, paced(Pace::default())).await {
        Ok(s) => {
            withdraw.keep();
            s
        }
        Err(e) => {
            withdraw.now().await;
            return Err(e);
        }
    };
    let leave = Withdraw::leave(&member.cloud);
    on(Event::Number { choices: openagentd_cloud::invite::number_choices(&scanned.number) });
    match await_number(number, &scanned.number).await {
        Ok(()) => {
            leave.keep();
            Ok(Outcome::Joined(identity_of(&member, &scanned.roster)))
        }
        Err(e) => {
            leave.now().await;
            Err(e)
        }
    }
}

async fn await_number(number: oneshot::Receiver<String>, expected: &str) -> Result<(), FlowError> {
    match tokio::time::timeout(flows::NUMBER_TIMEOUT, number).await {
        Ok(Ok(picked)) if picked.trim() == expected => Ok(()),
        Ok(Ok(_)) => Err(FlowError::WrongNumber),
        // No answer in time, or the asking side went away.
        Ok(Err(_)) | Err(_) => Err(FlowError::TimedOut),
    }
}

/// Joins the account in an invitation link with a fresh device identity.
/// The link is a bearer secret: it is never logged or stored.
pub async fn join_invite(endpoints: Endpoints, http: reqwest::Client, link: &str, roles: Roles, mut on: impl FnMut(Event<'_>)) -> Result<Outcome, FlowError> {
    let keys = DeviceKeys::generate();
    let fingerprint = keys.fingerprint();
    let mut member = Member::new(Cloud::new(http, endpoints, keys, None), None);
    member.cloud.roles = roles;
    let claim = flows::claim_invite(&mut member, link).await?;
    let withdraw = Withdraw::arm(&member.cloud, &claim.enrollment_id);
    on(Event::Invited { fingerprint, kind: openagentd_cloud::api::this_kind() });
    match flows::await_invited(&mut member, claim, paced(Pace::default())).await {
        Ok(roster) => {
            withdraw.keep();
            Ok(Outcome::Joined(identity_of(&member, &roster)))
        }
        Err(e) => {
            withdraw.now().await;
            Err(e)
        }
    }
}

/// The identity to store for an enrolled member.
pub fn identity_of(member: &Member, roster: &openagentd_cloud::roster::Roster) -> Identity {
    let mut id = Identity::new(&member.cloud.keys);
    id.account_id = member.cloud.account_id.clone();
    id.roster = Some(roster.blob.clone());
    id
}

#[cfg(test)]
mod tests {
    use super::*;
    use openagentd_cloud::api::ApiError;

    #[tokio::test(start_paused = true)]
    async fn no_number_in_two_minutes_ends_the_join() {
        let (_pick, number) = oneshot::channel();
        let start = tokio::time::Instant::now();
        assert!(matches!(await_number(number, "47").await, Err(FlowError::TimedOut)));
        assert_eq!(start.elapsed(), flows::NUMBER_TIMEOUT);
    }

    #[tokio::test]
    async fn a_closed_number_prompt_ends_the_join() {
        let (pick, number) = oneshot::channel();
        drop(pick);
        assert!(matches!(await_number(number, "47").await, Err(FlowError::TimedOut)));
    }

    fn refused(status: u16, code: &str, retry_after: Option<u64>) -> FlowError {
        FlowError::Api(ApiError { status, code: code.into(), body: None, retry_after })
    }

    #[test]
    fn each_refusal_has_its_own_notice_and_message() {
        let cases = [
            (refused(429, "rate_limited", Some(120)), Notice::RateLimited, "Try again in 2 minutes."),
            (refused(409, "too_many_pending", None), Notice::TooManyPending, "3 devices are already waiting to join"),
            (refused(403, "device_limit", None), Notice::DeviceLimit, "Your account has 10 devices; remove one first."),
            (refused(409, "device_exists", None), Notice::DeviceExists, "already in your account"),
            (refused(0, "network", None), Notice::Unreachable, "Check your network"),
        ];
        for (e, n, text) in cases {
            assert_eq!(notice(&e), n, "{e:?}");
            let m = message(&e).unwrap();
            assert!(m.contains(text), "{m}");
            assert!(!m.contains('\u{2014}') && !m.contains('\u{2013}'), "no em or en dash: {m}");
        }
        assert_eq!(retry_after(&refused(429, "rate_limited", Some(30))), Some(30));
        assert_eq!(message(&refused(429, "rate_limited", None)).unwrap(), "OpenAgentd is getting too many requests from this network. Try again in a few minutes.");
        assert_eq!(notice(&FlowError::Problem(AccountProblem::Closing { deletes_at: None })), Notice::AccountClosing);
        assert_eq!(notice(&FlowError::Problem(AccountProblem::Unavailable)), Notice::AccountUnavailable);
        assert_eq!(notice(&refused(400, "invalid_request", None)), Notice::Failed);
        assert_eq!(message(&refused(400, "invalid_request", None)), None);
        assert_eq!(notice(&FlowError::WrongRecoveryCode), Notice::WrongRecoveryCode);
        let wrong = message(&FlowError::WrongRecoveryCode).unwrap();
        assert!(wrong.contains("recovery code") && !wrong.contains('\u{2014}') && !wrong.contains('\u{2013}'), "{wrong}");
    }

    #[test]
    fn waits_read_naturally() {
        assert_eq!(wait_text(1), "a moment");
        assert_eq!(wait_text(45), "45 seconds");
        assert_eq!(wait_text(60), "1 minute");
        assert_eq!(wait_text(61), "1 minute");
        assert_eq!(wait_text(600), "10 minutes");
        assert_eq!(wait_text(601), "11 minutes");
    }
}
