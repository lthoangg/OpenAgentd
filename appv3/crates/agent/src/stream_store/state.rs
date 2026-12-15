//! The two lifecycles the stream store keeps per turn (`appv3/AGENTS.md` →
//! State machines): the turn's stream, and each agent's summarisation.
//!
//! They replace `is_streaming`, `error` and `deadline` on the turn and the
//! `done`/`error`/`forced` triple on a summary, whose flags allowed
//! combinations that meant nothing (a summary both done and still running,
//! a deadline that outlived the turn's end). The state sits in a private
//! field of a wrapper, so only the tables below move it.

use super::{FINISHED_TURN_TTL, MAX_TURN_LIFETIME, STREAM_TTL};
use appv3_core::machine::{self, Machine};
use std::time::Instant;

/// Where one session's turn is in the store.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum TurnStream {
    /// No turn is held (the session has no entry).
    Absent,
    /// The turn is running. `error`: it failed and its `done` has not come
    /// yet. The expiry slides with each event, capped at the hard lifetime
    /// from `created_at`.
    Streaming { created_at: Instant, last_event_at: Instant, error: Option<String> },
    /// No turn runs: the session waits on its open question, and this entry
    /// only carries that card to a client that attaches
    /// ([`super::StreamStore::ensure_parked_turn`]). It expires like a
    /// streaming turn, and ends when the question is resolved. It replaces a
    /// `parked` flag beside `Streaming`, which every reader but `running()`
    /// read as a live turn.
    Parked { created_at: Instant, last_event_at: Instant },
    /// The turn ended; its blob is kept briefly for diagnostics.
    Finished { error: Option<String>, expires_at: Instant },
}

#[derive(Clone, Debug)]
pub(super) enum StreamEvent {
    /// A turn starts (or starts again, keeping its subscribers).
    Begin(Instant),
    /// A session waiting on its question gets an entry to carry the card.
    Park(Instant),
    /// The parked question was answered or dismissed and no turn followed.
    Resolve(Instant),
    /// An event of the turn arrived.
    Touch(Instant),
    /// The turn's `error` event.
    Fail(String),
    /// `done`, or `mark_done`.
    Finish(Instant),
    /// The sweep found a streaming turn past its expiry with clients still
    /// attached: it lives on with a fresh lifetime.
    Renew(Instant),
    /// The sweep dropped the turn.
    Expire,
    /// `clear` or `close_all`.
    Clear,
}

pub(super) struct TurnStreamMachine;

