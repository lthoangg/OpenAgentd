//! Audio and video for the models that take them.
//!
//! `read` returns a [`ContentBlock::MediaFile`]: a path, not bytes, because a
//! clip can be tens of megabytes and the history is sent again every turn.
//! A provider loads the file when it builds a request ([`load_inline`]):
//! Gemini inline or through its Files API, OpenAI as `input_audio` in a user
//! message, the hosted model by the id of an upload. Every other encoder sends [`unavailable_note`] instead.
//!
//! [`refusal`] is the gate `read` applies first, from the registry's input
//! flags and what this crate can encode per provider. A provider may still
//! refuse a file it was sent: the agent then asks once more without it and
//! remembers it here ([`mark_refused`]).

use crate::hosted_model::PROVIDER_ID;
use crate::types::{ChatMessage, ContentBlock};
use base64::Engine;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, RwLock};
use std::time::SystemTime;

/// The attachment limit; no provider route here takes more.
pub const MAX_MEDIA_BYTES: u64 = 50 * 1024 * 1024;
/// Gemini takes 20 MB per request including base64, so about 14 MB of media
/// inline; larger files go through the Files API.
pub const GEMINI_INLINE_MAX: u64 = 14 * 1024 * 1024;
/// OpenAI takes a 50 MiB audio data URL, prefix and base64 included.
pub const OPENAI_AUDIO_MAX: u64 = 36 * 1024 * 1024;
/// The audio formats the Responses API takes inline.
const OPENAI_AUDIO_TYPES: [&str; 5] = ["audio/wav", "audio/mpeg", "audio/mp4", "audio/webm", "audio/ogg"];

/// The video formats the hosted model takes.
const HOSTED_VIDEO_TYPES: [&str; 2] = ["video/mp4", "video/quicktime"];

fn hosted_offer(model: &str) -> Option<crate::hosted_model::FilesOffer> {
    crate::hosted_model::files_offer(model.strip_prefix(PROVIDER_ID)?.strip_prefix(':')?)
}

/// What `read` adds about how `model` sees a video, when that is worth knowing.
pub fn viewing_note(model: Option<&str>, media_type: &str) -> &'static str {
    if media_type.starts_with("video/") && model.is_some_and(|m| hosted_offer(m).is_some()) {
        "\nA video is seen as still frames spread over its length, without sound. To look closely at a short moment, cut it out with ffmpeg and read that part.\n"
    } else {
        ""
    }
}

/// Media type for an audio or video file extension (lowercase, no dot).
pub fn media_type_for_ext(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "flac" => "audio/flac",
        "aif" | "aiff" => "audio/aiff",
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mpg" | "mpeg" => "video/mpeg",
        "avi" => "video/x-msvideo",
        "wmv" => "video/x-ms-wmv",
        "flv" => "video/x-flv",
        "3gp" => "video/3gpp",
        _ => return None,
    })
}

fn words(media_type: &str) -> (&'static str, &'static str, &'static str) {
    if media_type.starts_with("audio/") {
        ("Audio", "hear", "audio")
    } else {
        ("Video", "watch", "video")
    }
}

/// The most bytes `model` takes for this file through this crate, or `None`
/// when no encoder here sends it to that provider.
pub fn route_limit(model: &str, media_type: &str) -> Option<u64> {
    match model.split_once(':').map(|(p, _)| p).unwrap_or("") {
        "googlegenai" => Some(MAX_MEDIA_BYTES),
        // Vertex has no Files API (it reads Cloud Storage): inline only.
        "vertexai" => Some(GEMINI_INLINE_MAX),
        "openai" if OPENAI_AUDIO_TYPES.contains(&media_type) => Some(OPENAI_AUDIO_MAX),
        PROVIDER_ID if HOSTED_VIDEO_TYPES.contains(&media_type) => Some(hosted_offer(model)?.max_bytes),
        _ => None,
    }
}

