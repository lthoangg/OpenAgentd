//! Audio and video for the models that take them.
//!
//! `read` returns a [`ContentBlock::MediaFile`]: a path, not bytes, because a
//! clip can be tens of megabytes and the history is sent again every turn.
//! A provider loads the file when it builds a request ([`load_inline`]):
//! Gemini inline or through its Files API; OpenAI-compatible APIs in a user
//! message, audio as `input_audio` and video as `video_url` (`input_video` on
//! Responses) with an inline data URL. Every other encoder sends
//! [`unavailable_note`] instead.
//!
//! [`refusal`] is the gate `read` applies first, from the registry's input
//! flags and what this crate can encode per provider. A provider may still
//! refuse a file it was sent: the agent then asks once more without it and
//! remembers it here ([`mark_refused`]).

use crate::types::{ChatMessage, ContentBlock};
use base64::Engine;
use std::collections::{HashMap, HashSet};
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
/// Video inline in one Chat Completions request.
pub const INLINE_VIDEO_MAX: u64 = 14 * 1024 * 1024;
/// The hosted model takes 16 MiB per request: this much video as base64
/// leaves a third of it for text and images.
pub const HOSTED_VIDEO_MAX: u64 = 8 * 1024 * 1024;
/// The most clips the hosted model takes in one request, earlier turns' included.
const HOSTED_VIDEO_COUNT: usize = 4;
/// The audio formats the Responses API takes inline.
const OPENAI_AUDIO_TYPES: [&str; 5] = ["audio/wav", "audio/mpeg", "audio/mp4", "audio/webm", "audio/ogg"];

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
        // `video_url` with a data URL, in the formats each one documents.
        "openrouter" | "local" if matches!(media_type, "video/mp4" | "video/quicktime" | "video/webm" | "video/mpeg") => Some(INLINE_VIDEO_MAX),
        "nvidia" if media_type == "video/mp4" => Some(INLINE_VIDEO_MAX),
        "agentd" if matches!(media_type, "video/mp4" | "video/quicktime" | "video/webm") => Some(HOSTED_VIDEO_MAX),
        _ => None,
    }
}

