//! Sending only what a conversation added since its last call.
//!
//! An endpoint whose model list says `continue_body` can keep the start of a
//! request body in memory for a while. A call asks it to
//! (`x-openagentd-keep: N`, the first N bytes of the whole body); a later call
//! names those bytes by their SHA-256 (`x-openagentd-base`) and sends only
//! what follows them. The endpoint joins the two and reads the result as any
//! other body. `409 base_missing` says it no longer has the bytes, which is
//! routine: the call is sent again, whole.
//!
//! What makes this safe for undo, redo, edits, forks and compaction is that
//! nothing here knows about them. A call continues only when **its own**
//! first N bytes hash to the remembered value, so the joined body is always,
//! byte for byte, the body that would have been sent whole.
//!
//! Only N and the hash are remembered, in memory, per account and session.
//! Never the text.

use indexmap::IndexMap;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::sync::{LazyLock, Mutex};

/// The most the endpoint keeps for one account. A longer start is not
/// offered: every later call would only learn that it was not kept.
const KEEP_LIMIT: usize = 16 * 1024 * 1024;

/// Sessions remembered at once; the least recently used leaves first.
const SESSIONS: usize = 256;

/// A request body, serialised once. `messages` is its last field, so what
/// stays the same between calls (the tools above all) is in the kept part,
/// which ends with the last message: everything but the closing `]}`.
pub(super) struct Body {
    bytes: Vec<u8>,
    end: usize,
}

impl Body {
    pub(super) fn new(mut request: Value) -> Self {
        let mut tail = 0;
        if let Some(fields) = request.as_object_mut().filter(|r| r.get("messages").and_then(Value::as_array).is_some_and(|m| !m.is_empty())) {
            let messages = fields.shift_remove("messages").unwrap_or_default();
            fields.insert("messages".into(), messages);
            tail = "]}".len();
        }
        let bytes = request.to_string().into_bytes();
        Self { end: bytes.len() - tail, bytes }
    }

    pub(super) fn whole(&self) -> &[u8] {
        &self.bytes
    }
}

/// The first `end` bytes of a body.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Start {
    end: usize,
    hash: [u8; 32],
}

/// (account, session) → what the endpoint was last asked to keep.
static KEPT: LazyLock<Mutex<IndexMap<(String, String), Start>>> = LazyLock::new(Default::default);

pub(super) fn forget_all() {
    KEPT.lock().expect("kept lock").clear();
}

/// One body as the next call of its session.
pub(super) struct Thread {
    key: (String, String),
    /// The remembered start, when this body begins with it.
    base: Option<Start>,
    start: Start,
}

impl Thread {
    /// `None` for a body the endpoint would not keep.
    pub(super) fn new(account: String, session: &str, body: &Body) -> Option<Self> {
        if body.end > KEEP_LIMIT {
            return None;
        }
        let key = (account, session.to_string());
        let kept = KEPT.lock().expect("kept lock").get(&key).copied().filter(|k| k.end <= body.end);
        // One pass over the body gives both hashes.
        let mut hash = Sha256::new();
        let base_end = kept.map_or(0, |k| k.end);
        hash.update(&body.bytes[..base_end]);
        let base = kept.filter(|k| k.hash[..] == hash.clone().finalize()[..]);
        hash.update(&body.bytes[base_end..body.end]);
        Some(Self { key, base, start: Start { end: body.end, hash: hash.finalize().into() } })
    }

    /// The kept bytes' name and the bytes after them, when this body goes on
    /// from what the endpoint kept.
    pub(super) fn continued<'b>(&self, body: &'b Body) -> Option<(String, &'b [u8])> {
        self.base.map(|b| (hex::encode(b.hash), &body.bytes[b.end..]))
    }

    /// The header that asks the endpoint to keep this body's start.
    pub(super) fn keep(&self) -> (&'static str, String) {
        ("x-openagentd-keep", self.start.end.to_string())
    }

    /// The endpoint accepted this body: it holds its start now.
    pub(super) fn remember(&self) {
        let mut kept = KEPT.lock().expect("kept lock");
        kept.shift_remove(&self.key);
        if kept.len() >= SESSIONS {
            kept.shift_remove_index(0);
        }
        kept.insert(self.key.clone(), self.start);
    }

    pub(super) fn forget(&self) {
        KEPT.lock().expect("kept lock").shift_remove(&self.key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn body(messages: &[&str]) -> Body {
        let messages: Vec<Value> = messages.iter().map(|m| json!({"role": "user", "content": m})).collect();
        Body::new(json!({"model": "m", "messages": messages, "tools": [{"name": "t"}], "stream": true}))
    }

    fn thread(session: &str, b: &Body) -> Thread {
        Thread::new("acct".into(), session, b).unwrap()
    }

    #[test]
    fn the_kept_part_ends_with_the_last_message_and_holds_everything_stable() {
        let b = body(&["one", "h\u{e9} \u{2028} \u{1f600}"]);
        let kept = std::str::from_utf8(&b.bytes[..b.end]).unwrap();
        assert!(kept.starts_with(r#"{"model":"m","tools":[{"name":"t"}],"stream":true,"messages":["#), "{kept}");
        assert!(kept.ends_with('}'));
        assert_eq!(&b.bytes[b.end..], b"]}");
        assert_eq!(serde_json::from_slice::<Value>(b.whole()).unwrap()["messages"][1]["content"], "h\u{e9} \u{2028} \u{1f600}");
        let next = body(&["one", "h\u{e9} \u{2028} \u{1f600}", "two"]);
        assert_eq!(b.bytes[..b.end], next.bytes[..b.end], "a longer chat begins with the same bytes");
    }

    #[test]
    fn a_body_without_messages_is_left_whole() {
        assert_eq!(Body::new(json!({"model": "m", "messages": [], "stream": true})).whole(), br#"{"model":"m","messages":[],"stream":true}"#);
    }

    #[test]
    fn only_a_body_that_begins_with_the_kept_bytes_goes_on_from_them() {
        let first = body(&["one", "two"]);
        assert!(thread("s", &first).continued(&first).is_none(), "nothing is kept yet");
        thread("s", &first).remember();
        let longer = body(&["one", "two", "three"]);
        let (base, rest) = thread("s", &longer).continued(&longer).unwrap();
        assert_eq!(base, hex::encode(Sha256::digest(&first.bytes[..first.end])));
        assert_eq!([&first.bytes[..first.end], rest].concat(), longer.bytes);
        for other in [body(&["one"]), body(&["one", "tw0"]), body(&["one", "changed", "three"]), body(&["one", "two!", "three"])] {
            assert!(thread("s", &other).continued(&other).is_none());
        }
        assert!(thread("another", &longer).continued(&longer).is_none());
        assert!(Thread::new("other".into(), "s", &longer).unwrap().continued(&longer).is_none());
        thread("s", &first).forget();
        assert!(thread("s", &longer).continued(&longer).is_none());
    }

    #[test]
    fn a_start_over_the_limit_is_not_offered_and_the_map_is_bounded() {
        let big = "x".repeat(KEEP_LIMIT);
        assert!(Thread::new("acct".into(), "s", &body(&[&big])).is_none());
        let b = body(&["one"]);
        for i in 0..SESSIONS + 10 {
            thread(&format!("s{i}"), &b).remember();
        }
        assert_eq!(KEPT.lock().unwrap().len(), SESSIONS);
        assert!(thread("s0", &b).base.is_none() && thread(&format!("s{}", SESSIONS + 9), &b).base.is_some());
    }
}
