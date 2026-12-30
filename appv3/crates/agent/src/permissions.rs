//! Which rule decides a tool call: allow, ask or deny
//! (`appv3_core::runtime_settings::permissions` stores the rules).
//!
//! The most specific matching rule decides: a whole tool, then an MCP
//! server, a shell command pattern or a patch that deletes, then an MCP
//! server's tool. Among rules equally specific, the longer literal text
//! wins, then the rule higher in the list (so a card's **Always allow**,
//! added first, beats the rule that asked). No matching rule: allow.
//!
//! A shell command is split on `&&`, `||`, `;`, `|`, `&` and newlines,
//! outside quotes, and each part is judged on its own; the strictest part
//! decides. Command rules match text: they help the user notice and
//! approve commands and are not a sandbox, since a command can be
//! written in ways a rule does not match.

use appv3_core::runtime_settings::permissions::{Action, Rule, Subject, MCP_TOOL, PATCH_TOOL, SHELL_TOOL, WEB_TOOL};
use serde_json::Value;

/// What the rules say about one call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verdict {
    pub action: Action,
    /// The rule that decided; `None` when no rule matched (allow).
    pub rule: Option<Rule>,
    /// For a shell call, the command part the deciding rule matched.
    pub segment: Option<String>,
}

impl Verdict {
    fn allow() -> Self {
        Verdict { action: Action::Allow, rule: None, segment: None }
    }
}

/// The call as rules see it.
enum Call<'a> {
    Shell(Vec<String>),
    Mcp {
        server: &'a str,
        tool: &'a str,
    },
    Patch {
        deletes: bool,
    },
    /// A `web` call, with the name its half had before the tools merged: a
    /// rule saved for `web_fetch` still decides fetches, `web_search` searches.
    Web {
        former: &'static str,
    },
    Other,
}

fn str_arg<'a>(args: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|k| args.get(*k).and_then(Value::as_str))
}

fn view<'a>(tool: &str, args: Option<&'a Value>) -> Call<'a> {
    let Some(args) = args else { return Call::Other };
    match tool {
        SHELL_TOOL => match str_arg(args, &["command", "cmd"]) {
            Some(c) => Call::Shell(segments(c)),
            None => Call::Other,
        },
        MCP_TOOL => {
            let action = args.get("action").and_then(Value::as_str).map(|a| a.trim().to_ascii_lowercase()).unwrap_or_default();
            match (action.as_str(), str_arg(args, &["server"]), str_arg(args, &["tool"])) {
                ("call", Some(server), Some(tool)) => Call::Mcp { server: server.trim(), tool: tool.trim() },
                _ => Call::Other,
            }
        }
        WEB_TOOL => Call::Web { former: if str_arg(args, &["url", "uri", "link"]).is_some_and(|u| !u.is_empty()) { "web_fetch" } else { "web_search" } },
        PATCH_TOOL => Call::Patch { deletes: str_arg(args, &["patch_text", "patch", "text", "content", "diff"]).is_some_and(patch_deletes) },
        _ => Call::Other,
    }
}

/// `tool` without the server's name in front: the `mcp` tool also takes the
/// `<server>_<tool>` name older transcripts used, `<server>.<tool>`, and
/// `<plugin>/<tool>`, how Settings names a plugin's tool.
pub fn without_server<'a>(server: &str, tool: &'a str) -> Option<&'a str> {
    tool.strip_prefix(server)?.strip_prefix(['_', '.', '/'])
}

/// An `mcp` call's arguments with the server's name taken off the tool's.
pub(crate) fn other_spelling(tool: &str, args: &str) -> Option<String> {
    let mut args = serde_json::from_str::<Value>(args).ok()?;
    let Call::Mcp { server, tool } = view(tool, Some(&args)) else { return None };
    let bare = without_server(server, tool)?.to_string();
    args["tool"] = Value::String(bare);
    Some(args.to_string())
}

