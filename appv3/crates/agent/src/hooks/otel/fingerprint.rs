//! What a model request sends, as short hashes: how a `chat` span tells that
//! the part of the previous request this one sends again changed (a prompt
//! cache break), without storing the request.

use appv3_providers::{ChatMessage, ContentBlock};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock, Weak};

fn short_sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().take(6).map(|b| format!("{b:02x}")).collect()
}

fn short_hex(digest: &[u8]) -> String {
    digest.iter().take(6).map(|b| format!("{b:02x}")).collect()
}

/// Feeds what a provider sends for one message into a hash, field by field,
/// each length-prefixed so `("ab", "c")` and `("a", "bc")` differ. JSON
/// values are streamed into it, never built as strings.
struct WireHash(Sha256);

impl std::io::Write for WireHash {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.update(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl WireHash {
    fn bytes(&mut self, b: &[u8]) {
        self.0.update((b.len() as u64).to_le_bytes());
        self.0.update(b);
    }
    fn opt(&mut self, s: Option<&str>) {
        match s {
            None => self.0.update([0u8]),
            Some(s) => {
                self.0.update([1u8]);
                self.bytes(s.as_bytes());
            }
        }
    }
    fn json<T: serde::Serialize>(&mut self, v: &Option<T>) {
        self.0.update([v.is_some() as u8]);
        if let Some(v) = v {
            let _ = serde_json::to_writer(&mut *self, v);
            self.0.update([0xff]);
        }
    }
    fn parts(&mut self, parts: &Option<Vec<ContentBlock>>) {
        let Some(parts) = parts else {
            return self.0.update([0u8]);
        };
        self.0.update([1u8]);
        self.0.update((parts.len() as u64).to_le_bytes());
        for p in parts {
            match p {
                ContentBlock::Text { text } => {
                    self.0.update(b"t");
                    self.bytes(text.as_bytes());
                }
                ContentBlock::ImageUrl { url, media_type, detail } => {
                    self.0.update(b"u");
                    self.bytes(url.as_bytes());
                    self.opt(media_type.as_deref());
                    self.opt(detail.as_deref());
                }
                ContentBlock::ImageData { data, media_type } => {
                    self.0.update(b"i");
                    self.bytes(&image_digest(data));
                    self.bytes(media_type.as_bytes());
                }
                ContentBlock::MediaFile { path, media_type } => {
                    self.0.update(b"m");
                    self.bytes(path.as_bytes());
                    self.bytes(media_type.as_bytes());
                }
            }
        }
    }
}

/// Image bytes are by far the largest thing in a request, and the same
/// `Arc` is shared by every request that re-sends the image, so its digest
/// is kept for as long as the image is alive.
fn image_digest(data: &Arc<str>) -> [u8; 32] {
    static SEEN: OnceLock<Mutex<DigestCache>> = OnceLock::new();
    let key = Arc::as_ptr(data) as *const u8 as usize;
    let seen = SEEN.get_or_init(Default::default);
    if let Some(d) = seen.lock().unwrap().get(key, data) {
        return d;
    }
    let d: [u8; 32] = Sha256::digest(data.as_bytes()).into();
    seen.lock().unwrap().insert(key, data, d);
    d
}

/// Digests by the address of the image they belong to. A `Weak` keeps the
/// allocation of an `Arc<str>` (the image's bytes included) until it is
/// dropped, so entries of freed images are removed on every insert rather
/// than left to pile up as unusable images' worth of memory.
#[derive(Default)]
struct DigestCache(HashMap<usize, (Weak<str>, [u8; 32])>);

impl DigestCache {
    fn get(&self, key: usize, data: &Arc<str>) -> Option<[u8; 32]> {
        let (weak, digest) = self.0.get(&key)?;
        // A freed image's address can be reused: the entry counts only
        // while it still names this very allocation.
        weak.upgrade().is_some_and(|a| Arc::ptr_eq(&a, data)).then_some(*digest)
    }

    fn insert(&mut self, key: usize, data: &Arc<str>, digest: [u8; 32]) {
        self.0.retain(|_, (w, _)| w.strong_count() > 0);
        if self.0.len() >= MAX_TRACKED_IMAGES {
            self.0.clear();
        }
        self.0.insert(key, (Arc::downgrade(data), digest));
    }
}

const MAX_TRACKED_IMAGES: usize = 256;

/// Hash of what a provider sends for `m`: its role and content, parts, tool
/// calls and signed reasoning. Not its bookkeeping (`meta`: row id, kind,
/// usage and timings in `extra`; the agent's id and name), which changes
/// once a message is saved and would report a cache break that never was.
fn message_sha(m: &ChatMessage) -> String {
    let mut h = WireHash(Sha256::new());
    h.bytes(m.role().as_bytes());
    match m {
        ChatMessage::System { content, .. } => h.opt(content.as_deref()),
        ChatMessage::User { content, parts, .. } => {
            h.opt(content.as_deref());
            h.parts(parts);
        }
        ChatMessage::Tool { content, tool_call_id, name, parts, .. } => {
            h.opt(content.as_deref());
            h.bytes(tool_call_id.as_bytes());
            h.opt(name.as_deref());
            h.parts(parts);
        }
        ChatMessage::Assistant(a) => {
            h.opt(a.content.as_deref());
            h.opt(a.reasoning_content.as_deref());
            h.opt(a.reasoning_signature.as_deref());
            h.json(&a.redacted_thinking_blocks);
            h.json(&a.raw_content_blocks);
            h.json(&a.reasoning_items);
            h.json(&a.tool_calls);
        }
    }
    short_hex(&h.0.finalize())
}

/// Hashes of one model request's cacheable parts: the system prompt, the
/// tool definitions, and what is sent of every message, in request order.
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct RequestFingerprint {
    pub(super) system: String,
    pub(super) tools: String,
    pub(super) messages: Vec<String>,
}

impl RequestFingerprint {
    pub(super) fn of(system_prompt: &str, tool_defs: &[Value], messages: &[ChatMessage]) -> Self {
        Self {
            system: short_sha(system_prompt.as_bytes()),
            tools: {
                let mut h = WireHash(Sha256::new());
                let _ = serde_json::to_writer(&mut h, tool_defs);
                short_hex(&h.0.finalize())
            },
            messages: messages.iter().map(message_sha).collect(),
        }
    }

    /// What differs from `prev` in the part this request re-sends, or `None`
    /// when `prev` is an unchanged prefix of this request.
    pub(super) fn change_since(&self, prev: &Self) -> Option<String> {
        let mut parts: Vec<String> = Vec::new();
        if self.tools != prev.tools {
            parts.push("tools".into());
        }
        if self.system != prev.system {
            parts.push("system".into());
        }
        let common = prev.messages.iter().zip(&self.messages).take_while(|(a, b)| a == b).count();
        if common < prev.messages.len() {
            parts.push(format!("messages@{common}"));
        }
        (!parts.is_empty()).then(|| parts.join(","))
    }
}

/// The last request fingerprint per `(conversation, agent)`. Global because
/// hooks are rebuilt for every turn, and a cache miss usually happens across
/// turns.
pub(super) fn last_requests() -> &'static Mutex<HashMap<String, RequestFingerprint>> {
    static M: OnceLock<Mutex<HashMap<String, RequestFingerprint>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

pub(super) const MAX_TRACKED_REQUESTS: usize = 512;

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_providers::{AssistantMessage, ContentBlock, ToolCall};
    use serde_json::json;

    #[test]
    fn digests_of_freed_images_do_not_keep_their_memory() {
        let mut cache = DigestCache::default();
        let mut keys = Vec::new();
        for n in 0..5 {
            let image: Arc<str> = Arc::from("x".repeat(1024 * 1024 + n));
            let key = Arc::as_ptr(&image) as *const u8 as usize;
            cache.insert(key, &image, [n as u8; 32]);
            assert_eq!(cache.get(key, &image), Some([n as u8; 32]));
            keys.push(key);
        }
        // Each image was dropped at the end of its turn of the loop; only the
        // newest entry (whose image is dropped too, but not yet swept) remains.
        assert_eq!(cache.0.len(), 1, "entries of freed images were kept");
    }

    #[test]
    fn an_appended_turn_is_not_a_prefix_change() {
        let tools = vec![json!({"name": "read"})];
        let prev = RequestFingerprint::of("sys", &tools, &[ChatMessage::user("a")]);
        let next = RequestFingerprint::of("sys", &tools, &[ChatMessage::user("a"), ChatMessage::user("b")]);
        assert_eq!(next.change_since(&prev), None);
    }

    #[test]
    fn prefix_change_names_the_changed_parts() {
        let tools = vec![json!({"name": "read"})];
        let prev = RequestFingerprint::of("sys", &tools, &[ChatMessage::user("a"), ChatMessage::user("b")]);
        let edited = RequestFingerprint::of("sys v2", &tools, &[ChatMessage::user("a"), ChatMessage::user("b")]);
        assert_eq!(edited.change_since(&prev).as_deref(), Some("system"));
        let more_tools = RequestFingerprint::of("sys", &[json!({"name": "read"}), json!({"name": "shell"})], &[ChatMessage::user("a"), ChatMessage::user("b")]);
        assert_eq!(more_tools.change_since(&prev).as_deref(), Some("tools"));
        let rewritten = RequestFingerprint::of("sys", &tools, &[ChatMessage::user("a"), ChatMessage::user("B"), ChatMessage::user("c")]);
        assert_eq!(rewritten.change_since(&prev).as_deref(), Some("messages@1"));
    }

    /// Production: ~55% of runs reported `request_prefix_changed` at a
    /// message the provider sent byte for byte the same. The fingerprint
    /// hashed the message's internal bookkeeping (its row id, once saved;
    /// usage and timings in `extra`; the agent name), none of which is sent.
    #[test]
    fn bookkeeping_that_is_not_sent_is_not_a_prefix_change() {
        let tools = vec![json!({"name": "read"})];
        let mut reply = AssistantMessage { content: Some("done".into()), tool_calls: Some(vec![ToolCall::new("c1", "read", "{}")]), ..Default::default() };
        let fresh = vec![ChatMessage::user("a"), ChatMessage::Assistant(reply.clone())];
        reply.meta.db_id = Some("01a2".into());
        reply.meta.extra = Some(serde_json::Map::from_iter([("usage".to_string(), json!({"input": 10}))]));
        reply.agent_name = Some("lead".into());
        reply.agent_id = Some("a-1".into());
        let saved = vec![ChatMessage::user("a"), ChatMessage::Assistant(reply.clone()), ChatMessage::user("b")];
        let prev = RequestFingerprint::of("sys", &tools, &fresh);
        assert_eq!(RequestFingerprint::of("sys", &tools, &saved).change_since(&prev), None);

        // What is sent still counts.
        reply.tool_calls = Some(vec![ToolCall::new("c1", "read", r#"{"path":"x"}"#)]);
        let edited = vec![ChatMessage::user("a"), ChatMessage::Assistant(reply)];
        assert_eq!(RequestFingerprint::of("sys", &tools, &edited).change_since(&prev).as_deref(), Some("messages@1"));
        let image = |data: &str| ChatMessage::User {
            content: None,
            parts: Some(vec![ContentBlock::ImageData { data: data.into(), media_type: "image/png".into() }]),
            meta: Default::default(),
        };
        let a = RequestFingerprint::of("sys", &tools, &[image("AAAA")]);
        assert_eq!(RequestFingerprint::of("sys", &tools, &[image("AAAB")]).change_since(&a).as_deref(), Some("messages@0"));
    }
}
