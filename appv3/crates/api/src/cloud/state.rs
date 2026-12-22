//! The host's cloud state machine (`appv3/AGENTS.md` → State machines):
//! the one [`Status`] `GET /api/cloud/status` reports, and the one owner of
//! writes to the stored identity.
//!
//! [`Status`] moves in two groups. Signing in or joining (guest and its
//! steps) may go to any of its steps, back to guest, or to connected; a
//! signed-in host (connected, closing, unavailable) moves among those or
//! back to guest. A signed-in host never shows a sign-in step, and an
//! account problem only follows signing in.
//!
//! The host's other facts live in the same state value, so one lock and one
//! table decide them together: whether direct sessions are admitted, the
//! last contact with the cloud, and whether the person has yet to see that
//! the account was recovered here. They are the old `direct_ok`,
//! `last_contact` and `recovered` flags, which sat beside the status and could
//! disagree with it (a stale relay write turned a signed-out host back to
//! connected; a sign-out left the flags to be cleared by hand).
//!
//! The identity file is read, changed and saved by several tasks (the
//! roster, the ledger, the name sync). [`update_identity`] is the one way
//! to change it, under one lock, so two changes at once both survive.

use super::{RelayState, Status};
use appv3_core::machine::{self, Machine};
use openagentd_cloud::store::{self as idstore, Identity, SecretStore};
use std::sync::Mutex;

/// Everything the host knows about its cloud connection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostState {
    status: Status,
    /// The account lets this host take direct sessions now: synced, a
    /// server, and no account problem or removal signal pending.
    direct_ok: bool,
    /// The last contact with the cloud (Unix ms, 0: never), as the ledger
    /// has it: direct sessions need it within 7 days.
    last_contact_ms: u64,
    /// This host recovered the account and the person has not acknowledged
    /// it yet (the status says so while it is set).
    recovered: bool,
}

impl HostState {
    fn of(status: Status) -> Self {
        HostState { status, direct_ok: false, last_contact_ms: 0, recovered: false }
    }
}

/// The relay connection a run loop move reports for a connected host.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelayUpdate {
    pub fingerprint: String,
    pub signer: bool,
    pub server: bool,
    pub client: bool,
    pub event: RelayEvent,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostEvent {
    /// The status moves to this one (the status machine's own table).
    Status(Status),
    Relay(RelayUpdate),
    DirectOn,
    DirectOff,
    /// The cloud was heard from at this time (Unix ms).
    Contact(u64),
    /// The person saw that the account was recovered here.
    RecoveredSeen,
}

fn signed_in(kind: &str) -> bool {
    matches!(kind, "connected" | "closing" | "unavailable")
}

/// Moves the host's status to the one the event carries, and keeps the
/// facts beside it with it.
pub struct StatusMachine;