impl Machine for TurnStreamMachine {
    const NAME: &'static str = "turn_stream";
    #[rustfmt::skip]
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("absent", "begin", "streaming"),
        ("streaming", "begin", "streaming"),
        ("parked", "begin", "streaming"),
        ("finished", "begin", "streaming"),
        ("absent", "park", "parked"),
        ("parked", "resolve", "finished"),
        ("streaming", "touch", "streaming"),
        ("parked", "touch", "parked"),
        ("streaming", "fail", "streaming"),
        ("streaming", "finish", "finished"),
        ("parked", "finish", "finished"),
        // `done` and then `mark_done`: the second keeps the error and moves the expiry.
        ("finished", "finish", "finished"),
        ("streaming", "renew", "streaming"),
        ("parked", "renew", "parked"),
        ("streaming", "expire", "absent"),
        ("parked", "expire", "absent"),
        ("finished", "expire", "absent"),
        ("absent", "clear", "absent"),
        ("streaming", "clear", "absent"),
        ("parked", "clear", "absent"),
        ("finished", "clear", "absent"),
    ];
    type State = TurnStream;
    type Event = StreamEvent;

    fn state_kind(s: &TurnStream) -> &'static str {
        match s {
            TurnStream::Absent => "absent",
            TurnStream::Streaming { .. } => "streaming",
            TurnStream::Parked { .. } => "parked",
            TurnStream::Finished { .. } => "finished",
        }
    }

    fn event_kind(e: &StreamEvent) -> &'static str {
        match e {
            StreamEvent::Begin(_) => "begin",
            StreamEvent::Park(_) => "park",
            StreamEvent::Resolve(_) => "resolve",
            StreamEvent::Touch(_) => "touch",
            StreamEvent::Fail(_) => "fail",
            StreamEvent::Finish(_) => "finish",
            StreamEvent::Renew(_) => "renew",
            StreamEvent::Expire => "expire",
            StreamEvent::Clear => "clear",
        }
    }

    fn step(s: &TurnStream, e: &StreamEvent) -> Option<TurnStream> {
        use TurnStream as S;
        let streaming = |at: Instant| S::Streaming { created_at: at, last_event_at: at, error: None };
        match (s, e) {
            (_, StreamEvent::Clear) => Some(S::Absent),
            (S::Absent | S::Streaming { .. } | S::Parked { .. } | S::Finished { .. }, StreamEvent::Begin(now)) => Some(streaming(*now)),
            (S::Absent, StreamEvent::Park(now)) => Some(S::Parked { created_at: *now, last_event_at: *now }),
            (S::Parked { .. }, StreamEvent::Resolve(now)) => Some(S::Finished { error: None, expires_at: *now + FINISHED_TURN_TTL }),
            (S::Parked { created_at, .. }, StreamEvent::Touch(now)) => Some(S::Parked { created_at: *created_at, last_event_at: *now }),
            (S::Parked { .. }, StreamEvent::Renew(now)) => Some(S::Parked { created_at: *now, last_event_at: *now }),
            (S::Parked { .. }, StreamEvent::Finish(now)) => Some(S::Finished { error: None, expires_at: *now + FINISHED_TURN_TTL }),
            (S::Streaming { created_at, error, .. }, StreamEvent::Touch(now)) => Some(S::Streaming { created_at: *created_at, last_event_at: *now, error: error.clone() }),
            (S::Streaming { created_at, last_event_at, .. }, StreamEvent::Fail(message)) => {
                Some(S::Streaming { created_at: *created_at, last_event_at: *last_event_at, error: Some(message.clone()) })
            }
            (S::Streaming { error, .. } | S::Finished { error, .. }, StreamEvent::Finish(now)) => Some(S::Finished { error: error.clone(), expires_at: *now + FINISHED_TURN_TTL }),
            (S::Streaming { .. }, StreamEvent::Renew(now)) => Some(streaming(*now)),
            (S::Streaming { .. } | S::Parked { .. } | S::Finished { .. }, StreamEvent::Expire) => Some(S::Absent),
            _ => None,
        }
    }
}

/// One turn's stream state, movable only through [`StreamEvent`]s.
#[derive(Debug)]
pub(super) struct Lifecycle(TurnStream);

impl Lifecycle {
    pub(super) fn absent() -> Self {
        Self(TurnStream::Absent)
    }

    /// A move that must be legal ([`machine::apply`]).
    pub(super) fn apply(&mut self, event: StreamEvent) {
        let _ = machine::apply::<TurnStreamMachine>(&mut self.0, &event);
    }

    /// A move that is refused, without a log, when the turn is elsewhere:
    /// an event arriving after the turn finished.
    pub(super) fn try_apply(&mut self, event: StreamEvent) -> bool {
        match TurnStreamMachine::step(&self.0, &event) {
            Some(next) => {
                self.0 = next;
                true
            }
            None => false,
        }
    }

    pub(super) fn is_streaming(&self) -> bool {
        matches!(self.0, TurnStream::Streaming { .. })
    }

    /// Waiting on its question, with no turn running.
    pub(super) fn is_parked(&self) -> bool {
        matches!(self.0, TurnStream::Parked { .. })
    }

    /// A client may attach: a turn runs, or a parked question waits.
    pub(super) fn is_live(&self) -> bool {
        self.is_streaming() || self.is_parked()
    }

