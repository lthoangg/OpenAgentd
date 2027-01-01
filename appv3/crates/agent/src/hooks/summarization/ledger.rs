//! The session log: failing calls, saved outputs and changed files, read off
//! the messages that compaction is about to remove, in a pinned note just
//! before the summary.
//!
//! After compaction the agent loses its tool history, and models do not call
//! a recall tool on their own, so the runtime puts these facts in context
//! itself. [`build`] folds messages into a [`Record`], kept in the note's
//! `extra` for the next compaction; [`render`] writes it as at most
//! [`BUDGET`] bytes.

use crate::hooks::AgentState;
use appv3_providers::{ChatMessage, MessageMeta};
use appv3_tools::patch::parse_patch;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashMap;

/// `extra` key of the note; its value is the [`Record`].
pub const KEY: &str = "session_log";
/// Largest rendered note, in UTF-8 bytes.
pub const BUDGET: usize = 2048;
/// Entries kept per list in a [`Record`]; the oldest are dropped.
const MAX_ENTRIES: usize = 200;
const FAILING_CHARS: usize = 160;
const LABEL_CHARS: usize = 120;

const OPEN: &str = "<session_log>\n";
const INTRO: &str = "Recorded by the runtime before this summary. Open a saved output with read (offset/limit).\n";
const CLOSE: &str = "</session_log>";

/// A call whose latest result failed.
#[derive(Serialize, Deserialize, Default, Clone, PartialEq, Debug)]
#[serde(default)]
pub struct Failure {
    pub tool: String,
    pub key: String,
}

/// A file that holds the full output of a call.
#[derive(Serialize, Deserialize, Default, Clone, PartialEq, Debug)]
#[serde(default)]
pub struct Saved {
    pub path: String,
    pub tool: String,
    pub label: String,
}

/// A file a `patch` call changed, and how many times.
#[derive(Serialize, Deserialize, Default, Clone, PartialEq, Debug)]
#[serde(default)]
pub struct Changed {
    pub path: String,
    pub edits: u32,
}

/// The three lists, each oldest first.
#[derive(Serialize, Deserialize, Default, Clone, PartialEq, Debug)]
#[serde(default)]
pub struct Record {
    pub failing: Vec<Failure>,
    pub saved: Vec<Saved>,
    pub changed: Vec<Changed>,
}

/// One line of text: control characters become spaces, then at most `max` chars.
fn clip(s: &str, max: usize) -> String {
    s.trim().chars().take(max).map(|c| if c.is_control() { ' ' } else { c }).collect()
}

/// The first of `names` that is a string in the JSON arguments.
fn arg<'a>(args: &'a Value, names: &[&str]) -> Option<&'a str> {
    names.iter().find_map(|n| args.get(*n).and_then(Value::as_str))
}

/// What identifies a call: the command of `shell`, else the raw arguments.
fn call_key(tool: &str, raw: &str) -> String {
    let command = (tool == "shell").then(|| serde_json::from_str::<Value>(raw).ok()).flatten().and_then(|a| arg(&a, &["command", "cmd"]).map(str::to_owned));
    clip(command.as_deref().unwrap_or(raw), FAILING_CHARS)
}

/// What a saved output was made by: the command, url or description.
fn call_label(tool: &str, raw: &str) -> String {
    let names: &[&str] = match tool {
        "shell" => &["command", "cmd"],
        "web" => &["url", "uri", "link"],
        "script" => &["description"],
        _ => &[],
    };
    let args = serde_json::from_str::<Value>(raw).unwrap_or(Value::Null);
    clip(arg(&args, names).unwrap_or(raw), LABEL_CHARS)
}

fn push_unique<T>(list: &mut Vec<T>, item: T, same: impl Fn(&T) -> bool) {
    list.retain(|e| !same(e));
    list.push(item);
}

fn touch(changed: &mut Vec<Changed>, path: &str, moved_from: Option<&str>) {
    // A move keeps the edit count of the old path.
    let mut edits = moved_from.and_then(|from| changed.iter().position(|c| c.path == from)).map_or(0, |i| changed.remove(i).edits);
    if let Some(i) = changed.iter().position(|c| c.path == path) {
        edits = edits.max(changed.remove(i).edits);
    }
    changed.push(Changed { path: path.to_string(), edits: edits.saturating_add(1) });
}

