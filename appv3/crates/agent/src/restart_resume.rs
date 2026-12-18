//! Continue the turns a server restart cut off.
//!
//! Every turn records itself in `inflight_turns` when it starts and clears
//! the row when it ends (see `AgentSession::run_turn`). A turn the server's
//! own shutdown stopped keeps its row, and so does one a crash or a
//! SIGKILL cut off, so the rows left at the next start are the turns that
//! were running. [`resume_after_restart`] then:
//!
//! - continues each session's turn once, a delegated session's too (its
//!   link then answers its sender as after any turn): cut-off tool calls get a
//!   result saying a restart stopped them, and a note (`extra.restart_resume`)
//!   tells the agent and the transcript what happened. A turn that a restart
//!   already continued is not continued again, so a turn that brings the
//!   server down cannot restart it forever;
//! - keeps active goals running (see [`crate::goal::continue_after_restart`]);
//! - stops the newer link of two sessions waiting on each other
//!   ([`break_waiting_circles`]), so the one that sent it answers;
//! - closes the links of delegated sessions that no turn will run again
//!   ([`close_orphaned_links`]), so a lead does not wait on a report nothing
//!   will send.
//!
//! A turn the user stopped clears its row like any other ending, so it is
//! never continued. A row that says its turn ended (`Ended{outcome}`: the
//! server went down between the turn's end and the clearing of its mark) is
//! only cleared: the row, not the transcript, says the turn was over.

mod state;

pub use state::{transition, InflightEvent, InflightState};

use crate::delegation::state::TurnOutcome;
use crate::session::TurnOrigin;
use appv3_db::{self as db, DbPool, NewMessage};
use serde_json::{json, Map};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

/// `extra` key of the note a restart leaves in the transcript:
/// `{"continued": bool}`.
pub const NOTE_KEY: &str = "restart_resume";

/// The result of a tool call a restart cut off.
pub const RESTART_TOOL_RESULT: &str =
    "Tool execution was interrupted by a server restart before a result could be recorded. It may have partly run: check its effects before running it again.";

/// What the agent reads when its turn is continued.
pub const CONTINUE_NOTE: &str =
    "The server restarted while you were working, which cut off your last step. Tool calls that were running then were stopped and may have partly run. \
Continue the task from where you left off, and check the current state before repeating anything.";

/// What the transcript keeps when a turn is not continued again.
pub const NOT_CONTINUED_NOTE: &str = "The server restarted again before the continued turn finished, so it was not continued automatically.";

/// How many times a restart may continue the same turn.
pub const MAX_RESUMES: i64 = 1;

/// Pause between two continued sessions, so a restart with many running
/// sessions does not send every request to the provider at once: 250 ms
/// unless a test sets it ([`set_resume_spacing`]).
static RESUME_SPACING_MS: AtomicU64 = AtomicU64::new(250);

/// Override the pause between continued sessions (tests only).
#[doc(hidden)]
pub fn set_resume_spacing(spacing: Duration) {
    RESUME_SPACING_MS.store(spacing.as_millis() as u64, Ordering::Relaxed);
}

/// What [`resume_after_restart`] did, by session id (API form).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Report {
    /// Lead sessions whose turn is running again.
    pub continued: Vec<String>,
    /// Lead sessions whose turn stays stopped (continued once already, or
    /// no agent could run it).
    pub not_continued: Vec<String>,
}

enum Outcome {
    Continued,
    NotContinued,
    /// Parked on a question: not running, and its answer resumes it.
    Parked,
    /// The turn had already ended; only its mark was left behind.
    Ended,
}

/// What to do with a lead turn a restart left marked, decided from what is
/// stored before any agent is started. Checked in this order: an open
/// question parks it (its answer resumes the turn); a mark that says the turn
/// ended means it was over; a turn already continued [`MAX_RESUMES`] times is
/// not continued again; anything else is continued.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Resume {
    Park,
    AlreadyEnded(TurnOutcome),
    LimitReached,
    Continue,
}

fn resume_decision(pending_question: bool, mark: InflightState) -> Resume {
    match (pending_question, mark) {
        (true, _) => Resume::Park,
        (false, InflightState::Ended { outcome }) => Resume::AlreadyEnded(outcome),
        (false, InflightState::Running { resumes }) if resumes >= MAX_RESUMES => Resume::LimitReached,
        (false, InflightState::Running { .. } | InflightState::Absent) => Resume::Continue,
    }
}

