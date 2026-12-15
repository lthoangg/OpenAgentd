//! How a thinking level becomes the Messages API's `thinking` and
//! `output_config` fields: adaptive thinking, token budgets for the models
//! that predate it, and each model's off switch; and which conversations
//! carry a thinking block the API already refused as stale.

use super::{model_name, DEFAULT_MAX_OUTPUT_TOKENS};
use crate::registry::get_model_thinking_levels;
use crate::types::{kw_str, Kwargs};
use serde_json::{json, Map, Value};
use std::collections::{HashSet, VecDeque};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::{Mutex, OnceLock};

/// How many refused thinking blocks are remembered, oldest forgotten first.
const REFUSED_MAX: usize = 4096;

/// Hashes of the thinking-block signatures sent in requests the API refused
/// as bound to another prefix. Such a block stays in its conversation's
/// history until compaction, so every later call would be refused and
/// retried again.
fn refused() -> &'static Mutex<(HashSet<u64>, VecDeque<u64>)> {
    static R: OnceLock<Mutex<(HashSet<u64>, VecDeque<u64>)>> = OnceLock::new();
    R.get_or_init(Default::default)
}

/// The signature hashes of the thinking blocks in a request's `messages`.
fn signatures(messages: &Value) -> impl Iterator<Item = u64> + '_ {
    messages
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| m["content"].as_array())
        .flatten()
        .filter(|b| b["type"] == "thinking")
        .filter_map(|b| b["signature"].as_str().filter(|s| !s.is_empty()))
        .map(|s| {
            let mut h = DefaultHasher::new();
            s.hash(&mut h);
            h.finish()
        })
}

/// Remember the thinking blocks of a request the API refused as stale.
pub(super) fn remember_refused(messages: &Value) {
    let mut r = refused().lock().unwrap();
    let (set, order) = &mut *r;
    for h in signatures(messages) {
        if set.insert(h) {
            order.push_back(h);
        }
    }
    while order.len() > REFUSED_MAX {
        if let Some(old) = order.pop_front() {
            set.remove(&old);
        }
    }
}

/// Whether `messages` replays a thinking block the API refused before: its
/// conversation asks for `"drop_block"` up front, as the refusal allowed,
/// instead of paying a refused call each time.
pub(super) fn replays_refused(messages: &Value) -> bool {
    let r = refused().lock().unwrap();
    !r.0.is_empty() && signatures(messages).any(|h| r.0.contains(&h))
}

/// Claude 4.x models from before adaptive thinking, by id prefix (with
/// Claude 3 and the minor-less Claude 4 ids below). Only shrinks.
const LEGACY_BUDGET_MODELS: [&str; 6] = ["claude-opus-4-5", "claude-sonnet-4-5", "claude-haiku-4-5", "claude-opus-4-1", "claude-opus-4-0", "claude-sonnet-4-0"];

/// Models from before adaptive thinking, which take a `budget_tokens` budget
/// instead. Every other model gets adaptive thinking, so a new release works
/// without a code change. Matches the dated, Bedrock (`us.anthropic.…-v1:0`)
/// and Vertex (`…@20250514`) forms of an id.
fn uses_budget_thinking(model: &str) -> bool {
    let l = model.to_lowercase();
    let Some(n) = l.find("claude-").map(|i| &l[i..]) else {
        return false;
    };
    if n.starts_with("claude-3") {
        return true;
    }
    if LEGACY_BUDGET_MODELS.iter().any(|p| n.starts_with(p)) {
        return true;
    }
    // The first Claude 4 ids carry no minor version: `claude-sonnet-4`,
    // `claude-sonnet-4-20250514`, `claude-sonnet-4@20250514`. A minor
    // version (`claude-sonnet-4-6`) is a later model.
    ["claude-opus-4", "claude-sonnet-4"].iter().any(|p| {
        n.strip_prefix(p).is_some_and(|rest| {
            let date = rest.strip_prefix('-').or_else(|| rest.strip_prefix('@'));
            rest.is_empty() || date.is_some_and(|d| d.len() >= 8 && d.bytes().take(8).all(|b| b.is_ascii_digit()))
        })
    })
}

