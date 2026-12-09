//! The session lifecycle: one state value and one table of moves
//! (`appv3/AGENTS.md` → State machines).
//!
//! The state is two things that move together: the display status the API
//! and `agent_status` report, and whether a turn task owns the session.
//! They stay separate on purpose: Stop shows idle before the task has
//! drained, and a suspended question keeps the session busy after its task
//! ends. What a session waits on (the question) lives inside that status,
//! so it cannot outlive it.
//!
//! A Stop lives here too ([`Stop`]): requested on an owned session, it
//! stays until a new claim, and a turn that is ending cannot hand the
//! session to queued messages (`Claim`) while it is pending, so a Stop that
//! lands while the turn winds down is never cleared by the next turn. The
//! `cancel` signals the running turn waits on are set from it
//! ([`ControlState::stop`]), never on their own.
//!
//! [`Control::TRANSITIONS`] is the table, recorded from the moves the test
//! suites make and checked against [`Control::step`] by `check_table`.
//! `Begin` is how a caller outside a turn starts one: the busy check and the
//! claim are one step, so two callers can never both start a turn.

use super::StopCause;
use appv3_core::machine::{self, Machine};

/// Whether a Stop is pending, and why.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Stop {
    #[default]
    Live,
    Requested(StopCause),
}

impl Stop {
    fn requested(self) -> bool {
        matches!(self, Self::Requested(_))
    }
    /// A second Stop keeps the first, except that the server's shutdown
    /// wins: its turn is continued after the restart.
    fn and(self, cause: StopCause) -> Self {
        match self {
            Self::Requested(StopCause::Shutdown) => self,
            _ => Self::Requested(cause),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) enum SessionStatus {
    #[default]
    Idle,
    Working,
    /// Suspended on a question: its id (`pending_questions`, whose
    /// [`crate::question::QuestionMachine`] holds the rest).
    WaitingInput {
        question_id: String,
    },
    Error,
    Offline,
}

impl SessionStatus {
    /// Every status, in `data/session_states.json` order.
    #[cfg(test)]
    pub(super) const ALL: [Self; 5] = [Self::Idle, Self::Working, Self::WaitingInput { question_id: String::new() }, Self::Error, Self::Offline];

    pub(super) fn as_str(&self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Working => "working",
            Self::WaitingInput { .. } => "waiting_input",
            Self::Error => "error",
            Self::Offline => "offline",
        }
    }
}

/// What moves the session. Only [`Control::step`] turns one into a state.
#[derive(Clone, Debug)]
pub(super) enum Transition {
    /// A caller outside any turn starts one (a message, compact, continue,
    /// idle compaction). Refused while the session is busy.
    Begin,
    /// The answer to what the session waits on (its question) starts its
    /// turn again. Also from a free idle
    /// session: a stored question answered after a restart.
    Resume,
    /// Queued messages start a turn: from a free session, or handed off by
    /// the turn that is ending (it already owns the session).
    Claim,
    /// The turn task itself has started.
    TurnStarted,
    /// Stop the turn (`StopCause`): the session reads idle at once and stays
    /// owned until its task drains.
    RequestStop(StopCause),
    WaitForQuestion(String),
    FailTurn,
    /// The turn ended with nothing to wait on.
    Finish,
    /// The question the session waits on was dismissed or superseded.
    DismissQuestion,
    /// A `Begin` whose setup failed before the turn task started.
    Abandon,
    /// The turn task has drained.
    ReleaseTurn,
    GoOffline,
}

impl Transition {
    pub(super) fn touches_turn_activity(&self) -> bool {
        matches!(self, Self::Begin | Self::Resume | Self::Claim | Self::Abandon | Self::ReleaseTurn)
    }
}

/// Whether the session waits for a background command (`appv3_tools::jobs`):
/// its end report starts the session's next turn, so the session is not
/// finished though no turn runs. Projected from the commands' own state
/// ([`JobState::waits`](appv3_tools::jobs::JobState::waits)) by
/// [`ControlState::project_jobs`], and moved only by [`JobsWait`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum Jobs {
    #[default]
    Clear,
    Waiting,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum JobsEvent {
    /// A command the session waits for runs.
    Wait,
    /// None does.
    Settle,
}

pub(super) struct JobsWait;

impl Machine for JobsWait {
    const NAME: &'static str = "session_jobs";
    #[rustfmt::skip]
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("clear", "wait", "waiting"),
        ("waiting", "wait", "waiting"),
        ("waiting", "settle", "clear"),
        ("clear", "settle", "clear"),
    ];
    type State = Jobs;
    type Event = JobsEvent;

