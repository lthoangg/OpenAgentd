#![allow(dead_code)] // `common`'s other helpers are unused in this binary.

//! Clips in a chat with the hosted model: uploaded once, to storage only,
//! named by id, and never the end of a turn. The same through a real session
//! (`read`, undo, Stop): the agent crate's `tests/hosted_video.rs`.

use appv3_providers::factory::build_provider;
use appv3_providers::hosted_model::{self, ModelToken, ModelTokens, TokenRefusal, BASE_URL_ENV, FLAG_ENV};
use appv3_providers::{media, ChatMessage, ContentBlock, Kwargs, ProviderError};
use futures::StreamExt;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

mod common;
#[path = "common/gate.rs"]
mod gate;
use gate::{clips, Gate, Tokens, LINK_SECRET};

const MODEL: &str = "agentd:hosted-model";

struct Setup {
    root: tempfile::TempDir,
    gate: Gate,
}

async fn setup() -> Setup {
    let root = tempfile::tempdir().unwrap();
    let gate = Gate::start(true).await;
    gate.state.lock().unwrap().takes_files = true;
    common::setup(root.path());
    std::env::set_var(FLAG_ENV, "on");
    std::env::set_var(BASE_URL_ENV, &gate.url);
    hosted_model::set_model_tokens(Some(Arc::new(Tokens::default())));
    hosted_model::refresh_models().await.unwrap();
    Setup { root, gate }
}

impl Setup {
    fn file(&self, name: &str, content: &str) -> PathBuf {
        let path = self.root.path().join(name);
        std::fs::write(&path, content).unwrap();
        path
    }

    /// A step that read `name`, as it stands in the history.
    fn read(&self, name: &str) -> [ChatMessage; 2] {
        let id = format!("call-{name}");
        let call = appv3_providers::ToolCall::new(&id, "read", "{}");
        let path = self.root.path().join(name).to_string_lossy().into_owned();
        let media_type = media::media_type_for_ext(name.rsplit('.').next().unwrap()).unwrap().to_string();
        let parts = vec![ContentBlock::text(format!("[Video: {name}]")), ContentBlock::MediaFile { path, media_type }];
        [
            ChatMessage::Assistant(appv3_providers::AssistantMessage { tool_calls: Some(vec![call]), ..Default::default() }),
            ChatMessage::Tool { content: None, tool_call_id: id, name: Some("read".into()), parts: Some(parts), meta: Default::default() },
        ]
    }

    fn uploads(&self) -> usize {
        self.gate.state.lock().unwrap().storage.len()
    }

    /// The clips of the last call and the text the model read with it.
    fn last(&self) -> (Vec<String>, String) {
        let request: Value = self.gate.last().json();
        (clips(&request), request["messages"].to_string())
    }
}

fn hi() -> Vec<ChatMessage> {
    vec![ChatMessage::system("sys"), ChatMessage::user("watch it")]
}

fn id_of(content: &str) -> String {
    use sha2::Digest;
    format!("file-{}", sha2::Sha256::digest(content).iter().map(|b| format!("{b:02x}")).collect::<String>())
}

async fn try_ask(messages: &[ChatMessage]) -> Result<(), ProviderError> {
    let kw = Kwargs::from_iter([("session_id".to_string(), json!("a"))]);
    let mut s = build_provider(Some(MODEL), Kwargs::new()).unwrap().stream(messages, None, &kw).await?;
    while let Some(c) = s.next().await {
        c?;
    }
    Ok(())
}

async fn ask(messages: &[ChatMessage]) {
    try_ask(messages).await.unwrap();
}

