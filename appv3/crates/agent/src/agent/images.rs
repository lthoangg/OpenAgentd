//! Images in a request to a model that cannot view them. The registry says
//! which models take images; one it does not describe is sent them. When
//! that model's provider refuses the request, `call_model` sends it once more
//! with each image replaced by a note, and when that goes through, the model
//! is marked text-only so later requests leave images out from the start.

use appv3_providers::{ChatMessage, ContentBlock};

fn parts_mut(m: &mut ChatMessage) -> Option<&mut Vec<ContentBlock>> {
    match m {
        ChatMessage::User { parts, .. } | ChatMessage::Tool { parts, .. } => parts.as_mut(),
        _ => None,
    }
}

fn is_image(b: &ContentBlock) -> bool {
    matches!(b, ContentBlock::ImageUrl { .. } | ContentBlock::ImageData { .. })
}

pub(super) fn has_images(messages: &[ChatMessage]) -> bool {
    messages.iter().any(|m| match m {
        ChatMessage::User { parts: Some(p), .. } | ChatMessage::Tool { parts: Some(p), .. } => p.iter().any(is_image),
        _ => false,
    })
}

/// Replaces every image in `messages` with a note saying `model` cannot view it.
pub(super) fn replace_images(messages: &mut [ChatMessage], model: Option<&str>) {
    let note = appv3_providers::registry::no_images_note("Image not sent", model);
    for parts in messages.iter_mut().filter_map(parts_mut) {
        for b in parts.iter_mut().filter(|b| is_image(b)) {
            *b = ContentBlock::text(note.clone());
        }
    }
}
