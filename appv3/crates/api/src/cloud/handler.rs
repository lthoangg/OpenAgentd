//! What this host answers the relay and direct sessions, from its verified
//! roster: who may open a session, and what a roster message asks of it.

use std::sync::{Arc, RwLock};

use openagentd_cloud::relay::{HostHandler, TunnelEnd};
use openagentd_cloud::roster::Roster;
use tokio::sync::mpsc;

use super::{connector, direct, direct_admits, identity_store, ledger, now_ms, revoke_everywhere, state, waiting};

/// What the host does with relay sessions, from its verified roster.
pub(super) struct Handler {
    pub(super) roster: Arc<RwLock<Roster>>,
    pub(super) me: String,
    /// Devices the cloud said were removed or left, and the last contact
    /// with the cloud ([`ledger::Ledger`], spec 3.3). A device that left
    /// stays in the signed roster until a signer rewrites it, so the roster
    /// alone would still admit it. Saved on disk with `K`.
    pub(super) ledger: Arc<RwLock<ledger::Ledger>>,
    pub(super) resync: mpsc::UnboundedSender<RosterNote>,
}

impl Handler {
    fn departed(&self, device_id: &str) -> bool {
        self.ledger.read().map(|l| l.is_departed(device_id)).unwrap_or(true)
    }
}

/// What a presence `roster` message asks of the host.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RosterNote {
    /// This host is listed as revoked. The list is unsigned: stop relaying
    /// and confirm with a signed roster fetch before erasing anything.
    Check,
    /// The stored version is newer than ours: fetch and verify it.
    Fetch,
    /// Nothing new to fetch (a repeat, or a leave, which changes no version).
    Nothing,
    /// Check in with the cloud (the device list) if a minute has passed.
    Contact,
}

/// Reads a presence `roster` message. `revoked` repeats devices for about
/// 16 minutes, so this is idempotent; only a newer `version` is fetched.
pub(super) fn read_roster_note(me: &str, known_version: u64, version: u64, revoked: &[String]) -> RosterNote {
    if revoked.iter().any(|d| d == me) {
        RosterNote::Check
    } else if version > known_version {
        RosterNote::Fetch
    } else {
        RosterNote::Nothing
    }
}

/// Saves the ledger next to `K`.
pub(super) fn persist_ledger(l: &ledger::Ledger) {
    if let Err(e) = state::update_identity(&identity_store(), |id| {
        l.write_into(id);
        true
    }) {
        tracing::warn!("cloud_ledger_save_failed error={e}");
    }
}

/// Notes departed devices (from the relay or the device list), saves the
/// ledger when it changed, and closes the new ones' sessions everywhere.
pub(super) fn note_departed(ledger: &RwLock<ledger::Ledger>, roster: &RwLock<Roster>, me: &str, ids: &[String]) {
    let (Ok(mut l), Ok(r)) = (ledger.write(), roster.read()) else { return };
    let before = l.clone();
    let added = l.note(&r, me, ids);
    if *l != before {
        persist_ledger(&l);
    }
    drop((l, r));
    for d in added {
        revoke_everywhere(&d);
    }
}

impl HostHandler for Handler {
    fn controller_box(&self, device_id: &str) -> Option<[u8; 32]> {
        if device_id == self.me || self.departed(device_id) {
            return None;
        }
        // Only a device the roster lets open sessions (`client`, spec 3.4).
        self.roster.read().ok()?.body.client(device_id).map(|d| d.box_key())
    }

    fn serve(&self, stream: openagentd_cloud::mux::Stream, from: String) {
        tokio::spawn(connector::serve(stream, from));
    }

    fn admit_direct(&self, static_key: &[u8; 32]) -> Option<String> {
        if !direct_admits() || !direct::setting().on {
            return None;
        }
        if !self.ledger.read().ok()?.fresh(now_ms()) {
            return None;
        }
        let roster = self.roster.read().ok()?;
        // This host takes sessions only while its own entry is a server.
        if !roster.body.device(&self.me).is_some_and(|d| d.server) {
            return None;
        }
        let d = roster.body.by_box(static_key)?;
        let id = d.id.clone();
        drop(roster);
        // The same question as a relay offer: active, `client`, not departed.
        self.controller_box(&id).map(|_| id)
    }

    fn on_session_end(&self, _from: &str, end: &TunnelEnd) {
        // Why a phone's session ended: `cause=deadline` is this host giving
        // up a socket that went quiet; `cause=closed` came from the relay.
        tracing::info!("cloud_session_ended {end}");
    }

    fn on_roster(&self, version: u64, revoked: Vec<String>) {
        // The relay already closed the listed devices' relay sessions; the
        // ledger closes their direct ones and keeps them out.
        note_departed(&self.ledger, &self.roster, &self.me, &revoked);
        // A roster message is a reason to check in with the cloud (the
        // contact is limited to once a minute).
        let _ = self.resync.send(RosterNote::Contact);
        let known = self.roster.read().map(|r| r.version()).unwrap_or(0);
        let note = read_roster_note(&self.me, known, version, &revoked);
        if note != RosterNote::Nothing {
            let _ = self.resync.send(note);
        }
    }

    fn on_pending(&self) {
        waiting::changed();
    }
}