    fn state_kind(s: &Jobs) -> &'static str {
        match s {
            Jobs::Clear => "clear",
            Jobs::Waiting => "waiting",
        }
    }

    fn event_kind(e: &JobsEvent) -> &'static str {
        match e {
            JobsEvent::Wait => "wait",
            JobsEvent::Settle => "settle",
        }
    }

    fn step(_: &Jobs, e: &JobsEvent) -> Option<Jobs> {
        Some(match e {
            JobsEvent::Wait => Jobs::Waiting,
            JobsEvent::Settle => Jobs::Clear,
        })
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct ControlState {
    status: SessionStatus,
    owned: bool,
    stop: Stop,
    jobs: Jobs,
}

impl ControlState {
    pub(super) fn status(&self) -> &SessionStatus {
        &self.status
    }

    pub(super) fn owns_turn(&self) -> bool {
        self.owned
    }

    pub(super) fn is_busy(&self) -> bool {
        self.owned || matches!(self.status, SessionStatus::Working | SessionStatus::WaitingInput { .. })
    }

    /// The session waits for a background command that has not ended.
    pub(super) fn is_waiting_on_jobs(&self) -> bool {
        self.jobs == Jobs::Waiting
    }

    /// Busy, or waiting for a command whose end report will start a turn:
    /// the session is still on something. [`Self::is_busy`] stays what
    /// refuses a second turn: a user may start one while a command runs.
    pub(super) fn is_active(&self) -> bool {
        self.is_busy() || self.is_waiting_on_jobs()
    }

    /// Follow the commands: `waits` is whether any the session waits for
    /// still runs. Legal in every state, so it never refuses.
    pub(super) fn project_jobs(&mut self, waits: bool) {
        let event = if waits { JobsEvent::Wait } else { JobsEvent::Settle };
        let _ = machine::apply::<JobsWait>(&mut self.jobs, &event);
    }

    /// A Stop is pending on the turn that owns the session.
    pub(super) fn is_stopping(&self) -> bool {
        self.owned && self.stop.requested()
    }

    /// The last Stop, kept after its turn drained until a new claim.
    pub(super) fn stop(&self) -> Stop {
        self.stop
    }
}

/// The session lifecycle machine.
pub(super) struct Control;

impl Machine for Control {
    const NAME: &'static str = "session";
    #[rustfmt::skip]
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("idle+released", "begin", "working+owned"),
        ("error+released", "begin", "working+owned"),
        ("waiting_input+released", "resume", "working+owned"),
        // A stored question answered after a restart: the fresh session is idle.
        ("idle+released", "resume", "working+owned"),
        ("error+released", "resume", "working+owned"),
        ("idle+released", "claim", "idle+owned"),
        ("error+released", "claim", "error+owned"),
        ("idle+owned", "claim", "idle+owned"),
        ("working+owned", "claim", "working+owned"),
        // No claim while a Stop is pending: the stopped turn hands nothing on.
        ("idle+owned", "turn_started", "working+owned"),
        ("working+owned", "turn_started", "working+owned"),
        ("error+owned", "turn_started", "working+owned"),
        // Stopped before its task got going: it starts stopped.
        ("idle+owned+stopping", "turn_started", "idle+owned+stopping"),
        ("working+owned+stopping", "turn_started", "working+owned+stopping"),
        ("error+owned+stopping", "turn_started", "error+owned+stopping"),
        ("working+owned", "request_stop", "idle+owned+stopping"),
        ("idle+owned", "request_stop", "idle+owned+stopping"),
        ("error+owned", "request_stop", "idle+owned+stopping"),
        ("waiting_input+owned", "request_stop", "idle+owned+stopping"),
        ("idle+owned+stopping", "request_stop", "idle+owned+stopping"),
        ("working+owned+stopping", "request_stop", "idle+owned+stopping"),
        ("error+owned+stopping", "request_stop", "idle+owned+stopping"),
        ("waiting_input+owned+stopping", "request_stop", "idle+owned+stopping"),
        // No turn runs: what it waited on is dropped; the Stop is kept for
        // a task still finishing, until the next claim.
        ("waiting_input+released", "request_stop", "idle+released"),
        ("idle+released", "request_stop", "idle+released"),
        ("error+released", "request_stop", "error+released"),
        ("working+owned", "wait_for_question", "waiting_input+owned"),
        ("working+owned+stopping", "wait_for_question", "waiting_input+owned+stopping"),
        ("working+owned", "fail_turn", "error+owned"),
        ("idle+owned", "fail_turn", "error+owned"),
        ("working+owned+stopping", "fail_turn", "error+owned+stopping"),
        ("idle+owned+stopping", "fail_turn", "error+owned+stopping"),
        ("working+owned", "finish", "idle+owned"),
        ("idle+owned", "finish", "idle+owned"),
        ("working+owned+stopping", "finish", "idle+owned+stopping"),
        ("idle+owned+stopping", "finish", "idle+owned+stopping"),
        ("waiting_input+owned", "dismiss_question", "idle+owned"),
        ("waiting_input+released", "dismiss_question", "idle+released"),
        ("waiting_input+owned+stopping", "dismiss_question", "idle+owned+stopping"),
        ("working+owned", "abandon", "idle+released"),
        ("working+owned+stopping", "abandon", "idle+released"),
        // Stopped while its setup ran (the Stop made it idle).
        ("idle+owned+stopping", "abandon", "idle+released"),
        ("idle+owned", "release_turn", "idle+released"),
        ("error+owned", "release_turn", "error+released"),
        ("waiting_input+owned", "release_turn", "waiting_input+released"),
        ("idle+owned+stopping", "release_turn", "idle+released"),
        ("error+owned+stopping", "release_turn", "error+released"),
        ("waiting_input+owned+stopping", "release_turn", "waiting_input+released"),
        // Cleanup runs again on a session already released: nothing to do.
        ("idle+released", "release_turn", "idle+released"),
        ("error+released", "release_turn", "error+released"),
        ("waiting_input+released", "release_turn", "waiting_input+released"),
        ("idle+released", "go_offline", "offline+released"),
        ("idle+owned", "go_offline", "offline+released"),
        ("idle+owned+stopping", "go_offline", "offline+released"),
        ("working+released", "go_offline", "offline+released"),
        ("working+owned", "go_offline", "offline+released"),
        ("working+owned+stopping", "go_offline", "offline+released"),
        ("waiting_input+released", "go_offline", "offline+released"),
        ("waiting_input+owned", "go_offline", "offline+released"),
        ("waiting_input+owned+stopping", "go_offline", "offline+released"),
        ("error+released", "go_offline", "offline+released"),
        ("error+owned", "go_offline", "offline+released"),
        ("error+owned+stopping", "go_offline", "offline+released"),
        ("offline+released", "go_offline", "offline+released"),
        ("offline+owned", "go_offline", "offline+released"),
        ("offline+owned+stopping", "go_offline", "offline+released"),
    ];
    type State = ControlState;
    type Event = Transition;

    fn state_kind(s: &ControlState) -> &'static str {
        use SessionStatus as S;
        match (&s.status, s.owned, s.is_stopping()) {
            (S::Idle, false, _) => "idle+released",
            (S::Idle, true, false) => "idle+owned",
            (S::Idle, true, true) => "idle+owned+stopping",
            (S::Working, false, _) => "working+released",
            (S::Working, true, false) => "working+owned",
            (S::Working, true, true) => "working+owned+stopping",
            (S::WaitingInput { .. }, false, _) => "waiting_input+released",
            (S::WaitingInput { .. }, true, false) => "waiting_input+owned",
            (S::WaitingInput { .. }, true, true) => "waiting_input+owned+stopping",
            (S::Error, false, _) => "error+released",
            (S::Error, true, false) => "error+owned",
            (S::Error, true, true) => "error+owned+stopping",
            (S::Offline, false, _) => "offline+released",
            (S::Offline, true, false) => "offline+owned",
            (S::Offline, true, true) => "offline+owned+stopping",
        }
    }

    fn event_kind(e: &Transition) -> &'static str {
        match e {
            Transition::Begin => "begin",
            Transition::Resume => "resume",
            Transition::Claim => "claim",
            Transition::TurnStarted => "turn_started",
            Transition::RequestStop(_) => "request_stop",
            Transition::WaitForQuestion(_) => "wait_for_question",
            Transition::FailTurn => "fail_turn",
            Transition::Finish => "finish",
            Transition::DismissQuestion => "dismiss_question",
            Transition::Abandon => "abandon",
            Transition::ReleaseTurn => "release_turn",
            Transition::GoOffline => "go_offline",
        }
    }

    fn step(s: &ControlState, e: &Transition) -> Option<ControlState> {
        use SessionStatus as S;
        let stopping = s.is_stopping();
        let to = |status: SessionStatus, owned: bool, stop: Stop| Some(ControlState { status, owned, stop, jobs: s.jobs });
        match (e, &s.status, s.owned) {
            // A new claim starts with no Stop pending.
            (Transition::Begin, S::Idle | S::Error, false) => to(S::Working, true, Stop::Live),
            (Transition::Resume, S::WaitingInput { .. } | S::Idle | S::Error, false) => to(S::Working, true, Stop::Live),
            (Transition::Claim, S::Idle | S::Error, false) => to(s.status.clone(), true, Stop::Live),
            (Transition::Claim, S::Idle | S::Working, true) if !stopping => Some(s.clone()),
            (Transition::TurnStarted, S::Idle | S::Working | S::Error, true) if stopping => Some(s.clone()),
            (Transition::TurnStarted, S::Idle | S::Working | S::Error, true) => to(S::Working, true, s.stop),
            (Transition::RequestStop(_), S::Offline, _) | (Transition::RequestStop(_), S::Working, false) => None,
            (Transition::RequestStop(c), S::WaitingInput { .. }, false) => to(S::Idle, false, s.stop.and(*c)),
            (Transition::RequestStop(c), _, false) => to(s.status.clone(), false, s.stop.and(*c)),
            (Transition::RequestStop(c), _, true) => to(S::Idle, true, s.stop.and(*c)),
            (Transition::WaitForQuestion(id), S::Working, true) => to(S::WaitingInput { question_id: id.clone() }, true, s.stop),
            (Transition::FailTurn, S::Working | S::Idle, true) => to(S::Error, true, s.stop),
            (Transition::Finish, S::Working | S::Idle, true) => to(S::Idle, true, s.stop),
            (Transition::DismissQuestion, S::WaitingInput { .. }, owned) => to(S::Idle, owned, s.stop),
            (Transition::Abandon, S::Working, true) => to(S::Idle, false, s.stop),
            (Transition::Abandon, S::Idle, true) if stopping => to(S::Idle, false, s.stop),
            (Transition::ReleaseTurn, S::Idle | S::Error | S::WaitingInput { .. }, _) => to(s.status.clone(), false, s.stop),
            (Transition::GoOffline, _, _) => to(S::Offline, false, s.stop),
            _ => None,
        }
    }
}

