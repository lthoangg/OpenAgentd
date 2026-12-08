//! Built-in prompt strings (`data/builtin_prompts.json`) and the agent's own
//! prompt (`data/agentd.md`), both compiled into the app.

use serde_json::Value;
use std::sync::OnceLock;

const JSON: &str = include_str!("../data/builtin_prompts.json");
/// The agent's system prompt. It is built in: there is no file to edit.
const AGENTD_MD: &str = include_str!("../data/agentd.md");

pub fn contract() -> &'static Value {
    static C: OnceLock<Value> = OnceLock::new();
    C.get_or_init(|| serde_json::from_str(JSON).expect("builtin_prompts.json"))
}

/// The built-in text under `key`. A key the file lacks is a bug in the
/// caller: it stops a debug build (so any test that reaches it fails), and
/// `every_prompt_key_in_the_source_exists` finds it without running the path.
pub fn s(key: &str) -> &'static str {
    let text = contract().get(key).and_then(|v| v.as_str());
    debug_assert!(text.is_some(), "appv3/crates/agent/data/builtin_prompts.json has no text under {key:?}: add it, or fix the key");
    text.unwrap_or("")
}

/// The agent's system prompt (`data/agentd.md`).
pub fn coding_prompt() -> &'static str {
    AGENTD_MD.trim_end()
}
pub fn coding_description() -> &'static str {
    s("coding_description")
}
/// Rules the runtime appends for every agent (v3 only).
pub fn runtime_protocol() -> &'static str {
    s("runtime_protocol")
}
/// What the app renders and makes clickable in a reply.
/// The only place this is stated: tool descriptions and other prompts must
/// not repeat any of it (`tests/runtime_protocol.rs` fails when one does).
/// `web/src/__tests__/api/app-guide-contract.test.tsx` renders each thing it
/// promises. After editing it, rewrite the request snapshot
/// (`tests/request_snapshot.rs`).
pub fn app_guide() -> &'static str {
    s("app_guide")
}
/// How to use `<openagentd_memory>`.
pub fn memory_protocol() -> &'static str {
    s("memory_protocol")
}

#[cfg(test)]
mod key_tests {
    use super::*;

    fn sources(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                sources(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push(path);
            }
        }
    }

    /// `s` returns "" for a key the file lacks in a release build, so a
    /// misspelt key would send the model an empty instruction. Every key
    /// written in the source is checked here, reached by a test or not.
    #[test]
    fn every_prompt_key_in_the_source_exists() {
        let call = regex::Regex::new(r#"\bs\(((?:[^()]|\([^()]*\))*)\)"#).unwrap();
        let literal = regex::Regex::new(r#""([a-z][a-z0-9_]*)""#).unwrap();
        let mut files = vec![];
        sources(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut files);
        let mut checked = 0;
        // This file defines `s` and only describes calls to it.
        for file in files.into_iter().filter(|f| !f.ends_with("prompts.rs")) {
            let text = std::fs::read_to_string(&file).unwrap();
            // `prompts::s("key")` and `prompts::s(if x { "a" } else { "b" })`.
            for found in call.captures_iter(&text) {
                let whole = found.get(0).unwrap();
                if !text[..whole.start()].ends_with("prompts::") {
                    continue;
                }
                for key in literal.captures_iter(&found[1]) {
                    // A literal compared with `==` is a condition, not a key.
                    if found[1][..key.get(0).unwrap().start()].trim_end().ends_with("==") {
                        continue;
                    }
                    checked += 1;
                    assert!(
                        contract().get(&key[1]).is_some_and(|v| v.is_string()),
                        "{}: builtin_prompts.json has no text under {:?}: add it to appv3/crates/agent/data/builtin_prompts.json, or fix the key",
                        file.display(),
                        &key[1]
                    );
                }
            }
        }
        assert!(checked >= 25, "the scan found only {checked} keys: it no longer matches how prompts::s is called");
    }

    /// A copy of the agent forks this conversation by default, so the
    /// Delegating rule (runtime protocol) says what its message then needs,
    /// and what to keep.
    #[test]
    fn the_agent_knows_a_copy_forks_this_conversation() {
        let protocol = runtime_protocol();
        assert!(protocol.contains("`team` starts a copy of you"), "{protocol}");
        assert!(protocol.contains("its message only needs the task and the answer format"), "{protocol}");
        assert!(protocol.contains("With `fork=false`"), "{protocol}");
        assert!(protocol.contains("Read files yourself when you will edit them or need their exact text"), "{protocol}");
        assert!(!protocol.contains("explorer") && !protocol.contains("researcher"), "{protocol}");
    }

    /// Agents started with `team` share the checkout unless given a
    /// worktree, so the Parallel work rule says which parallel work goes
    /// where; `team`'s own description says that they share the files.
    #[test]
    fn the_lead_gives_parallel_edits_files_of_their_own() {
        let protocol = runtime_protocol();
        assert!(protocol.contains("Run parts in parallel when none needs another's result."), "{protocol}");
        assert!(protocol.contains("parts that edit need files of their own"), "{protocol}");
        assert!(protocol.contains("`team(worktree='<feature>', message=...)`"), "{protocol}");
        assert!(!protocol.contains("read from the prompt cache"), "the fork's mechanics are `team`'s to state: {protocol}");
    }

    /// The agent's own prompt says who it is and how it judges the work; how
    /// the app's tools work is the runtime protocol's, so it is not repeated.
    #[test]
    fn the_agent_prompt_is_generic_and_leaves_tool_mechanics_to_the_protocol() {
        let prompt = coding_prompt();
        assert!(prompt.starts_with("You are OpenAgentd, an agent working with the user"), "{prompt}");
        assert!(!prompt.contains("coding agent"), "{prompt}");
        for mechanic in ["`script`", "`team`", "`patch`", "AGENTS.md", "summarized automatically"] {
            assert!(!prompt.contains(mechanic), "{mechanic} belongs in the runtime protocol: {prompt}");
            assert!(runtime_protocol().contains(mechanic), "{mechanic} missing from the runtime protocol");
        }
    }
}