impl Machine for StatusMachine {
    const NAME: &'static str = "cloud host";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("guest", "guest", "guest"),
        ("guest", "signing_in", "signing_in"),
        ("guest", "recovery", "recovery"),
        ("guest", "joining", "joining"),
        ("guest", "invited", "invited"),
        ("guest", "scanned", "scanned"),
        ("guest", "confirming", "confirming"),
        ("guest", "connected", "connected"),
        ("signing_in", "guest", "guest"),
        ("signing_in", "signing_in", "signing_in"),
        ("signing_in", "recovery", "recovery"),
        ("signing_in", "joining", "joining"),
        ("signing_in", "invited", "invited"),
        ("signing_in", "scanned", "scanned"),
        ("signing_in", "confirming", "confirming"),
        ("signing_in", "connected", "connected"),
        ("recovery", "guest", "guest"),
        ("recovery", "signing_in", "signing_in"),
        ("recovery", "recovery", "recovery"),
        ("recovery", "joining", "joining"),
        ("recovery", "invited", "invited"),
        ("recovery", "scanned", "scanned"),
        ("recovery", "confirming", "confirming"),
        ("recovery", "connected", "connected"),
        ("joining", "guest", "guest"),
        ("joining", "signing_in", "signing_in"),
        ("joining", "recovery", "recovery"),
        ("joining", "joining", "joining"),
        ("joining", "invited", "invited"),
        ("joining", "scanned", "scanned"),
        ("joining", "confirming", "confirming"),
        ("joining", "connected", "connected"),
        ("invited", "guest", "guest"),
        ("invited", "signing_in", "signing_in"),
        ("invited", "recovery", "recovery"),
        ("invited", "joining", "joining"),
        ("invited", "invited", "invited"),
        ("invited", "scanned", "scanned"),
        ("invited", "confirming", "confirming"),
        ("invited", "connected", "connected"),
        ("scanned", "guest", "guest"),
        ("scanned", "signing_in", "signing_in"),
        ("scanned", "recovery", "recovery"),
        ("scanned", "joining", "joining"),
        ("scanned", "invited", "invited"),
        ("scanned", "scanned", "scanned"),
        ("scanned", "confirming", "confirming"),
        ("scanned", "connected", "connected"),
        ("confirming", "guest", "guest"),
        ("confirming", "signing_in", "signing_in"),
        ("confirming", "recovery", "recovery"),
        ("confirming", "joining", "joining"),
        ("confirming", "invited", "invited"),
        ("confirming", "scanned", "scanned"),
        ("confirming", "confirming", "confirming"),
        ("confirming", "connected", "connected"),
        ("connected", "connected", "connected"),
        ("connected", "closing", "closing"),
        ("connected", "unavailable", "unavailable"),
        ("connected", "guest", "guest"),
        ("closing", "connected", "connected"),
        ("closing", "closing", "closing"),
        ("closing", "unavailable", "unavailable"),
        ("closing", "guest", "guest"),
        ("unavailable", "connected", "connected"),
        ("unavailable", "closing", "closing"),
        ("unavailable", "unavailable", "unavailable"),
        ("unavailable", "guest", "guest"),
        // The run loop's relay moves, `RelayMachine` deciding which; coming
        // back from an account problem it enters connected afresh.
        ("connected", "relay", "connected"),
        ("closing", "relay", "connected"),
        ("unavailable", "relay", "connected"),
        // Direct sessions, the last contact and the recovered notice belong
        // to a signed-in host; a host that is not has none to change.
        ("connected", "direct_on", "connected"),
        ("closing", "direct_on", "closing"),
        ("unavailable", "direct_on", "unavailable"),
        ("connected", "direct_off", "connected"),
        ("closing", "direct_off", "closing"),
        ("unavailable", "direct_off", "unavailable"),
        ("connected", "contact", "connected"),
        ("closing", "contact", "closing"),
        ("unavailable", "contact", "unavailable"),
        ("connected", "recovered_seen", "connected"),
        ("closing", "recovered_seen", "closing"),
        ("unavailable", "recovered_seen", "unavailable"),
    ];
    type State = HostState;
    type Event = HostEvent;

    fn state_kind(s: &HostState) -> &'static str {
        status_kind(&s.status)
    }

    fn event_kind(e: &HostEvent) -> &'static str {
        match e {
            HostEvent::Status(s) => status_kind(s),
            HostEvent::Relay(_) => "relay",
            HostEvent::DirectOn => "direct_on",
            HostEvent::DirectOff => "direct_off",
            HostEvent::Contact(_) => "contact",
            HostEvent::RecoveredSeen => "recovered_seen",
        }
    }

    fn step(s: &HostState, e: &HostEvent) -> Option<HostState> {
        let from = status_kind(&s.status);
        let mut next = s.clone();
        match e {
            HostEvent::Status(to) => {
                let to_kind = status_kind(to);
                let allowed = if signed_in(from) { signed_in(to_kind) || to_kind == "guest" } else { !signed_in(to_kind) || to_kind == "connected" };
                if !allowed {
                    return None;
                }
                let joined_recovered = matches!(to, Status::Connected { recovered: true, .. });
                if signed_in(to_kind) {
                    // A reconnect keeps what the person has not seen yet.
                    next.recovered = joined_recovered || (signed_in(from) && s.recovered);
                } else {
                    // Signed out, or on the way in: nothing of an account is left.
                    next.direct_ok = false;
                    next.last_contact_ms = 0;
                    next.recovered = false;
                }
                // The flag is the one truth; `status()` writes it into the reply.
                next.status = match to.clone() {
                    Status::Connected { fingerprint, signer, server, client, relay, sessions, .. } => {
                        Status::Connected { fingerprint, signer, server, client, relay, sessions, recovered: false }
                    }
                    other => other,
                };
            }
            HostEvent::Relay(r) if signed_in(from) => {
                // Already connected, the relay moves by its own table; from an
                // account problem the host enters connected with the state it is in.
                if let Status::Connected { relay, .. } = &s.status {
                    RelayMachine::step(relay, &r.event)?;
                }
                next.status = Status::Connected {
                    fingerprint: r.fingerprint.clone(),
                    signer: r.signer,
                    server: r.server,
                    client: r.client,
                    relay: RelayMachine::target(&r.event),
                    sessions: 0,
                    recovered: false,
                };
            }
            HostEvent::DirectOn if signed_in(from) => next.direct_ok = true,
            HostEvent::DirectOff if signed_in(from) => next.direct_ok = false,
            HostEvent::Contact(ms) if signed_in(from) => next.last_contact_ms = *ms,
            HostEvent::RecoveredSeen if signed_in(from) => next.recovered = false,
            _ => return None,
        }
        Some(next)
    }
}