/// How a turn ends: failed, paused on a question, or ready for what comes
/// next. A Stop already pending beats the question: a stopped turn does not
/// pause (the session machine refuses that move). Cancellation is re-read
/// at each activation decision, because asynchronous finalization can
/// receive Stop meanwhile.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum TurnExit<T> {
    Failed,
    Question(T),
    Ready,
}

impl<T> TurnExit<T> {
    pub(super) fn decide(failed: bool, stopped: bool, question: Option<T>) -> Self {
        match (failed, stopped, question) {
            (true, _, _) => Self::Failed,
            (false, false, Some(question)) => Self::Question(question),
            (false, _, _) => Self::Ready,
        }
    }

    pub(super) fn is_suspended(&self) -> bool {
        matches!(self, Self::Question(_))
    }

    pub(super) fn may_activate_queue(&self, cancelled: bool, has_session: bool) -> bool {
        matches!(self, Self::Ready) && !cancelled && has_session
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use appv3_core::machine::{apply, check_table};

    fn state(status: SessionStatus, owned: bool) -> ControlState {
        ControlState { status, owned, stop: Stop::Live, jobs: Jobs::Clear }
    }

    fn stopping(status: SessionStatus, owned: bool, cause: StopCause) -> ControlState {
        ControlState { status, owned, stop: Stop::Requested(cause), jobs: Jobs::Clear }
    }

    fn every_state() -> Vec<ControlState> {
        SessionStatus::ALL
            .into_iter()
            .flat_map(|s| {
                [
                    state(s.clone(), false),
                    state(s.clone(), true),
                    stopping(s.clone(), false, StopCause::User),
                    stopping(s.clone(), true, StopCause::User),
                    stopping(s, true, StopCause::Shutdown),
                ]
            })
            .collect()
    }

    fn every_event() -> Vec<Transition> {
        use Transition as T;
        vec![
            T::Begin,
            T::Resume,
            T::Claim,
            T::TurnStarted,
            T::RequestStop(StopCause::User),
            T::RequestStop(StopCause::Shutdown),
            T::WaitForQuestion("q".into()),
            T::FailTurn,
            T::Finish,
            T::DismissQuestion,
            T::Abandon,
            T::ReleaseTurn,
            T::GoOffline,
        ]
    }

    /// The web reads the same list (`web/src/__tests__/api/session-states-contract.test.ts`).
    #[test]
    fn the_statuses_are_the_ones_the_contract_lists() {
        let contract: serde_json::Value = serde_json::from_str(include_str!("../../data/session_states.json")).unwrap();
        let listed: Vec<&str> = contract["agent_status"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        assert_eq!(SessionStatus::ALL.iter().map(SessionStatus::as_str).collect::<Vec<_>>(), listed);
        // `ALL` is every variant: a new one must be added there (and to the contract).
        for status in SessionStatus::ALL {
            match status {
                SessionStatus::Idle | SessionStatus::Working | SessionStatus::WaitingInput { .. } | SessionStatus::Error | SessionStatus::Offline => {}
            }
        }
    }

    #[test]
    fn step_makes_exactly_the_moves_in_the_table() {
        check_table::<Control>(&every_state(), &every_event());
    }

    /// The double-turn bug: a caller outside the turn may only start one on
    /// a free session, whatever the session is doing.
    #[test]
    fn begin_is_refused_while_the_session_is_busy() {
        for s in every_state().into_iter().filter(ControlState::is_busy) {
            assert_eq!(Control::step(&s, &Transition::Begin), None, "Begin from {}", Control::state_kind(&s));
        }
        assert_eq!(Control::step(&state(SessionStatus::Idle, false), &Transition::Begin), Some(state(SessionStatus::Working, true)));
    }

    #[test]
    #[cfg_attr(debug_assertions, should_panic(expected = "illegal_transition: session: begin is not allowed in offline+released"))]
    fn an_offline_session_starts_no_turn() {
        let mut s = state(SessionStatus::Offline, false);
        assert!(apply::<Control>(&mut s, &Transition::Begin).is_err());
        assert_eq!(s, state(SessionStatus::Offline, false));
    }

    /// Dismissing a question opened while the turn's other tools still run
    /// must not flip the running session to idle.
    #[test]
    fn dismissing_a_question_moves_only_a_session_waiting_on_it() {
        assert_eq!(Control::step(&state(SessionStatus::Working, true), &Transition::DismissQuestion), None);
        let waiting = state(SessionStatus::WaitingInput { question_id: "q".into() }, false);
        assert_eq!(Control::step(&waiting, &Transition::DismissQuestion), Some(state(SessionStatus::Idle, false)));
    }

    #[test]
    fn what_the_session_waits_on_lives_in_its_status() {
        let mut s = state(SessionStatus::Working, true);
        apply::<Control>(&mut s, &Transition::WaitForQuestion("q1".into())).unwrap();
        assert_eq!(s.status(), &SessionStatus::WaitingInput { question_id: "q1".into() });
        apply::<Control>(&mut s, &Transition::DismissQuestion).unwrap();
        apply::<Control>(&mut s, &Transition::ReleaseTurn).unwrap();
        apply::<Control>(&mut s, &Transition::Begin).unwrap();
        assert_eq!(s.status(), &SessionStatus::Working, "a new turn leaves nothing to wait on");
    }

    #[test]
    fn status_and_ownership_have_distinct_busy_projections() {
        for s in every_state() {
            let status_busy = matches!(s.status, SessionStatus::Working | SessionStatus::WaitingInput { .. });
            assert_eq!(s.is_busy(), status_busy || s.owned);
            assert_eq!(s.is_stopping(), s.owned && s.stop != Stop::Live);
        }
    }

    /// Ownership is the one answer to "is a turn alive": it holds from the
    /// claim to the release, through a Stop, and nothing else (a status, a
    /// task handle) moves it.
    #[test]
    fn the_jobs_projection_makes_exactly_the_moves_in_its_table() {
        check_table::<JobsWait>(&[Jobs::Clear, Jobs::Waiting], &[JobsEvent::Wait, JobsEvent::Settle]);
    }

    /// A session that waits for a command looks idle by status and
    /// ownership, but is still active; it is not busy, so a message the user
    /// sends starts a turn instead of queueing behind a command.
    #[test]
    fn waiting_on_a_command_keeps_a_session_active_without_making_it_busy() {
        let mut s = state(SessionStatus::Idle, false);
        assert!(!s.is_active());
        s.project_jobs(true);
        assert!(s.is_active() && s.is_waiting_on_jobs() && !s.is_busy());
        assert_eq!(Control::step(&s, &Transition::Begin).map(|n| n.is_waiting_on_jobs()), Some(true), "a turn started meanwhile does not end the wait");
        // Every move of the session keeps the projection as it was.
        for from in every_state() {
            let mut waiting = from.clone();
            waiting.project_jobs(true);
            for event in every_event() {
                if let Some(next) = Control::step(&waiting, &event) {
                    assert!(next.is_waiting_on_jobs(), "{} --{:?}--> dropped the wait", Control::state_kind(&from), event);
                }
            }
        }
        s.project_jobs(false);
        assert!(!s.is_active());
        s.project_jobs(false);
        assert!(!s.is_active(), "settling twice is not a move that matters");
    }

    #[test]
    fn a_turn_is_alive_from_its_claim_to_its_release() {
        let mut s = state(SessionStatus::Idle, false);
        assert!(!s.owns_turn());
        for (event, alive) in [
            (Transition::Begin, true),
            (Transition::TurnStarted, true),
            (Transition::RequestStop(StopCause::User), true),
            (Transition::Finish, true),
            (Transition::ReleaseTurn, false),
        ] {
            apply::<Control>(&mut s, &event).unwrap();
            assert_eq!(s.owns_turn(), alive, "after {event:?}");
        }
        // A suspended question is busy without a live turn.
        let mut s = state(SessionStatus::Working, true);
        apply::<Control>(&mut s, &Transition::WaitForQuestion("q".into())).unwrap();
        apply::<Control>(&mut s, &Transition::ReleaseTurn).unwrap();
        assert!(s.is_busy() && !s.owns_turn());
    }

    #[test]
    fn stop_retains_ownership_until_cleanup_and_then_allows_a_new_begin() {
        let mut s = state(SessionStatus::Idle, false);
        for event in [Transition::Begin, Transition::TurnStarted, Transition::RequestStop(StopCause::User)] {
            apply::<Control>(&mut s, &event).unwrap();
        }
        assert_eq!((s.status(), s.is_busy(), s.is_stopping()), (&SessionStatus::Idle, true, true));
        apply::<Control>(&mut s, &Transition::ReleaseTurn).unwrap();
        assert!(!s.is_busy() && !s.is_stopping());
        assert_eq!(s.stop(), Stop::Requested(StopCause::User), "kept for a task still finishing");
        apply::<Control>(&mut s, &Transition::Begin).unwrap();
        assert!(s.is_busy());
        assert_eq!(s.stop(), Stop::Live, "a new turn starts with no Stop pending");
    }

    /// The Stop/claim race: a Stop that lands while the ending turn is on
    /// its way to hand the session to queued messages wins. The claim is
    /// refused, so the Stop is not cleared and no new turn runs.
    #[test]
    fn a_turn_being_stopped_cannot_hand_the_session_on() {
        let mut s = state(SessionStatus::Working, true);
        apply::<Control>(&mut s, &Transition::RequestStop(StopCause::User)).unwrap();
        assert_eq!(Control::step(&s, &Transition::Claim), None);
        assert_eq!(Control::step(&s, &Transition::TurnStarted), Some(s.clone()), "a stopped turn does not read as working again");
        apply::<Control>(&mut s, &Transition::Finish).unwrap();
        apply::<Control>(&mut s, &Transition::ReleaseTurn).unwrap();
        assert_eq!(Control::step(&s, &Transition::Claim).map(|n| n.stop()), Some(Stop::Live), "a free session takes queued messages again");
    }

    /// The server's shutdown wins over a user's Stop, so its turn is
    /// continued after the restart.
    #[test]
    fn a_shutdown_stop_is_not_downgraded() {
        let mut s = state(SessionStatus::Working, true);
        apply::<Control>(&mut s, &Transition::RequestStop(StopCause::Shutdown)).unwrap();
        apply::<Control>(&mut s, &Transition::RequestStop(StopCause::User)).unwrap();
        assert_eq!(s.stop(), Stop::Requested(StopCause::Shutdown));
    }

    #[test]
    fn only_execution_boundaries_touch_the_activity_generation() {
        for event in every_event() {
            let boundary = matches!(event, Transition::Begin | Transition::Resume | Transition::Claim | Transition::Abandon | Transition::ReleaseTurn);
            assert_eq!(event.touches_turn_activity(), boundary, "{event:?}");
        }
    }

    #[test]
    fn finalization_prioritizes_failure_then_stop_then_question() {
        for failed in [false, true] {
            for stopped in [false, true] {
                for question in [false, true] {
                    let exit = TurnExit::decide(failed, stopped, question.then_some(()));
                    let pauses = !failed && !stopped && question;
                    let expected = if failed {
                        TurnExit::Failed
                    } else if pauses {
                        TurnExit::Question(())
                    } else {
                        TurnExit::Ready
                    };
                    assert_eq!(exit, expected);
                    assert_eq!(exit.is_suspended(), pauses);
                    for cancelled in [false, true] {
                        for has_session in [false, true] {
                            assert_eq!(exit.may_activate_queue(cancelled, has_session), !failed && !pauses && !cancelled && has_session);
                        }
                    }
                }
            }
        }
    }
}