/// Continue what the last server process left running. Call once, after
/// [`crate::manager::init`] and once tools (MCP) are up.
pub async fn resume_after_restart(pool: &DbPool) -> Report {
    let rows = match db::list_inflight_turns(pool).await {
        Ok(r) => r,
        Err(e) => {
            tracing::warn!("restart_resume_query_failed error={}", e);
            vec![]
        }
    };
    let mut report = Report::default();
    let mut spaced = false;
    for row in rows {
        let sid = db::codec::api_uuid(&row.session_id);
        let session = match db::get_session(pool, &sid).await {
            Ok(Some(s)) => s,
            Ok(None) => {
                clear(pool, &sid).await;
                continue;
            }
            Err(e) => {
                tracing::warn!("restart_resume_session_failed session_id={} error={}", sid, e);
                continue;
            }
        };
        if spaced {
            tokio::time::sleep(Duration::from_millis(RESUME_SPACING_MS.load(Ordering::Relaxed))).await;
        }
        spaced = true;
        match resume_lead(pool, &sid, &session, InflightState::of(Some(&row))).await {
            Outcome::Continued => report.continued.push(sid),
            Outcome::NotContinued => report.not_continued.push(sid),
            Outcome::Parked | Outcome::Ended => {}
        }
    }
    crate::goal::continue_after_restart(pool, &report.continued, &report.not_continued).await;
    break_waiting_circles(pool, &report.continued).await;
    close_orphaned_links(pool, &report.continued).await;
    if !report.continued.is_empty() || !report.not_continued.is_empty() {
        tracing::info!("restart_resume_done continued={} not_continued={}", report.continued.len(), report.not_continued.len());
    }
    report
}

/// Close every link that waits on a delegated session nothing will run
/// again: no turn runs, no question, approval, plan, queued message or own
/// work of its own is open. A restart left them: the turn was continued once
/// already, or the link was written before the turn ever marked itself.
/// Each sender is told the session was stopped, as after any stopped turn,
/// and stops waiting. Run after the continued turns have started; one this
/// start continued keeps its link even before its turn shows as running.
async fn close_orphaned_links(pool: &DbPool, continued: &[String]) {
    let links = db::waiting_delegations(pool).await.unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    for link in links {
        let agent = db::codec::api_uuid(&link.session_id);
        if !seen.insert(agent.clone()) || !nothing_will_run(pool, &agent, continued).await {
            continue;
        }
        tracing::warn!("restart_resume_link_closed session_id={} reason=no_turn_will_run", agent);
        crate::workspace_messages::on_turn_closed(pool, &agent, TurnOutcome::Stopped, None).await;
    }
}

/// Stop every link whose session already waits on its sender's report,
/// newest first: each turn in such a circle ends with its own work still
/// out, so none ever answers. Sends no longer close one
/// ([`crate::delegation::waits_on`]); an earlier release let them. The
/// sender of a stopped link that nothing else keeps busy then answers the
/// sessions that wait on it, as its last turn would have.
async fn break_waiting_circles(pool: &DbPool, continued: &[String]) {
    let links = db::waiting_delegations(pool).await.unwrap_or_default();
    for link in links.iter().rev() {
        let (sender, agent) = (db::codec::api_uuid(&link.sender_session_id), db::codec::api_uuid(&link.session_id));
        if !crate::delegation::waits_on(pool, &agent, &sender).await || !crate::delegation::stop_link(pool, &sender, &agent).await {
            continue;
        }
        tracing::warn!("restart_resume_circle_broken sender={} session={}", sender, agent);
        if nothing_will_run(pool, &sender, continued).await {
            crate::workspace_messages::on_turn_closed(pool, &sender, TurnOutcome::Completed, None).await;
        }
    }
}

/// Whether no turn of `sid` runs or will run without new work: none runs
/// or was continued, and no question, approval, plan, queued message or own
/// work of its is open.
async fn nothing_will_run(pool: &DbPool, sid: &str, continued: &[String]) -> bool {
    if continued.iter().any(|c| c == sid)
        || crate::session_activity::turn_running(sid) != crate::session_activity::TurnRunning::None
        || crate::approvals::sessions_with_open().contains(sid)
        || crate::plan::sessions_in_review().contains(sid)
    {
        return false;
    }
    let parked = db::get_pending_question(pool, sid).await.ok().flatten().is_some();
    let queued = db::has_queued_user_messages(pool, sid).await.unwrap_or(false);
    !parked && !queued && !crate::delegation::has_pending_work(pool, sid).await
}