fn status_kind(s: &Status) -> &'static str {
    match s {
        Status::Guest { .. } => "guest",
        Status::SigningIn { .. } => "signing_in",
        Status::Recovery { .. } => "recovery",
        Status::Joining { .. } => "joining",
        Status::Invited { .. } => "invited",
        Status::Scanned { .. } => "scanned",
        Status::Confirming { .. } => "confirming",
        Status::Connected { .. } => "connected",
        Status::Closing { .. } => "closing",
        Status::Unavailable { .. } => "unavailable",
    }
}

/// What moves a connected host's relay connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RelayEvent {
    /// A connection attempt begins (after sync, or after a wait).
    Connect,
    /// The presence socket really opened.
    Open,
    /// The relay's daily allowance is used up until `until` (Unix ms).
    Pause { until: Option<u64> },
    /// Another copy of this computer holds the relay connection.
    TakeOver,
    /// No connection: the cloud or the relay could not be reached.
    Offline,
    /// This device is not a server in its roster.
    Off,
}

/// The table for [`RelayState`]: which move may follow which.
pub struct RelayMachine;

impl RelayMachine {
    /// The state an event leads to, whatever it moves from.
    pub fn target(e: &RelayEvent) -> RelayState {
        match e {
            RelayEvent::Connect => RelayState::Connecting,
            RelayEvent::Open => RelayState::Online,
            RelayEvent::Pause { until } => RelayState::Paused { until: *until },
            RelayEvent::TakeOver => RelayState::TakenOver,
            RelayEvent::Offline => RelayState::Offline,
            RelayEvent::Off => RelayState::Off,
        }
    }
}

impl Machine for RelayMachine {
    const NAME: &'static str = "cloud relay";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("connecting", "connect", "connecting"),
        ("online", "connect", "connecting"),
        ("paused", "connect", "connecting"),
        ("taken_over", "connect", "connecting"),
        ("offline", "connect", "connecting"),
        ("off", "connect", "connecting"),
        // Online only once a connection attempt had begun.
        ("connecting", "open", "online"),
        // Allowance and takeover are what a presence socket that ran ended with.
        ("connecting", "pause", "paused"),
        ("online", "pause", "paused"),
        ("connecting", "take_over", "taken_over"),
        ("online", "take_over", "taken_over"),
        ("connecting", "offline", "offline"),
        ("online", "offline", "offline"),
        ("paused", "offline", "offline"),
        ("taken_over", "offline", "offline"),
        ("offline", "offline", "offline"),
        ("off", "offline", "offline"),
        ("connecting", "off", "off"),
        ("online", "off", "off"),
        ("paused", "off", "off"),
        ("taken_over", "off", "off"),
        ("offline", "off", "off"),
        ("off", "off", "off"),
    ];
    type State = RelayState;
    type Event = RelayEvent;

    fn state_kind(s: &RelayState) -> &'static str {
        match s {
            RelayState::Connecting => "connecting",
            RelayState::Online => "online",
            RelayState::Paused { .. } => "paused",
            RelayState::TakenOver => "taken_over",
            RelayState::Offline => "offline",
            RelayState::Off => "off",
        }
    }

    fn event_kind(e: &RelayEvent) -> &'static str {
        match e {
            RelayEvent::Connect => "connect",
            RelayEvent::Open => "open",
            RelayEvent::Pause { .. } => "pause",
            RelayEvent::TakeOver => "take_over",
            RelayEvent::Offline => "offline",
            RelayEvent::Off => "off",
        }
    }

    fn step(s: &RelayState, e: &RelayEvent) -> Option<RelayState> {
        let allowed = match e {
            RelayEvent::Connect | RelayEvent::Offline | RelayEvent::Off => true,
            RelayEvent::Open => matches!(s, RelayState::Connecting),
            RelayEvent::Pause { .. } | RelayEvent::TakeOver => matches!(s, RelayState::Connecting | RelayState::Online),
        };
        allowed.then(|| Self::target(e))
    }
}

