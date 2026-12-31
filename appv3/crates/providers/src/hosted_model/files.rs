//! Video for the hosted model: a clip is uploaded once and the call names it
//! by an id.
//!
//! `POST /files` with the clip's size, type and SHA-256 answers `ready` (the
//! endpoint has it) or a link to `PUT` the bytes to; `GET /files/ID` then has
//! the endpoint read the clip. The id comes from the content, so a clip keeps
//! its id, and so its bytes in the request, through every later call: a clip
//! in the history does not stop [`super::continued`].
//!
//! - The link leads to storage, not to the endpoint, and is itself the
//!   credential: the model token is never sent there, and the link is never
//!   logged or put in an error.
//! - A request holds each clip once and the newest [`FilesOffer::max_per_request`]
//!   of them, counted over the whole history; the others are notes.
//! - A clip that cannot be sent is a note too, never a failed turn. What was
//!   learned about a file is remembered per account and file version, so a
//!   chat does not ask again on every step.
//! - An id the endpoint no longer has (`file_missing`) is uploaded again and
//!   the call sent once more ([`learn`]).

use super::{account_scope, error_code, files_offer, with_token, FilesOffer, HostedModelProvider, ModelToken, PROVIDER_ID};
use crate::media;
use crate::sse;
use crate::types::{ChatMessage, ContentBlock, ProviderError};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

/// The endpoint keeps a clip for a day.
const KEEP_ID: Duration = Duration::from_secs(23 * 3600);
/// How long a failed upload is not tried again.
const KEEP_FAILURE: Duration = Duration::from_secs(10 * 60);
/// The same for an account that used up its uploads for the day.
const KEEP_DAILY_LIMIT: Duration = Duration::from_secs(3600);
/// The endpoint reads the clip's header from storage before it answers.
const ASK_TIMEOUT: Duration = Duration::from_secs(60);
/// The longest an upload link lives.
const LINK_LIFE: u64 = 900;
/// Resends of one call over its clips: one after new uploads, and one for
/// each clip that is then left out.
pub(super) const RESENDS: usize = 4;

/// One version of a file, for one account.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Key {
    account: String,
    path: String,
    size: u64,
    modified: Option<SystemTime>,
}

/// The clip's id, or the note that goes in its place.
type Known = Result<String, String>;
static KNOWN: LazyLock<Mutex<HashMap<Key, (Known, Instant)>>> = LazyLock::new(Default::default);

fn known(key: &Key) -> Option<Known> {
    KNOWN.lock().expect("clips lock").get(key).filter(|(_, until)| *until > Instant::now()).map(|(k, _)| k.clone())
}

fn remember(key: &Key, what: Known, keep: Duration) {
    let mut all = KNOWN.lock().expect("clips lock");
    let now = Instant::now();
    all.retain(|_, (_, until)| *until > now);
    all.insert(key.clone(), (what, now + keep));
}

/// Why a clip has no id.
#[derive(Debug)]
enum Failed {
    /// The endpoint read it and does not take it: the protocol's `reason`.
    Refused(String),
    DailyLimit,
    /// Worth trying again later, but not on every step.
    Upload(String),
    /// The endpoint could not be reached: the call that follows meets the
    /// same, and its retry tries the clip again.
    Unreachable,
}

impl From<ProviderError> for Failed {
    fn from(e: ProviderError) -> Self {
        let ProviderError::Http { status, body, .. } = &e else {
            // Its text names the address; the model does not need that.
            tracing::info!("hosted_files_unreachable error={e}");
            return Failed::Unreachable;
        };
        match error_code(&e).as_deref() {
            Some("file_refused") => Failed::Refused(error_field(body, "reason").unwrap_or_default()),
            Some("too_many_uploads") => Failed::DailyLimit,
            Some("file_missing") => Failed::Upload("the file did not arrive".into()),
            Some("files_unavailable") => Failed::Upload("the video storage did not answer".into()),
            _ => Failed::Upload(format!("HTTP {status}")),
        }
    }
}

