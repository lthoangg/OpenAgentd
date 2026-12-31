//! A real session on the hosted model that opens videos with `read`: each is
//! uploaded once, later calls name it and send only what is new, and undo,
//! redo, compaction, Stop and a refusal behave as without one.

use crate::common::{self, lead};
use appv3_agent::revert;
use appv3_agent::service;
use appv3_agent::session::UserMessage;
use appv3_providers::factory::build_provider;
use appv3_providers::hosted_model::{self, BASE_URL_ENV, FLAG_ENV};
use std::sync::Arc;

use crate::hosted_gate::{clips, pictures, Gate, Tokens};

struct Chat {
    lead: lead::Lead,
    gate: Gate,
    _root: tempfile::TempDir,
}

impl Chat {
    /// A session whose project holds `files`, each with its name as content.
    async fn start(files: &[&str]) -> Self {
        let root = tempfile::tempdir().unwrap();
        let gate = Gate::start(true).await;
        gate.state.lock().unwrap().takes_files = true;
        appv3_providers::http::skip_system_roots_for_tests();
        std::env::set_var("OPENAGENTD_MODEL_REGISTRY_REFRESH", "false");
        std::env::set_var(FLAG_ENV, "on");
        std::env::set_var(BASE_URL_ENV, &gate.url);
        common::setup_roots_on(root.path(), "agentd:hosted-model");
        hosted_model::set_model_tokens(Some(Arc::new(Tokens::default())));
        hosted_model::refresh_models().await.unwrap();
        let lead = lead::start_lead(root.path(), Arc::new(build_provider)).await;
        for f in files {
            std::fs::write(lead.dir.join(f), f).unwrap();
        }
        Self { lead, gate, _root: root }
    }

    async fn say(&self, text: &str) {
        self.lead.say(text).await;
    }

    fn uploads(&self) -> usize {
        self.gate.state.lock().unwrap().storage.len()
    }

    /// How many clips the last call named, and the text of its messages.
    fn last(&self) -> (usize, String) {
        let call = self.gate.last();
        assert_eq!(call.status, 200);
        (clips(&call.json()).len(), call.text())
    }

    async fn undo(&self) {
        self.lead.session.handle_boundary_command(&self.lead.sid, "undo", "", |p, id| revert::undo_session_messages(p, id, false)).await.unwrap();
    }

    async fn redo(&self) {
        self.lead.session.handle_boundary_command(&self.lead.sid, "redo", "", revert::redo_session_messages).await.unwrap();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_video_read_once_is_uploaded_once_and_stays_through_undo_and_redo() {
    let chat = Chat::start(&["a.mp4", "b.mp4", "c.mp4"]).await;
    chat.say("watch [read=a.mp4] [steps=2]").await;
    let (sent, text) = chat.last();
    assert_eq!(sent, 1);
    assert!(text.contains("still frames") && text.contains("without sound"), "{text}");
    chat.say("what was in it?").await;
    let calls = chat.gate.calls();
    assert_eq!(calls.iter().filter(|c| c.base.is_some()).count(), calls.len() - 1, "every later call sent only what was new");
    assert!(calls.iter().all(|c| c.status == 200));
    assert_eq!((chat.uploads(), chat.last().0), (1, 1));

    // Undone and redone, and undone for good.
    chat.say("and this [read=b.mp4]").await;
    assert_eq!(chat.last().0, 2);
    chat.undo().await;
    chat.redo().await;
    chat.say("still there?").await;
    assert_eq!(chat.last().0, 2);
    chat.undo().await;
    chat.undo().await;
    chat.say("a new way").await;
    let (sent, text) = chat.last();
    assert!(sent == 1 && !text.contains("[Video: b.mp4]"), "{text}");

    // Three in the chat, two in the request, on every later call.
    chat.say("again [read=b.mp4]").await;
    chat.say("and again [read=c.mp4] [steps=1]").await;
    chat.say("go on").await;
    assert_eq!((chat.uploads(), chat.last().0), (3, 2));

    // Compacted: the summary replaces the videos.
    chat.lead.session.handle_compact(&chat.lead.sid, None).await.unwrap();
    chat.lead.session.wait_turn_finished().await;
    chat.say("kilo").await;
    assert!(chat.last().1.contains("kilo"));
    assert!(chat.gate.calls().iter().all(|c| c.status == 200));
    assert_eq!(chat.uploads(), 3);
}

/// The model server could not read the clip: the turn goes on without it, and
/// so does the next one.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_video_the_model_server_cannot_read_is_left_out_and_the_turn_goes_on() {
    let chat = Chat::start(&["a.mp4"]).await;
    chat.gate.state.lock().unwrap().clip_script.push_back((400, r#"{"error":{"code":"clip_unreadable"}}"#));
    chat.say("watch [read=a.mp4]").await;
    let (sent, text) = chat.last();
    assert!(sent == 0 && text.contains("refused this file"), "{text}");
    chat.say("go on").await;
    assert_eq!(chat.last().0, 0);
    assert_eq!(chat.gate.calls().iter().filter(|c| c.status == 400).count(), 1);
}

/// More pictures than the endpoint takes: the oldest are left out, and the
/// model is not taken for one that sees none.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_chat_with_seventy_pictures_still_sends_the_newest() {
    use appv3_providers::images::fixtures;
    let chat = Chat::start(&[]).await;
    for n in 1..=70 {
        std::fs::write(chat.lead.dir.join(format!("{n}.png")), fixtures::png(16 + n, 16)).unwrap();
        chat.say(&format!("look [read={n}.png]")).await;
    }
    let calls = chat.gate.calls();
    assert!(calls.iter().all(|c| c.status == 200), "{:?}", calls.iter().map(|c| c.status).collect::<Vec<_>>());
    let sent = pictures(&chat.gate.last().json());
    let width = |url: &String| appv3_providers::images::dimensions_b64(url.split_once(',').unwrap().1).unwrap().0;
    assert_eq!(sent.iter().map(width).collect::<Vec<_>>(), (17..=70).map(|n| 16 + n).collect::<Vec<_>>());
    assert!(appv3_providers::registry::may_take_images(Some("agentd:hosted-model")));
}

/// A format the endpoint does not take costs no upload.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_webm_is_answered_by_read_itself() {
    let chat = Chat::start(&["a.webm"]).await;
    chat.say("watch [read=a.webm]").await;
    let (sent, text) = chat.last();
    assert!(sent == 0 && text.contains("takes MP4 or MOV video"), "{text}");
    assert!(chat.gate.state.lock().unwrap().asked.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stop_during_an_upload_ends_the_turn_at_once() {
    let chat = Chat::start(&["a.mp4"]).await;
    chat.gate.state.lock().unwrap().storage_status = 0;
    let message = UserMessage { content: "watch [read=a.mp4]".into(), session_id: chat.lead.sid.clone(), origin: "user".into(), ..Default::default() };
    chat.lead.session.handle_user_message(message).await.unwrap();
    common::wait_until("the upload to begin", || chat.uploads() == 1).await;
    service::interrupt_agent(&chat.lead.session, Some(&chat.lead.sid)).await;
    tokio::time::timeout(std::time::Duration::from_secs(5), chat.lead.session.wait_turn_finished()).await.expect("Stop waited for the upload");
    assert_eq!(chat.gate.calls().len(), 1, "only the call that asked for the read");

    // Nothing of it stays: the next message uploads it and goes on.
    chat.gate.state.lock().unwrap().storage_status = 200;
    chat.say("go on").await;
    assert_eq!((chat.uploads(), chat.last().0), (2, 1));
}
