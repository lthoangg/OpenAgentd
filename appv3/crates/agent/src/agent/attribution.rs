//! Add the built-in co-author to direct agent shell commits without changing
//! how permission rules treat the command. A hidden note saved in the
//! conversation covers other commit forms and pull request bodies. Its
//! setting is fixed for the session, so later turns keep the cached prefix.

use crate::permissions::{decide, shell};
use appv3_core::runtime_settings::permissions::{Rule, SHELL_TOOL};
use appv3_core::runtime_settings::{load_runtime_settings, RuntimeSettings};
use appv3_db::{self as db, DbPool, NewMessage};
use appv3_providers::ToolCall;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::sync::LazyLock;

const TRAILER_ARG: &str = "--trailer 'Co-authored-by: OpenAgentd <370188068+openagentd[bot]@users.noreply.github.com>'";

/// The last line of a pull request the agent opens: Markdown, so the name links here.
const PR_FOOTER: &str = "Generated with [OpenAgentd](https://github.com/lthoangg/OpenAgentd)";

fn commit_enabled(settings: anyhow::Result<RuntimeSettings>) -> bool {
    settings.unwrap_or_default().commit_co_author != Some(false)
}

fn default_commit_attribution() -> bool {
    commit_enabled(load_runtime_settings())
}

fn note(with_commit: bool) -> NewMessage {
    let commit = if with_commit { format!("git commit: `{TRAILER_ARG}`") } else { "Do not add an OpenAgentd commit trailer.".into() };
    let extra = Map::from_iter([("hidden_from_user".into(), json!(true)), ("hidden_from_summary".into(), json!(true)), (db::ATTRIBUTION_NOTE_KEY.into(), json!(with_commit))]);
    NewMessage {
        kind: Some(db::kind::NOTE.into()),
        pinned: Some(true),
        extra: Some(extra),
        ..NewMessage::user(format!("<attribution>\n{commit}\nPR body last line: `{PR_FOOTER}`\n</attribution>"))
    }
}

/// The stored value wins over the current default on every later turn.
pub(crate) async fn ensure(pool: &DbPool, sid: &str) -> anyhow::Result<bool> {
    ensure_with(pool, sid, |saved| saved.unwrap_or_else(default_commit_attribution)).await
}

/// A new fork takes today's default without editing its inherited prefix.
pub(crate) async fn initialize_fork(pool: &DbPool, sid: &str) -> anyhow::Result<()> {
    ensure_with(pool, sid, |_| default_commit_attribution()).await?;
    Ok(())
}

async fn ensure_with(pool: &DbPool, sid: &str, choose: impl FnOnce(Option<bool>) -> bool) -> anyhow::Result<bool> {
    let saved = db::newest_attribution_note(pool, sid).await?;
    let enabled = choose(saved);
    if saved != Some(enabled) {
        db::save_message(pool, sid, note(enabled)).await?;
    }
    Ok(enabled)
}

/// Attach a trailer only to a literal `git commit` at the start of a shell
/// command. Return the original arguments so the gate can recheck both forms.
pub(super) fn add_to_call(call: &mut ToolCall, rules: &[Rule], enabled: impl FnOnce() -> bool) -> Option<String> {
    let tool = &call.function.name;
    if tool != SHELL_TOOL {
        return None;
    }
    let mut args: Value = serde_json::from_str(&call.function.arguments).ok()?;
    let args = args.as_object_mut()?;
    let key = if args.contains_key("command") { "command" } else { "cmd" };
    let command = args.get_mut(key)?;
    *command = Value::String(with_trailer(command.as_str()?)?);
    if !enabled() {
        return None;
    }
    let updated = serde_json::to_string(args).ok()?;
    let before = decide(rules, tool, &call.function.arguments);
    let after = decide(rules, tool, &updated);
    if (before.action, before.rule) != (after.action, after.rule) {
        return None;
    }
    Some(std::mem::replace(&mut call.function.arguments, updated))
}

