//! A provider refuses a request over a clip in it: the turn goes on without
//! the clip, and later turns do not send it again.

use super::*;
use appv3_providers::mock::MockProvider;

fn with_clip(path: &Path, image: bool) -> ChatMessage {
    let mut parts = vec![ContentBlock::text("what is this?"), ContentBlock::MediaFile { path: path.to_string_lossy().into_owned(), media_type: "video/mp4".into() }];
    if image {
        parts.push(ContentBlock::ImageData { data: "iVBORw0KGgo=".into(), media_type: "image/png".into() });
    }
    ChatMessage::User { content: None, parts: Some(parts), meta: Default::default() }
}

fn clip_in(root: &Path) -> std::path::PathBuf {
    let path = root.join("clip.mp4");
    std::fs::write(&path, b"not really a video").unwrap();
    path
}

#[tokio::test(start_paused = true)]
async fn a_refused_clip_is_left_out_and_the_turn_goes_on() {
    for status in [400, 413, 422] {
        let root = tempfile::tempdir().unwrap();
        let clip = clip_in(root.path());
        let model = "mock:clip-refused";
        let provider = Arc::new(MockProvider::new(vec![refused(status), MockProvider::text("I could not see it.")]));
        let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some(model.into()));

        let out = agent.run(vec![with_clip(&clip, true)], run_opts(root.path(), None)).await.unwrap();

        assert!(matches!(out.messages.last(), Some(ChatMessage::Assistant(a)) if a.content.as_deref() == Some("I could not see it.")), "{:?}", out.messages.last());
        let calls = provider.calls.lock().unwrap();
        assert_eq!(calls.len(), 2, "one retry");
        assert!(appv3_providers::media::has_media(&calls[0].0) && !appv3_providers::media::has_media(&calls[1].0));
        assert!(format!("{:?}", calls[1].0).contains("refused this file"), "{:?}", calls[1].0);
        assert_eq!(sent_images(&calls[1].0), 1, "the image was not the cause, so it stays");
        assert!(appv3_providers::registry::may_take_images(Some(model)));
        assert!(appv3_providers::media::refused(Some(model), &clip.to_string_lossy(), "video/mp4").is_some(), "a later request leaves it out from the start");
    }
}

/// "Too large" says nothing about whether the model sees images: it must not
/// lose them for the rest of the run over one heavy request.
#[tokio::test(start_paused = true)]
async fn a_request_too_large_with_images_does_not_make_the_model_text_only() {
    let root = tempfile::tempdir().unwrap();
    let model = "mock:too-large";
    let image = ContentBlock::ImageData { data: "iVBORw0KGgo=".into(), media_type: "image/png".into() };
    let message = ChatMessage::User { content: None, parts: Some(vec![ContentBlock::text("look"), image]), meta: Default::default() };
    let provider = Arc::new(MockProvider::new(vec![refused(413), MockProvider::text("ok")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some(model.into()));

    let err = agent.run(vec![message], run_opts(root.path(), None)).await.unwrap_err();

    assert!(matches!(err, AgentError::Request { status: Some(413), .. }), "{err:?}");
    assert!(appv3_providers::registry::may_take_images(Some(model)));
}

/// The clip was not the cause: it is sent again next time, and the first
/// error is the one reported.
#[tokio::test(start_paused = true)]
async fn a_request_refused_with_and_without_its_clip_keeps_the_clip() {
    let root = tempfile::tempdir().unwrap();
    let clip = clip_in(root.path());
    let provider = Arc::new(MockProvider::new(vec![refused(400), refused(400)]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:refuses-all".into()));

    let err = agent.run(vec![with_clip(&clip, false)], run_opts(root.path(), None)).await.unwrap_err();

    assert!(matches!(err, AgentError::Request { status: Some(400), .. }), "{err:?}");
    assert_eq!(provider.calls.lock().unwrap().len(), 2);
    assert!(appv3_providers::media::refused(Some("mock:refuses-all"), &clip.to_string_lossy(), "video/mp4").is_none());
}
