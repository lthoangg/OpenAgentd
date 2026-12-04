//! What started a turn, and what that implies for how it runs.
//!
//! One value instead of a bag of booleans: most pairs of the old flags could
//! never be true together, and nothing said which. [`TurnOrigin::IMPLIES`] is
//! the written table; the accessors below read it, and a test holds them to
//! it.

use serde_json::Value;

/// What a turn is for: it decides whether the turn works on the
/// conversation, and whether its end notifies or tracks restart progress.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum TurnWork {
    Conversation,
    ManualCompaction,
    IdleCompaction,
}

impl TurnWork {
    pub(super) fn is_conversation(self) -> bool {
        self == Self::Conversation
    }

    pub(super) fn should_notify(self) -> bool {
        self != Self::IdleCompaction
    }
}

/// Who started one turn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TurnOrigin {
    /// A message a user, a schedule or another agent sent. `unattended`: a
    /// scheduled task sent it, so nobody can answer a question or review a
    /// plan (see [`crate::agent::UNATTENDED_META`]). `one_shot`: `agentd run`
    /// sent it through a server (see [`crate::agent::ONE_SHOT_RUN_EXTRA`]).
    Message { unattended: bool, one_shot: bool },
    /// The user's Continue.
    Continue,
    /// The user's `/compact`.
    Compact,
    /// A background compaction from the idle timer (see
    /// [`crate::idle_compaction`]); it sends no desktop notification.
    IdleCompaction,
    /// The answer to a question the session waited on.
    QuestionResume,
    /// Queued steers or member reports: the run goes on.
    Queued,
    /// A restart continues the turn the last server process left running
    /// (see [`crate::restart_resume`]); `unattended` as for a `Message`.
    RestartResume { unattended: bool },
}

/// What an origin implies, as the table [`TurnOrigin::IMPLIES`] rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Implies {
    /// Starts a new run, so it picks up agent config edited since the last
    /// one. Every other turn continues the current run and keeps the agent
    /// it started with: switching the default model in Settings must not
    /// switch a session that is still running.
    pub starts_run: bool,
    pub work: TurnWork,
    /// Rows were queued for it, so clients are told which.
    pub from_queue: bool,
    pub resumes_question: bool,
    pub resumes_restart: bool,
}

impl TurnOrigin {
    /// `(origin, implies)`, one row per kind of origin.
    #[rustfmt::skip]
    pub(super) const IMPLIES: &'static [(&'static str, Implies)] = &[
        ("message",           Implies { starts_run: true,  work: TurnWork::Conversation,     from_queue: false, resumes_question: false, resumes_restart: false }),
        ("continue",          Implies { starts_run: true,  work: TurnWork::Conversation,     from_queue: false, resumes_question: false, resumes_restart: false }),
        ("compact",           Implies { starts_run: true,  work: TurnWork::ManualCompaction, from_queue: false, resumes_question: false, resumes_restart: false }),
        ("idle_compaction",   Implies { starts_run: false, work: TurnWork::IdleCompaction,   from_queue: false, resumes_question: false, resumes_restart: false }),
        ("question_resume",   Implies { starts_run: false, work: TurnWork::Conversation,     from_queue: false, resumes_question: true,  resumes_restart: false }),
        ("queued",            Implies { starts_run: false, work: TurnWork::Conversation,     from_queue: true,  resumes_question: false, resumes_restart: false }),
        ("restart_resume",    Implies { starts_run: false, work: TurnWork::Conversation,     from_queue: true,  resumes_question: false, resumes_restart: true  }),
    ];

    pub(super) fn kind(self) -> &'static str {
        match self {
            Self::Message { .. } => "message",
            Self::Continue => "continue",
            Self::Compact => "compact",
            Self::IdleCompaction => "idle_compaction",
            Self::QuestionResume => "question_resume",
            Self::Queued => "queued",
            Self::RestartResume { .. } => "restart_resume",
        }
    }

    pub(super) fn implies(self) -> Implies {
        let kind = self.kind();
        Self::IMPLIES.iter().find(|(k, _)| *k == kind).map(|(_, i)| *i).expect("every origin has a row in IMPLIES")
    }

    pub(super) fn starts_run(self) -> bool {
        self.implies().starts_run
    }

    pub(super) fn work(self) -> TurnWork {
        self.implies().work
    }

    pub(super) fn is_compaction(self) -> bool {
        !self.work().is_conversation()
    }

    pub(super) fn is_idle_compaction(self) -> bool {
        self.work() == TurnWork::IdleCompaction
    }

    pub(super) fn is_question_resume(self) -> bool {
        self.implies().resumes_question
    }

    pub(super) fn is_restart_resume(self) -> bool {
        self.implies().resumes_restart
    }

    pub(super) fn is_unattended(self) -> bool {
        matches!(self, Self::Message { unattended: true, .. } | Self::RestartResume { unattended: true })
    }

    pub(super) fn is_one_shot(self) -> bool {
        matches!(self, Self::Message { one_shot: true, .. })
    }
}