/// The name `model`'s route has for `media_type`.
fn wire_type(model: Option<&str>, media_type: &str) -> String {
    let openrouter = model.is_some_and(|m| m.starts_with("openrouter:"));
    if openrouter && media_type == "video/quicktime" { "video/mov" } else { media_type }.to_string()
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
        if flag && kind == "video" && route_limit(model, "video/mp4").is_some() {
            return Some(format!("[{noun}: {rel}] ({media_type}) {model} takes MP4 video. Convert it first, for example `ffmpeg -i {rel} /tmp/video.mp4`, then read that file."));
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

/// The file's bytes as base64, or the note to send when it is gone or larger
/// than `max`.
pub fn load_inline(path: &str, media_type: &str, max: u64) -> Result<String, String> {
    let (noun, _, _) = words(media_type);
    let meta = std::fs::metadata(Path::new(path)).map_err(|_| format!("[{noun}: {path}] The file is no longer there, so it was left out."))?;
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

/// The file inline for `model`, or the note to send instead: it is gone, the
/// model cannot take it (the model changed since `read`), or it is too large.
pub fn admit_inline(model: Option<&str>, flags: (bool, bool), path: &str, media_type: &str) -> Result<String, String> {
    let (noun, _, _) = words(media_type);
    let size = std::fs::metadata(path).map_err(|_| format!("[{noun}: {path}] The file is no longer there, so it was left out."))?.len();
    if let Some(line) = refusal(model, flags, path, media_type, size) {
        return Err(line);
    }
    load_inline(path, media_type, size)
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
    format!("[{noun}: {path}] The model's provider refused this file, so it was left out. Get what you need from it another way (for example frames cut with ffmpeg), or ask the user what it shows.")
}

/// Where a file is in the request, by message and part.
type At = (usize, usize);

/// The files of `messages` that no longer fit in one request to `model`.
///
/// The history goes out again every turn, so the files of a kind add up. When
/// a new one does not fit, the oldest leave until half the room is free:
/// leaving a file out changes the request from there on, which ends the prompt
/// cache, so it happens once every few files and not at each new one. Files
/// from the newest step leave only when they do not fit together. It is worked
/// out from the oldest message on, so a later turn decides the same.
fn pushed_out(messages: &[ChatMessage], model: Option<&str>, flags: (bool, bool)) -> HashSet<At> {
    struct Sent {
        at: At,
        /// Model messages before it: the files of one step share this.
        step: usize,
        size: u64,
    }
    let over = |sent: &[Sent], count: usize, bytes: u64| sent.len() > count || sent.iter().map(|s| s.size).sum::<u64>() > bytes;
    let most = if model.is_some_and(|m| m.starts_with("agentd:")) { HOSTED_VIDEO_COUNT } else { usize::MAX };
    let mut by_kind: HashMap<&str, Vec<Sent>> = HashMap::new();
    let mut out = HashSet::new();
    let mut step = 0;
    for (i, m) in messages.iter().enumerate() {
        step += usize::from(matches!(m, ChatMessage::Assistant(_)));
        let (ChatMessage::User { parts: Some(parts), .. } | ChatMessage::Tool { parts: Some(parts), .. }) = m else { continue };
        for (j, b) in parts.iter().enumerate() {
            let ContentBlock::MediaFile { path, media_type } = b else { continue };
            // A file that becomes a note anyway takes no room.
            let Some(limit) = model.and_then(|m| route_limit(m, media_type)) else { continue };
            let Ok(size) = std::fs::metadata(path).map(|m| m.len()) else { continue };
            if refused(model, path, media_type).is_some() || refusal(model, flags, path, media_type, size).is_some() {
                continue;
            }
            let sent = by_kind.entry(words(media_type).2).or_default();
            sent.push(Sent { at: (i, j), step, size });
            if !over(sent, most, limit) {
                continue;
            }
            while over(sent, most, limit) || (sent[0].step < step && over(sent, most / 2, limit / 2)) {
                out.insert(sent.remove(0).at);
            }
        }
    }
    out
}

/// Every media file of `messages`, loaded for `model` or as the note to send
/// instead.
fn load_fitting(messages: &[ChatMessage], model: Option<&str>, flags: (bool, bool)) -> HashMap<At, Result<String, String>> {
    let pushed_out = pushed_out(messages, model, flags);
    let mut out = HashMap::new();
    for (i, m) in messages.iter().enumerate() {
        let (ChatMessage::User { parts: Some(parts), .. } | ChatMessage::Tool { parts: Some(parts), .. }) = m else { continue };
        for (j, b) in parts.iter().enumerate() {
            let ContentBlock::MediaFile { path, media_type } = b else { continue };
            let (noun, _, kind) = words(media_type);
            let file = if let Some(note) = refused(model, path, media_type) {
                Err(note)
            } else if pushed_out.contains(&(i, j)) {
                Err(format!("[{noun}: {path}] Left out: newer {kind} fills what one request takes. Read it again if you still need it."))
            } else {
                admit_inline(model, flags, path, media_type)
            };
            out.insert((i, j), file);
        }
    }
    out
}

/// For APIs that take media only in a user message (OpenAI's shape): each
/// media file in a tool result moves, loaded, into one user message after
/// that run of tool results; the tool result keeps its text and says where it
/// went. A file `model` cannot take becomes a note where it was.
/// `flags` are [`input_flags`] for `model`.
pub fn lift_to_user_turns(messages: &[ChatMessage], model: Option<&str>, flags: (bool, bool)) -> Vec<ChatMessage> {
    let mut out = Vec::with_capacity(messages.len() + 1);
    let mut lifted: Vec<ContentBlock> = vec![];
    let mut files = load_fitting(messages, model, flags);
    let mut take = |at: At, path: &str, media_type: &str| files.remove(&at).unwrap_or_else(|| Err(unavailable_note(path, media_type)));
    let flush = |out: &mut Vec<ChatMessage>, lifted: &mut Vec<ContentBlock>| {
        if !lifted.is_empty() {
            out.push(ChatMessage::User { content: None, parts: Some(std::mem::take(lifted)), meta: Default::default() });
        }
    };
    for (i, m) in messages.iter().enumerate() {
        if !matches!(m, ChatMessage::Tool { .. }) {
            flush(&mut out, &mut lifted);
        }
        match m {
            ChatMessage::Tool { content, tool_call_id, name, parts: Some(p), meta } if p.iter().any(|b| matches!(b, ContentBlock::MediaFile { .. })) => {
                let mut kept = Vec::with_capacity(p.len());
                for (j, b) in p.iter().enumerate() {
                    let ContentBlock::MediaFile { path, media_type } = b else {
                        kept.push(b.clone());
                        continue;
                    };
                    match take((i, j), path, media_type) {
                        Ok(data) => {
                            let (noun, _, _) = words(media_type);
                            kept.push(ContentBlock::text(format!("[{noun}: {path}] Sent in the next user message.")));
                            lifted.push(ContentBlock::text(format!("[{noun}: {path}] from the read tool:")));
                            lifted.push(ContentBlock::ImageData { data: data.into(), media_type: wire_type(model, media_type) });
                        }
                        Err(note) => kept.push(ContentBlock::text(note)),
                    }
                }
                out.push(ChatMessage::Tool { content: content.clone(), tool_call_id: tool_call_id.clone(), name: name.clone(), parts: Some(kept), meta: meta.clone() });
            }
            ChatMessage::User { content, parts: Some(p), meta } if p.iter().any(|b| matches!(b, ContentBlock::MediaFile { .. })) => {
                let parts = p
                    .iter()
                    .enumerate()
                    .map(|(j, b)| match b {
                        ContentBlock::MediaFile { path, media_type } => match take((i, j), path, media_type) {
                            Ok(data) => ContentBlock::ImageData { data: data.into(), media_type: wire_type(model, media_type) },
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

/// [`lift_to_user_turns`] with the registry's flags for `model`; `None` when
/// the request holds no media file. Reads the files off the async threads.
pub async fn lift_for(messages: &[ChatMessage], model: Option<String>) -> Option<Vec<ChatMessage>> {
    if !has_media(messages) {
        return None;
    }
    let messages = messages.to_vec();
    tokio::task::spawn_blocking(move || lift_to_user_turns(&messages, model.as_deref(), input_flags(model.as_deref()))).await.ok()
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

    const VIDEO: (bool, bool) = (false, true);

    /// The routes that take a clip on disk (an inline data URL), each with
    /// the formats it documents.
    #[test]
    fn video_goes_to_the_chat_completions_routes_that_take_it_inline() {
        let r = |model: &str, mt: &str, size| refusal(Some(model), VIDEO, "a.mov", mt, size);
        for model in ["openrouter:qwen/qwen4-35b-a3b", "nvidia:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", "local:qwen4-35b-a3b", "agentd:qwen4-35b-a3b"] {
            assert_eq!(r(model, "video/mp4", 1 << 20), None, "{model}");
        }
        assert_eq!(r("agentd:qwen4-35b-a3b", "video/quicktime", 1 << 20), None);
        assert!(r("agentd:qwen4-35b-a3b", "video/mp4", 9 << 20).unwrap().contains("is 9 MB, over the 8 MB"));
        assert!(r("openrouter:qwen/qwen4-35b-a3b", "video/mp4", 20 << 20).unwrap().contains("over the 14 MB"));
        let convert = r("nvidia:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", "video/quicktime", 1).unwrap();
        assert!(convert.contains("takes MP4 video. Convert it first, for example `ffmpeg -i a.mov /tmp/video.mp4`"), "{convert}");
        // Not documented to take a clip on disk: refused, whatever the registry says.
        assert!(r("zai:glm-4.6v", "video/mp4", 1).unwrap().contains("can't watch video files"));
        assert!(refusal(Some("agentd:qwen4-35b-a3b"), (false, false), "a.mp4", "video/mp4", 1).unwrap().contains("can't watch video files"));
    }

    fn clip(dir: &Path, name: &str, bytes: usize, media_type: &str) -> ChatMessage {
        let path = dir.join(name);
        std::fs::write(&path, vec![0u8; bytes]).unwrap();
        let parts = vec![ContentBlock::text(format!("[Video: {name}]")), ContentBlock::MediaFile { path: path.to_string_lossy().into_owned(), media_type: media_type.into() }];
        ChatMessage::Tool { content: None, tool_call_id: name.into(), name: Some("read".into()), parts: Some(parts), meta: Default::default() }
    }

    fn sent(messages: &[ChatMessage]) -> Vec<(String, usize)> {
        let parts = messages.iter().filter_map(|m| match m {
            ChatMessage::User { parts: Some(p), .. } | ChatMessage::Tool { parts: Some(p), .. } => Some(p),
            _ => None,
        });
        parts
            .flatten()
            .filter_map(|b| match b {
                ContentBlock::ImageData { data, media_type } => Some((media_type.clone(), data.len())),
                _ => None,
            })
            .collect()
    }

    /// The history is sent again every turn, so clips add up. Past what one
    /// request takes, the newest stay and an older one becomes a note.
    #[test]
    fn a_request_carries_the_newest_clips_that_fit_together() {
        let dir = tempfile::tempdir().unwrap();
        let mb = 1 << 20;
        let messages = [clip(dir.path(), "old.mp4", 5 * mb, "video/mp4"), clip(dir.path(), "mid.mp4", 3 * mb, "video/mp4"), clip(dir.path(), "new.mp4", 4 * mb, "video/mp4")];
        let out = lift_to_user_turns(&messages, Some("agentd:qwen4-35b-a3b"), VIDEO);
        let b64 = |n: usize| n.div_ceil(3) * 4;
        assert_eq!(sent(&out), [("video/mp4".into(), b64(3 * mb)), ("video/mp4".into(), b64(4 * mb))]);
        let ChatMessage::Tool { parts: Some(kept), .. } = &out[0] else { panic!() };
        assert!(matches!(&kept[1], ContentBlock::Text { text } if text.contains("old.mp4") && text.contains("Read it again")), "{kept:?}");
    }

    /// Leaving a clip out ends the prompt cache there. Dropping only the oldest
    /// would do that at every clip after the fourth.
    #[test]
    fn a_full_request_drops_old_clips_in_batches_so_most_turns_keep_the_cache() {
        let dir = tempfile::tempdir().unwrap();
        let mut messages = vec![];
        let mut sizes: Vec<Vec<usize>> = vec![];
        for n in 1..=7 {
            messages.push(clip(dir.path(), &format!("{n}.mp4"), n * 3, "video/mp4"));
            let turn = |messages: &[ChatMessage]| sent(&lift_to_user_turns(messages, Some("agentd:qwen4-35b-a3b"), VIDEO)).into_iter().map(|(_, len)| len / 4).collect::<Vec<_>>();
            sizes.push(turn(&messages));
            messages.push(ChatMessage::assistant("seen"));
            assert_eq!(turn(&messages), sizes[n - 1], "the next turn decides the same");
        }
        let expected: [&[usize]; 7] = [&[1], &[1, 2], &[1, 2, 3], &[1, 2, 3, 4], &[4, 5], &[4, 5, 6], &[4, 5, 6, 7]];
        assert_eq!(sizes, expected);
    }

    /// Clips read together to be compared stay together, while they fit.
    #[test]
    fn clips_the_model_has_not_seen_yet_are_not_dropped_to_make_room() {
        let dir = tempfile::tempdir().unwrap();
        let file = |n: usize| clip(dir.path(), &format!("{n}.mp4"), n * 3, "video/mp4");
        let messages = [file(1), file(2), ChatMessage::assistant("seen"), file(3), file(4), file(5)];
        let sizes: Vec<usize> = sent(&lift_to_user_turns(&messages, Some("agentd:qwen4-35b-a3b"), VIDEO)).into_iter().map(|(_, len)| len / 4).collect();
        assert_eq!(sizes, [3, 4, 5]);
    }

    /// OpenRouter names a QuickTime file `video/mov`.
    #[test]
    fn a_mov_file_goes_out_under_the_name_its_route_uses() {
        let dir = tempfile::tempdir().unwrap();
        let messages = [clip(dir.path(), "a.mov", 9, "video/quicktime")];
        assert_eq!(sent(&lift_to_user_turns(&messages, Some("openrouter:qwen/qwen4-35b-a3b"), VIDEO))[0].0, "video/mov");
        assert_eq!(sent(&lift_to_user_turns(&messages, Some("agentd:qwen4-35b-a3b"), VIDEO))[0].0, "video/quicktime");
    }

    /// A file its provider refused stays out of later requests, until it
    /// changes on disk (a clip read while it was still being rendered).
    #[test]
    fn a_refused_file_is_left_out_until_it_changes() {
        let dir = tempfile::tempdir().unwrap();
        let messages = [clip(dir.path(), "refused.mp4", 9, "video/mp4")];
        let lift = |model| sent(&lift_to_user_turns(&messages, Some(model), VIDEO)).len();
        let (refuses, other) = ("local:qwen4-35b-a3b", "openrouter:qwen/qwen4-35b-a3b");
        assert_eq!(lift(refuses), 1);
        mark_refused(Some(refuses), &suspects(&messages));
        assert_eq!((lift(refuses), lift(other)), (0, 1), "another model may take it");
        std::fs::write(dir.path().join("refused.mp4"), vec![0u8; 12]).unwrap();
        assert_eq!(lift(refuses), 1);
    }

    /// Clips the model already answered about went through: a refusal is
    /// about the ones that came after.
    #[test]
    fn a_refusal_is_about_the_clips_new_since_the_last_answer() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str| clip(dir.path(), name, 9, "video/mp4");
        let path = |name: &str| dir.path().join(name).to_string_lossy().into_owned();
        let answer = || ChatMessage::assistant("a cat");
        assert_eq!(suspects(&[file("old.mp4"), answer(), file("new.mp4")]), [path("new.mp4")]);
        assert_eq!(suspects(&[file("old.mp4"), answer(), ChatMessage::user("and?")]), [path("old.mp4")], "nothing new: any of them");
    }

    /// A file in a format the model does not take says so, whatever else is
    /// in the request.
    #[test]
    fn a_format_the_model_does_not_take_is_not_called_too_much_video() {
        let dir = tempfile::tempdir().unwrap();
        let messages = [clip(dir.path(), "a.avi", 9, "video/x-msvideo"), clip(dir.path(), "b.mp4", 9, "video/mp4")];
        let out = lift_to_user_turns(&messages, Some("openrouter:qwen/qwen4-35b-a3b"), VIDEO);
        let ChatMessage::Tool { parts: Some(kept), .. } = &out[0] else { panic!() };
        assert!(matches!(&kept[1], ContentBlock::Text { text } if text.contains("takes MP4 video")), "{kept:?}");
    }
}
