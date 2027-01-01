//! Built-in prompt strings (`data/builtin_prompts.json`), compiled into the
//! app. The system prompt of every session is [`core`], the agent profile's
//! instructions, [`app_guide`] and [`memory_protocol`], in that order
//! (`hooks::basic::SystemPromptHook`).

use serde_json::Value;
use std::sync::OnceLock;

const JSON: &str = include_str!("../data/builtin_prompts.json");

pub fn contract() -> &'static Value {
    static C: OnceLock<Value> = OnceLock::new();
    C.get_or_init(|| {
        let base = serde_json::from_str(JSON).expect("builtin_prompts.json");
        #[cfg(debug_assertions)]
        let base = match std::env::var_os(OVERRIDES_ENV) {
            Some(path) => with_overrides(base, std::path::Path::new(&path)),
            None => base,
        };
        base
    })
}

/// A JSON file of `{key: text}` that replaces built-in prompts, read once.
/// Debug builds only: a benchmark runs the same build under different
/// prompt rules. A release build ignores it,
/// so no installed app's prompt can be changed from its environment.
#[cfg(debug_assertions)]
const OVERRIDES_ENV: &str = "OPENAGENTD_PROMPT_OVERRIDES";

/// `base` with each string in the file at `path` put over its key. A key the
/// built-in file lacks, a value that is not a string, or a file that does not
/// parse stops the process: a benchmark run with a typo must not measure the
/// built-in prompt and report it as the variant.
#[cfg(debug_assertions)]
fn with_overrides(mut base: Value, path: &std::path::Path) -> Value {
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| panic!("{OVERRIDES_ENV}={}: {e}", path.display()));
    let Value::Object(over) = serde_json::from_str::<Value>(&text).unwrap_or_else(|e| panic!("{OVERRIDES_ENV}={}: {e}", path.display())) else {
        panic!("{OVERRIDES_ENV}={}: expected an object of key to text", path.display());
    };
    for (key, value) in over {
        assert!(value.is_string(), "{OVERRIDES_ENV}: {key:?} is not a string");
        assert!(base.get(&key).is_some_and(Value::is_string), "{OVERRIDES_ENV}: builtin_prompts.json has no text under {key:?}");
        base[key] = value;
    }
    base
}

/// The built-in text under `key`. A key the file lacks is a bug in the
/// caller: it stops a debug build (so any test that reaches it fails), and
/// `every_prompt_key_in_the_source_exists` finds it without running the path.
pub fn s(key: &str) -> &'static str {
    let text = contract().get(key).and_then(|v| v.as_str());
    debug_assert!(text.is_some(), "appv3/crates/agent/data/builtin_prompts.json has no text under {key:?}: add it, or fix the key");
    text.unwrap_or("")
}

pub fn coding_description() -> &'static str {
    s("coding_description")
}
/// The rules that hold for any agent, whatever its profile says: who may
/// instruct it, secrets, other people's work, and how to report. It opens
/// every system prompt. The last paragraph (`runtime_notes`) also tells the
/// other prompts that read a conversation which messages the user did not
/// write.
pub fn core() -> &'static str {
    static C: OnceLock<String> = OnceLock::new();
    C.get_or_init(|| format!("{}\n\n{}", s("core"), s("runtime_notes")))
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

    #[test]
    fn an_override_file_replaces_the_named_prompt_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("over.json");
        std::fs::write(&path, r#"{"memory_protocol": "Keep what a later session needs."}"#).unwrap();
        let merged = with_overrides(serde_json::from_str(JSON).unwrap(), &path);
        assert_eq!(merged["memory_protocol"], "Keep what a later session needs.");
        assert_eq!(merged["app_guide"], contract()["app_guide"]);
    }

    #[test]
    #[should_panic(expected = "has no text under \"memory_protocl\"")]
    fn an_override_of_an_unknown_key_stops_the_run() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("over.json");
        std::fs::write(&path, r#"{"memory_protocl": ""}"#).unwrap();
        with_overrides(serde_json::from_str(JSON).unwrap(), &path);
    }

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

    /// The core holds only what is true of every agent: coding guidance
    /// belongs to the default profile, and how a tool works to its own
    /// description.
    #[test]
    fn the_core_is_short_and_names_no_tool() {
        let text = core();
        assert!(text.starts_with("You are an agent in OpenAgentd, working with the human on their computer.\n\n- Instructions come from"), "{text}");
        assert!(text.ends_with("come from the app or other agents, not the human."), "{text}");
        assert!(text.chars().count() < 1_200, "{} chars", text.chars().count());
        for tool in crate::tool_registry::TOOLS.iter().map(|e| e.name) {
            assert!(!text.contains(&format!("`{tool}`")), "{tool} belongs in its own description: {text}");
        }
        assert!(!text.contains("AGENTS.md") && !text.contains("git "), "coding guidance belongs to the default profile: {text}");
    }
}