fn error_field(body: &str, field: &str) -> Option<String> {
    Some(serde_json::from_str::<Value>(body).ok()?.pointer("/error")?.get(field)?.as_str()?.to_string())
}

impl Failed {
    /// What the model reads instead of the clip, and how long that stands.
    fn note(&self, path: &str, offer: FilesOffer) -> (String, Option<Duration>) {
        match self {
            Failed::Refused(reason) => (refused_note(path, reason, offer), Some(KEEP_ID)),
            Failed::DailyLimit => (
                format!("[Video: {path}] Left out: today's limit for new video uploads is used up. Cut frames from it with ffmpeg and read those instead."),
                Some(KEEP_DAILY_LIMIT),
            ),
            Failed::Upload(why) => (upload_note(path, why), Some(KEEP_FAILURE)),
            Failed::Unreachable => (upload_note(path, "the video service could not be reached"), None),
        }
    }
}

fn upload_note(path: &str, why: &str) -> String {
    format!("[Video: {path}] The upload failed ({why}), so the video was left out. Try again in some minutes, or cut frames from it with ffmpeg and read those.")
}

fn refused_note(path: &str, reason: &str, offer: FilesOffer) -> String {
    let (why, fix) = match reason {
        "type" => ("it is not an MP4 or MOV video", format!("Convert it, for example `ffmpeg -i \"{path}\" /tmp/video.mp4`")),
        "too_large" => {
            ("it is too large, or its picture is larger than 3840x2160", format!("Make it smaller, for example `ffmpeg -i \"{path}\" -vf scale=-2:1080 /tmp/video.mp4`"))
        }
        "too_long" => {
            let max = offer.max_seconds;
            return format!(
                "[Video: {path}] Left out: it is longer than {} minutes. Cut out the part you need, for example `ffmpeg -ss 0 -t {max} -i \"{path}\" -c copy /tmp/part.mp4`, then read that file.",
                max / 60
            );
        }
        "codec" => ("its video is not H.264 or HEVC", format!("Convert it, for example `ffmpeg -i \"{path}\" -c:v libx264 /tmp/video.mp4`")),
        "no_video" => {
            return format!("[Video: {path}] Left out: the file has no video in it. If it holds sound, transcribe it with another tool, or ask the user what it contains.")
        }
        "unreadable" => (
            "it could not be read: it is damaged, or was not finished yet",
            format!("If something is still writing it, wait for that. Otherwise convert it, for example `ffmpeg -i \"{path}\" /tmp/video.mp4`"),
        ),
        _ => ("the model does not take it", format!("Convert it, for example `ffmpeg -i \"{path}\" -c:v libx264 /tmp/video.mp4`")),
    };
    format!("[Video: {path}] Left out: {why}. {fix}, then read that file.")
}

fn left_out_note(path: &str, offer: FilesOffer) -> String {
    format!(
        "[Video: {path}] Not attached here: a request carries at most {} different videos, each once, and the newest are kept. Read the file again if you need to watch it.",
        offer.max_per_request
    )
}

/// A clip a request names.
pub(super) struct Clip {
    id: String,
    key: Key,
}

/// The request's messages with its clips named by id.
pub(super) struct Placed {
    pub(super) messages: Vec<ChatMessage>,
    pub(super) clips: Vec<Clip>,
    offer: FilesOffer,
}