async fn resume_lead(pool: &DbPool, sid: &str, row: &db::ChatSession, mark: InflightState) -> Outcome {
    if let Err(e) = crate::history::heal_orphaned_tool_calls_with(pool, sid, RESTART_TOOL_RESULT).await {
        tracing::warn!("restart_resume_heal_failed session_id={} error={}", sid, e);
    }
    let pending_question = db::get_pending_question(pool, sid).await.ok().flatten().is_some();
    match resume_decision(pending_question, mark) {
        Resume::Park => {
            clear(pool, sid).await;
            return Outcome::Parked;
        }
        Resume::AlreadyEnded(outcome) => {
            // Its link may not have heard how the turn ended yet.
            crate::workspace_messages::on_turn_closed(pool, sid, outcome, None).await;
            clear(pool, sid).await;
            tracing::info!("restart_resume_skipped session_id={} reason=turn_finished outcome={:?}", sid, outcome);
            return Outcome::Ended;
        }
        Resume::LimitReached => {
            clear(pool, sid).await;
            save_note(pool, sid, NOT_CONTINUED_NOTE, false).await;
            tracing::warn!("restart_resume_skipped session_id={} reason=already_continued", sid);
            return Outcome::NotContinued;
        }
        Resume::Continue => {}
    }
    let ws = if row.workspace.is_empty() { std::env::current_dir().unwrap_or_default().display().to_string() } else { row.workspace.clone() };
    let agent = match crate::manager::get_or_start_agent_session(&ws, Some(sid)).await {
        Ok(Some(a)) => a,
        Ok(None) => {
            tracing::warn!("restart_resume_skipped session_id={} reason=no_agent", sid);
            clear(pool, sid).await;
            return Outcome::NotContinued;
        }
        Err(e) => {
            tracing::warn!("restart_resume_skipped session_id={} reason=agent_failed error={}", sid, e);
            clear(pool, sid).await;
            return Outcome::NotContinued;
        }
    };
    if let Err(e) = transition(pool, sid, InflightEvent::Resume).await {
        tracing::warn!("restart_resume_count_failed session_id={} error={}", sid, e);
    }
    let mut extra = Map::new();
    extra.insert(NOTE_KEY.into(), json!({"continued": true}));
    if let Err(e) = db::save_queued_user_message(pool, sid, CONTINUE_NOTE, Some(extra)).await {
        tracing::warn!("restart_resume_note_failed session_id={} error={}", sid, e);
        clear(pool, sid).await;
        return Outcome::NotContinued;
    }
    let _g = agent.user_message_lock.lock().await;
    // Something started a turn first: it picks the note up from the queue.
    if agent.is_busy() {
        tracing::info!("restart_resume_joined_running_turn session_id={}", sid);
        return Outcome::Continued;
    }
    if agent.session_id() != sid {
        if let Err(e) = agent.attach_to_session(sid, None).await {
            tracing::warn!("restart_resume_attach_failed session_id={} error={}", sid, e);
        }
    }
    let origin = TurnOrigin::RestartResume { unattended: row.scheduled_task_name.is_some() };
    if agent.activate_queued_with(sid, origin).await {
        tracing::info!("restart_resume_continued session_id={}", sid);
        Outcome::Continued
    } else {
        clear(pool, sid).await;
        Outcome::NotContinued
    }
}

async fn save_note(pool: &DbPool, sid: &str, text: &str, continued: bool) {
    let mut extra = Map::new();
    extra.insert(NOTE_KEY.into(), json!({"continued": continued}));
    if let Err(e) = db::save_message(pool, sid, NewMessage { extra: Some(extra), ..NewMessage::user(text) }).await {
        tracing::warn!("restart_resume_note_failed session_id={} error={}", sid, e);
    }
}

async fn clear(pool: &DbPool, sid: &str) {
    if let Err(e) = transition(pool, sid, InflightEvent::Clear).await {
        tracing::warn!("turn_in_flight_clear_failed session_id={} error={}", sid, e);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_marked_turn_is_parked_skipped_or_continued_in_order() {
        use Resume::*;
        let running = |resumes| InflightState::Running { resumes };
        let ended = InflightState::Ended { outcome: TurnOutcome::Completed };
        // An open question wins: its answer resumes the turn, whatever else holds.
        assert_eq!(resume_decision(true, ended), Park);
        assert_eq!(resume_decision(true, running(0)), Park);
        // A mark that says the turn ended means it was over, even past the limit.
        assert_eq!(resume_decision(false, ended), AlreadyEnded(TurnOutcome::Completed));
        assert_eq!(resume_decision(false, InflightState::Ended { outcome: TurnOutcome::Failed }), AlreadyEnded(TurnOutcome::Failed));
        assert_eq!(resume_decision(false, running(MAX_RESUMES)), LimitReached);
        assert_eq!(resume_decision(false, running(MAX_RESUMES + 3)), LimitReached);
        assert_eq!(resume_decision(false, running(0)), Continue);
        assert_eq!(MAX_RESUMES, 1, "a restart continues the same turn once");
    }
}
