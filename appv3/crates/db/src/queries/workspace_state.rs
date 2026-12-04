//! A sidebar workspace row's lifecycle (`appv3/AGENTS.md` → State machines).
//!
//! The row stores it as two columns, `hidden` and `deleted_at`;
//! [`WorkspaceState`] is the one value they encode, and [`enter`] and
//! [`transition`] are the only writers of either (a test scans
//! `workspaces.rs` for any other). No migration: the columns are as they were,
//! and a row an older build left with `deleted_at` set but `hidden` clear
//! still reads as `Deleted`.
//!
//! `kind`, `source_path`, `name` and `managed` describe the folder, not where
//! it is in this lifecycle, so they stay plain columns that
//! [`workspaces`](super::workspaces) writes beside it.

use crate::models::CodingWorkspace;
use anyhow::Result;
use appv3_core::machine::{self, Machine};
use sqlx::SqliteConnection;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkspaceState {
    /// No row yet. Never stored: it is where a first registration starts, so
    /// "insert or find" is one table row instead of an `if` in each writer.
    Absent,
    /// Listed in the sidebar.
    Live,
    /// The user removed it from the sidebar; its sessions and files stay.
    Hidden,
    /// Its folder is gone (or its worktree was removed). Not listed, and only
    /// a registration (the folder came back, or was opened again) lists it.
    Deleted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkspaceEvent {
    /// Opened or made: file it. `hidden` is for a caller that records a row
    /// without listing it.
    Register { hidden: bool },
    /// The user hid it.
    Hide,
    /// Its folder is gone, or it was removed.
    Delete,
}

pub struct WorkspaceMachine;

impl Machine for WorkspaceMachine {
    const NAME: &'static str = "coding workspace";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("absent", "register", "live|hidden"),
        ("live", "register", "live|hidden"),
        ("hidden", "register", "live|hidden"),
        ("deleted", "register", "live|hidden"),
        ("absent", "hide", "hidden"),
        ("live", "hide", "hidden"),
        ("hidden", "hide", "hidden"),
        // Hiding a removed row does not bring it back as a hidden one.
        ("deleted", "hide", "deleted"),
        ("absent", "delete", "deleted"),
        ("live", "delete", "deleted"),
        ("hidden", "delete", "deleted"),
        ("deleted", "delete", "deleted"),
    ];
    type State = WorkspaceState;
    type Event = WorkspaceEvent;

    fn state_kind(s: &WorkspaceState) -> &'static str {
        s.as_str()
    }

    fn event_kind(e: &WorkspaceEvent) -> &'static str {
        match e {
            WorkspaceEvent::Register { .. } => "register",
            WorkspaceEvent::Hide => "hide",
            WorkspaceEvent::Delete => "delete",
        }
    }

    fn step(s: &WorkspaceState, e: &WorkspaceEvent) -> Option<WorkspaceState> {
        use WorkspaceEvent as E;
        use WorkspaceState as S;
        Some(match (*s, *e) {
            (_, E::Register { hidden: true }) => S::Hidden,
            (_, E::Register { hidden: false }) => S::Live,
            (S::Deleted, E::Hide) => S::Deleted,
            (_, E::Hide) => S::Hidden,
            (_, E::Delete) => S::Deleted,
        })
    }
}

impl WorkspaceState {
    pub fn as_str(&self) -> &'static str {
        match self {
            WorkspaceState::Absent => "absent",
            WorkspaceState::Live => "live",
            WorkspaceState::Hidden => "hidden",
            WorkspaceState::Deleted => "deleted",
        }
    }

    /// The state a row's two columns encode; `None` is no row.
    pub fn of(row: Option<&CodingWorkspace>) -> WorkspaceState {
        match row {
            None => WorkspaceState::Absent,
            Some(r) if r.deleted_at.is_some() => WorkspaceState::Deleted,
            Some(r) if r.hidden => WorkspaceState::Hidden,
            Some(_) => WorkspaceState::Live,
        }
    }

    /// Not removed: listed, or hidden by the user.
    pub fn exists(&self) -> bool {
        matches!(self, WorkspaceState::Live | WorkspaceState::Hidden)
    }
}

impl CodingWorkspace {
    /// Where this row is in its lifecycle. Ask this instead of reading
    /// `hidden` or `deleted_at`.
    pub fn state(&self) -> WorkspaceState {
        WorkspaceState::of(Some(self))
    }
}

/// The columns of a row being filed that are not its lifecycle.
pub(super) struct NewRow<'a> {
    pub path: &'a str,
    pub kind: &'a str,
    pub source_path: Option<&'a str>,
    pub name: String,
    pub managed: bool,
}

/// The two columns for `state`. A `Deleted` row keeps the time it was first
/// removed.
fn columns(state: WorkspaceState, kept_deleted_at: Option<&str>, now: &str) -> (bool, Option<String>) {
    match state {
        WorkspaceState::Live | WorkspaceState::Absent => (false, None),
        WorkspaceState::Hidden => (true, None),
        WorkspaceState::Deleted => (true, Some(kept_deleted_at.unwrap_or(now).to_string())),
    }
}

