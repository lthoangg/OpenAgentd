//! Audio and video for Gemini: inline up to [`GEMINI_INLINE_MAX`], larger
//! files through the Files API (resumable upload, wait until `ACTIVE`, then
//! a `fileData` part). An upload is kept for 47 hours (Gemini deletes files
//! after 48), per file version and API key, so a clip replayed every turn
//! is uploaded once.

use super::GoogleGenAiProvider;
use crate::media::{self, GEMINI_INLINE_MAX};
use crate::types::{ChatMessage, ContentBlock};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};

const KEEP_UPLOAD: Duration = Duration::from_secs(47 * 3600);
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(300);
#[cfg(not(test))]
const POLL_EVERY: Duration = Duration::from_secs(2);
#[cfg(test)]
const POLL_EVERY: Duration = Duration::from_millis(10);
/// Processing a long video takes minutes; give up after five.
const POLL_LIMIT: u32 = 150;

/// (API key digest, path, size, modified) → (file URI, when it expires).
type Key = (u64, String, u64, Option<SystemTime>);
static UPLOADS: LazyLock<Mutex<HashMap<Key, (String, Instant)>>> = LazyLock::new(Default::default);

fn key_digest(key: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    key.hash(&mut h);
    h.finish()
}

/// `{root}/upload/{version}/files` for a base such as `https://…/v1beta`.
fn upload_url(base: &str) -> String {
    let (root, version) = base.rsplit_once('/').unwrap_or((base, "v1beta"));
    format!("{root}/upload/{version}/files")
}

impl GoogleGenAiProvider {
    /// The request's media files as parts Gemini takes, or notes in their
    /// place; `None` when there are none.
    pub(super) async fn resolve_media(&self, messages: &[ChatMessage]) -> Option<Vec<ChatMessage>> {
        if !media::has_media(messages) {
            return None;
        }
        let model = crate::types::LlmProvider::cost_model_id(self);
        let flags = media::input_flags(model.as_deref());
        let mut out = messages.to_vec();
        for m in out.iter_mut() {
            let (ChatMessage::User { parts: Some(p), .. } | ChatMessage::Tool { parts: Some(p), .. }) = m else { continue };
            for b in p.iter_mut() {
                if let ContentBlock::MediaFile { path, media_type } = b {
                    let (path, media_type) = (path.clone(), media_type.clone());
                    *b = self.media_part(model.as_deref(), flags, &path, &media_type).await;
                }
            }
        }
        Some(out)
    }

    async fn media_part(&self, model: Option<&str>, flags: (bool, bool), path: &str, media_type: &str) -> ContentBlock {
        if let Some(note) = media::refused(model, path, media_type) {
            return ContentBlock::text(note);
        }
        let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        if size <= GEMINI_INLINE_MAX {
            return match media::admit_inline(model, flags, path, media_type) {
                Ok(data) => ContentBlock::ImageData { data: data.into(), media_type: media_type.into() },
                Err(note) => ContentBlock::text(note),
            };
        }
        if let Some(line) = media::refusal(model, flags, path, media_type, size) {
            return ContentBlock::text(line);
        }
        match self.uploaded(path, media_type, size).await {
            Ok(uri) => ContentBlock::ImageUrl { url: uri, media_type: Some(media_type.into()), detail: None },
            Err(why) => {
                tracing::warn!("gemini_file_upload_failed path={path} error={why}");
                ContentBlock::text(format!(
                    "[{}: {path}] The upload to Gemini failed ({why}), so the file was left out.",
                    if media_type.starts_with("audio/") { "Audio" } else { "Video" }
                ))
            }
        }
    }

    async fn uploaded(&self, path: &str, media_type: &str, size: u64) -> Result<String, String> {
        let modified = std::fs::metadata(path).ok().and_then(|m| m.modified().ok());
        let key: Key = (key_digest(&self.api_key), path.to_string(), size, modified);
        if let Some((uri, until)) = UPLOADS.lock().unwrap_or_else(|e| e.into_inner()).get(&key).cloned() {
            if until > Instant::now() {
                return Ok(uri);
            }
        }
        let uri = self.upload(path, media_type, size).await?;
        UPLOADS.lock().unwrap_or_else(|e| e.into_inner()).insert(key, (uri.clone(), Instant::now() + KEEP_UPLOAD));
        Ok(uri)
    }