    /// The error the turn failed with, until the next turn starts.
    pub(super) fn error(&self) -> Option<&str> {
        match &self.0 {
            TurnStream::Streaming { error, .. } | TurnStream::Finished { error, .. } => error.as_deref(),
            TurnStream::Absent | TurnStream::Parked { .. } => None,
        }
    }

    #[cfg(test)]
    pub(super) fn kind(&self) -> &'static str {
        TurnStreamMachine::state_kind(&self.0)
    }

    /// Whether the sweep may drop or renew the turn at `now`.
    pub(super) fn expired(&self, now: Instant) -> bool {
        match &self.0 {
            TurnStream::Absent => false,
            TurnStream::Streaming { created_at, last_event_at, .. } | TurnStream::Parked { created_at, last_event_at } => {
                (*last_event_at + STREAM_TTL).min(*created_at + MAX_TURN_LIFETIME) <= now
            }
            TurnStream::Finished { expires_at, .. } => *expires_at <= now,
        }
    }
}

/// What a replayed summarisation says: running, or ended.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) enum SummPhase {
    /// Nothing has arrived for this agent yet.
    #[default]
    Absent,
    /// `forced`: a `/compact` or idle compaction; see [`crate::events::summarization_start`].
    Running {
        forced: bool,
    },
    Ended {
        forced: bool,
        failed: bool,
    },
}

#[derive(Clone, Debug)]
pub(super) enum SummEvent {
    Start { forced: bool },
    Content,
    End { failed: bool },
}

pub(super) struct SummarizationMachine;

impl Machine for SummarizationMachine {
    const NAME: &'static str = "summarization_stream";
    #[rustfmt::skip]
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("absent", "start", "running"),
        ("running", "start", "running"),
        ("ended", "start", "running"),
        // Content or an end with no start (a stream that began mid-way): read as not forced.
        ("absent", "content", "running"),
        ("running", "content", "running"),
        ("ended", "content", "ended"),
        ("absent", "end", "ended"),
        ("running", "end", "ended"),
        // A second end keeps a failure.
        ("ended", "end", "ended"),
    ];
    type State = SummPhase;
    type Event = SummEvent;

    fn state_kind(s: &SummPhase) -> &'static str {
        match s {
            SummPhase::Absent => "absent",
            SummPhase::Running { .. } => "running",
            SummPhase::Ended { .. } => "ended",
        }
    }

    fn event_kind(e: &SummEvent) -> &'static str {
        match e {
            SummEvent::Start { .. } => "start",
            SummEvent::Content => "content",
            SummEvent::End { .. } => "end",
        }
    }

    fn step(s: &SummPhase, e: &SummEvent) -> Option<SummPhase> {
        use SummPhase as P;
        let forced = match s {
            P::Absent => false,
            P::Running { forced } | P::Ended { forced, .. } => *forced,
        };
        match (s, e) {
            (_, SummEvent::Start { forced }) => Some(P::Running { forced: *forced }),
            (P::Absent | P::Running { .. }, SummEvent::Content) => Some(P::Running { forced }),
            (P::Ended { .. }, SummEvent::Content) => Some(s.clone()),
            (P::Ended { failed, .. }, SummEvent::End { failed: now }) => Some(P::Ended { forced, failed: *failed || *now }),
            (_, SummEvent::End { failed }) => Some(P::Ended { forced, failed: *failed }),
        }
    }
}

/// An agent's summary as replayed: its text so far and where it is.
#[derive(Clone, Debug, Default)]
pub(super) struct Summ {
    pub(super) text: String,
    phase: SummPhase,
}

impl Summ {
    pub(super) fn apply(&mut self, event: SummEvent) {
        let _ = machine::apply::<SummarizationMachine>(&mut self.phase, &event);
    }

    pub(super) fn is_done(&self) -> bool {
        matches!(self.phase, SummPhase::Ended { .. })
    }