/// The one line `read` returns instead of the media, or `None` to send it.
/// `flags` are the registry's `(audio, video)` input flags for `model`.
pub fn refusal(model: Option<&str>, flags: (bool, bool), rel: &str, media_type: &str, size: u64) -> Option<String> {
    let (noun, verb, kind) = words(media_type);
    let flag = if kind == "audio" { flags.0 } else { flags.1 };
    let Some(model) = model.filter(|m| !m.is_empty()) else {
        return Some(format!("[{noun}: {rel}] This model can't {verb} {kind} files. Transcribe or describe it with another tool, or ask the user what it contains."));
    };
    let limit = route_limit(model, media_type);
    if !flag || limit.is_none() {
        if flag && model.starts_with("openai:") && kind == "audio" {
            return Some(format!("[{noun}: {rel}] ({media_type}) {model} takes WAV, MP3, M4A, WebM or Ogg audio. Convert it first, for example `ffmpeg -i {rel} /tmp/audio.mp3`, then read that file."));
        }
        if flag && kind == "video" && hosted_offer(model).is_some() {
            return Some(format!(
                "[{noun}: {rel}] ({media_type}) {model} takes MP4 or MOV video. Convert it first, for example `ffmpeg -i \"{rel}\" /tmp/video.mp4`, then read that file."
            ));
        }
        return Some(format!("[{noun}: {rel}] {model} can't {verb} {kind} files. Transcribe or describe it with another tool, or ask the user what it contains."));
    }
    let limit = limit.unwrap_or(0);
    (size > limit).then(|| {
        let mb = |b: u64| b.div_ceil(1024 * 1024);
        format!(
            "[{noun}: {rel}] is {} MB, over the {} MB {model} takes here. Trim or compress it first (for example with ffmpeg), then read the smaller file.",
            mb(size),
            mb(limit)
        )
    })
}

/// The registry's `(audio, video)` input flags for `model`.
pub fn input_flags(model: Option<&str>) -> (bool, bool) {
    let caps = crate::registry::capabilities_dict(model);
    let flag = |k: &str| caps["input"][k].as_bool().unwrap_or(false);
    (flag("audio"), flag("video"))
}

/// What an encoder that cannot send the file puts in its place: the model
/// changed since `read`, or the provider takes no media.
pub fn unavailable_note(path: &str, media_type: &str) -> String {
    let (noun, verb, kind) = words(media_type);
    format!("[{noun}: {path}] This model can't {verb} {kind} files, so the file was left out.")
}

/// The note for a file that was there at `read` and is not any more.
pub fn gone_note(path: &str, media_type: &str) -> String {
    format!("[{}: {path}] The file is no longer there, so it was left out.", words(media_type).0)
}

/// The file's bytes as base64, or the note to send when it is gone or larger
/// than `max`.
pub fn load_inline(path: &str, media_type: &str, max: u64) -> Result<String, String> {
    let (noun, _, _) = words(media_type);
    let meta = std::fs::metadata(Path::new(path)).map_err(|_| gone_note(path, media_type))?;
    if meta.len() > max {
        return Err(format!("[{noun}: {path}] The file is larger than this model takes inline, so it was left out."));
    }
    let raw = std::fs::read(path).map_err(|e| format!("[{noun}: {path}] The file could not be read ({e}), so it was left out."))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(raw))
}

/// Whether any message holds a media file (most requests do not: skip the copy).
pub fn has_media(messages: &[ChatMessage]) -> bool {
    messages.iter().any(|m| match m {
        ChatMessage::User { parts: Some(p), .. } | ChatMessage::Tool { parts: Some(p), .. } => p.iter().any(|b| matches!(b, ContentBlock::MediaFile { .. })),
        _ => false,
    })
}

/// A file as it was when the provider of a model refused it. Another model may
/// take it, and a changed file is sent again: it may have been read while it
/// was still being written.
type FileVersion = (String, PathBuf, u64, Option<SystemTime>);

/// Files a provider refused. In memory only: a restart tries them once more.
static REFUSED: LazyLock<RwLock<HashSet<FileVersion>>> = LazyLock::new(Default::default);