    async fn upload(&self, path: &str, media_type: &str, size: u64) -> Result<String, String> {
        let name = std::path::Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let start = self
            .client
            .post(upload_url(&self.base_url))
            .header("x-goog-api-key", &self.api_key)
            .header("X-Goog-Upload-Protocol", "resumable")
            .header("X-Goog-Upload-Command", "start")
            .header("X-Goog-Upload-Header-Content-Length", size.to_string())
            .header("X-Goog-Upload-Header-Content-Type", media_type)
            .timeout(UPLOAD_TIMEOUT)
            .json(&json!({"file": {"display_name": name}}))
            .send()
            .await
            .map_err(|e| format!("start: {}", e.without_url()))?;
        if !start.status().is_success() {
            return Err(format!("start: HTTP {}", start.status().as_u16()));
        }
        let session = start.headers().get("x-goog-upload-url").and_then(|v| v.to_str().ok()).ok_or("start: no upload URL")?.to_string();
        let bytes = tokio::fs::read(path).await.map_err(|e| format!("read: {e}"))?;
        // The session URL carries its own authorisation: the key is not sent again.
        let done = self
            .client
            .post(&session)
            .header("X-Goog-Upload-Offset", "0")
            .header("X-Goog-Upload-Command", "upload, finalize")
            .timeout(UPLOAD_TIMEOUT)
            .body(bytes)
            .send()
            .await
            .map_err(|e| format!("upload: {}", e.without_url()))?;
        if !done.status().is_success() {
            return Err(format!("upload: HTTP {}", done.status().as_u16()));
        }
        let mut file: Value = done.json::<Value>().await.map_err(|e| format!("upload: {}", e.without_url()))?["file"].take();
        for _ in 0..POLL_LIMIT {
            match file["state"].as_str().unwrap_or("ACTIVE") {
                "ACTIVE" => return file["uri"].as_str().map(String::from).ok_or_else(|| "no file URI".to_string()),
                "FAILED" => return Err("Gemini could not process the file".into()),
                _ => {}
            }
            tokio::time::sleep(POLL_EVERY).await;
            let name = file["name"].as_str().ok_or("no file name")?.to_string();
            let r =
                self.client.get(format!("{}/{name}", self.base_url)).header("x-goog-api-key", &self.api_key).send().await.map_err(|e| format!("status: {}", e.without_url()))?;
            if !r.status().is_success() {
                return Err(format!("status: HTTP {}", r.status().as_u16()));
            }
            file = r.json().await.map_err(|e| format!("status: {}", e.without_url()))?;
        }
        Err("Gemini was still processing the file after five minutes".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::Kwargs;
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn the_upload_endpoint_sits_beside_the_api_version() {
        assert_eq!(upload_url(super::super::API_BASE_URL), "https://generativelanguage.googleapis.com/upload/v1beta/files");
    }

    /// Answers each request by its first line and records it (head and body length).
    async fn files_api() -> (String, Arc<Mutex<Vec<(String, usize)>>>) {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        let seen: Arc<Mutex<Vec<(String, usize)>>> = Default::default();
        let seen2 = seen.clone();
        tokio::spawn(async move {
            loop {
                let (mut s, _) = l.accept().await.unwrap();
                let mut buf = Vec::new();
                let mut chunk = vec![0u8; 1 << 16];
                let (head, body_len) = loop {
                    let k = s.read(&mut chunk).await.unwrap();
                    buf.extend_from_slice(&chunk[..k]);
                    let text = String::from_utf8_lossy(&buf).to_string();
                    if let Some(h) = text.find("\r\n\r\n") {
                        let cl: usize = text[..h].lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ").map(|v| v.trim().parse().unwrap())).unwrap_or(0);
                        if buf.len() >= h + 4 + cl || k == 0 {
                            break (text[..h].to_string(), cl);
                        }
                    }
                };
                let first = head.lines().next().unwrap_or("").to_string();
                seen2.lock().unwrap().push((head.clone(), body_len));
                let (extra, body) = if first.starts_with("POST /upload/v1beta/files") {
                    (format!("x-goog-upload-url: http://{addr}/session/1\r\n"), String::new())
                } else if first.starts_with("POST /session/1") {
                    (String::new(), json!({"file": {"name": "files/abc", "uri": "https://files.example/abc", "state": "PROCESSING"}}).to_string())
                } else {
                    (String::new(), json!({"name": "files/abc", "uri": "https://files.example/abc", "state": "ACTIVE"}).to_string())
                };
                let resp = format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n{extra}content-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                s.write_all(resp.as_bytes()).await.unwrap();
                let _ = s.shutdown().await;
            }
        });
        (format!("http://{addr}/v1beta"), seen)
    }

    fn read_result(part: ContentBlock) -> ChatMessage {
        ChatMessage::Tool { content: Some("[Video: clip.mp4]".into()), tool_call_id: "fc-1".into(), name: Some("read".into()), parts: Some(vec![part]), meta: Default::default() }
    }

    #[tokio::test]
    async fn a_large_clip_is_uploaded_once_then_referenced() {
        let (base, seen) = files_api().await;
        let dir = tempfile::tempdir().unwrap();
        let clip = dir.path().join("clip.mp4");
        std::fs::write(&clip, vec![7u8; (GEMINI_INLINE_MAX + 1) as usize]).unwrap();
        let mut g = GoogleGenAiProvider::new("test-key", "gemini-4-carbon", &base, Kwargs::new()).unwrap();
        g.provider_name = Some("googlegenai".into());
        let path = clip.to_string_lossy().to_string();

        let part = g.media_part(Some("googlegenai:gemini-4-carbon"), (true, true), &path, "video/mp4").await;
        assert_eq!(part, ContentBlock::ImageUrl { url: "https://files.example/abc".into(), media_type: Some("video/mp4".into()), detail: None });
        let reqs = seen.lock().unwrap().clone();
        assert_eq!(reqs.len(), 3, "start, upload, one status poll: {reqs:?}");
        assert!(reqs[0].0.contains("x-goog-upload-command: start") && reqs[0].0.contains("x-goog-api-key: test-key"));
        assert!(reqs[1].0.starts_with("POST /session/1") && !reqs[1].0.contains("x-goog-api-key"), "the key stays off the session URL");
        assert_eq!(reqs[1].1, (GEMINI_INLINE_MAX + 1) as usize);
        assert!(reqs[2].0.starts_with("GET /v1beta/files/abc"));

        // Replayed next turn: no second upload.
        let again = g.media_part(Some("googlegenai:gemini-4-carbon"), (true, true), &path, "video/mp4").await;
        assert_eq!(again, part);
        assert_eq!(seen.lock().unwrap().len(), 3);

        // The request carries it as `fileData` beside the function response.
        let body = g.build_request(&[ChatMessage::user("watch"), read_result(part)], None, &Kwargs::new());
        let turn = body["contents"].as_array().unwrap().iter().find(|c| c["parts"][0].get("functionResponse").is_some()).expect("the tool result turn");
        assert_eq!(turn["parts"][1], json!({"fileData": {"mimeType": "video/mp4", "fileUri": "https://files.example/abc"}}));
    }

    #[tokio::test]
    async fn small_clips_go_inline_and_models_without_ears_get_a_note() {
        let dir = tempfile::tempdir().unwrap();
        let clip = dir.path().join("a.mp3");
        std::fs::write(&clip, b"ID3").unwrap();
        let path = clip.to_string_lossy().to_string();
        let g = GoogleGenAiProvider::new("k", "gemini-4-carbon", "http://127.0.0.1:1/v1beta", Kwargs::new()).unwrap();
        let part = g.media_part(Some("googlegenai:gemini-4-carbon"), (true, true), &path, "audio/mpeg").await;
        assert_eq!(part, ContentBlock::ImageData { data: "SUQz".into(), media_type: "audio/mpeg".into() });
        let body = g.build_request(&[ChatMessage::User { content: None, parts: Some(vec![part]), meta: Default::default() }], None, &Kwargs::new());
        assert_eq!(body["contents"][0]["parts"][0], json!({"inlineData": {"mimeType": "audio/mpeg", "data": "SUQz"}}));

        let part = g.media_part(Some("googlegenai:gemma-4"), (false, false), &path, "audio/mpeg").await;
        assert!(matches!(part, ContentBlock::Text { text } if text.contains("can't hear")));
    }
}
