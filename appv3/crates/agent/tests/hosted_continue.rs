//! A real session on the hosted model: whatever the user does to the chat
//! (undo, redo, stop, compaction), the endpoint's joined body is, byte for
//! byte, the body the app would have sent whole, and an undone turn is never
//! in it.

use crate::common::{self, lead};
use appv3_agent::revert;
use appv3_agent::service;
use appv3_agent::session::UserMessage;
use appv3_providers::factory::build_provider;
use appv3_providers::hosted_model::{self, BASE_URL_ENV, FLAG_ENV};
use std::sync::Arc;

#[allow(dead_code)] // the provider crate's tests read the rest of it.
#[path = "../../providers/tests/common/gate.rs"]
mod gate;
use gate::{Gate, Tokens};

struct Chat {
    lead: lead::Lead,
    _root: tempfile::TempDir,
}

#[derive(Clone, Copy)]
enum Step {
    Undo,
    UndoMessages,
    Redo,
    RedoAll,
}

impl Chat {
    /// A session on the hosted model at `url`.
    async fn start(url: &str) -> Self {
        let root = tempfile::tempdir().unwrap();
        appv3_providers::http::skip_system_roots_for_tests();
        std::env::set_var("OPENAGENTD_MODEL_REGISTRY_REFRESH", "false");
        std::env::set_var(FLAG_ENV, "on");
        std::env::set_var(BASE_URL_ENV, url);
        common::setup_roots_on(root.path(), "agentd:hosted-model");
        hosted_model::set_model_tokens(Some(Arc::new(Tokens::default())));
        hosted_model::refresh_models().await.unwrap();
        let lead = lead::start_lead(root.path(), Arc::new(build_provider)).await;
        Self { lead, _root: root }
    }

    async fn say(&self, text: &str) {
        self.lead.say(text).await;
    }

    async fn go(&self, step: Step) {
        let (s, sid) = (&self.lead.session, self.lead.sid.as_str());
        let shift = match step {
            Step::Undo => s.handle_boundary_command(sid, "undo", "", |p, id| revert::undo_session_messages(p, id, false)).await,
            Step::UndoMessages => s.handle_boundary_command(sid, "undo", "", |p, id| revert::undo_session_messages(p, id, true)).await,
            Step::Redo => s.handle_boundary_command(sid, "redo", "", revert::redo_session_messages).await,
            Step::RedoAll => s.handle_boundary_command(sid, "redo", "", revert::redo_all_session_messages).await,
        };
        shift.unwrap();
    }

    /// Sends a message whose reply never ends, and stops it once `seen` says
    /// the reply began.
    async fn say_and_stop(&self, text: &str, seen: impl FnMut() -> bool) {
        let message = UserMessage { content: format!("{text} [hang]"), session_id: self.lead.sid.clone(), origin: "user".into(), ..Default::default() };
        self.lead.session.handle_user_message(message).await.unwrap();
        common::wait_until("the reply to begin", seen).await;
        service::interrupt_agent(&self.lead.session, Some(&self.lead.sid)).await;
    }
}

/// Every way through the history, each step with what the next request must
/// and must not hold.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn undo_and_redo_never_change_what_the_model_reads() {
    let gate = Gate::start(true).await;
    gate.state.lock().unwrap().compare = true;
    let chat = Chat::start(&gate.url).await;
    let reads = |has: &[&str], not: &[&str]| {
        let text = gate.last().text();
        for t in has {
            assert!(text.contains(t), "{t:?} is missing: {text}");
        }
        for t in not {
            assert!(!text.contains(t), "{t:?} was undone and is there: {text}");
        }
    };
    chat.say("alpha – một [steps=2]").await;
    chat.say("bravo").await;
    reads(&["alpha", "bravo", "step 1"], &[]);

    // Undone, then a new message; the undone turn is gone for good.
    chat.go(Step::Undo).await;
    chat.say("charlie [steps=1]").await;
    reads(&["alpha", "charlie"], &["bravo"]);

    // Undone and redone: as if nothing had happened.
    chat.go(Step::Undo).await;
    chat.go(Step::Redo).await;
    chat.say("delta").await;
    reads(&["alpha", "charlie", "delta"], &["bravo"]);

    // Several undone, all redone.
    for _ in 0..3 {
        chat.go(Step::Undo).await;
    }
    chat.go(Step::RedoAll).await;
    chat.say("echo-five").await;
    reads(&["alpha", "charlie", "delta", "echo-five"], &["bravo"]);

    // Several undone, one redone, then on from there.
    for _ in 0..3 {
        chat.go(Step::Undo).await;
    }
    chat.go(Step::Redo).await;
    chat.say("foxtrot").await;
    reads(&["alpha", "charlie", "foxtrot"], &["delta", "echo-five"]);

    // Messages only, then the same message again.
    chat.go(Step::UndoMessages).await;
    chat.say("foxtrot").await;
    reads(&["alpha", "charlie", "foxtrot"], &["delta"]);

    // Stopped mid-reply, then undone.
    let before = gate.calls().iter().filter(|c| c.status == 200).count();
    chat.say_and_stop("golf", || gate.calls().iter().filter(|c| c.status == 200).count() > before).await;
    chat.go(Step::Undo).await;
    chat.say("hotel").await;
    reads(&["foxtrot", "hotel"], &["golf"]);

    // Stopped, then on without an undo.
    let before = gate.calls().iter().filter(|c| c.status == 200).count();
    chat.say_and_stop("india", || gate.calls().iter().filter(|c| c.status == 200).count() > before).await;
    chat.say("juliet").await;
    reads(&["hotel", "india", "juliet"], &["golf"]);

    // Compacted: the summary replaces the chat.
    chat.lead.session.handle_compact(&chat.lead.sid, None).await.unwrap();
    chat.lead.session.wait_turn_finished().await;
    chat.say("kilo").await;
    reads(&["kilo"], &["golf", "bravo"]);

    let calls = gate.calls();
    let continued: Vec<usize> = (0..calls.len()).filter(|i| calls[*i].base.is_some()).collect();
    for i in &continued {
        assert_eq!((calls[*i].status, calls[i + 1].base.is_none()), (409, true), "call {i} was not sent again whole");
        assert!(calls[*i].whole.is_some() && calls[*i].whole == calls[i + 1].whole, "call {i}: the joined body differs from the whole one");
    }
    assert!(continued.len() >= 8, "only {} calls continued", continued.len());
}

/// In a session of tool steps with nothing undone, every call after the
/// first sends only what is new.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_session_of_tool_steps_sends_its_history_once() {
    let gate = Gate::start(true).await;
    let chat = Chat::start(&gate.url).await;
    chat.say("alpha [steps=6]").await;
    chat.say("bravo [steps=3]").await;
    let calls = gate.calls();
    assert!(calls.iter().all(|c| c.status == 200));
    let (sent, whole) = (calls.iter().map(|c| c.sent).sum::<usize>(), calls.iter().map(|c| c.whole.as_ref().unwrap().len()).sum::<usize>());
    let continued = calls.iter().filter(|c| c.base.is_some()).count();
    assert_eq!((calls.len(), continued), (11, 10));
    assert!(sent * 5 < whole, "sent {sent} of {whole} bytes");
}