/// Everything logged by this process from here on.
fn logs() -> Arc<Mutex<Vec<u8>>> {
    #[derive(Clone)]
    struct Sink(Arc<Mutex<Vec<u8>>>);
    impl std::io::Write for Sink {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(b);
            Ok(b.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let all = Arc::new(Mutex::new(vec![]));
    let sink = Sink(all.clone());
    tracing_subscriber::fmt().with_max_level(tracing::Level::TRACE).with_writer(move || sink.clone()).init();
    all
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_clip_is_uploaded_once_and_later_calls_send_only_what_is_new() {
    let s = setup().await;
    s.file("a.mp4", "clip a");
    let mut chat = hi();
    chat.extend(s.read("a.mp4"));
    ask(&chat).await;
    for text in ["go on", "and more"] {
        chat.extend([ChatMessage::assistant("ok"), ChatMessage::user(text)]);
        ask(&chat).await;
        assert_eq!(s.last().0, [id_of("clip a")]);
    }
    assert_eq!((s.uploads(), s.gate.state.lock().unwrap().asked.len()), (1, 1));
    assert_eq!(s.gate.state.lock().unwrap().asked[0], json!({"bytes": 6, "type": "video/mp4", "sha256": &id_of("clip a")[5..]}));
    let calls = s.gate.calls();
    assert_eq!(calls.iter().map(|c| (c.base.is_some(), c.status)).collect::<Vec<_>>(), [(false, 200), (true, 200), (true, 200)]);
    let part = json!({"type": "file", "file": {"file_id": id_of("clip a")}});
    assert_eq!(s.gate.last().json()["messages"][3]["content"][1], part, "in the tool result, as the protocol names it");
}

/// What a restart, a copy or a touched file amounts to: the app does not know
/// the file, the endpoint does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn content_the_endpoint_has_is_not_uploaded_again() {
    let s = setup().await;
    s.file("a.mp4", "clip a");
    s.gate.state.lock().unwrap().files.push(id_of("clip a"));
    let mut chat = hi();
    chat.extend(s.read("a.mp4"));
    ask(&chat).await;
    assert_eq!((s.uploads(), s.last().0), (0, vec![id_of("clip a")]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_request_carries_the_two_newest_clips_and_none_twice() {
    let s = setup().await;
    for (name, content) in [("a.mp4", "clip a"), ("b.mov", "clip b"), ("c.mp4", "clip c"), ("copy.mp4", "clip c")] {
        s.file(name, content);
    }
    let mut chat = hi();
    let mut step = |name: &str| {
        chat.extend(s.read(name));
        chat.clone()
    };
    ask(&step("a.mp4")).await;
    ask(&step("a.mp4")).await;
    assert_eq!(s.last().0, [id_of("clip a")], "read twice, sent once");
    ask(&step("b.mov")).await;
    assert_eq!(s.last().0, [id_of("clip a"), id_of("clip b")]);
    ask(&step("c.mp4")).await;
    assert_eq!(s.last().0, [id_of("clip b"), id_of("clip c")]);
    ask(&step("copy.mp4")).await;
    let (sent, text) = s.last();
    assert_eq!(sent, [id_of("clip b"), id_of("clip c")], "the same content under another name is the same clip");
    assert!(text.contains("a.mp4] Not attached here") && text.contains("Read the file again"), "{text}");
    assert!(s.gate.calls().iter().all(|c| c.status == 200));
    assert_eq!(s.uploads(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn expired_clips_are_uploaded_again_and_the_call_sent_once_more() {
    let s = setup().await;
    let mut chat = hi();
    for (name, content) in [("a.mp4", "clip a"), ("b.mp4", "clip b")] {
        s.file(name, content);
        chat.extend(s.read(name));
    }
    ask(&chat).await;
    s.gate.state.lock().unwrap().files.clear();
    chat.extend([ChatMessage::assistant("ok"), ChatMessage::user("again")]);
    ask(&chat).await;
    let calls = s.gate.calls();
    assert_eq!(calls.iter().map(|c| (c.base.is_some(), c.status)).collect::<Vec<_>>(), [(false, 200), (true, 404), (true, 200)], "one resend for both");
    assert_eq!((s.uploads(), s.last().0.len()), (4, 2));
}

/// The endpoint loses the clip as fast as it gets it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_clip_that_stays_missing_becomes_a_note() {
    let s = setup().await;
    s.file("a.mp4", "clip a");
    let missing = (404, r#"{"error":{"code":"file_missing","file_id":"ID"}}"#);
    s.gate.state.lock().unwrap().clip_script.extend([missing, missing]);
    let mut chat = hi();
    chat.extend(s.read("a.mp4"));
    ask(&chat).await;
    let (sent, text) = s.last();
    assert!(sent.is_empty() && text.contains("did not arrive"), "{text}");
    assert_eq!(s.gate.calls().len(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_that_is_gone_is_a_note_and_a_changed_one_is_the_new_version() {
    let s = setup().await;
    let path = s.file("a.mp4", "clip a");
    let mut chat = hi();
    chat.extend(s.read("a.mp4"));
    ask(&chat).await;
    std::fs::write(&path, "clip a, cut again").unwrap();
    ask(&chat).await;
    assert_eq!(s.last().0, [id_of("clip a, cut again")]);
    std::fs::remove_file(&path).unwrap();
    ask(&chat).await;
    let (sent, text) = s.last();
    assert!(sent.is_empty() && text.contains("no longer there"), "{text}");
}

/// Each refusal of a file, and what the model is told to do about it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_file_is_a_note_that_says_why_and_is_not_asked_about_again() {
    let s = setup().await;
    for (error, says) in [
        (r#"{"error":{"code":"file_refused","reason":"too_long"}}"#, ["longer than 10 minutes", "-t 600"]),
        (r#"{"error":{"code":"file_refused","reason":"codec"}}"#, ["not H.264 or HEVC", "libx264"]),
        (r#"{"error":{"code":"file_refused","reason":"too_large"}}"#, ["3840x2160", "scale=-2:1080"]),
        (r#"{"error":{"code":"file_refused","reason":"type"}}"#, ["not an MP4 or MOV", "ffmpeg"]),
        (r#"{"error":{"code":"file_refused","reason":"no_video"}}"#, ["no video in it", "transcribe"]),
        (r#"{"error":{"code":"file_refused","reason":"unreadable"}}"#, ["damaged", "ffmpeg"]),
        (r#"{"error":{"code":"file_refused","reason":"new-one"}}"#, ["does not take it", "ffmpeg"]),
    ] {
        s.file("a.mp4", says[0]);
        s.gate.state.lock().unwrap().file_script.push_back((400, error));
        let mut chat = hi();
        chat.extend(s.read("a.mp4"));
        let asked = s.gate.state.lock().unwrap().asked.len();
        for _ in 0..2 {
            ask(&chat).await;
            let (sent, text) = s.last();
            assert!(sent.is_empty() && says.iter().all(|w| text.contains(w)) && text.contains("a.mp4"), "{text}");
        }
        assert_eq!(s.gate.state.lock().unwrap().asked.len(), asked + 1);
    }
    assert_eq!(s.uploads(), 0);
}

/// The reason only comes with the chat call: the same note, and the call goes
/// again without the clip.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_refused_in_the_call_is_a_note_and_the_body_still_continues() {
    let s = setup().await;
    let mut chat = hi();
    ask(&chat).await;
    s.file("a.mp4", "clip a");
    chat.extend(s.read("a.mp4"));
    s.gate.state.lock().unwrap().clip_script.push_back((400, r#"{"error":{"code":"file_refused","reason":"codec","file_id":"ID"}}"#));
    ask(&chat).await;
    assert!(s.last().1.contains("not H.264 or HEVC"));
    let calls = s.gate.calls();
    assert_eq!(calls.iter().map(|c| (c.base.is_some(), c.status)).collect::<Vec<_>>(), [(false, 200), (true, 400), (true, 200)]);
}

/// The agent answers these itself, by sending the request without its clips.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_400_about_a_clip_reaches_the_agent_as_it_is_and_keeps_continuing() {
    for code in ["clip_unreadable", "too_many_clips"] {
        let s = setup().await;
        s.file("a.mp4", code);
        let mut chat = hi();
        ask(&chat).await;
        chat.extend(s.read("a.mp4"));
        s.gate
            .state
            .lock()
            .unwrap()
            .clip_script
            .push_back((400, if code == "clip_unreadable" { r#"{"error":{"code":"clip_unreadable"}}"# } else { r#"{"error":{"code":"too_many_clips"}}"# }));
        let e = try_ask(&chat).await.unwrap_err();
        assert!(e.status() == Some(400) && e.body().contains(code), "{e:?}");
        ask(&chat).await;
        let calls = s.gate.calls();
        assert_eq!(calls.iter().map(|c| (c.base.is_some(), c.status)).collect::<Vec<_>>(), [(false, 200), (true, 400), (true, 200)], "{code}");
    }
}

/// The endpoint stopped taking video while the app runs: its 400 is about the
/// clip, not about an image link. After the next read of the models, no clip
/// is asked about or sent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_endpoint_that_no_longer_takes_video_is_believed() {
    let s = setup().await;
    s.file("a.mp4", "clip a");
    let mut chat = hi();
    chat.extend(s.read("a.mp4"));
    ask(&chat).await;
    s.gate.state.lock().unwrap().takes_files = false;
    let e = try_ask(&chat).await.unwrap_err();
    assert!(e.status() == Some(400) && e.body().contains("unsupported_content"), "{e:?}");
    hosted_model::refresh_models().await.unwrap();
    s.file("a.mp4", "another clip");
    ask(&chat).await;
    let (sent, text) = s.last();
    assert!(sent.is_empty() && text.contains("This model can't watch video files"), "{text}");
    assert_eq!(s.gate.state.lock().unwrap().asked.len(), 1);
    assert!(media::refusal(Some(MODEL), (true, true), "a.mp4", "video/mp4", 1).unwrap().contains("can't watch"));
}

/// Storage down, the day's limit: a note, the turn goes on,
/// and the next step does not try again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_upload_is_a_note_and_is_not_tried_on_every_step() {
    let unavailable = (503, r#"{"error":{"code":"files_unavailable"}}"#);
    let limit = (429, r#"{"error":{"code":"too_many_uploads"}}"#);
    for (why, storage, script, says, asks) in [
        ("storage refuses", 403, vec![], "the storage answered HTTP 403", 1),
        ("storage redirects", 307, vec![], "the storage answered HTTP 307", 1),
        ("storage unavailable twice", 200, vec![unavailable, unavailable], "did not answer", 2),
        ("the day's limit", 200, vec![limit], "today's limit", 1),
    ] {
        let s = setup().await;
        s.file("a.mp4", why);
        {
            let mut st = s.gate.state.lock().unwrap();
            st.storage_status = storage;
            st.file_script.extend(script);
        }
        let mut chat = hi();
        chat.extend(s.read("a.mp4"));
        for _ in 0..2 {
            ask(&chat).await;
            let (sent, text) = s.last();
            assert!(sent.is_empty() && text.contains(says) && !text.contains("Signature"), "{why}: {text}");
        }
        assert_eq!(s.gate.state.lock().unwrap().asked.len(), asks, "{why}");
        assert!(s.uploads() <= 1, "{why}: the bytes went to a second address");
    }
    // Once unavailable, then there: nothing is lost.
    let s = setup().await;
    s.file("a.mp4", "once");
    s.gate.state.lock().unwrap().file_script.push_back(unavailable);
    let mut chat = hi();
    chat.extend(s.read("a.mp4"));
    ask(&chat).await;
    assert_eq!(s.last().0, [id_of("once")]);
}

/// The endpoint hangs on `/files` while its chat works: one wait, a note, and
/// no wait on the next step. Its address is not in the note.
#[tokio::test]
async fn an_endpoint_that_hangs_on_a_file_is_waited_for_once() {
    let s = setup().await;
    s.file("a.mp4", "clip a");
    s.gate.state.lock().unwrap().file_script.push_back((0, ""));
    let mut chat = hi();
    chat.extend(s.read("a.mp4"));
    let first = {
        let chat = chat.clone();
        tokio::spawn(async move { try_ask(&chat).await })
    };
    while s.gate.state.lock().unwrap().asked.is_empty() {
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    tokio::time::pause();
    tokio::time::sleep(std::time::Duration::from_secs(61)).await;
    tokio::time::resume();
    tokio::time::timeout(std::time::Duration::from_secs(5), first).await.expect("still waiting").unwrap().unwrap();
    ask(&chat).await;
    let (sent, text) = s.last();
    assert!(sent.is_empty() && text.contains("the video service did not answer") && !text.contains("http://"), "{text}");
    assert_eq!(s.gate.state.lock().unwrap().asked.len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn storage_never_gets_the_token_and_the_link_is_never_logged() {
    let logged = logs();
    let s = setup().await;
    let mut chat = hi();
    for (name, status) in [("a.mp4", 200), ("b.mp4", 403)] {
        s.gate.state.lock().unwrap().storage_status = status;
        s.file(name, name);
        chat.extend(s.read(name));
        ask(&chat).await;
    }
    let st = s.gate.state.lock().unwrap();
    assert_eq!(st.storage.len(), 2);
    for put in &st.storage {
        assert!(put.head.starts_with("PUT /file-") && put.head.contains(LINK_SECRET));
        let head = put.head.to_lowercase();
        assert!(!head.contains("synthetic.") && !head.contains("authorization"), "{head}");
        assert!(head.contains("content-type: video/mp4") && head.contains("x-checksum: abc"), "{head}");
    }
    assert_eq!(st.storage[0].body, b"a.mp4");
    let log = String::from_utf8_lossy(&logged.lock().unwrap()).to_string();
    assert!(log.contains("hosted_clip_uploaded") && log.contains("hosted_clip_left_out"), "the log was captured");
    assert!(!log.contains("synthetic-link-secret"), "the link was logged");
    assert!(!log.contains("synthetic.0") && !log.contains("synthetic.1"), "the token was logged");
}

struct Account(&'static str);

#[async_trait::async_trait]
impl ModelTokens for Account {
    async fn token(&self) -> Result<ModelToken, TokenRefusal> {
        Ok(ModelToken::new(format!("synthetic.{}", self.0)))
    }
    fn forget(&self, _: &ModelToken) {}
    fn account(&self) -> Option<String> {
        Some(self.0.into())
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn another_account_does_not_use_the_first_ones_upload() {
    let s = setup().await;
    s.file("a.mp4", "clip a");
    let mut chat = hi();
    chat.extend(s.read("a.mp4"));
    ask(&chat).await;
    hosted_model::set_model_tokens(Some(Arc::new(Account("other"))));
    hosted_model::refresh_models().await.unwrap();
    s.gate.state.lock().unwrap().files.clear();
    ask(&chat).await;
    assert_eq!(s.uploads(), 2);
    assert!(s.gate.calls().iter().all(|c| c.status == 200), "the old id was never named");
}

/// What `read` answers before anything is uploaded.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_takes_mp4_and_mov_up_to_the_limit_and_says_how_to_convert_the_rest() {
    let _s = setup().await;
    let flags = media::input_flags(Some(MODEL));
    assert_eq!(flags, (false, true));
    let says = |name: &str, size: u64| media::refusal(Some(MODEL), flags, name, media::media_type_for_ext(name.rsplit('.').next().unwrap()).unwrap(), size);
    assert_eq!((says("a.mp4", 50 << 20), says("a.mov", 1)), (None, None));
    assert!(says("a.mp4", (50 << 20) + 1).unwrap().contains("over the 50 MB"));
    for name in ["a.webm", "a.avi"] {
        let line = says(name, 1).unwrap();
        assert!(line.contains("takes MP4 or MOV video") && line.contains("ffmpeg"), "{line}");
    }
    assert!(says("a.mp3", 1).unwrap().contains("can't hear"));
    assert!(media::viewing_note(Some(MODEL), "video/mp4").contains("without sound"));
    assert_eq!(media::viewing_note(Some("googlegenai:gemini-4-carbon"), "video/mp4"), "");
}