/// Whether a patch deletes or moves a file (a move removes its source).
fn patch_deletes(text: &str) -> bool {
    text.lines().map(str::trim_start).any(|l| l.starts_with("*** Delete File:") || l.starts_with("*** Move to:"))
}

/// How specific a match is: rank, then literal length. `None`: no match.
fn specificity(subject: &Subject, tool: &str, call: &Call<'_>, segment: Option<&str>) -> Option<(u8, usize)> {
    match (subject, call) {
        (Subject::Tool(t), _) if t == tool => Some((1, 0)),
        (Subject::Tool(t), Call::Web { former }) if t == former => Some((1, 0)),
        (Subject::Mcp { server, name: None }, Call::Mcp { server: s, .. }) if glob(server, s) => Some((2, literal(server))),
        (Subject::Mcp { server, name: Some(n) }, Call::Mcp { server: s, tool: t }) if glob(server, s) && glob(n, t) => Some((3, literal(server) + literal(n))),
        (Subject::Command(c), Call::Shell(_)) if segment.is_some_and(|seg| glob(c, seg)) => Some((2, literal(c))),
        (Subject::FileDelete, Call::Patch { deletes: true }) => Some((2, 0)),
        _ => None,
    }
}

fn literal(pattern: &str) -> usize {
    pattern.chars().filter(|c| *c != '*').count()
}

/// The best rule for one part of a call: most specific, then first in the list.
fn best<'r>(rules: &'r [Rule], tool: &str, call: &Call<'_>, segment: Option<&str>) -> Option<&'r Rule> {
    let mut out: Option<(&Rule, (u8, usize))> = None;
    for r in rules {
        if let Some(s) = specificity(&r.subject, tool, call, segment) {
            if out.as_ref().is_none_or(|(_, best)| s > *best) {
                out = Some((r, s));
            }
        }
    }
    out.map(|(r, _)| r)
}

/// What `rules` say about calling `tool` with `args` (JSON text). Arguments
/// that do not parse are judged by the tool-wide rules only.
pub fn decide(rules: &[Rule], tool: &str, args: &str) -> Verdict {
    if rules.is_empty() {
        return Verdict::allow();
    }
    let parsed = serde_json::from_str::<Value>(args).ok();
    let call = view(tool, parsed.as_ref());
    match &call {
        Call::Shell(segs) if !segs.is_empty() => {
            let mut out = Verdict::allow();
            for seg in segs {
                if let Some(r) = best(rules, tool, &call, Some(seg)) {
                    if out.rule.is_none() || r.action > out.action {
                        out = Verdict { action: r.action, rule: Some(r.clone()), segment: Some(seg.clone()) };
                    }
                }
            }
            out
        }
        _ => match best(rules, tool, &call, None) {
            Some(r) => Verdict { action: r.action, rule: Some(r.clone()), segment: None },
            None => Verdict::allow(),
        },
    }
}

/// The rule a card's **Always allow** adds: the narrowest useful one that,
/// put first, lets this call run. `None` when no single rule can (another
/// part of a shell command still asks).
pub fn always_allow_rule(rules: &[Rule], tool: &str, args: &str) -> Option<Rule> {
    let parsed = serde_json::from_str::<Value>(args).ok();
    let call = view(tool, parsed.as_ref());
    let allow = |subject| Rule { subject, action: Action::Allow };
    let candidates = match &call {
        Call::Shell(_) => {
            let seg = decide(rules, tool, args).segment?;
            let words: Vec<&str> = seg.split_whitespace().collect();
            let narrow = match words.as_slice() {
                [prog, next, ..] if !next.starts_with('-') => format!("{prog} {next} *"),
                [prog, ..] => format!("{prog} *"),
                [] => return None,
            };
            vec![allow(Subject::Command(narrow)), allow(Subject::Command(seg))]
        }
        Call::Mcp { server, tool: t } => vec![allow(Subject::Mcp { server: server.to_string(), name: Some(t.to_string()) })],
        Call::Patch { deletes: true } => vec![allow(Subject::FileDelete)],
        _ => vec![allow(Subject::Tool(tool.to_string()))],
    };
    candidates.into_iter().find(|c| {
        let mut with = vec![c.clone()];
        with.extend(rules.iter().cloned());
        decide(&with, tool, args).action == Action::Allow
    })
}

