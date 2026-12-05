//! Where a [`super::RetryStream`] is between pulls (`appv3/AGENTS.md` →
//! State machines).
//!
//! [`Phase`] carries no data: whether a restart marker is owed, or a chunk was
//! yielded, is a state of its own, so the table below is the whole story.
//! The open stream cannot live inside a variant (`step` is pure and borrows
//! the state), so [`Attempt`] owns both and drops the stream on every move out
//! of an open phase; its fields are private to this module.

use appv3_core::machine::{self, Machine};
use appv3_providers::{ChatCompletionChunk, ChunkStream, ProviderResult};
use futures::StreamExt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Phase {
    /// The next pull issues a request.
    Request,
    /// The failed attempt before the next request had streamed chunks, so the
    /// next pull first yields [`super::RetryItem::Restart`].
    Restart,
    /// An attempt is open and has not yielded a chunk yet.
    Opened,
    /// An attempt is open and has yielded a chunk.
    Streaming,
    /// The stream completed, Stop ended it, or it returned an error.
    Finished,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PhaseEvent {
    /// The provider accepted a request.
    Open,
    Chunk,
    /// The request or the open attempt failed.
    Fail,
    /// The restart marker was yielded.
    Restart,
    /// Completed, interrupted, or ended by a final error.
    Finish,
}

pub(super) struct PhaseMachine;

impl Machine for PhaseMachine {
    const NAME: &'static str = "retry stream phase";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("request", "open", "opened"),
        // The request itself failed: nothing was emitted, so no restart is owed.
        ("request", "fail", "request"),
        ("request", "finish", "finished"),
        ("restart", "restart", "request"),
        ("restart", "finish", "finished"),
        ("opened", "chunk", "streaming"),
        ("opened", "fail", "request"),
        ("opened", "finish", "finished"),
        ("streaming", "chunk", "streaming"),
        // Chunks already went out: the retry must tell the consumer to start over.
        ("streaming", "fail", "restart"),
        ("streaming", "finish", "finished"),
    ];
    type State = Phase;
    type Event = PhaseEvent;

    fn state_kind(s: &Phase) -> &'static str {
        match s {
            Phase::Request => "request",
            Phase::Restart => "restart",
            Phase::Opened => "opened",
            Phase::Streaming => "streaming",
            Phase::Finished => "finished",
        }
    }

    fn event_kind(e: &PhaseEvent) -> &'static str {
        match e {
            PhaseEvent::Open => "open",
            PhaseEvent::Chunk => "chunk",
            PhaseEvent::Fail => "fail",
            PhaseEvent::Restart => "restart",
            PhaseEvent::Finish => "finish",
        }
    }

    fn step(s: &Phase, e: &PhaseEvent) -> Option<Phase> {
        use Phase as P;
        use PhaseEvent as E;
        Some(match (s, e) {
            (P::Request, E::Open) => P::Opened,
            (P::Request, E::Fail) => P::Request,
            (P::Restart, E::Restart) => P::Request,
            (P::Opened | P::Streaming, E::Chunk) => P::Streaming,
            (P::Opened, E::Fail) => P::Request,
            (P::Streaming, E::Fail) => P::Restart,
            (P::Request | P::Restart | P::Opened | P::Streaming, E::Finish) => P::Finished,
            _ => return None,
        })
    }
}

/// `Phase` plus the stream that exists exactly while it is `Opened` or
/// `Streaming`.
pub(super) struct Attempt {
    phase: Phase,
    stream: Option<SyncStream>,
}

/// `ChunkStream` is `Send` but not `Sync`; it is only ever touched through
/// `&mut`, so sharing `&RetryStream` across awaits is sound.
struct SyncStream(ChunkStream);
// SAFETY: the inner stream is only accessed via `&mut SyncStream`.
#[allow(unsafe_code)]
unsafe impl Sync for SyncStream {}

impl Attempt {
    pub(super) fn new() -> Self {
        Self { phase: Phase::Request, stream: None }
    }

    pub(super) fn phase(&self) -> Phase {
        self.phase
    }