/// Takes in what a refusal says about the request's clips; whether the call
/// is worth sending again with them placed anew.
pub(super) fn learn(e: &ProviderError, placed: &Placed, resends: usize) -> bool {
    let ProviderError::Http { body, .. } = e else { return false };
    if placed.clips.is_empty() || resends >= RESENDS {
        return false;
    }
    let named = error_field(body, "file_id");
    let about = || placed.clips.iter().filter(|c| named.as_ref().is_none_or(|id| *id == c.id));
    match error_code(e).as_deref() {
        // Clips expire together: ask for each again before the resend.
        Some("file_missing") if resends == 0 => {
            let mut all = KNOWN.lock().expect("clips lock");
            placed.clips.iter().for_each(|c| drop(all.remove(&c.key)));
        }
        Some("file_missing") => about().for_each(|c| remember(&c.key, Err(upload_note(&c.key.path, "the file did not arrive")), KEEP_FAILURE)),
        Some("file_refused") if named.is_some() => {
            let reason = error_field(body, "reason").unwrap_or_default();
            about().for_each(|c| remember(&c.key, Err(refused_note(&c.key.path, &reason, placed.offer)), KEEP_ID));
        }
        _ => return false,
    }
    tracing::info!("hosted_clip_resend resends={resends} code={}", error_code(e).unwrap_or_default());
    true
}

/// Follows no redirect: the bytes and the link's headers go to the link only.
fn storage_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| crate::http::client_builder().redirect(reqwest::redirect::Policy::none()).build().expect("reqwest client"))
}

pub(super) fn forget_all() {
    KNOWN.lock().expect("clips lock").clear();
}

impl HostedModelProvider {
    /// The request's messages with each clip uploaded and named by its id, or
    /// a note in its place. `None` when there is no clip, or the endpoint
    /// takes none now (the encoder then writes its own note).
    pub(super) async fn place_clips(&self, messages: &[ChatMessage]) -> Option<Placed> {
        if !media::has_media(messages) {
            return None;
        }
        let (offer, account) = (files_offer(&self.model)?, account_scope()?);
        let model = format!("{PROVIDER_ID}:{}", self.model);
        let flags = media::input_flags(Some(&model));
        let mut placed = Placed { messages: messages.to_vec(), clips: vec![], offer };
        for m in placed.messages.iter_mut().rev() {
            let (ChatMessage::User { parts: Some(parts), .. } | ChatMessage::Tool { parts: Some(parts), .. }) = m else { continue };
            for part in parts.iter_mut().rev() {
                let ContentBlock::MediaFile { path, media_type } = part else { continue };
                if !media_type.starts_with("video/") {
                    continue;
                }
                let (path, media_type) = (path.clone(), media_type.clone());
                if placed.clips.len() >= offer.max_per_request {
                    *part = ContentBlock::text(left_out_note(&path, offer));
                    continue;
                }
                let Ok(meta) = std::fs::metadata(&path) else {
                    *part = ContentBlock::text(media::gone_note(&path, &media_type));
                    continue;
                };
                let refused = media::refused(Some(&model), &path, &media_type).or_else(|| media::refusal(Some(&model), flags, &path, &media_type, meta.len()));
                if let Some(note) = refused {
                    *part = ContentBlock::text(note);
                    continue;
                }
                let key = Key { account: account.clone(), path, size: meta.len(), modified: meta.modified().ok() };
                *part = match self.clip(&key, &media_type, offer).await {
                    Ok(id) if placed.clips.iter().any(|c| c.id == id) => ContentBlock::text(left_out_note(&key.path, offer)),
                    Ok(id) => {
                        placed.clips.push(Clip { id: id.clone(), key });
                        ContentBlock::ImageUrl { url: id, media_type: Some(media_type), detail: None }
                    }
                    Err(note) => ContentBlock::text(note),
                };
            }
        }
        Some(placed)
    }

    async fn clip(&self, key: &Key, media_type: &str, offer: FilesOffer) -> Known {
        if let Some(known) = known(key) {
            return known;
        }
        match self.upload(&key.path, media_type).await {
            Ok(id) => {
                remember(key, Ok(id.clone()), KEEP_ID);
                Ok(id)
            }
            Err(failed) => {
                tracing::warn!("hosted_clip_left_out path={} reason={failed:?}", key.path);
                let (note, keep) = failed.note(&key.path, offer);
                if let Some(keep) = keep {
                    remember(key, Err(note.clone()), keep);
                }
                Err(note)
            }
        }
    }

