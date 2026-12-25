//! Every event the backend's source can send is listed in
//! `data/sse_events.json`, and every listed one is sent somewhere.
//!
//! `events::check_contract` only panics in a debug build that happens to send
//! the event, so an event no test reaches could ship unregistered. This reads
//! the names out of the source instead. The web side is held to the same file
//! by `web/src/__tests__/api/sse-contract.test.ts`.

use regex::Regex;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

/// Calls that pass on a name another call or constant already gave:
/// `(file, argument)`. A new entry needs its names caught by [`names`].
const FORWARDS: [(&str, &str); 6] = [
    ("agent/src/approvals.rs", "data"),
    ("agent/src/events.rs", "data"),
    ("agent/src/events.rs", "event"),
    ("agent/src/events.rs", "v"),
    ("agent/src/session.rs", "event"),
    ("api/src/config_watch.rs", "event"),
];

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let (path, name) = (entry.path(), entry.file_name());
        if path.is_dir() && name != "tests" {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") && name != "tests.rs" {
            out.push(path);
        }
    }
}

/// Each source file of the workspace as `(crate/src/…, code)`, without its
/// comment lines and its test module.
fn sources() -> Vec<(String, String)> {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let mut files = vec![];
    for krate in std::fs::read_dir(crates).unwrap().flatten() {
        let src = krate.path().join("src");
        if src.is_dir() {
            rust_files(&src, &mut files);
        }
    }
    files
        .into_iter()
        .map(|path| {
            let text = std::fs::read_to_string(&path).unwrap().replace("\r\n", "\n");
            let code = text.split("#[cfg(test)]\nmod ").next().unwrap();
            let code = code.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
            (path.strip_prefix(crates).unwrap().to_string_lossy().replace('\\', "/"), code)
        })
        .collect()
}

/// The names `pattern` captures in the files `of` accepts.
fn names(sources: &[(String, String)], pattern: &str, of: impl Fn(&str) -> bool) -> BTreeSet<String> {
    let re = Regex::new(pattern).unwrap();
    sources.iter().filter(|(file, _)| of(file)).flat_map(|(_, code)| re.captures_iter(code).map(|c| c[1].to_string())).collect()
}

fn listed(stream: &str) -> BTreeSet<String> {
    let contract: serde_json::Value = serde_json::from_str(include_str!("../data/sse_events.json")).unwrap();
    contract[stream].as_array().unwrap().iter().map(|n| n.as_str().unwrap().to_string()).collect()
}

#[test]
fn every_event_the_source_sends_is_registered_and_every_registered_one_is_sent() {
    let sources = sources();
    let any = |_: &str| true;
    // The files that build an event from a JSON object with its `type`.
    let typed = |file: &str| matches!(file, "agent/src/events.rs" | "agent/src/approvals.rs");

    let side = names(&sources, r#"\bside\(json!\(\{\s*"type":\s*"(\w+)""#, typed);
    let mut session = names(&sources, r#"json!\(\{\s*"type":\s*"(\w+)""#, typed);
    session.extend(names(&sources, r#"\["type"\]\s*=\s*json!\("(\w+)"\)"#, typed));
    session.extend(names(&sources, r#"Envelope::from_parts\(\s*"(\w+)""#, any));
    session.extend(names(&sources, r#"\bself\.emit\(\s*"(\w+)""#, |file| file.starts_with("agent/src/session")));
    let session: BTreeSet<String> = session.difference(&side).cloned().collect();

    let mut global = names(&sources, r#"\bpublish\(\s*"(\w+)""#, any);
    global.extend(names(&sources, r#"\bconst (?:\w+_)?EVENT: &str = "(\w+)""#, any));
    global.extend(names(&sources, r#"WireEvent::new\(\s*"(\w+)""#, |file| file == "api/src/mux.rs"));

    assert_eq!(session, listed("session_stream"), "left: sent by the source; right: `session_stream` in sse_events.json");
    assert_eq!(global, listed("global_stream"), "left: sent by the source; right: `global_stream` in sse_events.json");
    assert_eq!(side, listed("side_question_stream"), "left: sent by the source; right: `side_question_stream` in sse_events.json");
}

/// A name the test above cannot read (a variable) would pass it unseen.
#[test]
fn every_send_names_its_event_where_the_check_can_read_it() {
    let send = Regex::new(r"\b(?:broadcaster(?:\(\))?(?:::|\.)publish|Envelope::typed|(?:Envelope|Self)::from_parts)\(\s*&?([^,)]+)").unwrap();
    let readable = Regex::new(r#"^(?:"\w+"|(?:\w+::)*(?:\w+_)?EVENT|json!\(\{\s*"type": "\w+")"#).unwrap();
    let mut unread = vec![];
    for (file, code) in sources() {
        for c in send.captures_iter(&code) {
            let arg = c[1].trim();
            if file != "agent/src/broadcaster.rs" && !readable.is_match(arg) && !FORWARDS.contains(&(file.as_str(), arg)) {
                unread.push(format!("{file}: {arg}"));
            }
        }
    }
    assert!(unread.is_empty(), "name the event with a string literal or an `…EVENT` constant: {unread:#?}");
}