/// File a new row, in the state `event` leads to from no row.
pub(super) async fn enter(conn: &mut SqliteConnection, new: &NewRow<'_>, event: WorkspaceEvent, now: &str) -> Result<WorkspaceState> {
    let mut state = WorkspaceState::Absent;
    machine::apply::<WorkspaceMachine>(&mut state, &event)?;
    let (hidden, deleted_at) = columns(state, None, now);
    sqlx::query(
        "INSERT INTO coding_workspaces (id, path, kind, source_path, name, managed, hidden, deleted_at, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(crate::codec::new_id())
    .bind(new.path)
    .bind(new.kind)
    .bind(new.source_path)
    .bind(&new.name)
    .bind(new.managed)
    .bind(hidden)
    .bind(deleted_at)
    .bind(now)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(state)
}

/// Move an existing row by `event` and write the columns that encode it.
pub(super) async fn transition(conn: &mut SqliteConnection, row: &CodingWorkspace, event: WorkspaceEvent, now: &str) -> Result<WorkspaceState> {
    let mut state = row.state();
    machine::apply::<WorkspaceMachine>(&mut state, &event)?;
    let (hidden, deleted_at) = columns(state, row.deleted_at.as_deref(), now);
    sqlx::query("UPDATE coding_workspaces SET hidden = ?, deleted_at = ?, updated_at = ? WHERE id = ?").bind(hidden).bind(deleted_at).bind(now).bind(&row.id).execute(conn).await?;
    Ok(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    const STATES: [WorkspaceState; 4] = [WorkspaceState::Absent, WorkspaceState::Live, WorkspaceState::Hidden, WorkspaceState::Deleted];

    /// `check_table` compares one target kind; a row's `a|b` lists the
    /// targets the event's data picks between.
    #[test]
    fn step_lands_only_where_the_table_says() {
        let events = [WorkspaceEvent::Register { hidden: false }, WorkspaceEvent::Register { hidden: true }, WorkspaceEvent::Hide, WorkspaceEvent::Delete];
        let mut wrong = Vec::new();
        let mut reached = std::collections::HashSet::new();
        for s in STATES {
            for e in events {
                let (from, ev) = (WorkspaceMachine::state_kind(&s), WorkspaceMachine::event_kind(&e));
                let row = WorkspaceMachine::TRANSITIONS.iter().find(|(f, k, _)| *f == from && *k == ev);
                match (row, WorkspaceMachine::step(&s, &e)) {
                    (Some((_, _, to)), Some(next)) if to.split('|').any(|t| t == next.as_str()) => {
                        reached.insert((from, ev));
                    }
                    (None, None) => {}
                    (row, next) => wrong.push(format!("{from} --{e:?}--> table {:?}, step {next:?}", row.map(|r| r.2))),
                }
            }
        }
        let unreached: Vec<_> = WorkspaceMachine::TRANSITIONS.iter().filter(|(f, e, _)| !reached.contains(&(*f, *e))).collect();
        assert!(wrong.is_empty() && unreached.is_empty(), "{wrong:#?}\nunreached: {unreached:?}");
    }

    #[test]
    fn hiding_a_removed_row_does_not_list_it_again() {
        assert_eq!(WorkspaceMachine::step(&WorkspaceState::Deleted, &WorkspaceEvent::Hide), Some(WorkspaceState::Deleted));
    }

    #[test]
    fn only_a_registration_lists_a_removed_row() {
        for e in [WorkspaceEvent::Hide, WorkspaceEvent::Delete] {
            assert_eq!(WorkspaceMachine::step(&WorkspaceState::Deleted, &e), Some(WorkspaceState::Deleted));
        }
        assert_eq!(WorkspaceMachine::step(&WorkspaceState::Deleted, &WorkspaceEvent::Register { hidden: false }), Some(WorkspaceState::Live));
    }

    fn row(hidden: bool, deleted_at: Option<&str>) -> CodingWorkspace {
        CodingWorkspace {
            id: "i".into(),
            path: "/p".into(),
            kind: "repo".into(),
            source_path: None,
            name: None,
            managed: false,
            hidden,
            deleted_at: deleted_at.map(String::from),
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn the_columns_round_trip_every_stored_state() {
        for s in [WorkspaceState::Live, WorkspaceState::Hidden, WorkspaceState::Deleted] {
            let (hidden, deleted_at) = columns(s, None, "now");
            assert_eq!(row(hidden, deleted_at.as_deref()).state(), s);
        }
    }

    /// An older build could leave `deleted_at` set with `hidden` clear.
    #[test]
    fn a_row_with_only_deleted_at_set_still_reads_as_deleted() {
        assert_eq!(row(false, Some("t")).state(), WorkspaceState::Deleted);
        assert_eq!(WorkspaceState::of(None), WorkspaceState::Absent);
    }

    #[test]
    fn a_removed_row_keeps_the_time_it_was_first_removed() {
        assert_eq!(columns(WorkspaceState::Deleted, Some("first"), "later"), (true, Some("first".into())));
        assert_eq!(columns(WorkspaceState::Deleted, None, "now"), (true, Some("now".into())));
    }
}
