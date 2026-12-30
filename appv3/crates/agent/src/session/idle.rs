//! The session side of idle compaction (see [`crate::idle_compaction`]):
//! the timer a completed lead turn arms, and the background `/compact` it
//! runs when the session stayed idle and its context grew large enough.

use super::{AgentSession, SessionStatus, TurnOptions, TurnOrigin};
use crate::hooks::summarization::threshold::resolve_prompt_token_threshold;
use crate::idle_compaction::{cache_expired, idle_prompt_tokens, resumed_delay, should_compact};
use crate::stream_store::store;
use appv3_db as db;
use std::time::{Duration, SystemTime};

impl AgentSession {
    /// Override the idle-compaction delay (tests only).
    #[doc(hidden)]
    pub fn set_idle_compaction_delay(&self, delay: Duration) {
        *self.idle_compaction_delay.lock().unwrap() = delay;
    }

    pub(super) fn cancel_idle_timer(&self) {
        if let Some(h) = self.idle_timer.lock().unwrap().take() {
            h.abort();
        }
    }

    /// Start the idle-compaction timer for the turn that just completed. The
    /// setting is read when it fires, so enabling it mid-idle still applies.
    pub(super) fn arm_idle_compaction(&self) {
        let delay = *self.idle_compaction_delay.lock().unwrap();
        self.arm_idle_compaction_in(delay, Duration::ZERO);
    }

    /// Resume the countdown of a turn that completed `idle_for` ago in an
    /// earlier server process (see
    /// [`crate::idle_compaction::resume_after_restart`]); `false` when the
    /// prompt cache has expired since.
    pub fn resume_idle_compaction(&self, idle_for: Duration) -> bool {
        let delay = *self.idle_compaction_delay.lock().unwrap();
        let Some(left) = resumed_delay(delay, idle_for) else { return false };
        self.arm_idle_compaction_in(left, idle_for);
        true
    }

    /// Try to compact in `left`, for a turn that completed `idle_for` ago.
    fn arm_idle_compaction_in(&self, left: Duration, idle_for: Duration) {
        let generation = *self.turn_generation.borrow();
        // The wall clock: the timer below stands still while the computer sleeps.
        let turn_ended = SystemTime::now() - idle_for;
        let me = self.me.clone();
        let h = tokio::spawn(async move {
            tokio::time::sleep(left).await;
            if let Some(s) = me.upgrade() {
                s.try_idle_compaction(generation, turn_ended).await;
            }
        });
        if let Some(old) = self.idle_timer.lock().unwrap().replace(h) {
            old.abort();
        }
    }

    /// Run `/compact` in the background when the session has stayed idle
    /// since the turn that armed the timer and its context reached the
    /// configured share of the compaction trigger. Subagents still working
    /// for the lead (or workspace replies it is owed) do not hold it back: a
    /// report delivered meanwhile is queued under `user_message_lock` and the
    /// compaction turn's end runs the lead on it.
    async fn try_idle_compaction(&self, generation: u64, turn_ended: SystemTime) {
        if *self.turn_generation.borrow() != generation {
            return;
        }
        // This task is the pending timer; drop its handle so the turn
        // started below does not abort it.
        self.idle_timer.lock().unwrap().take();
        let sid = self.session_id();
        let skip = |reason: &str| tracing::debug!("idle_compaction_skipped session_id={} reason={}", sid, reason);
        if cache_expired(turn_ended.elapsed().unwrap_or_default()) {
            return skip("prompt_cache_expired");
        }
        let Ok(_guard) = self.user_message_lock.try_lock() else {
            return skip("message_in_flight");
        };
        if sid.is_empty() || *self.turn_generation.borrow() != generation || self.is_busy() || self.status() != SessionStatus::Idle || self.is_cancelled() {
            return skip("not_idle");
        }
        let cfg = match appv3_core::runtime_settings::load_runtime_settings() {
            Ok(c) => c.summarization,
            Err(e) => {
                tracing::warn!("idle_compaction_settings_failed session_id={} error={}", sid, e);
                return;
            }
        };
        if !cfg.idle_compaction {
            return skip("disabled");
        }
        if self.has_open_question().await {
            return skip("question_open");
        }
        let history = match crate::history::get_messages_for_llm(&self.pool, &sid).await {
            Ok(h) => h,
            Err(e) => {
                tracing::warn!("idle_compaction_history_failed session_id={} error={}", sid, e);
                return;
            }
        };
        let Some(tokens) = idle_prompt_tokens(&history) else {
            return skip("no_usage_or_compacted");
        };
        let row_model = match db::get_session(&self.pool, &sid).await {
            Ok(Some(r)) => r.model.filter(|m| !m.is_empty()),
            _ => None,
        };
        let model = row_model.or_else(|| self.agent().model_id.clone());
        let threshold = resolve_prompt_token_threshold(model.as_deref(), cfg.prompt_token_threshold);
        let percent = cfg.idle_compaction_percent();
        if !should_compact(tokens, threshold, percent) {
            return skip("below_percent");
        }
        tracing::info!("idle_compaction_started session_id={} tokens={} threshold={} percent={}", sid, tokens, threshold, percent);
        if !self.try_begin_turn() {
            return skip("not_idle");
        }
        store().init_turn(&sid, true);
        self.spawn_turn(TurnOptions::of(TurnOrigin::IdleCompaction));
    }
}