/// The one holder of the host's state: every change is a [`StatusMachine`]
/// move under one lock.
pub(super) struct Cell {
    state: Mutex<HostState>,
}

impl Cell {
    pub(super) fn new(status: Status) -> Self {
        Cell { state: Mutex::new(HostState::of(status)) }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HostState> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// A move that must be legal (an illegal one panics in debug builds).
    fn must(&self, event: HostEvent) {
        let mut state = self.lock();
        let _ = machine::apply::<StatusMachine>(&mut state, &event);
    }

    /// A move that may be refused as an ordinary answer: the run loop that
    /// reports it can be a moment behind a sign-out.
    fn may(&self, event: HostEvent) -> bool {
        let mut state = self.lock();
        match StatusMachine::step(&state, &event) {
            Some(next) => {
                *state = next;
                true
            }
            None => {
                tracing::debug!("cloud_move_refused from={} event={}", StatusMachine::state_kind(&state), StatusMachine::event_kind(&event));
                false
            }
        }
    }

    /// The status, with `recovered` as the person has yet to see it (and `sessions` for the caller to fill).
    pub(super) fn status(&self) -> Status {
        let state = self.lock();
        let mut status = state.status.clone();
        if let Status::Connected { recovered, .. } = &mut status {
            *recovered = state.recovered;
        }
        status
    }

    pub(super) fn set(&self, next: Status) {
        self.must(HostEvent::Status(next));
    }

    /// Reports the relay connection; `false` when the host is not signed in
    /// (a stale run loop) or the relay's table refuses the move.
    pub(super) fn relay(&self, update: RelayUpdate) -> bool {
        self.may(HostEvent::Relay(update))
    }

    pub(super) fn direct_on(&self) {
        self.may(HostEvent::DirectOn);
    }

    pub(super) fn direct_off(&self) {
        self.may(HostEvent::DirectOff);
    }

    pub(super) fn contact(&self, ms: u64) {
        self.may(HostEvent::Contact(ms));
    }

    pub(super) fn recovered_seen(&self) {
        self.may(HostEvent::RecoveredSeen);
    }

    /// Whether direct sessions are admitted at `now_ms`: the account side
    /// allows it and the cloud was heard from within 7 days.
    pub(super) fn direct_admits(&self, now_ms: u64) -> bool {
        let state = self.lock();
        state.direct_ok && super::contact_fresh(state.last_contact_ms, now_ms)
    }
}

static IDENTITY_WRITES: Mutex<()> = Mutex::new(());

/// Change the stored identity with `change`, which returns whether it
/// changed anything; nothing is saved when it did not, or when no identity
/// is stored. Every writer goes through here, under one lock.
pub(crate) fn update_identity(store: &dyn SecretStore, change: impl FnOnce(&mut Identity) -> bool) -> std::io::Result<bool> {
    let _one_writer = IDENTITY_WRITES.lock().unwrap_or_else(|p| p.into_inner());
    let Some(mut id) = idstore::load(store)? else { return Ok(false) };
    if !change(&mut id) {
        return Ok(false);
    }
    idstore::save(store, &id)?;
    Ok(true)
}

/// Erase the identity (sign-out, a deleted or revoked account), under the
/// same lock: a change loaded before the erase cannot save it back.
pub(crate) fn clear_identity(store: &openagentd_cloud::store::FileStore) -> std::io::Result<()> {
    let _one_writer = IDENTITY_WRITES.lock().unwrap_or_else(|p| p.into_inner());
    store.clear()
}

/// Store a whole identity (a join), under the same lock.
pub(crate) fn save_identity(store: &dyn SecretStore, identity: &Identity) -> std::io::Result<()> {
    let _one_writer = IDENTITY_WRITES.lock().unwrap_or_else(|p| p.into_inner());
    idstore::save(store, identity)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cloud::{Notice, RelayState};

    fn statuses() -> Vec<Status> {
        let fp = || "fp".to_string();
        vec![
            Status::Guest { notice: Some(Notice::SignedOut), retry_after: None },
            Status::SigningIn { user_code: "c".into(), url: "u".into(), return_url: None, fingerprint: fp(), expires_in: 1, add_link: None, recovering: false },
            Status::Recovery { code: "c".into(), check: [1, 2] },
            Status::Joining { fingerprint: fp(), code: None },
            Status::Invited { fingerprint: fp(), kind: None },
            Status::Scanned { fingerprint: fp() },
            Status::Confirming { fingerprint: fp(), choices: ["a".into(), "b".into(), "c".into()] },
            Status::Connected { fingerprint: fp(), signer: false, server: true, client: true, relay: RelayState::Connecting, sessions: 0, recovered: false },
            Status::Closing { fingerprint: fp(), deletes_at: None },
            Status::Unavailable { fingerprint: fp() },
        ]
    }

    fn samples() -> Vec<HostState> {
        statuses().into_iter().map(HostState::of).collect()
    }

    fn relay_update(event: RelayEvent) -> RelayUpdate {
        RelayUpdate { fingerprint: "fp".into(), signer: false, server: true, client: true, event }
    }

    fn events() -> Vec<HostEvent> {
        let mut events: Vec<HostEvent> = statuses().into_iter().map(HostEvent::Status).collect();
        // Offline follows any relay state, so every connected sample accepts it.
        events.extend([HostEvent::Relay(relay_update(RelayEvent::Offline)), HostEvent::DirectOn, HostEvent::DirectOff, HostEvent::Contact(5), HostEvent::RecoveredSeen]);
        events
    }

    fn connected() -> HostState {
        samples().remove(7)
    }

    #[test]
    fn step_allows_exactly_the_table() {
        machine::check_table::<StatusMachine>(&samples(), &events());
    }

    #[test]
    fn a_signed_in_host_never_shows_a_sign_in_step() {
        let (s, e) = (samples(), statuses());
        assert_eq!(StatusMachine::step(&s[7], &HostEvent::Status(e[1].clone())), None, "connected → signing in");
        assert_eq!(StatusMachine::step(&s[1], &HostEvent::Status(e[8].clone())), None, "signing in → closing");
    }

    #[test]
    fn the_relay_follows_its_table() {
        use RelayState::*;
        let states = [Connecting, Online, Paused { until: Some(1) }, TakenOver, Offline, Off];
        let events = [RelayEvent::Connect, RelayEvent::Open, RelayEvent::Pause { until: Some(1) }, RelayEvent::TakeOver, RelayEvent::Offline, RelayEvent::Off];
        machine::check_table::<RelayMachine>(&states, &events);
    }

    #[test]
    fn the_relay_is_online_only_after_a_connection_attempt_and_pauses_only_after_one_ran() {
        use RelayState::*;
        for from in [Offline, Off, TakenOver, Paused { until: None }, Online] {
            assert_eq!(RelayMachine::step(&from, &RelayEvent::Open), None, "{from:?} → online");
        }
        for from in [Offline, Off, TakenOver, Paused { until: None }] {
            assert_eq!(RelayMachine::step(&from, &RelayEvent::Pause { until: None }), None, "{from:?} → paused");
            assert_eq!(RelayMachine::step(&from, &RelayEvent::TakeOver), None, "{from:?} → taken over");
        }
    }

    #[test]
    fn a_relay_move_the_relay_table_refuses_leaves_the_host_as_it_was() {
        let mut offline = connected();
        offline.status = Status::Connected { fingerprint: "fp".into(), signer: false, server: true, client: true, relay: RelayState::Offline, sessions: 0, recovered: false };
        assert_eq!(StatusMachine::step(&offline, &HostEvent::Relay(relay_update(RelayEvent::Open))), None);
        let online = StatusMachine::step(&connected(), &HostEvent::Relay(relay_update(RelayEvent::Open))).unwrap();
        assert!(matches!(online.status, Status::Connected { relay: RelayState::Online, .. }));
    }

    #[test]
    fn a_host_that_is_not_signed_in_takes_no_relay_report_and_no_direct_facts() {
        for state in samples().into_iter().take(7) {
            for event in [HostEvent::Relay(relay_update(RelayEvent::Offline)), HostEvent::DirectOn, HostEvent::DirectOff, HostEvent::Contact(1), HostEvent::RecoveredSeen] {
                assert_eq!(StatusMachine::step(&state, &event), None, "{} / {}", StatusMachine::state_kind(&state), StatusMachine::event_kind(&event));
            }
        }
    }

    fn signed_in_cell() -> Cell {
        let cell = Cell::new(Status::Guest { notice: None, retry_after: None });
        cell.set(Status::Connected { fingerprint: "fp".into(), signer: false, server: true, client: true, relay: RelayState::Connecting, sessions: 0, recovered: true });
        cell
    }

    #[test]
    fn signing_out_takes_the_direct_admission_and_the_recovered_notice_with_it() {
        let cell = signed_in_cell();
        cell.direct_on();
        cell.contact(1_000);
        assert!(cell.direct_admits(1_001));
        assert!(matches!(cell.status(), Status::Connected { recovered: true, .. }));
        cell.set(Status::Guest { notice: Some(Notice::SignedOut), retry_after: None });
        assert!(!cell.direct_admits(1_001));
        // Signing in again does not bring them back.
        cell.set(Status::Connected { fingerprint: "fp".into(), signer: false, server: true, client: true, relay: RelayState::Connecting, sessions: 0, recovered: false });
        assert!(!cell.direct_admits(1_001));
        assert!(matches!(cell.status(), Status::Connected { recovered: false, .. }));
    }

    #[test]
    fn the_recovered_notice_survives_relay_moves_and_a_reconnect_until_it_is_seen() {
        let cell = signed_in_cell();
        assert!(cell.relay(relay_update(RelayEvent::Open)));
        cell.set(Status::Closing { fingerprint: "fp".into(), deletes_at: None });
        assert!(cell.relay(relay_update(RelayEvent::Offline)));
        // A reconnect (a reload) is not a new sign-in.
        cell.set(Status::Connected { fingerprint: "fp".into(), signer: false, server: true, client: true, relay: RelayState::Connecting, sessions: 0, recovered: false });
        assert!(matches!(cell.status(), Status::Connected { recovered: true, relay: RelayState::Connecting, .. }));
        cell.recovered_seen();
        assert!(matches!(cell.status(), Status::Connected { recovered: false, .. }));
    }

    /// A run loop that is a moment behind a sign-out reports the relay after
    /// the host went to guest: that must not bring a connected status back,
    /// whichever of the two comes first.
    #[test]
    fn a_relay_report_racing_a_sign_out_never_resurrects_the_host() {
        for _ in 0..200 {
            let cell = std::sync::Arc::new(signed_in_cell());
            cell.contact(1);
            let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
            let reporter = {
                let (cell, barrier) = (cell.clone(), barrier.clone());
                std::thread::spawn(move || {
                    barrier.wait();
                    (0..20).for_each(|_| {
                        cell.relay(relay_update(RelayEvent::Offline));
                        cell.direct_on();
                    })
                })
            };
            barrier.wait();
            cell.set(Status::Guest { notice: Some(Notice::SignedOut), retry_after: None });
            reporter.join().unwrap();
            // Guest stays guest once reached, and the facts stay off.
            let after = cell.status();
            assert!(matches!(after, Status::Guest { .. }), "{after:?}");
            assert!(!cell.direct_admits(2));
        }
    }

    /// Two writers changing different fields at once both keep their change.
    #[test]
    fn concurrent_identity_changes_both_survive() {
        let dir = tempfile::tempdir().unwrap();
        let store = openagentd_cloud::store::FileStore::new(dir.path().join("identity.json"));
        let id = Identity {
            v: 1,
            auth: String::new(),
            r#box: String::new(),
            sign: String::new(),
            account_id: None,
            roster: None,
            problem: None,
            departed: vec![],
            last_contact: None,
            name_synced: None,
        };
        idstore::save(&store, &id).unwrap();
        std::thread::scope(|s| {
            for i in 0..2 {
                let store = &store;
                s.spawn(move || {
                    for n in 0..40 {
                        update_identity(store, |id| {
                            if i == 0 {
                                id.roster = Some(format!("r{n}"))
                            } else {
                                id.name_synced = Some(format!("n{n}"))
                            }
                            true
                        })
                        .unwrap();
                    }
                });
            }
        });
        let id = idstore::load(&store).unwrap().unwrap();
        assert_eq!((id.roster.as_deref(), id.name_synced.as_deref()), (Some("r39"), Some("n39")));
    }
}