    /// Make a move that must be legal; leaving an open phase drops the stream.
    pub(super) fn go(&mut self, event: PhaseEvent) {
        if machine::apply::<PhaseMachine>(&mut self.phase, &event).is_ok() && !matches!(self.phase, Phase::Opened | Phase::Streaming) {
            self.stream = None;
        }
    }

    /// The provider accepted a request: `stream` is the attempt.
    pub(super) fn open(&mut self, stream: ChunkStream) {
        if machine::apply::<PhaseMachine>(&mut self.phase, &PhaseEvent::Open).is_ok() {
            self.stream = Some(SyncStream(stream));
        }
    }

    /// Pull the open attempt. A chunk moves the phase to `Streaming`; the end
    /// or an error is left for the caller to turn into `Finish` or `Fail`.
    pub(super) async fn pull(&mut self) -> Option<ProviderResult<ChatCompletionChunk>> {
        let item = self.stream.as_mut()?.0.next().await;
        if matches!(item, Some(Ok(_))) {
            self.go(PhaseEvent::Chunk);
        }
        item
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_core::machine::check_table;

    const STATES: [Phase; 5] = [Phase::Request, Phase::Restart, Phase::Opened, Phase::Streaming, Phase::Finished];
    const EVENTS: [PhaseEvent; 5] = [PhaseEvent::Open, PhaseEvent::Chunk, PhaseEvent::Fail, PhaseEvent::Restart, PhaseEvent::Finish];

    fn chunks(n: usize) -> ChunkStream {
        Box::pin(futures::stream::iter((0..n).map(|_| Ok(ChatCompletionChunk::default()))))
    }

    #[test]
    fn step_lands_only_where_the_table_says() {
        check_table::<PhaseMachine>(&STATES, &EVENTS);
    }

    #[test]
    fn a_finished_stream_accepts_nothing() {
        for e in EVENTS {
            assert_eq!(PhaseMachine::step(&Phase::Finished, &e), None, "{e:?}");
        }
    }

    #[test]
    fn a_failure_after_chunks_owes_a_restart_but_one_before_does_not() {
        assert_eq!(PhaseMachine::step(&Phase::Streaming, &PhaseEvent::Fail), Some(Phase::Restart));
        assert_eq!(PhaseMachine::step(&Phase::Opened, &PhaseEvent::Fail), Some(Phase::Request));
    }

    #[test]
    fn no_request_is_issued_while_a_restart_is_owed() {
        assert_eq!(PhaseMachine::step(&Phase::Restart, &PhaseEvent::Open), None);
        assert_eq!(PhaseMachine::step(&Phase::Restart, &PhaseEvent::Fail), None);
    }

    #[test]
    fn a_chunk_needs_an_open_attempt() {
        assert_eq!(PhaseMachine::step(&Phase::Request, &PhaseEvent::Chunk), None);
        assert_eq!(PhaseMachine::step(&Phase::Restart, &PhaseEvent::Chunk), None);
    }

    #[tokio::test]
    async fn the_stream_lives_only_while_the_phase_is_open() {
        let mut a = Attempt::new();
        assert!(a.stream.is_none());
        a.open(chunks(2));
        assert_eq!((a.phase(), a.stream.is_some()), (Phase::Opened, true));
        assert!(matches!(a.pull().await, Some(Ok(_))));
        assert_eq!(a.phase(), Phase::Streaming);
        a.go(PhaseEvent::Fail);
        assert_eq!((a.phase(), a.stream.is_some()), (Phase::Restart, false));
        a.go(PhaseEvent::Restart);
        a.open(chunks(0));
        assert!(a.pull().await.is_none());
        assert_eq!(a.phase(), Phase::Opened);
        a.go(PhaseEvent::Finish);
        assert_eq!((a.phase(), a.stream.is_some()), (Phase::Finished, false));
    }

    /// One `RetryStream` has one owner (`&mut self`), so no two callers move
    /// its phase at once and there is no race to test; what remains is that
    /// the pull loop moves it only through [`Attempt`].
    #[test]
    fn the_pull_loop_never_writes_a_phase_itself() {
        let src = include_str!("../streaming.rs");
        assert!(!src.contains("phase = ") && !src.contains("Phase::Request {"), "streaming.rs must move the phase through Attempt::go/open");
    }
}