/// Options for one `run_turn`.
#[derive(Clone)]
pub struct TurnOptions {
    pub origin: TurnOrigin,
    pub runtime_model: Option<String>,
    pub runtime_thinking_level: Option<String>,
    /// The `queued_turn_start` event for a turn that started on queued rows
    /// (set by `activate_queued_with`, only for the origins that come from
    /// the queue).
    pub queued_activation_event: Option<Value>,
}

impl TurnOptions {
    pub(super) fn of(origin: TurnOrigin) -> Self {
        Self { origin, runtime_model: None, runtime_thinking_level: None, queued_activation_event: None }
    }

    pub(super) fn work(&self) -> TurnWork {
        self.origin.work()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn every_origin() -> Vec<TurnOrigin> {
        vec![
            TurnOrigin::Message { unattended: false, one_shot: false },
            TurnOrigin::Message { unattended: true, one_shot: false },
            TurnOrigin::Message { unattended: false, one_shot: true },
            TurnOrigin::Continue,
            TurnOrigin::Compact,
            TurnOrigin::IdleCompaction,
            TurnOrigin::QuestionResume,
            TurnOrigin::Queued,
            TurnOrigin::RestartResume { unattended: false },
            TurnOrigin::RestartResume { unattended: true },
        ]
    }

    #[test]
    fn every_origin_has_exactly_one_row_and_every_row_an_origin() {
        let kinds: std::collections::HashSet<_> = every_origin().into_iter().map(TurnOrigin::kind).collect();
        let rows: Vec<_> = TurnOrigin::IMPLIES.iter().map(|(k, _)| *k).collect();
        assert_eq!(kinds.len(), rows.len(), "rows: {rows:?}");
        for row in rows {
            assert!(kinds.contains(row), "no origin for row {row}");
        }
    }

    #[test]
    fn the_accessors_read_the_table() {
        for origin in every_origin() {
            let row = origin.implies();
            assert_eq!(origin.starts_run(), row.starts_run, "{origin:?}");
            assert_eq!(origin.work(), row.work, "{origin:?}");
            assert_eq!(origin.is_question_resume(), row.resumes_question, "{origin:?}");
            assert_eq!(origin.is_restart_resume(), row.resumes_restart, "{origin:?}");
            assert_eq!(origin.is_compaction(), row.work != TurnWork::Conversation, "{origin:?}");
        }
    }

    /// The pairs the old booleans could set together by accident: a
    /// compaction never resumes anything, a restart never starts a run, and
    /// only the origins that carry a person's or a schedule's message can
    /// say who is watching.
    #[test]
    fn origins_do_not_imply_what_cannot_go_together() {
        for origin in every_origin() {
            let row = origin.implies();
            if row.work != TurnWork::Conversation {
                assert!(!row.resumes_question && !row.resumes_restart && !row.from_queue, "{origin:?}");
            }
            assert!(!(row.starts_run && (row.resumes_question || row.resumes_restart || row.from_queue)), "{origin:?}");
            assert!(!(row.resumes_question && row.resumes_restart), "{origin:?}");
            if origin.is_unattended() || origin.is_one_shot() {
                assert!(matches!(origin, TurnOrigin::Message { .. } | TurnOrigin::RestartResume { .. }), "{origin:?}");
            }
        }
    }

    #[test]
    fn compaction_work_controls_accounting_and_notifications_independently() {
        for (origin, work, conversation, notify) in [
            (TurnOrigin::Message { unattended: false, one_shot: false }, TurnWork::Conversation, true, true),
            (TurnOrigin::Compact, TurnWork::ManualCompaction, false, true),
            (TurnOrigin::IdleCompaction, TurnWork::IdleCompaction, false, false),
        ] {
            assert_eq!(origin.work(), work);
            assert_eq!(work.is_conversation(), conversation);
            assert_eq!(work.should_notify(), notify);
        }
    }

    #[test]
    fn only_a_scheduled_message_or_its_restart_is_unattended() {
        let unattended: Vec<_> = every_origin().into_iter().filter(|o| o.is_unattended()).collect();
        assert_eq!(unattended, vec![TurnOrigin::Message { unattended: true, one_shot: false }, TurnOrigin::RestartResume { unattended: true }]);
    }
}