fn record_patch(changed: &mut Vec<Changed>, raw: &str) {
    let Ok(args) = serde_json::from_str::<Value>(raw) else { return };
    let Some(text) = arg(&args, &["patch_text", "patch", "text", "content", "diff"]) else { return };
    let Ok(files) = parse_patch(text) else { return };
    for f in files {
        match &f.move_to {
            Some(to) => touch(changed, to, Some(&f.path)),
            None => touch(changed, &f.path, None),
        }
    }
}

/// Fold `messages` (newer than `prior`) into a record.
pub fn build(prior: Option<Record>, messages: &[ChatMessage]) -> Record {
    let mut r = prior.unwrap_or_default();
    // Call id -> (tool name, raw arguments).
    let mut calls: HashMap<&str, (&str, &str)> = HashMap::new();
    for m in messages {
        match m {
            ChatMessage::Assistant(a) => {
                for tc in a.tool_calls.iter().flatten() {
                    calls.insert(&tc.id, (&tc.function.name, &tc.function.arguments));
                }
            }
            ChatMessage::Tool { content: Some(text), tool_call_id, name, .. } => {
                let (tool, raw) = calls.get(tool_call_id.as_str()).copied().unwrap_or((name.as_deref().unwrap_or(""), ""));
                let failed = crate::hooks::lsp::is_failed_row(m);
                let key = call_key(tool, raw);
                r.failing.retain(|f| !(f.tool == tool && f.key == key));
                if failed {
                    r.failing.push(Failure { tool: tool.to_string(), key });
                }
                if let Some(path) = crate::hooks::basic::offloaded_path(text).or_else(|| appv3_tools::shell::spill_path(text)) {
                    let saved = Saved { path: path.to_string(), tool: tool.to_string(), label: call_label(tool, raw) };
                    push_unique(&mut r.saved, saved, |s| s.path == path);
                }
                if tool == "patch" && !failed {
                    record_patch(&mut r.changed, raw);
                }
            }
            _ => {}
        }
    }
    cap(&mut r.failing);
    cap(&mut r.saved);
    cap(&mut r.changed);
    r
}

fn cap<T>(list: &mut Vec<T>) {
    if list.len() > MAX_ENTRIES {
        list.drain(..list.len() - MAX_ENTRIES);
    }
}

/// The log after summarising `to_summarise` (indices into `messages`): the
/// record of the newest earlier log note among them, plus their tool calls.
pub(super) fn of_summarised(messages: &[ChatMessage], to_summarise: &[usize]) -> Record {
    let prior = to_summarise.iter().rev().find_map(|&i| messages[i].meta().extra.as_ref()?.get(KEY).cloned()).and_then(|v| serde_json::from_value(v).ok());
    let summarised: Vec<ChatMessage> = to_summarise.iter().map(|&i| messages[i].clone()).collect();
    build(prior, &summarised)
}

/// Put the log in a pinned note just before the summary at `summary_at`.
/// Nothing when it is empty.
pub(super) fn carry(state: &mut AgentState, summary_at: usize, record: Record) {
    let Some(text) = render(&record) else {
        return;
    };
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert(KEY.into(), serde_json::to_value(&record).unwrap_or(Value::Null));
    let meta = MessageMeta { kind: appv3_db::kind::NOTE.into(), pinned: true, extra: Some(extra), ..Default::default() };
    state.messages.insert(summary_at, ChatMessage::User { content: Some(text), parts: None, meta });
}

/// `- (+N more)`, the line that ends a section with dropped entries.
fn more_line(n: usize) -> String {
    format!("- (+{n} more)\n")
}

/// Append one section to `out`: each line, newest first, that still fits in
/// `avail` bytes, then a `(+N more)` line for the rest. Returns the bytes used;
/// nothing is written when not even one line fits with the header.
fn section(out: &mut String, title: &str, lines: &[String], avail: usize) -> usize {
    let header = format!("{title}\n");
    let mut used = header.len();
    let mut body = String::new();
    let mut kept = 0;
    for (i, line) in lines.iter().enumerate() {
        // Lines not kept so far, and those still to come, may all end up in the "more" line.
        let unsure = i - kept + (lines.len() - i - 1);
        let reserve = if unsure == 0 { 0 } else { more_line(unsure).len() };
        if used + line.len() + reserve > avail {
            continue;
        }
        body.push_str(line);
        used += line.len();
        kept += 1;
    }
    if kept == 0 {
        return 0;
    }
    if kept < lines.len() {
        let more = more_line(lines.len() - kept);
        used += more.len();
        body.push_str(&more);
    }
    out.push_str(&header);
    out.push_str(&body);
    used
}