fn file_version(model: Option<&str>, path: &str) -> Option<FileVersion> {
    let meta = std::fs::metadata(path).ok()?;
    Some((model.unwrap_or("").to_lowercase(), path.into(), meta.len(), meta.modified().ok()))
}

/// The media files a refusal of `messages` is about: those new since the
/// model's last message, as the ones before it went through with an earlier
/// request. All of them when none is new.
pub fn suspects(messages: &[ChatMessage]) -> Vec<String> {
    let files = |messages: &[ChatMessage]| -> Vec<String> {
        let parts = messages.iter().filter_map(|m| match m {
            ChatMessage::User { parts: Some(p), .. } | ChatMessage::Tool { parts: Some(p), .. } => Some(p),
            _ => None,
        });
        parts
            .flatten()
            .filter_map(|b| match b {
                ContentBlock::MediaFile { path, .. } => Some(path.clone()),
                _ => None,
            })
            .collect()
    };
    let answered = messages.iter().rposition(|m| matches!(m, ChatMessage::Assistant(_))).map_or(0, |i| i + 1);
    let new = files(&messages[answered..]);
    if new.is_empty() {
        files(messages)
    } else {
        new
    }
}

/// Leaves the files at `paths` out of later requests to `model`: its provider
/// refused a request that carried them and took it without.
pub fn mark_refused(model: Option<&str>, paths: &[String]) {
    REFUSED.write().unwrap().extend(paths.iter().filter_map(|p| file_version(model, p)));
}

/// The note for a file `model`'s provider refused ([`mark_refused`]).
pub fn refused(model: Option<&str>, path: &str, media_type: &str) -> Option<String> {
    let version = file_version(model, path)?;
    REFUSED.read().unwrap().contains(&version).then(|| refused_note(path, media_type))
}

/// What a model reads in place of a file its provider refused.
pub fn refused_note(path: &str, media_type: &str) -> String {
    let (noun, _, _) = words(media_type);
    format!("[{noun}: {path}] The model's provider refused this file, so it was left out. Get what you need from it another way (for example a transcript, or frames cut with ffmpeg), or ask the user what it contains.")
}

/// The file inline for `model`, or the note to send instead: it is gone, the
/// model cannot take it (the model changed since `read`), it is too large, or
/// its provider refused it before.
pub fn admit_inline(model: Option<&str>, flags: (bool, bool), path: &str, media_type: &str) -> Result<String, String> {
    let size = std::fs::metadata(path).map_err(|_| gone_note(path, media_type))?.len();
    if let Some(line) = refused(model, path, media_type).or_else(|| refusal(model, flags, path, media_type, size)) {
        return Err(line);
    }
    load_inline(path, media_type, size)
}