    pub(super) fn failed(&self) -> bool {
        matches!(self.phase, SummPhase::Ended { failed: true, .. })
    }

    pub(super) fn forced(&self) -> bool {
        matches!(self.phase, SummPhase::Running { forced: true } | SummPhase::Ended { forced: true, .. })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_core::machine::check_table;
    use std::time::Duration;

    fn at(secs: u64) -> Instant {
        static BASE: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
        *BASE.get_or_init(Instant::now) + Duration::from_secs(secs)
    }

    fn streaming(error: Option<&str>) -> TurnStream {
        TurnStream::Streaming { created_at: at(0), last_event_at: at(0), error: error.map(String::from) }
    }

    fn finished(error: Option<&str>) -> TurnStream {
        TurnStream::Finished { error: error.map(String::from), expires_at: at(100) }
    }

    #[test]
    fn the_turn_stream_makes_exactly_the_moves_in_its_table() {
        check_table::<TurnStreamMachine>(
            &[TurnStream::Absent, streaming(None), streaming(Some("x")), TurnStream::Parked { created_at: at(0), last_event_at: at(0) }, finished(None), finished(Some("x"))],
            &[
                StreamEvent::Begin(at(1)),
                StreamEvent::Park(at(1)),
                StreamEvent::Resolve(at(1)),
                StreamEvent::Touch(at(1)),
                StreamEvent::Fail("boom".into()),
                StreamEvent::Finish(at(1)),
                StreamEvent::Renew(at(1)),
                StreamEvent::Expire,
                StreamEvent::Clear,
            ],
        );
    }

    /// A parked entry runs nothing: it cannot fail, and only a new turn
    /// (`begin`) makes it streaming.
    #[test]
    fn a_parked_entry_is_not_a_running_turn() {
        let parked = TurnStream::Parked { created_at: at(0), last_event_at: at(0) };
        assert_eq!(TurnStreamMachine::step(&parked, &StreamEvent::Fail("x".into())), None);
        assert!(matches!(TurnStreamMachine::step(&parked, &StreamEvent::Begin(at(1))), Some(TurnStream::Streaming { .. })));
        assert!(matches!(TurnStreamMachine::step(&parked, &StreamEvent::Resolve(at(1))), Some(TurnStream::Finished { error: None, .. })));
        assert_eq!(TurnStreamMachine::step(&streaming(None), &StreamEvent::Park(at(1))), None, "a running turn is never parked");
    }

    #[test]
    fn a_finished_turn_is_not_touched_failed_or_renewed() {
        for event in [StreamEvent::Touch(at(5)), StreamEvent::Fail("late".into()), StreamEvent::Renew(at(5))] {
            assert_eq!(TurnStreamMachine::step(&finished(Some("first")), &event), None, "{event:?}");
        }
        assert_eq!(TurnStreamMachine::step(&TurnStream::Absent, &StreamEvent::Finish(at(1))), None, "a turn nobody holds cannot finish");
    }

    #[test]
    fn a_failure_moves_into_the_finished_turn_and_survives_a_second_finish() {
        let mut life = Lifecycle(streaming(None));
        life.apply(StreamEvent::Fail("provider down".into()));
        life.apply(StreamEvent::Finish(at(10)));
        assert_eq!((life.kind(), life.error()), ("finished", Some("provider down")));
        life.apply(StreamEvent::Finish(at(20)));
        assert_eq!(life.error(), Some("provider down"));
        // The next turn starts clean.
        life.apply(StreamEvent::Begin(at(30)));
        assert!(life.is_streaming() && life.error().is_none());
    }

    #[test]
    fn a_streaming_turn_expires_by_its_last_event_and_never_past_the_hard_lifetime() {
        let mut life = Lifecycle(streaming(None));
        assert!(!life.expired(at(0) + STREAM_TTL - Duration::from_secs(1)));
        assert!(life.expired(at(0) + STREAM_TTL));
        // Events slide the expiry...
        life.apply(StreamEvent::Touch(at(0) + STREAM_TTL - Duration::from_secs(1)));
        assert!(!life.expired(at(0) + STREAM_TTL));
        // ...until the hard lifetime from the start.
        life.apply(StreamEvent::Touch(at(0) + MAX_TURN_LIFETIME - Duration::from_secs(1)));
        assert!(life.expired(at(0) + MAX_TURN_LIFETIME));
        // A finished turn keeps its own short expiry.
        life.apply(StreamEvent::Finish(at(0) + MAX_TURN_LIFETIME));
        assert!(!life.expired(at(0) + MAX_TURN_LIFETIME + FINISHED_TURN_TTL - Duration::from_secs(1)));
        assert!(life.expired(at(0) + MAX_TURN_LIFETIME + FINISHED_TURN_TTL));
    }

    #[test]
    fn the_summarization_makes_exactly_the_moves_in_its_table() {
        check_table::<SummarizationMachine>(
            &[
                SummPhase::Absent,
                SummPhase::Running { forced: false },
                SummPhase::Running { forced: true },
                SummPhase::Ended { forced: false, failed: false },
                SummPhase::Ended { forced: true, failed: true },
            ],
            &[SummEvent::Start { forced: true }, SummEvent::Content, SummEvent::End { failed: false }],
        );
    }

    #[test]
    fn a_summary_keeps_forced_and_a_failure_through_its_end() {
        let mut s = Summ::default();
        s.apply(SummEvent::Start { forced: true });
        s.apply(SummEvent::Content);
        assert!(s.forced() && !s.is_done());
        s.apply(SummEvent::End { failed: true });
        s.apply(SummEvent::End { failed: false });
        assert!(s.forced() && s.is_done() && s.failed(), "a second end does not clear the failure");
        s.apply(SummEvent::Content);
        assert!(s.is_done(), "late content does not reopen a done summary");
        s.apply(SummEvent::Start { forced: false });
        assert!(!s.is_done() && !s.forced() && !s.failed(), "a new start replaces it");
    }

    /// Callers move one turn at once (the next turn starting, an event, the
    /// turn ending, an error): every interleaving is legal, and the state
    /// that is left agrees with what a client can attach to.
    #[test]
    fn a_turn_ending_and_the_next_one_starting_cannot_leave_a_broken_state() {
        use std::sync::{Arc, Mutex};
        let life = Arc::new(Mutex::new(Lifecycle(streaming(None))));
        let threads: Vec<_> = (0..4u64)
            .map(|t| {
                let life = life.clone();
                std::thread::spawn(move || {
                    for i in 0..500u64 {
                        let now = at(i);
                        let mut life = life.lock().unwrap();
                        match (t + i) % 4 {
                            0 => life.apply(StreamEvent::Begin(now)),
                            1 => {
                                life.try_apply(StreamEvent::Touch(now));
                            }
                            2 => {
                                if life.is_streaming() {
                                    life.apply(StreamEvent::Finish(now));
                                }
                            }
                            _ => {
                                life.try_apply(StreamEvent::Fail("x".into()));
                            }
                        }
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        let life = life.lock().unwrap();
        assert!(matches!(life.kind(), "streaming" | "finished"));
        assert_eq!(life.is_streaming(), life.kind() == "streaming");
    }

    /// The old flags are gone from the store: the lifecycle is the only
    /// writer of whether a turn streams, and of when it expires.
    #[test]
    fn the_store_has_no_flags_beside_the_lifecycle() {
        let src = include_str!("../stream_store.rs");
        for old in ["is_streaming:", "is_streaming =", "deadline", "struct Summ", ".done =", ".forced =", "created_at"] {
            assert!(!src.contains(old), "stream_store.rs still has `{old}`");
        }
    }
}