/// `*` matches any text (spaces and quotes too); everything else matches
/// itself, case-sensitively, and the whole text must match. A pattern that
/// ends in ` *` also matches the text before it, so `git push *` covers a
/// bare `git push`.
///
/// Matches bytes, not chars, so a call against hundreds of rules allocates
/// nothing: `*` is ASCII, and a literal byte never matches the middle of a
/// UTF-8 character, so a star still spans whole characters.
pub fn glob(pattern: &str, text: &str) -> bool {
    if pattern.strip_suffix(" *") == Some(text) {
        return true;
    }
    let (p, t) = (pattern.as_bytes(), text.as_bytes());
    let (mut pi, mut ti) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while ti < t.len() {
        if pi < p.len() && p[pi] == b'*' {
            star = Some((pi, ti));
            pi += 1;
        } else if pi < p.len() && p[pi] == t[ti] {
            pi += 1;
            ti += 1;
        } else if let Some((sp, st)) = star {
            pi = sp + 1;
            ti = st + 1;
            star = Some((sp, st + 1));
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|c| *c == b'*')
}

/// The parts of a shell command, split outside quotes on `&&`, `||`, `;`,
/// `|`, `&` and newlines, each without leading `NAME=value` assignments or
/// a leading `env` and its assignments.
pub fn segments(command: &str) -> Vec<String> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut chars = command.chars().peekable();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), _) if c == q => {
                quote = None;
                cur.push(c);
            }
            (Some('"'), '\\') | (None, '\\') => {
                cur.push(c);
                if let Some(n) = chars.next() {
                    cur.push(n);
                }
            }
            (Some(_), _) => cur.push(c),
            (None, '\'' | '"') => {
                quote = Some(c);
                cur.push(c);
            }
            (None, ';' | '\n' | '|' | '&') => {
                if (c == '|' || c == '&') && chars.peek() == Some(&c) {
                    chars.next();
                }
                out.push(std::mem::take(&mut cur));
            }
            (None, _) => cur.push(c),
        }
    }
    out.push(cur);
    out.iter().map(|s| normalize(s)).filter(|s| !s.is_empty()).collect()
}

fn is_assignment(word: &str) -> bool {
    match word.split_once('=') {
        Some((name, _)) => !name.is_empty() && name.chars().all(|c| c == '_' || c.is_ascii_alphanumeric()) && !name.starts_with(|c: char| c.is_ascii_digit()),
        None => false,
    }
}

fn normalize(segment: &str) -> String {
    let mut rest = segment.trim();
    loop {
        let word = rest.split_whitespace().next().unwrap_or("");
        if word.is_empty() || !(is_assignment(word) || word == "env") || word.contains(['\'', '"']) {
            break;
        }
        rest = rest[word.len()..].trim_start();
    }
    rest.to_string()
}