/// For APIs that take audio only in a user message (OpenAI): each media file
/// in a tool result moves, loaded, into one user message after that run of
/// tool results; the tool result keeps its text and says where it went. A
/// file `model` cannot take becomes a note where it was.
/// `flags` are [`input_flags`] for `model`.
pub fn lift_to_user_turns(messages: &[ChatMessage], model: Option<&str>, flags: (bool, bool)) -> Vec<ChatMessage> {
    let mut out = Vec::with_capacity(messages.len() + 1);
    let mut lifted: Vec<ContentBlock> = vec![];
    let flush = |out: &mut Vec<ChatMessage>, lifted: &mut Vec<ContentBlock>| {
        if !lifted.is_empty() {
            out.push(ChatMessage::User { content: None, parts: Some(std::mem::take(lifted)), meta: Default::default() });
        }
    };
    for m in messages {
        if !matches!(m, ChatMessage::Tool { .. }) {
            flush(&mut out, &mut lifted);
        }
        match m {
            ChatMessage::Tool { content, tool_call_id, name, parts: Some(p), meta } if p.iter().any(|b| matches!(b, ContentBlock::MediaFile { .. })) => {
                let mut kept = Vec::with_capacity(p.len());
                for b in p {
                    let ContentBlock::MediaFile { path, media_type } = b else {
                        kept.push(b.clone());
                        continue;
                    };
                    match admit_inline(model, flags, path, media_type) {
                        Ok(data) => {
                            let (noun, _, _) = words(media_type);
                            kept.push(ContentBlock::text(format!("[{noun}: {path}] Sent in the next user message.")));
                            lifted.push(ContentBlock::text(format!("[{noun}: {path}] from the read tool:")));
                            lifted.push(ContentBlock::ImageData { data: data.into(), media_type: media_type.clone() });
                        }
                        Err(note) => kept.push(ContentBlock::text(note)),
                    }
                }
                out.push(ChatMessage::Tool { content: content.clone(), tool_call_id: tool_call_id.clone(), name: name.clone(), parts: Some(kept), meta: meta.clone() });
            }
            ChatMessage::User { content, parts: Some(p), meta } if p.iter().any(|b| matches!(b, ContentBlock::MediaFile { .. })) => {
                let parts = p
                    .iter()
                    .map(|b| match b {
                        ContentBlock::MediaFile { path, media_type } => match admit_inline(model, flags, path, media_type) {
                            Ok(data) => ContentBlock::ImageData { data: data.into(), media_type: media_type.clone() },
                            Err(note) => ContentBlock::text(note),
                        },
                        other => other.clone(),
                    })
                    .collect();
                out.push(ChatMessage::User { content: content.clone(), parts: Some(parts), meta: meta.clone() });
            }
            other => out.push(other.clone()),
        }
    }
    flush(&mut out, &mut lifted);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_sends_media_only_where_the_model_and_an_encoder_take_it() {
        let r = |model: Option<&str>, flags, mt: &str, size| refusal(model, flags, "a.mp3", mt, size);
        assert_eq!(r(Some("googlegenai:gemini-4-carbon"), (true, true), "audio/mpeg", 20 << 20), None, "above the inline size: Files API");
        assert_eq!(r(Some("googlegenai:gemini-4-carbon"), (true, true), "video/mp4", 1 << 20), None);
        assert_eq!(r(Some("openai:gpt-6.3-astra"), (true, false), "audio/mpeg", 1 << 20), None);

        let no_ears = r(Some("anthropic:claude-x"), (false, false), "audio/mpeg", 1).unwrap();
        assert_eq!(no_ears, "[Audio: a.mp3] anthropic:claude-x can't hear audio files. Transcribe or describe it with another tool, or ask the user what it contains.");
        assert!(r(Some("openai:gpt-6.3-astra"), (true, false), "video/mp4", 1).unwrap().contains("can't watch video files"));
        // A flag this crate has no encoder for (an OpenAI-compatible router) is refused too.
        assert!(r(Some("openrouter:openai/gpt-audio"), (true, false), "audio/mpeg", 1).unwrap().contains("can't hear"));
        assert!(r(Some("openai:gpt-6.3-astra"), (true, false), "audio/flac", 1).unwrap().contains("takes WAV, MP3"));
        assert!(r(Some("vertexai:gemini-4-carbon"), (true, true), "audio/mpeg", 20 << 20).unwrap().contains("is 20 MB, over the 14 MB"));
        assert!(r(Some("googlegenai:gemini-4-carbon"), (true, true), "audio/mpeg", 60 << 20).unwrap().contains("over the 50 MB"));
        assert!(r(None, (true, true), "audio/mpeg", 1).unwrap().contains("This model can't hear"));
        for line in [no_ears, r(None, (false, false), "video/mp4", 1).unwrap()] {
            assert!(!line.contains('\n'), "one line: {line}");
        }
    }

    #[test]
    fn a_missing_or_oversized_file_becomes_a_note() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.wav");
        std::fs::write(&p, b"RIFF0000").unwrap();
        let p = p.to_string_lossy().to_string();
        assert_eq!(load_inline(&p, "audio/wav", 100).unwrap(), "UklGRjAwMDA=");
        assert!(load_inline(&p, "audio/wav", 4).unwrap_err().contains("larger than"));
        assert!(load_inline(&format!("{p}.gone"), "audio/wav", 100).unwrap_err().contains("no longer there"));
    }

    /// OpenAI takes audio only in user messages: it leaves the tool result
    /// for a user message after the last result of that step.
    #[test]
    fn audio_in_a_tool_result_moves_to_a_user_message_after_the_results() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.mp3");
        std::fs::write(&p, b"ID3").unwrap();
        let path = p.to_string_lossy().to_string();
        let media = |path: &str| ChatMessage::Tool {
            content: Some("[Audio: a.mp3]".into()),
            tool_call_id: "t1".into(),
            name: Some("read".into()),
            parts: Some(vec![ContentBlock::text("[Audio: a.mp3]"), ContentBlock::MediaFile { path: path.into(), media_type: "audio/mpeg".into() }]),
            meta: Default::default(),
        };
        let msgs = vec![ChatMessage::user("listen"), media(&path), ChatMessage::tool("t2", None, "ok"), ChatMessage::assistant("heard it")];

        let out = lift_to_user_turns(&msgs, Some("openai:gpt-6.3-astra"), (true, false));
        let roles: Vec<&str> = out.iter().map(ChatMessage::role).collect();
        assert_eq!(roles, ["user", "tool", "tool", "user", "assistant"]);
        let ChatMessage::Tool { parts: Some(kept), .. } = &out[1] else { panic!() };
        assert!(kept.iter().all(|b| matches!(b, ContentBlock::Text { .. })), "{kept:?}");
        let ChatMessage::User { parts: Some(sent), .. } = &out[3] else { panic!() };
        assert_eq!(sent[1], ContentBlock::ImageData { data: "SUQz".into(), media_type: "audio/mpeg".into() });

        // A model without ears (switched after the read): a note in place, nothing lifted.
        let out = lift_to_user_turns(&msgs, Some("openai:gpt-6.1-terra"), (false, false));
        assert_eq!(out.len(), msgs.len());
        let ChatMessage::Tool { parts: Some(kept), .. } = &out[1] else { panic!() };
        assert!(matches!(&kept[1], ContentBlock::Text { text } if text.contains("can't hear")), "{kept:?}");
    }

    fn recording(dir: &Path, name: &str) -> ChatMessage {
        let path = dir.join(name);
        std::fs::write(&path, b"ID3").unwrap();
        let parts = vec![ContentBlock::MediaFile { path: path.to_string_lossy().into_owned(), media_type: "audio/mpeg".into() }];
        ChatMessage::Tool { content: None, tool_call_id: name.into(), name: Some("read".into()), parts: Some(parts), meta: Default::default() }
    }

    /// A file its provider refused stays out of later requests, until it
    /// changes on disk (a recording read while it was still being written).
    #[test]
    fn a_refused_file_is_left_out_until_it_changes() {
        let dir = tempfile::tempdir().unwrap();
        let messages = [recording(dir.path(), "refused.mp3")];
        // A file that is sent is lifted into a user message of its own.
        let sent = |model| lift_to_user_turns(&messages, Some(model), (true, false)).len() == 2;
        let (refuses, other) = ("openai:gpt-refuses", "openai:gpt-other");
        assert!(sent(refuses));
        mark_refused(Some(refuses), &suspects(&messages));
        assert_eq!((sent(refuses), sent(other)), (false, true), "another model may take it");
        std::fs::write(dir.path().join("refused.mp3"), b"ID3 and more").unwrap();
        assert!(sent(refuses));
    }

    /// Files the model already answered about went through: a refusal is
    /// about the ones that came after.
    #[test]
    fn a_refusal_is_about_the_files_new_since_the_last_answer() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str| recording(dir.path(), name);
        let path = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
        let answer = || ChatMessage::assistant("a song");
        assert_eq!(suspects(&[file("old.mp3"), answer(), file("new.mp3")]), [path("new.mp3")]);
        assert_eq!(suspects(&[file("old.mp3"), answer(), ChatMessage::user("and?")]), [path("old.mp3")], "nothing new: any of them");
    }
}
