//! Images, audio and video in a request to a model that cannot take them. The
//! registry says which models take images; one it does not describe is sent
//! them. When a provider refuses a request, `call_model` sends it again with
//! less in it ([`fallbacks`]): first without its audio and video files, then
//! without its images too. What made it go through is remembered, so later
//! requests leave it out from the start: those files, or every image for a
//! model that is then marked text-only.

use crate::errors::AgentError;
use crate::streaming::ModelError;
use appv3_providers::{media, registry, ChatMessage, ContentBlock};

fn parts_mut(m: &mut ChatMessage) -> Option<&mut Vec<ContentBlock>> {
    match m {
        ChatMessage::User { parts, .. } | ChatMessage::Tool { parts, .. } => parts.as_mut(),
        _ => None,
    }
}

fn is_image(b: &ContentBlock) -> bool {
    matches!(b, ContentBlock::ImageUrl { .. } | ContentBlock::ImageData { .. })
}

fn has_images(messages: &[ChatMessage]) -> bool {
    messages.iter().any(|m| match m {
        ChatMessage::User { parts: Some(p), .. } | ChatMessage::Tool { parts: Some(p), .. } => p.iter().any(is_image),
        _ => false,
    })
}

/// Replaces every image in `messages` with a note saying `model` cannot view it.
pub(super) fn replace_images(messages: &mut [ChatMessage], model: Option<&str>) {
    let note = registry::no_images_note("Image not sent", model);
    for parts in messages.iter_mut().filter_map(parts_mut) {
        for b in parts.iter_mut().filter(|b| is_image(b)) {
            *b = ContentBlock::text(note.clone());
        }
    }
}

/// Replaces every audio and video file in `messages` with a note.
fn replace_media(messages: &mut [ChatMessage]) {
    for b in messages.iter_mut().filter_map(parts_mut).flatten() {
        if let ContentBlock::MediaFile { path, media_type } = b {
            *b = ContentBlock::text(media::refused_note(path, media_type));
        }
    }
}

/// A refused request with less in it.
pub(super) struct Fallback {
    pub(super) messages: Vec<ChatMessage>,
    pub(super) without: Without,
}

pub(super) enum Without {
    /// Every audio and video file; these are the ones the refusal is about.
    Files(Vec<String>),
    Images,
}

impl Without {
    pub(super) fn name(&self) -> &'static str {
        match self {
            Without::Files(_) => "audio and video files",
            Without::Images => "images",
        }
    }

    /// Whether a request refused with `e` is worth sending again this way.
    /// Only a 400, or llama-server's 500 (the one 500 that is not retried, see
    /// `retry::is_retryable_http`), says a model takes no images: a request
    /// that is too large with them says nothing about the model.
    pub(super) fn answers(&self, e: &ModelError) -> bool {
        let ModelError::Agent(AgentError::Request { status: Some(status), .. }) = e else { return false };
        match self {
            Without::Files(_) => matches!(status, 400 | 413 | 415 | 422),
            Without::Images => matches!(status, 400 | 500),
        }
    }

    /// The request went through this way: leave the same out from now on.
    pub(super) fn remember(self, model: Option<&str>) {
        match (self, model) {
            (Without::Files(suspects), _) => media::mark_refused(model, &suspects),
            (Without::Images, Some(m)) => registry::mark_text_only(m),
            (Without::Images, None) => {}
        }
    }
}

/// What to send, in order, should the provider refuse `messages`.
pub(super) fn fallbacks(messages: &[ChatMessage], model: Option<&str>) -> std::vec::IntoIter<Fallback> {
    let (files, pictures) = (media::has_media(messages), has_images(messages));
    let mut out = vec![];
    // Most requests hold neither: they are not copied.
    if !files && !pictures {
        return out.into_iter();
    }
    let mut less = messages.to_vec();
    if files {
        replace_media(&mut less);
        out.push(Fallback { messages: less.clone(), without: Without::Files(media::suspects(messages)) });
    }
    if pictures {
        replace_images(&mut less, model);
        out.push(Fallback { messages: less, without: Without::Images });
    }
    out.into_iter()
}

#[test]
fn image_budget_keeps_current_input_and_newest_tool_images_without_mutating_history() {
    use appv3_providers::plugin_json::bound_plugin_images;
    let image = ContentBlock::ImageData { data: "A".repeat(16 * 1024 * 1024).into(), media_type: "image/png".into() };
    let user = |n| ChatMessage::User { content: None, parts: Some(vec![image.clone(); n]), meta: Default::default() };
    let tool = ChatMessage::Tool { content: Some("read".into()), parts: Some(vec![image.clone()]), tool_call_id: "one".into(), name: None, meta: Default::default() };
    let history = vec![user(1), user(1), tool.clone()];
    let mut request = history.clone();
    bound_plugin_images(&mut request).unwrap();
    assert!(!has_images(&request[..1]));
    assert_eq!(request[1..], history[1..]);
    assert!(has_images(&history[..1]));
    assert!(bound_plugin_images(&mut [user(3)]).is_err());
}