/// The note for the model, or `None` when the record is empty.
pub fn render(r: &Record) -> Option<String> {
    let failing: Vec<String> = r.failing.iter().rev().map(|f| format!("- {}: {}\n", f.tool, clip(&f.key, FAILING_CHARS))).collect();
    let saved: Vec<String> = r.saved.iter().rev().map(|s| format!("- {} — {}: {}\n", clip(&s.path, usize::MAX), s.tool, clip(&s.label, LABEL_CHARS))).collect();
    let changed: Vec<String> = r.changed.iter().rev().map(|c| format!("- {} ({} {})\n", clip(&c.path, usize::MAX), c.edits, if c.edits == 1 { "edit" } else { "edits" })).collect();
    if failing.is_empty() && saved.is_empty() && changed.is_empty() {
        return None;
    }
    let mut out = String::from(OPEN);
    out.push_str(INTRO);
    let intro_len = out.len();
    let mut avail = BUDGET.saturating_sub(out.len() + CLOSE.len());
    for (title, lines) in [("Failing", &failing), ("Saved output", &saved), ("Changed files", &changed)] {
        avail -= section(&mut out, title, lines, avail);
    }
    if out.len() == intro_len {
        return None;
    }
    out.push_str(CLOSE);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_providers::{AssistantMessage, FunctionCall, ToolCall};
    use serde_json::json;

    fn call(id: &str, name: &str, args: Value) -> ChatMessage {
        ChatMessage::Assistant(AssistantMessage {
            tool_calls: Some(vec![ToolCall {
                id: id.into(),
                kind: "function".into(),
                function: FunctionCall { name: name.into(), arguments: args.to_string(), thought: None, thought_signature: None },
            }]),
            ..Default::default()
        })
    }

    fn result(id: &str, text: &str) -> ChatMessage {
        ChatMessage::tool(id, None, text)
    }

    fn shell(id: &str, command: &str, out: &str) -> [ChatMessage; 2] {
        [call(id, "shell", json!({"command": command})), result(id, out)]
    }

    fn patch(id: &str, text: &str, out: &str) -> [ChatMessage; 2] {
        [call(id, "patch", json!({"patch_text": text})), result(id, out)]
    }

    fn update(path: &str) -> String {
        format!("*** Begin Patch\n*** Update File: {path}\n@@\n-a\n+b\n*** End Patch")
    }

    const FAIL: &str = "[Failed — exit code 1]\n\nboom";
    const OK: &str = "[Succeeded]\n\nfine";

    fn flat(parts: Vec<[ChatMessage; 2]>) -> Vec<ChatMessage> {
        parts.into_iter().flatten().collect()
    }

    #[test]
    fn a_failure_then_a_success_with_the_same_key_is_not_listed() {
        let r = build(None, &flat(vec![shell("1", "cargo test", FAIL), shell("2", "  cargo test ", OK)]));
        assert!(r.failing.is_empty());
        assert_eq!(render(&r), None);
    }

    #[test]
    fn a_failure_alone_is_listed() {
        let r = build(None, &shell("1", "cargo test", FAIL));
        assert_eq!(r.failing, vec![Failure { tool: "shell".into(), key: "cargo test".into() }]);
        assert!(render(&r).unwrap().contains("Failing\n- shell: cargo test\n"));
    }

    #[test]
    fn a_read_is_not_judged_by_its_text_in_the_log() {
        let recorded = |failed: bool, text: &str| {
            let mut row = result("1", text);
            row.meta_mut().extra = json!({ appv3_providers::TOOL_FAILED_KEY: failed }).as_object().cloned();
            build(None, &[call("1", "read", json!({"path": "a"})), row]).failing.len()
        };
        assert_eq!(recorded(false, ""), 0, "an empty file was read");
        assert_eq!(recorded(false, "Error: in the file"), 0);
        assert_eq!(recorded(true, "no such file"), 1, "the record says it failed, whatever its text");
        let old = [call("1", "read", json!({"path": "a"})), result("1", "Error: no such file")];
        assert_eq!(build(None, &old).failing.len(), 1, "a row from before the record is read by its text");
    }

    #[test]
    fn a_later_failure_with_the_same_key_moves_to_newest_without_a_duplicate() {
        let r = build(None, &flat(vec![shell("1", "a", FAIL), shell("2", "b", FAIL), shell("3", "a", FAIL)]));
        let keys: Vec<_> = r.failing.iter().map(|f| f.key.as_str()).collect();
        assert_eq!(keys, ["b", "a"]);
        assert!(render(&r).unwrap().contains("Failing\n- shell: a\n- shell: b\n"));
    }

    #[test]
    fn a_failure_in_the_prior_record_is_resolved_by_a_success_in_the_messages() {
        let prior = Record { failing: vec![Failure { tool: "shell".into(), key: "make".into() }, Failure { tool: "shell".into(), key: "lint".into() }], ..Default::default() };
        let r = build(Some(prior), &shell("1", "make", OK));
        assert_eq!(r.failing, vec![Failure { tool: "shell".into(), key: "lint".into() }]);
    }

    #[test]
    fn a_non_shell_failure_is_keyed_by_its_arguments() {
        let msgs = [
            call("1", "read", json!({"path": "a"})),
            result("1", "Error: no such file"),
            call("2", "read", json!({"path": "b"})),
            result("2", OK),
            call("3", "read", json!({"path": "a"})),
            result("3", OK),
        ];
        assert!(build(None, &msgs).failing.is_empty());
        let msgs = [call("1", "read", json!({"path": "a"})), result("1", "Error: no such file"), call("2", "read", json!({"path": "b"})), result("2", OK)];
        assert_eq!(build(None, &msgs).failing.len(), 1);
    }

    #[test]
    fn patch_paths_are_counted_and_a_move_replaces_the_old_path() {
        let moved = "*** Begin Patch\n*** Update File: old.rs\n*** Move to: new.rs\n@@\n-a\n+b\n*** Delete File: gone.rs\n*** End Patch";
        let r = build(None, &flat(vec![patch("1", &update("old.rs"), OK), patch("2", &update("x.rs"), OK), patch("3", &update("old.rs"), OK), patch("4", moved, OK)]));
        let got: Vec<_> = r.changed.iter().map(|c| (c.path.as_str(), c.edits)).collect();
        assert_eq!(got, [("x.rs", 1), ("new.rs", 3), ("gone.rs", 1)]);
        let text = render(&r).unwrap();
        assert!(text.contains("Changed files\n- gone.rs (1 edit)\n- new.rs (3 edits)\n- x.rs (1 edit)\n"), "{text}");
    }

    #[test]
    fn a_failed_patch_is_not_counted() {
        let r = build(None, &patch("1", &update("a.rs"), "Error: context not found"));
        assert!(r.changed.is_empty());
        assert_eq!(r.failing.len(), 1);
    }

    #[test]
    fn an_unparseable_patch_is_skipped() {
        let msgs = [call("1", "patch", json!({"patch_text": "not a patch"})), result("1", OK), call("2", "patch", json!({})), result("2", OK), result("3", OK)];
        assert!(build(None, &msgs).changed.is_empty());
        let bad_json = ChatMessage::Assistant(AssistantMessage {
            tool_calls: Some(vec![ToolCall {
                id: "4".into(),
                kind: "function".into(),
                function: FunctionCall { name: "patch".into(), arguments: "{".into(), thought: None, thought_signature: None },
            }]),
            ..Default::default()
        });
        assert!(build(None, &[bad_json, result("4", OK)]).changed.is_empty());
    }

    #[test]
    fn an_offloaded_result_lists_its_file_with_the_call_label() {
        let offloaded = "[Tool result offloaded — content saved to session artifacts]\nFile: /s/.tool_results/main/a.txt\nSize: 9 lines · 99 chars\n\nPreview (first):\nx";
        let msgs = [
            call("1", "web", json!({"url": "https://example.com/x"})),
            result("1", offloaded),
            call("2", "script", json!({"description": "count TODOs", "code": "1"})),
            result("2", &offloaded.replace("a.txt", "b.txt")),
            call("3", "grep", json!({"pattern": "x"})),
            result("3", &offloaded.replace("a.txt", "c.txt")),
        ];
        let r = build(None, &msgs);
        let got: Vec<_> = r.saved.iter().map(|s| (s.path.as_str(), s.tool.as_str(), s.label.as_str())).collect();
        assert_eq!(
            got,
            [
                ("/s/.tool_results/main/a.txt", "web", "https://example.com/x"),
                ("/s/.tool_results/main/b.txt", "script", "count TODOs"),
                ("/s/.tool_results/main/c.txt", "grep", "{\"pattern\":\"x\"}")
            ]
        );
        assert!(render(&r).unwrap().contains("Saved output\n- /s/.tool_results/main/c.txt — grep: {\"pattern\":\"x\"}\n"));
    }

    #[test]
    fn a_shell_spill_lists_its_file_and_the_failure_too() {
        let spilled = "[Failed — exit code 1]\n\n...output truncated — full output saved to /s/.tool_results/shell/ab.txt\n\ninline";
        let r = build(None, &shell("1", "cargo nextest run -p appv3-agent", spilled));
        assert_eq!(r.saved, vec![Saved { path: "/s/.tool_results/shell/ab.txt".into(), tool: "shell".into(), label: "cargo nextest run -p appv3-agent".into() }]);
        assert_eq!(r.failing.len(), 1);
        let text = render(&r).unwrap();
        assert!(text.contains("Saved output\n- /s/.tool_results/shell/ab.txt — shell: cargo nextest run -p appv3-agent\n"), "{text}");
    }

    #[test]
    fn a_saved_path_is_listed_once_at_its_newest_place() {
        let spilled = |p: &str| format!("[Succeeded]\n\n...output truncated — full output saved to {p}\n\nx");
        let r = build(None, &flat(vec![shell("1", "a", &spilled("/p/1")), shell("2", "b", &spilled("/p/2")), shell("3", "c", &spilled("/p/1"))]));
        let got: Vec<_> = r.saved.iter().map(|s| (s.path.as_str(), s.label.as_str())).collect();
        assert_eq!(got, [("/p/2", "b"), ("/p/1", "c")]);
    }

    #[test]
    fn the_render_follows_the_documented_format() {
        let spilled = "[Failed — exit code 1]\n\n...output truncated — full output saved to /abs/path.txt\n\nx";
        let mut msgs = shell("1", "cargo nextest run -p appv3-agent", spilled).to_vec();
        msgs.extend(shell("2", "cargo nextest run -p appv3-agent summarization", FAIL));
        for i in 0..3 {
            msgs.extend(patch(&format!("p{i}"), &update("appv3/crates/agent/src/hooks/summarization.rs"), OK));
        }
        let expected = "<session_log>\nRecorded by the runtime before this summary. Open a saved output with read (offset/limit).\nFailing\n- shell: cargo nextest run -p appv3-agent summarization\n- shell: cargo nextest run -p appv3-agent\nSaved output\n- /abs/path.txt — shell: cargo nextest run -p appv3-agent\nChanged files\n- appv3/crates/agent/src/hooks/summarization.rs (3 edits)\n</session_log>";
        assert_eq!(render(&build(None, &msgs)).unwrap(), expected);
    }

    #[test]
    fn ten_thousand_messages_render_within_the_budget_and_say_how_many_were_dropped() {
        let msgs: Vec<ChatMessage> = (0..5000).flat_map(|i| shell(&i.to_string(), &format!("cargo test --package crate-number-{i} --lib"), FAIL)).collect();
        assert_eq!(msgs.len(), 10_000);
        let r = build(None, &msgs);
        assert_eq!(r.failing.len(), 200, "the record is capped");
        assert_eq!(r.failing.last().unwrap().key, "cargo test --package crate-number-4999 --lib");
        let text = render(&r).unwrap();
        assert!(text.len() <= BUDGET, "{} bytes", text.len());
        assert!(text.contains("(+"), "{text}");
        assert!(text.ends_with("</session_log>"));
        assert!(text.contains("- shell: cargo test --package crate-number-4999 --lib\n"), "newest first");
    }

    #[test]
    fn non_ascii_paths_stay_within_the_budget_by_bytes() {
        let mut msgs = Vec::new();
        for i in 0..150 {
            let path = format!("/đường/dẫn/日本語/{i}/{}", "é".repeat(100));
            msgs.extend(shell(&i.to_string(), &"日".repeat(300), &format!("[Succeeded]\n\n...output truncated — full output saved to {path}\n\nx")));
            msgs.extend(patch(&format!("p{i}"), &update(&path), OK));
        }
        let text = render(&build(None, &msgs)).unwrap();
        assert!(text.len() <= BUDGET, "{} bytes", text.len());
        assert!(text.contains("(+"));
        assert!(text.lines().all(|l| l.is_empty() || !l.starts_with("- ") || l.ends_with(')') || l.contains('—') || l.contains(':')));
    }

    #[test]
    fn a_line_is_dropped_whole_never_cut() {
        let r = Record {
            saved: vec![Saved { path: "/a".into(), tool: "shell".into(), label: "x".into() }, Saved { path: "/b".repeat(1500), tool: "shell".into(), label: "y".into() }],
            ..Default::default()
        };
        let text = render(&r).unwrap();
        assert!(!text.contains("/b/b"));
        assert!(text.contains("- /a — shell: x\n"), "{text}");
    }

    #[test]
    fn a_section_whose_first_line_does_not_fit_is_left_out() {
        let r = Record { changed: vec![Changed { path: "p".repeat(3000), edits: 1 }], ..Default::default() };
        assert_eq!(render(&r), None);
        let r = Record { failing: vec![Failure { tool: "shell".into(), key: "ok".into() }], changed: r.changed, ..Default::default() };
        let text = render(&r).unwrap();
        assert!(!text.contains("Changed files") && text.contains("Failing\n- shell: ok\n"));
    }

    #[test]
    fn long_keys_labels_and_newlines_are_folded_and_cut_by_chars() {
        let r = build(None, &shell("1", &format!("echo\n{}", "é".repeat(500)), FAIL));
        let line = render(&r).unwrap().lines().find(|l| l.starts_with("- shell:")).unwrap().to_string();
        assert_eq!(line, format!("- shell: echo {}", "é".repeat(155)));
    }

    #[test]
    fn rendering_twice_gives_identical_bytes() {
        let msgs: Vec<ChatMessage> =
            (0..300).flat_map(|i| [shell(&format!("s{i}"), &format!("c{i}"), FAIL), patch(&format!("p{i}"), &update(&format!("f{}.rs", i % 40)), OK)]).flatten().collect();
        let (a, b) = (build(None, &msgs), build(None, &msgs));
        assert_eq!(a, b);
        assert_eq!(render(&a), render(&b));
        assert_eq!(render(&a), render(&a));
    }

    #[test]
    fn an_empty_record_renders_nothing() {
        assert_eq!(render(&Record::default()), None);
        assert_eq!(render(&build(None, &[])), None);
        assert_eq!(render(&build(None, &[ChatMessage::user("hi")])), None);
    }

    #[test]
    fn the_record_survives_a_serde_round_trip_and_an_empty_object_is_the_default() {
        let r = build(None, &flat(vec![shell("1", "a", FAIL), patch("2", &update("f.rs"), OK)]));
        let back: Record = serde_json::from_value(serde_json::to_value(&r).unwrap()).unwrap();
        assert_eq!(back, r);
        assert_eq!(serde_json::from_value::<Record>(json!({})).unwrap(), Record::default());
        let partial: Record = serde_json::from_value(json!({"changed": [{"path": "p"}]})).unwrap();
        assert_eq!(partial.changed, vec![Changed { path: "p".into(), edits: 0 }]);
    }

    #[test]
    fn a_result_with_no_text_is_not_a_failure() {
        let msg = ChatMessage::Tool { content: None, tool_call_id: "1".into(), name: Some("read".into()), parts: None, meta: Default::default() };
        assert_eq!(build(None, &[call("1", "read", json!({"path": "img.png"})), msg]), Record::default());
    }
}
