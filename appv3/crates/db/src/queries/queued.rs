//! A session message's place in the queue (`appv3/AGENTS.md` → State
//! machines), kept in the `kind` column: `queued` (a steer a running turn may
//! read before its next step), `queued_held` (waits for the turn to end),
//! `chat` (in the transcript), `reverted` (undone).
//!
//! [`QueuedMachine`] is the one table of moves. Its writers are here and
//! nowhere else: [`enqueue`] (a row's start), [`promote`] (queue to chat),
//! [`revert_tail`] (undo) and [`cancel`] (the user takes it back). A test
//! scans this crate for any other write of `kind`. Before 00000036 a held
//! row was `queued` plus `extra.hold_until_turn_end`; the migration moved
//! those, so nothing reads that key or `extra.queue_status` any more.

use crate::codec::{db_id, json_db};
use crate::models::{kind, SessionMessage};
use anyhow::Result;
use appv3_core::machine::Machine;
use serde_json::Value;
use sqlx::SqliteConnection;

/// Every kind a queued row has, as SQL: what "is it queued" asks.
pub(crate) const QUEUED_KINDS_SQL: &str = "('queued', 'queued_held')";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueuedState {
    /// No such row: before it is queued, and after it is taken back.
    Absent,
    Queued,
    Held,
    Chat,
    /// A row that is neither queued nor chat nor reverted: a note or a
    /// summary. It can be undone with the rest.
    Other,
    Reverted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueuedEvent {
    /// The row is queued, to be read mid-turn.
    Enqueue,
    /// The row is queued to wait for the turn to end.
    EnqueueHeld,
    /// A running turn reads it before its next step.
    Steer,
    /// Turn-end activation, a Stop or a message sent first: everything queued
    /// goes to the transcript.
    Release,
    /// The user took it back.
    Cancel,
    /// An undo is materialised.
    Revert,
}

pub struct QueuedMachine;

impl Machine for QueuedMachine {
    const NAME: &'static str = "queued_message";
    #[rustfmt::skip]
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("absent", "enqueue", "queued"),
        ("absent", "enqueue_held", "queued_held"),
        ("queued", "steer", "chat"),
        ("queued", "release", "chat"),
        ("queued_held", "release", "chat"),
        ("queued", "cancel", "absent"),
        ("queued_held", "cancel", "absent"),
        ("chat", "revert", "reverted"),
        ("other", "revert", "reverted"),
    ];
    type State = QueuedState;
    type Event = QueuedEvent;

    fn state_kind(s: &QueuedState) -> &'static str {
        match s {
            QueuedState::Absent => "absent",
            QueuedState::Queued => kind::QUEUED,
            QueuedState::Held => kind::QUEUED_HELD,
            QueuedState::Chat => "chat",
            QueuedState::Other => "other",
            QueuedState::Reverted => "reverted",
        }
    }

    fn event_kind(e: &QueuedEvent) -> &'static str {
        match e {
            QueuedEvent::Enqueue => "enqueue",
            QueuedEvent::EnqueueHeld => "enqueue_held",
            QueuedEvent::Steer => "steer",
            QueuedEvent::Release => "release",
            QueuedEvent::Cancel => "cancel",
            QueuedEvent::Revert => "revert",
        }
    }

    fn step(s: &QueuedState, e: &QueuedEvent) -> Option<QueuedState> {
        use QueuedEvent as E;
        use QueuedState as S;
        Some(match (s, e) {
            (S::Absent, E::Enqueue) => S::Queued,
            (S::Absent, E::EnqueueHeld) => S::Held,
            (S::Queued, E::Steer) => S::Chat,
            (S::Queued | S::Held, E::Release) => S::Chat,
            (S::Queued | S::Held, E::Cancel) => S::Absent,
            (S::Chat | S::Other, E::Revert) => S::Reverted,
            _ => return None,
        })
    }
}