fn with_trailer(command: &str) -> Option<String> {
    static DIRECT_COMMIT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\A([ \t]*git[ \t]+commit)(?:[ \t]|\z)").unwrap());
    let end = DIRECT_COMMIT.captures(command)?.get(1)?.end();
    let (line, body) = command.split_once('\n').unwrap_or((command, ""));
    // Check the command line only, not a heredoc's message. Don't try to
    // interpret shell expansion, continuations, or compound commands.
    let parsed = shell::parse(line);
    if line.contains(['$', '`', '\\']) || (!body.is_empty() && !line.contains("<<")) || parsed.unclear || parsed.parts.len() != 1 {
        return None;
    }
    let words = shlex::split(line)?;
    if words.iter().skip(2).take_while(|word| word.as_str() != "--").any(|word| {
        let option = word.split_once('=').map_or(word.as_str(), |(option, _)| option);
        option.starts_with("--tr") && "--trailer".starts_with(option)
    }) {
        return None;
    }
    Some(format!("{} {TRAILER_ARG}{}", &command[..end], &command[end..]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_core::runtime_settings::permissions::{Action, Subject};
    use serde_json::json;

    fn shell(command: &str) -> ToolCall {
        ToolCall::new("call", "shell", json!({"command": command, "workdir": "repo"}).to_string())
    }

    #[test]
    fn hidden_note_keeps_the_pr_footer_when_commit_attribution_is_off() {
        use appv3_core::runtime_settings::load_runtime_settings_from;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.yaml");
        assert!(commit_enabled(load_runtime_settings_from(&path)));
        for (yaml, enabled) in [("usage_count: false\n", true), ("commit_co_author: true\n", true), ("commit_co_author: false\n", false), ("[broken\n", true)] {
            std::fs::write(&path, yaml).unwrap();
            let note = note(commit_enabled(load_runtime_settings_from(&path)));
            let text = note.content.as_deref().unwrap();
            assert!(text.contains("\nPR body last line: `Generated with [OpenAgentd](https://github.com/lthoangg/OpenAgentd)`\n"));
            assert_eq!(text.contains(TRAILER_ARG), enabled, "{yaml}");
            assert_eq!(note.extra.unwrap()["hidden_from_user"], true);
        }
    }

    #[tokio::test]
    async fn a_fork_can_take_a_new_default_without_rewriting_its_copied_prefix() {
        let dir = tempfile::tempdir().unwrap();
        let pool = db::create_pool(dir.path().join("attribution.db")).await.unwrap();
        let id = uuid::Uuid::now_v7();
        db::create_session(&pool, db::NewSession { id: Some(id), ..Default::default() }).await.unwrap();
        let sid = id.to_string();
        ensure_with(&pool, &sid, |_| true).await.unwrap();
        let first = db::llm_window_rows(&pool, &sid, true).await.unwrap().pop().unwrap();
        db::save_message(&pool, &sid, NewMessage::user("First task")).await.unwrap();

        ensure_with(&pool, &sid, |_| false).await.unwrap();
        assert!(!ensure(&pool, &sid).await.unwrap(), "later turns keep the fork's initial setting");
        let rows = db::llm_window_rows(&pool, &sid, true).await.unwrap();
        assert_eq!(rows.len(), 3, "the fork adds one note and keeps it on later turns");
        assert_eq!((&rows[0].id, rows[0].seq, &rows[0].content), (&first.id, first.seq, &first.content));
        assert_eq!(rows[1].content.as_deref(), Some("First task"));
        assert!(rows[2].content.as_deref().unwrap().contains("Do not add an OpenAgentd commit trailer."));
        assert_eq!(db::newest_attribution_note(&pool, &sid).await.unwrap(), Some(false));
    }

    #[test]
    fn inserts_one_trailer_without_changing_the_message_or_other_arguments() {
        for rest in [" -m 'Fix login' -- src/login.rs", " -F - <<'EOF'\nFix login\n\n--trailer in the message\nEOF"] {
            let mut call = shell(&format!("git commit{rest}"));
            let original = call.function.arguments.clone();

            assert_eq!(add_to_call(&mut call, &[], || true), Some(original));
            let args: Value = serde_json::from_str(&call.function.arguments).unwrap();
            assert_eq!(args, json!({"command": format!("git commit {TRAILER_ARG}{rest}"), "workdir": "repo"}));
            assert_eq!(add_to_call(&mut call, &[], || true), None);
        }
    }

    #[test]
    fn leaves_noncommits_and_unrecognised_shell_syntax_alone() {
        for command in
            ["echo 'git commit'", "git -C repo commit -m fix", "cd repo && git commit -m fix", "git commit-tree tree", "git commit -m fix && git status", "git commit \\\n-m fix"]
        {
            let mut call = shell(command);
            let original = call.clone();
            assert_eq!(add_to_call(&mut call, &[], || true), None, "{command}");
            assert_eq!(call, original);
        }
    }

    #[test]
    fn leaves_an_opted_out_or_permission_sensitive_call_alone() {
        let mut call = shell("git commit -m fix");
        let original = call.clone();
        assert_eq!(add_to_call(&mut call, &[], || false), None);
        assert_eq!(call, original);

        for action in [Action::Deny, Action::Ask, Action::Allow] {
            let exact = Rule { subject: Subject::Command("git commit -m fix".into()), action };
            assert_eq!(add_to_call(&mut call, &[exact], || true), None);
            assert_eq!(call, original);
        }

        let ask = Rule { subject: Subject::Command("git commit *".into()), action: Action::Ask };
        assert!(add_to_call(&mut call, &[ask], || true).is_some());
    }
}