/// What a card shows as the call's subject: the command, `server / tool`,
/// the patch's file operations, a URL or query, or the tool's name.
pub fn subject_text(tool: &str, args: &str) -> String {
    let parsed = serde_json::from_str::<Value>(args).ok();
    let Some(a) = parsed.as_ref() else { return tool.to_string() };
    match view(tool, Some(a)) {
        Call::Shell(_) => str_arg(a, &["command", "cmd"]).unwrap_or(tool).trim().to_string(),
        Call::Mcp { server, tool } => format!("{server} / {tool}"),
        Call::Patch { .. } => {
            let text = str_arg(a, &["patch_text", "patch", "text", "content", "diff"]).unwrap_or("");
            let ops: Vec<String> = text
                .lines()
                .filter_map(|l| {
                    let l = l.trim_start();
                    [("*** Add File: ", "add"), ("*** Update File: ", "update"), ("*** Delete File: ", "delete"), ("*** Move to: ", "move to")]
                        .iter()
                        .find_map(|(p, verb)| l.strip_prefix(p).map(|path| format!("{verb} {}", path.trim())))
                })
                .collect();
            if ops.is_empty() {
                tool.to_string()
            } else {
                ops.join("\n")
            }
        }
        Call::Web { .. } | Call::Other => str_arg(a, &["url", "query", "path", "server", "action"]).map(|s| s.trim().to_string()).unwrap_or_else(|| tool.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_core::runtime_settings::permissions::{ask_first_defaults, restricted_defaults};
    use serde_json::json;

    fn tool(t: &str, action: Action) -> Rule {
        Rule { subject: Subject::Tool(t.into()), action }
    }
    fn cmd(c: &str, action: Action) -> Rule {
        Rule { subject: Subject::Command(c.into()), action }
    }
    fn mcp(server: &str, name: Option<&str>, action: Action) -> Rule {
        Rule { subject: Subject::Mcp { server: server.into(), name: name.map(Into::into) }, action }
    }
    fn sh(c: &str) -> String {
        json!({ "command": c }).to_string()
    }
    fn call(server: &str, t: &str) -> String {
        json!({"action": "call", "server": server, "tool": t, "arguments": {}}).to_string()
    }
    use Action::{Allow, Ask, Deny};

    #[test]
    fn no_rules_allow_everything() {
        for (t, a) in [("shell", sh("rm -rf /")), ("mcp", call("gmail", "send")), ("patch", "{}".into()), ("read", "not json".into())] {
            assert_eq!(decide(&[], t, &a), Verdict::allow());
        }
    }

    #[test]
    fn specificity_cases() {
        let rules = vec![
            tool("shell", Ask),
            cmd("git status*", Allow),
            cmd("git push *", Ask),
            cmd("git push origin main", Deny),
            cmd("rm *", Deny),
            tool("mcp", Allow),
            mcp("*", None, Ask),
            mcp("github", None, Allow),
            mcp("gmail", Some("send_*"), Deny),
            mcp("gmail", Some("send_draft"), Ask),
            Rule { subject: Subject::FileDelete, action: Ask },
            tool("web_fetch", Deny),
        ];
        let cases: &[(&str, String, Action)] = &[
            ("shell", sh("git status"), Allow),
            ("shell", sh("git status --short"), Allow),
            ("shell", sh("ls -la"), Ask),
            ("shell", sh("git push origin dev"), Ask),
            ("shell", sh("git push origin main"), Deny),
            ("shell", sh("cd app && git push origin dev"), Ask),
            ("shell", sh("git status; rm -rf build"), Deny),
            ("shell", sh("git status | rm x"), Deny),
            ("shell", sh("git status & rm x"), Deny),
            ("shell", sh("git status\nrm x"), Deny),
            ("shell", sh("echo 'a; rm x'"), Ask),
            ("shell", sh("echo \"a && rm x\""), Ask),
            ("shell", sh("FOO=1 BAR=2 git status"), Allow),
            ("shell", sh("env FOO=1 git status"), Allow),
            ("shell", sh("sudo git push origin main"), Ask),
            ("shell", sh("GIT STATUS"), Ask),
            ("mcp", call("github", "create_issue"), Allow),
            ("mcp", call("notion", "create_page"), Ask),
            ("mcp", call("gmail", "send_email"), Deny),
            ("mcp", call("gmail", "send_draft"), Ask),
            ("mcp", call("gmail", "list"), Ask),
            ("mcp", json!({"action": "search", "server": "gmail"}).to_string(), Allow),
            ("mcp", json!({"action": " CALL ", "server": "gmail", "tool": "send_email"}).to_string(), Deny),
            ("patch", json!({"patch_text": "*** Begin Patch\n*** Delete File: a.rs\n*** End Patch"}).to_string(), Ask),
            ("patch", json!({"patch_text": "*** Begin Patch\n*** Update File: a.rs\n*** Move to: b.rs\n@@\n-x\n+y\n*** End Patch"}).to_string(), Ask),
            ("patch", json!({"patch_text": "*** Begin Patch\n*** Update File: a.rs\n@@\n-x\n+y\n*** End Patch"}).to_string(), Allow),
            ("web", json!({"url": "https://x"}).to_string(), Deny),
            ("web", json!({"query": "x"}).to_string(), Allow),
            ("read", json!({"path": "a"}).to_string(), Allow),
        ];
        for (t, a, want) in cases {
            assert_eq!(decide(&rules, t, a).action, *want, "{t} {a}");
        }
    }

    #[test]
    fn equal_specificity_goes_to_the_rule_higher_in_the_list() {
        let rules = vec![cmd("git push *", Allow), cmd("git push *", Ask)];
        assert_eq!(decide(&rules, "shell", &sh("git push x")).action, Allow);
        let rules = vec![cmd("git push *", Ask), cmd("git push *", Allow)];
        assert_eq!(decide(&rules, "shell", &sh("git push x")).action, Ask);
    }

    #[test]
    fn the_verdict_names_its_rule_and_part() {
        let rules = vec![cmd("git push *", Ask)];
        let v = decide(&rules, "shell", &sh("cd app && git push origin"));
        assert_eq!((v.action, v.rule, v.segment.as_deref()), (Ask, Some(cmd("git push *", Ask)), Some("git push origin")));
    }

    #[test]
    fn restricted_turns_shell_off_and_asks_before_sending() {
        let r = restricted_defaults();
        assert_eq!(decide(&r, "shell", &sh("ls")).action, Deny);
        assert_eq!(decide(&r, "mcp", &call("gmail", "send_email")).action, Ask);
        assert_eq!(decide(&r, "mcp", &json!({"action": "search"}).to_string()).action, Allow);
        assert_eq!(decide(&r, "web", &json!({"url": "https://x"}).to_string()).action, Ask);
        assert_eq!(decide(&r, "web", &json!({"query": "x"}).to_string()).action, Ask);
        assert_eq!(decide(&r, "read", "{}").action, Allow);
    }

    /// Rules saved before search and fetch merged into `web` name the old
    /// tools; each still decides its own half and leaves the other alone.
    #[test]
    fn rules_saved_for_web_search_or_web_fetch_decide_their_half_of_web() {
        let fetch = json!({"url": "https://x"}).to_string();
        let search = json!({"query": "x"}).to_string();
        let saved = vec![tool("web_fetch", Deny), tool("web_search", Ask)];
        assert_eq!(decide(&saved, "web", &fetch).action, Deny);
        assert_eq!(decide(&saved, "web", &search).action, Ask);
        let only_fetch = vec![tool("web_fetch", Ask)];
        assert_eq!(decide(&only_fetch, "web", &search).action, Allow);
        assert_eq!(decide(&only_fetch, "web", "not json").action, Allow);
        // Always allow on a card adds `web`, which beats the saved ask.
        assert_eq!(always_allow_rule(&only_fetch, "web", &fetch), Some(tool("web", Allow)));
    }

    #[test]
    fn ask_first_asks_before_a_command_and_still_reads_freely() {
        let r = ask_first_defaults();
        assert_eq!(decide(&r, "shell", &sh("ls")).action, Ask);
        assert_eq!(decide(&r, "web", &json!({"url": "https://x"}).to_string()).action, Ask);
        assert_eq!(decide(&r, "read", "{}").action, Allow);
    }

    #[test]
    fn always_allow_picks_a_rule_that_lets_the_call_run() {
        let asks = vec![tool("shell", Ask)];
        assert_eq!(always_allow_rule(&asks, "shell", &sh("git push origin main")), Some(cmd("git push *", Allow)));
        assert_eq!(always_allow_rule(&asks, "shell", &sh("echo preview-check")), Some(cmd("echo preview-check *", Allow)));
        assert_eq!(always_allow_rule(&asks, "shell", &sh("ls -la")), Some(cmd("ls *", Allow)));
        assert_eq!(always_allow_rule(&asks, "shell", &sh("sudo git push")), Some(cmd("sudo git *", Allow)));
        // A more literal ask rule beats `git push *`; the exact command does not lose to it.
        let literal = vec![cmd("git push origin main --force*", Ask)];
        assert_eq!(always_allow_rule(&literal, "shell", &sh("git push origin main --force")), Some(cmd("git push origin main --force", Allow)));
        // Two parts ask: no single rule lets the call run.
        assert_eq!(always_allow_rule(&asks, "shell", &sh("git push && npm publish")), None);
        assert_eq!(always_allow_rule(&restricted_defaults(), "mcp", &call("gmail", "send_email")), Some(mcp("gmail", Some("send_email"), Allow)));
        let del = json!({"patch_text": "*** Delete File: a"}).to_string();
        assert_eq!(always_allow_rule(&restricted_defaults(), "patch", &del), Some(Rule { subject: Subject::FileDelete, action: Allow }));
        assert_eq!(always_allow_rule(&restricted_defaults(), "web", "{}"), Some(tool("web", Allow)));
    }

    #[test]
    fn glob_matches_whole_text() {
        assert!(glob("git push *", "git push origin 'a b'"));
        assert!(glob("git push *", "git push"));
        assert!(!glob("git push *", "git pushy"));
        assert!(glob("*", ""));
        assert!(glob("a*b*c", "aXXbYYc"));
        assert!(!glob("a*b*c", "aXXbYY"));
        assert!(!glob("git", "git status"));
        assert!(!glob("Git*", "git"));
        assert!(glob("echo *é*", "echo café crème"));
        assert!(glob("echo ?", "echo ?") && !glob("echo ?", "echo é"), "no single-character wildcard");
        assert!(!glob("echo *é", "echo cafè"));
    }

    #[test]
    fn segments_split_outside_quotes() {
        assert_eq!(segments("a && b || c; d | e & f\ng"), vec!["a", "b", "c", "d", "e", "f", "g"]);
        assert_eq!(segments("echo 'x; y' && echo \"a | b\""), vec!["echo 'x; y'", "echo \"a | b\""]);
        assert_eq!(segments("echo a\\;b"), vec!["echo a\\;b"]);
        assert_eq!(segments("A=1 env B=2 git push"), vec!["git push"]);
        assert_eq!(segments("  "), Vec::<String>::new());
    }

    #[test]
    fn subjects_say_what_the_call_does() {
        assert_eq!(subject_text("shell", &sh(" git push ")), "git push");
        assert_eq!(subject_text("mcp", &call("gmail", "send_email")), "gmail / send_email");
        let p = json!({"patch_text": "*** Begin Patch\n*** Delete File: a.rs\n*** Update File: b.rs\n*** Move to: c.rs\n*** End Patch"}).to_string();
        assert_eq!(subject_text("patch", &p), "delete a.rs\nupdate b.rs\nmove to c.rs");
        assert_eq!(subject_text("web", &json!({"url": "https://x"}).to_string()), "https://x");
        assert_eq!(subject_text("web", &json!({"query": " rust 2027 "}).to_string()), "rust 2027");
        assert_eq!(subject_text("read", "nope"), "read");
    }

    #[test]
    fn deciding_200_rules_is_fast() {
        let mut rules: Vec<Rule> = (0..200).map(|i| cmd(&format!("tool{i} sub *"), Ask)).collect();
        rules.push(tool("shell", Allow));
        let args = sh("cd app && git status && cargo test -p appv3-agent permissions");
        let start = std::time::Instant::now();
        for _ in 0..100 {
            decide(&rules, "shell", &args);
        }
        let each = start.elapsed() / 100;
        // Debug builds are ~10x slower than release; the target is 50 µs in release.
        assert!(each < std::time::Duration::from_micros(500), "{each:?}");
    }
}