impl QueuedState {
    /// The state a row's `kind` encodes. Any kind that is not a queue's or
    /// `chat` or `reverted` (a note, a summary) reads as [`QueuedState::Other`].
    pub fn of_kind(kind: &str) -> QueuedState {
        match kind {
            kind::QUEUED => QueuedState::Queued,
            kind::QUEUED_HELD => QueuedState::Held,
            "chat" => QueuedState::Chat,
            "reverted" => QueuedState::Reverted,
            _ => QueuedState::Other,
        }
    }

    /// The `kind` column value; `None` for a row that does not exist.
    pub fn kind(&self) -> Option<&'static str> {
        match self {
            QueuedState::Absent => None,
            QueuedState::Other => None,
            s => Some(QueuedMachine::state_kind(s)),
        }
    }

    pub fn is_queued(&self) -> bool {
        matches!(self, QueuedState::Queued | QueuedState::Held)
    }
}

/// The `kind` a new queued row is written with (`held`: it waits for the
/// turn to end). The only place a row starts in the queue.
pub fn enqueue(held: bool) -> &'static str {
    let event = if held { QueuedEvent::EnqueueHeld } else { QueuedEvent::Enqueue };
    let to = QueuedMachine::step(&QueuedState::Absent, &event).expect("a row can always be queued");
    to.kind().expect("a queued state has a kind")
}

/// Move `row` out of the queue by `event` (`Steer` or `Release`) and set the
/// columns that go with it, only while it still holds the kind it was read
/// with. `None` when the table does not allow the event for that kind, or
/// when the row moved or went meanwhile (cancelled, released by another).
pub(crate) async fn promote(
    conn: &mut SqliteConnection,
    row: &SessionMessage,
    event: QueuedEvent,
    seq: i64,
    created_at: &str,
    extra: Option<&Value>,
) -> Result<Option<SessionMessage>> {
    let Some(to) = QueuedMachine::step(&QueuedState::of_kind(&row.kind), &event).and_then(|s| s.kind()) else { return Ok(None) };
    Ok(sqlx::query_as::<_, SessionMessage>("UPDATE session_messages SET kind = ?, seq = ?, created_at = ?, extra = ? WHERE id = ? AND kind = ? RETURNING *")
        .bind(to)
        .bind(seq)
        .bind(created_at)
        .bind(json_db(extra))
        .bind(&row.id)
        .bind(&row.kind)
        .fetch_optional(&mut *conn)
        .await?)
}

/// Whether `row` may be taken back by the user (it is still queued, held or not).
pub(crate) fn may_cancel(row: &SessionMessage) -> bool {
    QueuedMachine::step(&QueuedState::of_kind(&row.kind), &QueuedEvent::Cancel).is_some()
}