fn thinking_budget(level: &str, max_tokens: i64) -> i64 {
    let ratio = match level {
        "low" => 0.25,
        "medium" => 0.4,
        "high" => 0.6,
        "xhigh" => 0.75,
        "max" => 0.8,
        _ => 0.4,
    };
    let budget = (max_tokens as f64 * ratio) as i64;
    1024.max(budget.min(max_tokens - 1))
}

/// Whether `n` (a lowercased id from `claude-` on) is `base` itself: the bare
/// id, or one with a date, a Bedrock (`-v1:0`) or a Vertex (`@…`) suffix, but
/// not a later minor version (`claude-sonnet-5` is not `claude-sonnet-5-5`).
fn is_model(n: &str, base: &str) -> bool {
    let Some(rest) = n.strip_prefix(base) else {
        return false;
    };
    if rest.is_empty() || rest.starts_with('@') {
        return true;
    }
    let Some(rest) = rest.strip_prefix('-') else {
        return false;
    };
    let segment = rest.split(['-', ':', '@']).next().unwrap_or("");
    !(1..=2).contains(&segment.len()) || !segment.bytes().all(|b| b.is_ascii_digit())
}

/// What a "none" thinking level sends. models.dev decides when it lists the
/// model's thinking; otherwise new Claude models get the default, so a release
/// models.dev does not list yet works, and older models are the exceptions.
enum ThinkingOff {
    /// Thinks only when asked (Claude before 5), or not a Claude id: send nothing.
    Omit,
    /// Sonnet 5, Opus 5 and Haiku 5.
    Disabled,
    /// Sonnet 5.5 rejects `disabled`.
    BetweenTools,
    /// The default. Some new models cannot turn thinking off (Opus 5.5, Fable
    /// and Mythos reject both switches), but every adaptive model takes low effort.
    LowEffort,
}

/// Claude before 5, which thinks only when asked: version-first ids
/// (`claude-2.1`, `claude-3-5-sonnet-…`) and family-first ids with a major
/// version below 5 (`claude-sonnet-4-6`, `claude-instant-1-2`).
fn thinks_only_when_asked(n: &str) -> bool {
    let mut parts = n.split(['-', '@', ':', '.']).skip(1);
    let Some(first) = parts.next() else {
        return false;
    };
    if first.starts_with(|c: char| c.is_ascii_digit()) {
        return true;
    }
    parts.next().and_then(|major| major.parse::<u32>().ok()).is_some_and(|major| major < 5)
}

/// `levels`: the model's thinking levels from models.dev (and the user's
/// registry overlay), empty when it lists none. `none` among them means the
/// model can turn thinking off.
fn thinking_off(model: &str, levels: &[String]) -> ThinkingOff {
    let l = model.to_lowercase();
    let Some(n) = l.find("claude-").map(|i| &l[i..]) else {
        return ThinkingOff::Omit;
    };
    // models.dev records whether thinking turns off, not which switch does it.
    if is_model(n, "claude-sonnet-5-5") {
        ThinkingOff::BetweenTools
    } else if !levels.is_empty() {
        if levels.iter().any(|l| l == "none") {
            ThinkingOff::Disabled
        } else {
            ThinkingOff::LowEffort
        }
    } else if thinks_only_when_asked(n) {
        ThinkingOff::Omit
    } else if is_model(n, "claude-sonnet-5") || is_model(n, "claude-opus-5") || n.starts_with("claude-haiku-5") {
        ThinkingOff::Disabled
    } else {
        ThinkingOff::LowEffort
    }
}

fn apply_thinking_off(model: &str, levels: &[String], payload: &mut Map<String, Value>) {
    match thinking_off(model, levels) {
        ThinkingOff::Omit => {}
        ThinkingOff::Disabled => {
            payload.insert("thinking".into(), json!({"type": "disabled"}));
        }
        ThinkingOff::BetweenTools => {
            payload.insert("thinking".into(), json!({"type": "between_tools"}));
        }
        ThinkingOff::LowEffort => {
            payload.insert("output_config".into(), json!({"effort": "low"}));
        }
    }
}

