//! How a session's turn is stopped: how long it may take to end on its own,
//! when it is force-ended, and unloading the session, by a user or by the
//! server's shutdown.

use super::control::Transition;
use super::{AgentSession, StopCause};
use std::time::Duration;

/// A stopped turn that has not ended this long after Stop is force-ended:
/// its remaining work (a hook or checkpoint that never returns) is dropped
/// so the session cannot stay busy forever.
pub(super) const STOP_GRACE: Duration = Duration::from_secs(10);

/// The same at shutdown, and how much longer a turn stuck past it gets
/// before it is aborted. The desktop app and `agentd server stop` kill the
/// server 5 s after asking it to quit: open requests get the first second
/// (`agentd server serve`), and the modules stopping after the sessions the
/// last one.
const SHUTDOWN_STOP_GRACE: Duration = Duration::from_secs(2);
const SHUTDOWN_ABORT_AFTER: Duration = Duration::from_secs(1);

/// How long a Stop waits for a running summary before the grace period
/// starts anyway: a summary that never answers must not keep the session
/// busy forever.
const COMPACTION_STOP_CAP: Duration = Duration::from_secs(300);

impl AgentSession {
    /// Override [`STOP_GRACE`] (tests only).
    #[doc(hidden)]
    pub fn set_stop_grace(&self, grace: Duration) {
        *self.stop_grace.lock().unwrap() = grace;
    }

    /// How long a turn being stopped now may take to end on its own.
    fn stop_grace(&self) -> Duration {
        let grace = *self.stop_grace.lock().unwrap();
        if self.stopped_for_shutdown() {
            grace.min(SHUTDOWN_STOP_GRACE)
        } else {
            grace
        }
    }

    /// Resolves [`STOP_GRACE`] after a hard stop. A summary is not stoppable:
    /// the grace period starts once it is saved (at most
    /// [`COMPACTION_STOP_CAP`] later), except at shutdown, which a restart
    /// does not continue a compaction after anyway.
    pub(super) async fn force_stop_due(&self) {
        self.hard_cancel.wait().await;
        loop {
            if !self.stopped_for_shutdown() {
                self.wait_for_compaction().await;
            }
            tokio::time::sleep(self.stop_grace()).await;
            // A summary that began during the grace period gets its turn too.
            if self.stopped_for_shutdown() || !self.compaction.is_active() {
                return;
            }
        }
    }

    /// Wait, up to [`COMPACTION_STOP_CAP`], for a running summary to be saved.
    pub(crate) async fn wait_for_compaction(&self) {
        if self.compaction.is_active() && tokio::time::timeout(COMPACTION_STOP_CAP, self.compaction.wait_idle()).await.is_err() {
            tracing::warn!("compaction_stop_cap_reached session_id={}", self.session_id());
        }
    }

    /// Unload the session: stop its turn and timers.
    pub async fn stop(&self) {
        self.stop_with(StopCause::User).await
    }

    /// The server shuts down: stop as [`Self::stop`], passing the shutdown
    /// token, so a turn cut off here (the lead's and its members') is
    /// continued by the next start.
    pub async fn stop_for_shutdown(&self) {
        self.stop_with(StopCause::Shutdown).await
    }

    async fn stop_with(&self, cause: StopCause) {
        self.cancel_idle_timer();
        self.try_transition(Transition::RequestStop(cause));
        // The turn force-ends itself after the grace period; abort is the
        // last resort for one stuck where no await is reached.
        let abort_after = if cause == StopCause::Shutdown { SHUTDOWN_ABORT_AFTER } else { Duration::from_secs(5) };
        let limit = self.stop_grace() + abort_after;
        if !self.wait_for_stop(limit).await {
            tracing::warn!("agent_turn_aborted session_id={}", self.session_id());
            if let Some(h) = self.turn_task.lock().unwrap().take() {
                h.abort();
            }
        }
        self.transition(Transition::GoOffline);
        tracing::info!("agent_session_stopped session_id={}", self.session_id());
    }
}