/// The undo is materialised: every row at or after the boundary that is not
/// queued becomes `reverted` (queued rows survive, and so do `<workspace>`
/// notes, the `<project_instructions>` saved with them and the
/// `<openagentd_memory>` note: an undo takes back what was said, not a move
/// to another workspace; see [`crate::WORKSPACE_NOTE_KEY`]). Returns how
/// many moved.
pub(crate) async fn revert_tail(conn: &mut SqliteConnection, session_id: &str, seq: i64, id: &str) -> Result<u64> {
    let to = QueuedMachine::step(&QueuedState::Chat, &QueuedEvent::Revert).and_then(|s| s.kind()).expect("a chat row can be reverted");
    // The rows the table lets `Revert` move: every kind but the queue's and
    // `reverted` itself (so a note or summary goes with the chat rows).
    let sql = format!(
        "UPDATE session_messages SET kind = ? WHERE session_id = ? AND (seq, id) >= (?, ?) AND kind NOT IN {QUEUED_KINDS_SQL} AND kind != 'reverted' \
         AND (kind != 'note' OR (json_extract(extra, '$.{}') IS NULL AND json_extract(extra, '$.{}') IS NULL AND json_extract(extra, '$.{}') IS NULL))",
        crate::WORKSPACE_NOTE_KEY,
        crate::PROJECT_INSTRUCTIONS_KEY,
        crate::MEMORY_NOTE_KEY
    );
    Ok(sqlx::query(sqlx::AssertSqlSafe(&*sql)).bind(to).bind(db_id(session_id)).bind(seq).bind(id).execute(&mut *conn).await?.rows_affected())
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_core::machine::check_table;
    use QueuedEvent as E;
    use QueuedState as S;

    const STATES: [S; 6] = [S::Absent, S::Queued, S::Held, S::Chat, S::Other, S::Reverted];
    const EVENTS: [E; 6] = [E::Enqueue, E::EnqueueHeld, E::Steer, E::Release, E::Cancel, E::Revert];

    #[test]
    fn step_makes_exactly_the_moves_in_the_table() {
        check_table::<QueuedMachine>(&STATES, &EVENTS);
    }

    /// A running turn reads a steer, never a held message; the turn's end
    /// releases both.
    #[test]
    fn a_held_message_is_not_read_mid_turn_but_is_released_at_the_end() {
        assert_eq!(QueuedMachine::step(&S::Held, &E::Steer), None);
        assert_eq!(QueuedMachine::step(&S::Queued, &E::Steer), Some(S::Chat));
        assert_eq!(QueuedMachine::step(&S::Held, &E::Release), Some(S::Chat));
    }

    #[test]
    fn a_queued_row_is_never_reverted_and_a_reverted_one_never_returns() {
        for s in [S::Queued, S::Held, S::Reverted, S::Absent] {
            assert_eq!(QueuedMachine::step(&s, &E::Revert), None, "{s:?}");
        }
        for e in EVENTS {
            assert_eq!(QueuedMachine::step(&S::Reverted, &e), None, "{e:?}");
        }
        assert_eq!(QueuedMachine::step(&S::Chat, &E::Cancel), None, "only a queued row is taken back");
    }

    #[test]
    fn the_kinds_the_queries_name_are_the_machines_queued_states() {
        let queued: Vec<&str> = STATES.iter().filter(|s| s.is_queued()).filter_map(|s| s.kind()).collect();
        assert_eq!(format!("({})", queued.iter().map(|k| format!("'{k}'")).collect::<Vec<_>>().join(", ")), QUEUED_KINDS_SQL);
        assert_eq!(enqueue(false), "queued");
        assert_eq!(enqueue(true), "queued_held");
        for s in [S::Queued, S::Held, S::Chat, S::Reverted] {
            assert_eq!(S::of_kind(s.kind().unwrap()), s);
        }
        assert_eq!(S::of_kind("summary"), S::Other);
    }

    /// Promotions, holds and reverts of `kind` are written only here, and
    /// the two `extra` keys the held flag used to live in are not written or
    /// read anywhere in the crate (the migration file names them to strip them).
    #[test]
    fn only_the_queued_machine_writes_kind() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut offenders = vec![];
        let mut stack = vec![root.clone()];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                if path.extension().is_none_or(|e| e != "rs") || path.ends_with("queries/queued.rs") {
                    continue;
                }
                let src = std::fs::read_to_string(&path).unwrap();
                for (n, line) in src.lines().enumerate() {
                    let t = line.trim_start();
                    if t.starts_with("//") {
                        continue;
                    }
                    let writes_kind = line.contains("UPDATE session_messages SET kind") || line.contains("SET kind = 'chat'") || line.contains("SET kind = 'reverted'");
                    let old_keys = line.contains("hold_until_turn_end") || line.contains("HOLD_UNTIL_TURN_END") || line.contains("queue_status");
                    if (writes_kind || old_keys) && !path.ends_with("migrations.rs") {
                        offenders.push(format!("{}:{}", path.strip_prefix(&root).unwrap().display(), n + 1));
                    }
                }
            }
        }
        assert!(offenders.is_empty(), "write kind through queries::queued, and keep the old extra keys out: {offenders:?}");
    }
}