/// Sets the request's thinking fields for the `thinking_level` in `kw`;
/// returns whether thinking is on.
pub(super) fn apply_thinking(model: &str, kw: &Kwargs, payload: &mut Map<String, Value>) -> bool {
    let level = kw_str(kw, "thinking_level").unwrap_or("").to_lowercase();
    if level.is_empty() {
        return false;
    }
    let n = model_name(model);
    if level == "none" || level == "off" {
        // Models that think by default must be told, or a small `max_tokens`
        // (a 64-token title) is all spent thinking and the reply comes back empty.
        apply_thinking_off(model, &get_model_thinking_levels(Some(&n)), payload);
        return false;
    }
    if !uses_budget_thinking(model) {
        payload.insert("thinking".into(), json!({"type": "adaptive", "display": "summarized"}));
        payload.insert("output_config".into(), json!({"effort": level}));
        return true;
    }
    let max_tokens = payload["max_tokens"].as_i64().unwrap_or(DEFAULT_MAX_OUTPUT_TOKENS);
    payload.insert("thinking".into(), json!({"type": "enabled", "budget_tokens": thinking_budget(&level, max_tokens), "display": "summarized"}));
    if n.starts_with("claude-opus-4-5") {
        payload.insert("output_config".into(), json!({"effort": level}));
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::anthropic::{AnthropicProvider, ANTHROPIC_API_BASE};
    use crate::types::{AssistantMessage, ChatMessage};

    /// After the API refused a conversation's stale thinking block, the next
    /// call of that conversation asks for `"drop_block"` up front instead of
    /// being refused and retried again; another conversation still asks for
    /// the refusal.
    #[test]
    fn a_conversation_with_a_refused_block_drops_it_up_front() {
        let kw: Kwargs = [("thinking_level".to_string(), json!("high"))].into_iter().collect();
        let p = AnthropicProvider::new("k", "claude-opus-5-5", ANTHROPIC_API_BASE, Kwargs::new()).unwrap();
        let turn = |sig: &str| {
            let a = AssistantMessage { content: Some("ok".into()), reasoning_content: Some("hm".into()), reasoning_signature: Some(sig.into()), ..Default::default() };
            vec![ChatMessage::user("hi"), ChatMessage::Assistant(a), ChatMessage::user("next")]
        };
        let behavior = |msgs: &[ChatMessage]| p.payload(msgs, None, &kw)["thinking"]["block_binding"]["prefix_mismatch_behavior"].clone();
        let refused = turn("sig-refused-by-test");
        assert_eq!(behavior(&refused), "error");
        remember_refused(&p.payload(&refused, None, &kw)["messages"]);
        let mut later = refused.clone();
        later.extend([ChatMessage::assistant("more"), ChatMessage::user("again")]);
        assert_eq!(behavior(&later), "drop_block");
        assert_eq!(behavior(&turn("sig-of-another-conversation")), "error");
    }

    #[test]
    fn thinking_budget_matches_v2() {
        assert_eq!(thinking_budget("low", 32000), 8000);
        assert_eq!(thinking_budget("high", 1000), 1024);
    }

    /// Adaptive thinking is the default, so a new model works without a code
    /// change; only the older models that predate it get a token budget.
    #[test]
    fn thinking_is_adaptive_unless_the_model_predates_it() {
        let kw: Kwargs = [("thinking_level".to_string(), json!("high"))].into_iter().collect();
        let thinking_type = |model: &str| {
            let mut p = Map::new();
            p.insert("max_tokens".into(), json!(32000));
            assert!(apply_thinking(model, &kw, &mut p), "{model}");
            p["thinking"]["type"].as_str().unwrap().to_string()
        };
        for model in ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-4-6", "claude-sonnet-4-6", "claude-nova-7", "anthropic.claude-haiku-5-5"] {
            assert_eq!(thinking_type(model), "adaptive", "{model}");
        }
        for model in [
            "claude-3-7-sonnet-20250219",
            "claude-sonnet-4-20250514",
            "claude-sonnet-4-0",
            "claude-opus-4-20250514",
            "claude-opus-4-1",
            "claude-opus-4-5",
            "claude-sonnet-4-5-20250929",
            "claude-haiku-4-5",
            "anthropic.claude-sonnet-4-20250514-v1:0",
            "us.anthropic.claude-opus-4-1-20250805-v1:0",
            "claude-sonnet-4@20250514",
        ] {
            assert_eq!(thinking_type(model), "enabled", "{model}");
        }
    }

    #[test]
    fn thinking_none_disables_thinking_on_models_that_think_by_default() {
        for model in ["claude-haiku-5-5", "claude-sonnet-5", "claude-sonnet-5-20260101", "anthropic.claude-haiku-5-5", "claude-opus-5", "us.anthropic.claude-opus-5-v1:0"] {
            let mut p = Map::new();
            apply_thinking_off(model, &[], &mut p);
            assert_eq!(p.get("thinking"), Some(&json!({"type": "disabled"})), "{model}");
        }
    }

    /// Sonnet 5.5 rejects `disabled` with a 400; its off switch is
    /// `between_tools`, which takes no other field.
    #[test]
    fn thinking_none_on_sonnet_5_5_sends_between_tools() {
        for model in ["claude-sonnet-5-5", "claude-sonnet-5-5-20261101", "anthropic.claude-sonnet-5-5", "us.anthropic.claude-sonnet-5-5-v1:0", "claude-sonnet-5-5@20261101"] {
            let mut p = Map::new();
            apply_thinking_off(model, &[], &mut p);
            assert_eq!(p.get("thinking"), Some(&json!({"type": "between_tools"})), "{model}");
            assert_eq!(p.get("output_config"), None, "{model}");
        }
    }

    /// A new Claude model that models.dev does not list yet gets no
    /// `thinking` field and low effort, which every adaptive model accepts,
    /// so a small `max_tokens` is not all spent thinking.
    #[test]
    fn thinking_none_on_new_claude_models_asks_for_low_effort() {
        for model in [
            "claude-opus-5-5",
            "claude-fable-5-2",
            "claude-mythos-5",
            "claude-mythos-preview",
            "claude-sonnet-5-6",
            "claude-haiku-6",
            "claude-opus-7-20280101",
            "us.anthropic.claude-nova-6-1-v1:0",
        ] {
            let mut p = Map::new();
            apply_thinking_off(model, &[], &mut p);
            assert_eq!(p.get("thinking"), None, "{model}");
            assert_eq!(p.get("output_config"), Some(&json!({"effort": "low"})), "{model}");
        }
    }

    /// Without models.dev data, Claude models before 5 think only when asked,
    /// and ids that are not Claude's may be another vendor's model on this
    /// wire: both are left alone.
    #[test]
    fn thinking_none_leaves_older_and_non_claude_models_alone() {
        for model in [
            "claude-opus-4-8",
            "claude-sonnet-4-6",
            "claude-haiku-4-5",
            "claude-sonnet-4-20250514",
            "claude-3-5-sonnet-20241022",
            "claude-3-opus@20240229",
            "claude-2.1",
            "claude-instant-1-2",
            "glm-5",
            "stub",
        ] {
            let mut p = Map::new();
            apply_thinking_off(model, &[], &mut p);
            assert!(p.is_empty(), "{model}: {p:?}");
        }
        let kw: Kwargs = [("thinking_level".to_string(), json!("none"))].into_iter().collect();
        let mut p = Map::new();
        assert!(!apply_thinking("glm-5", &kw, &mut p));
        assert!(p.is_empty(), "{p:?}");
    }

    /// When models.dev lists a Claude model's thinking, it decides over the
    /// name: `none` among its levels means `disabled` turns thinking off, and
    /// a model without it cannot turn thinking off, so it gets low effort.
    #[test]
    fn thinking_none_follows_models_dev_when_it_lists_the_model() {
        let levels = |l: &[&str]| l.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let off = |model: &str, l: &[&str]| {
            let mut p = Map::new();
            apply_thinking_off(model, &levels(l), &mut p);
            p
        };
        assert_eq!(off("claude-opus-6", &["none", "low", "high"]).get("thinking"), Some(&json!({"type": "disabled"})));
        assert_eq!(off("claude-sonnet-4-6", &["none", "low", "medium", "high", "max"]).get("thinking"), Some(&json!({"type": "disabled"})));
        let no_toggle = off("claude-haiku-5-5", &["low", "high"]);
        assert_eq!((no_toggle.get("thinking"), no_toggle.get("output_config")), (None, Some(&json!({"effort": "low"}))));
        // models.dev lists Sonnet 5.5 as unable to turn thinking off; its own
        // switch, which it does not record, still applies.
        assert_eq!(off("claude-sonnet-5-5", &["low", "medium", "high", "xhigh", "max"]).get("thinking"), Some(&json!({"type": "between_tools"})));
    }
}