    /// The id of the file's content, once the endpoint has it and could read it.
    async fn upload(&self, path: &str, media_type: &str) -> Result<String, Failed> {
        let file = path.to_string();
        let read = tokio::task::spawn_blocking(move || std::fs::read(file).map(|bytes| (hex::encode(Sha256::digest(&bytes)), bytes)));
        let (sha256, bytes) = read.await.map_err(|e| Failed::Upload(e.to_string()))?.map_err(|e| Failed::Upload(format!("the file could not be read: {e}")))?;
        let size = bytes.len();
        let asked = self.ask_files("files", Some(json!({"bytes": size, "type": media_type, "sha256": sha256}))).await?;
        let id = asked["id"].as_str().filter(|id| id.starts_with("file-")).ok_or_else(|| Failed::Upload("no file id".into()))?;
        if asked["status"] == "ready" {
            tracing::debug!("hosted_clip_known bytes={size}");
            return Ok(id.to_string());
        }
        let started = Instant::now();
        self.put(&asked["upload"], bytes).await?;
        let checked = self.ask_files(&format!("files/{id}"), None).await?;
        if checked["status"] != "ready" {
            return Err(Failed::Upload("the file did not arrive".into()));
        }
        tracing::info!("hosted_clip_uploaded bytes={size} ms={}", started.elapsed().as_millis());
        Ok(id.to_string())
    }

    /// Sends the bytes to storage with what the link asks for and nothing
    /// else. No error here may carry the link, nor storage's own answer,
    /// which can quote it.
    async fn put(&self, link: &Value, bytes: Vec<u8>) -> Result<(), Failed> {
        let failed = |why: &str| Failed::Upload(why.to_string());
        let url = link["url"].as_str().filter(|u| u.starts_with("https://") || cfg!(debug_assertions)).ok_or_else(|| failed("no upload link"))?;
        if link["method"] != "PUT" {
            return Err(failed("an upload this version does not know"));
        }
        let life = link["expires_in"].as_u64().unwrap_or(LINK_LIFE).clamp(1, LINK_LIFE);
        let mut request = storage_client().put(url).timeout(Duration::from_secs(life));
        for (k, v) in link["headers"].as_object().into_iter().flatten() {
            request = request.header(k, v.as_str().ok_or_else(|| failed("an upload this version does not know"))?);
        }
        let answer = request.body(bytes).send().await.map_err(|e| failed(if e.is_timeout() { "it took too long" } else { "the connection to the storage failed" }))?;
        if !answer.status().is_success() {
            return Err(failed(&format!("the storage answered HTTP {}", answer.status().as_u16())));
        }
        Ok(())
    }

    /// One call to the endpoint's files: a POST with `body`, else a GET. Tried
    /// once more when storage did not answer it.
    async fn ask_files(&self, path: &str, body: Option<Value>) -> Result<Value, Failed> {
        let url = format!("{}/{path}", self.base_url);
        let ask = || {
            with_token(|token: &ModelToken| {
                let request = match &body {
                    Some(body) => self.client.post(&url).json(body),
                    None => self.client.get(&url),
                };
                let request = request.bearer_auth(token.expose()).header("User-Agent", format!("openagentd/{}", appv3_core::VERSION));
                async move { sse::send_checked(request, "hosted_files").await?.json::<Value>().await.map_err(ProviderError::from_reqwest) }
            })
        };
        // One bound for both: an endpoint that hangs is not asked on every step.
        let answer = tokio::time::timeout(ASK_TIMEOUT, async {
            match ask().await {
                Err(e) if e.status() == Some(503) => tokio::time::sleep(Duration::from_secs(1)).await,
                done => return done,
            }
            ask().await
        });
        Ok(answer.await.map_err(|_| Failed::Upload("the video service did not answer".into()))??)
    }
}
