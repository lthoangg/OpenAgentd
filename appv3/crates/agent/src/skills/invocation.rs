//! A skill the user runs by typing `/name args`: parsing the command, filling
//! in its arguments, and the hidden message that carries it to the model.

use super::{argument_names, candidates, disables_model_invocation, load_candidate_with_meta, plugin_skills, skill_roots, user_invocable, PluginSkills};
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

/// `extra` key of the hidden message that carries a skill the user ran with
/// `/name`; its value is the skill's name. The message counts as a load of
/// that skill, as a `skill` tool call does.
pub const SKILL_LOAD_EXTRA: &str = "skill_load";

/// A skill the user ran by typing `/name args`: the app loads it before the
/// model's first step instead of asking the model to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillInvocation {
    /// The skill's name: `<skill>`, or `<plugin>/<skill>` for a plugin's.
    pub name: String,
    /// Everything after the name, as typed.
    pub arguments: String,
    /// What the model reads: the skill's directory and body with the
    /// arguments filled in, then `ARGUMENTS: …` when no placeholder took them.
    pub text: String,
}

/// `/name args` at the start of `message` → `(name, args)`. A plugin skill's
/// `plugin:skill` (the `/` menu's form) reads as `plugin/skill`.
pub fn parse_slash_invocation(message: &str) -> Option<(String, String)> {
    let rest = message.trim_start().strip_prefix('/')?;
    let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
    let token = &rest[..end];
    if token.is_empty() || token.starts_with('/') {
        return None;
    }
    Some((token.replacen(':', "/", 1), rest[end..].trim().to_string()))
}

/// The skill `message` runs (`/name args`), loaded and with its arguments
/// filled in; `None` when it starts with no skill the user may run.
pub async fn skill_invocation(message: &str, workspace: Option<&Path>) -> Option<SkillInvocation> {
    let (name, arguments) = parse_slash_invocation(message)?;
    invoke_in(&skill_roots(workspace), &plugin_skills(), &name, &arguments, workspace).await
}

/// What `/name args` at the start of `message` runs: the user's command
/// file of that name ([`super::commands`]), else a skill the user may run.
/// Built-in commands are the caller's to rule out first.
pub async fn slash_invocation(message: &str, workspace: Option<&Path>) -> Option<SkillInvocation> {
    let (name, arguments) = parse_slash_invocation(message)?;
    let (n, a, ws) = (name.clone(), arguments.clone(), workspace.map(Path::to_path_buf));
    let command = tokio::task::spawn_blocking(move || super::commands::command_invocation(&n, &a, ws.as_deref())).await.ok().flatten();
    if command.is_some() {
        return command;
    }
    invoke_in(&skill_roots(workspace), &plugin_skills(), &name, &arguments, workspace).await
}

/// The text of skill `name` as an agent profile loads it at session start:
/// the skill's directory and body, whoever may run it. `None` when no skill
/// has that name, or when its SKILL.md turns it off for agents and the user
/// both (`disable-model-invocation: true` and `user-invocable: false`).
pub async fn profile_skill(name: &str, workspace: Option<&Path>) -> Option<(String, String)> {
    profile_skill_in(&skill_roots(workspace), &plugin_skills(), name, workspace).await
}

async fn profile_skill_in(roots: &[PathBuf], plugins: &[Arc<PluginSkills>], name: &str, workspace: Option<&Path>) -> Option<(String, String)> {
    for c in candidates(roots, plugins) {
        match load_candidate_with_meta(&c, workspace, |n, s| n == name || s == name).await {
            Ok(Some((meta, _))) if disables_model_invocation(&meta) && !user_invocable(&meta) => return None,
            Ok(Some((_, found))) => return Some((found.name, found.text)),
            Ok(None) => {}
            Err(e) => tracing::warn!("profile_skill_skipped path={} error={}", c.path.display(), e),
        }
    }
    None
}

pub(super) async fn invoke_in(roots: &[PathBuf], plugins: &[Arc<PluginSkills>], name: &str, arguments: &str, workspace: Option<&Path>) -> Option<SkillInvocation> {
    for c in candidates(roots, plugins) {
        // A broken SKILL.md elsewhere must not turn the message into an error.
        let (meta, found) = match load_candidate_with_meta(&c, workspace, |n, s| n == name || s == name).await {
            Ok(Some(hit)) => hit,
            Ok(None) => continue,
            Err(e) => {
                tracing::warn!("skill_invocation_skipped path={} error={}", c.path.display(), e);
                continue;
            }
        };
        if !user_invocable(&meta) {
            return None;
        }
        let filled = fill_arguments(&found.text, arguments, &argument_names(&meta));
        let text = format!("The user ran `/{}`, which loads the `{}` skill below. Follow its instructions for this request.\n\n{filled}", name.replacen('/', ":", 1), found.name);
        return Some(SkillInvocation { name: found.name, arguments: arguments.to_string(), text });
    }
    None
}

/// `extra.skill` of the message that ran a skill: what the chat's chip shows.
pub fn skill_chip(skill: &SkillInvocation) -> Value {
    json!({"name": skill.name, "arguments": skill.arguments})
}

/// `skill` as run again in a session whose first load of it was `earlier`:
/// when that load had the same text (only its `ARGUMENTS:` line may differ),
/// a short pointer to it with the new arguments, so the skill's text is not
/// sent twice. Otherwise (no earlier load, or placeholders filled in
/// differently, or the skill changed on disk) `skill` as it is.
pub fn repeat_invocation(skill: SkillInvocation, earlier: Option<&str>) -> SkillInvocation {
    let Some(earlier) = earlier else { return skill };
    let suffix = format!("\n\nARGUMENTS: {}", skill.arguments);
    let body = skill.text.strip_suffix(&suffix).filter(|_| !skill.arguments.is_empty()).unwrap_or(&skill.text);
    let same = earlier.strip_prefix(body).is_some_and(|rest| rest.is_empty() || rest.starts_with("\n\nARGUMENTS: "));
    if !same {
        return skill;
    }
    let mut text = format!("The user ran `/{}` again. The `{}` skill is loaded above: follow its instructions for this request.", skill.name.replacen('/', ":", 1), skill.name);
    if !skill.arguments.is_empty() {
        text.push_str(&suffix);
    }
    SkillInvocation { text, ..skill }
}

/// The hidden message that carries `skill`'s text to the model, saved right
/// after the message that ran it. Sent at once, it is a pinned note; queued,
/// it is attached to that message (`attached_to`) and pinned when released.
pub fn skill_load_note(skill: &SkillInvocation, attached_to: Option<&str>) -> appv3_db::NewMessage {
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert(SKILL_LOAD_EXTRA.into(), json!(skill.name));
    let mut note = appv3_db::NewMessage::user(skill.text.clone());
    match attached_to {
        Some(id) => {
            extra.insert("attachment_for_message_id".into(), json!(id));
        }
        None => {
            note.kind = Some(appv3_db::kind::NOTE.into());
            note.pinned = Some(true);
        }
    }
    note.extra = Some(extra);
    note
}

/// Claude Code's argument substitution in skill text: `$ARGUMENTS` (the whole
/// string), `$ARGUMENTS[N]` and `$N` (shell-style words, from 0), and the names
/// `arguments:` declares. An index with no argument stays as written; a name
/// with none becomes empty. `\$` before a placeholder keeps it literal. When
/// no placeholder received the arguments, they follow as `ARGUMENTS: …`.
pub fn fill_arguments(body: &str, arguments: &str, names: &[String]) -> String {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r"(\\*)\$(?:ARGUMENTS\[(\d+)\]|(\d+)|([A-Za-z_][A-Za-z0-9_]*))").unwrap());
    let arguments = arguments.trim();
    let words: Vec<String> = shlex::split(arguments).unwrap_or_else(|| arguments.split_whitespace().map(str::to_string).collect());
    let mut received = false;
    let mut out = String::with_capacity(body.len());
    let mut last = 0;
    for caps in re.captures_iter(body) {
        let whole = caps.get(0).unwrap();
        out.push_str(&body[last..whole.start()]);
        last = whole.end();
        let slashes = &caps[1];
        let token = &whole.as_str()[slashes.len() + 1..];
        // `None`: not a placeholder; `Some(None)`: a placeholder left as written.
        let value: Option<Option<String>> = if let Some(i) = caps.get(2).or(caps.get(3)) {
            Some(i.as_str().parse::<usize>().ok().and_then(|i| words.get(i).cloned()))
        } else {
            match &caps[4] {
                "ARGUMENTS" => Some(Some(arguments.to_string())),
                id => names.iter().position(|n| n == id).map(|i| Some(words.get(i).cloned().unwrap_or_default())),
            }
        };
        match value {
            None => out.push_str(whole.as_str()),
            Some(_) if slashes.len() == 1 => {
                out.push('$');
                out.push_str(token);
            }
            Some(None) => out.push_str(whole.as_str()),
            Some(Some(v)) => {
                received = true;
                out.push_str(slashes);
                out.push_str(&v);
            }
        }
    }
    out.push_str(&body[last..]);
    if !received && !arguments.is_empty() {
        out.push_str("\n\nARGUMENTS: ");
        out.push_str(arguments);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::skills::{discover_in, resolve};

    #[test]
    fn a_skill_run_again_points_to_its_first_load() {
        let run = |args: &str, text: &str| SkillInvocation { name: "impeccable".into(), arguments: args.into(), text: text.into() };
        let first = "HEAD\n\nBODY\n\nARGUMENTS: polish";
        let again = repeat_invocation(run("audit nav", "HEAD\n\nBODY\n\nARGUMENTS: audit nav"), Some(first));
        assert_eq!(again.text, "The user ran `/impeccable` again. The `impeccable` skill is loaded above: follow its instructions for this request.\n\nARGUMENTS: audit nav");
        assert_eq!(again.arguments, "audit nav");
        assert!(!repeat_invocation(run("", "HEAD\n\nBODY"), Some(first)).text.contains("ARGUMENTS"));
        // A placeholder filled in differently, a changed skill, or a first run: the whole text.
        assert_eq!(repeat_invocation(run("b", "HEAD\n\nUse b"), Some("HEAD\n\nUse a")).text, "HEAD\n\nUse b");
        assert_eq!(repeat_invocation(run("x", "HEAD\n\nNEW\n\nARGUMENTS: x"), Some(first)).text, "HEAD\n\nNEW\n\nARGUMENTS: x");
        assert_eq!(repeat_invocation(run("x", "T\n\nARGUMENTS: x"), None).text, "T\n\nARGUMENTS: x");
    }

    #[test]
    fn parses_a_slash_invocation_with_its_arguments() {
        assert_eq!(parse_slash_invocation("/impeccable polish the header"), Some(("impeccable".into(), "polish the header".into())));
        assert_eq!(parse_slash_invocation("  /impeccable"), Some(("impeccable".into(), String::new())));
        assert_eq!(parse_slash_invocation("/hoangstack:build step 2\nmore"), Some(("hoangstack/build".into(), "step 2\nmore".into())));
        assert_eq!(parse_slash_invocation("polish /impeccable"), None);
        assert_eq!(parse_slash_invocation("/ nothing"), None);
        assert_eq!(parse_slash_invocation("//comment"), None);
    }

    fn names(n: &[&str]) -> Vec<String> {
        n.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn arguments_follow_the_skill_when_no_placeholder_takes_them() {
        assert_eq!(fill_arguments("Polish things.", "polish the header", &[]), "Polish things.\n\nARGUMENTS: polish the header");
        assert_eq!(fill_arguments("Polish things.", "  ", &[]), "Polish things.", "no arguments, no line");
        assert_eq!(fill_arguments("Use $2 here.", "one", &[]), "Use $2 here.\n\nARGUMENTS: one", "an index with no argument stays and takes nothing");
    }

    #[test]
    fn placeholders_are_filled_by_position_and_name() {
        assert_eq!(fill_arguments("Fix issue $ARGUMENTS now.", "123 fast", &[]), "Fix issue 123 fast now.");
        assert_eq!(fill_arguments("Move $ARGUMENTS[0] from $1 to $2.", "\"Search Bar\" js ts", &[]), "Move Search Bar from js to ts.");
        assert_eq!(fill_arguments("Issue $issue on $branch.", "42", &names(&["issue", "branch"])), "Issue 42 on .", "a named one with no argument is empty");
        assert_eq!(fill_arguments("Costs \\$1.00, then $0.", "x", &[]), "Costs $1.00, then x.", "a backslash keeps a placeholder literal");
        assert_eq!(fill_arguments("Keep \\$HOME and $HOME.", "x", &[]), "Keep \\$HOME and $HOME.\n\nARGUMENTS: x", "only placeholders are touched");
        assert_eq!(fill_arguments("Say $0.", "$ARGUMENTS", &[]), "Say $ARGUMENTS.", "an argument is inserted literally");
    }

    fn skill_dir(root: &Path, name: &str, front: &str, body: &str) {
        std::fs::create_dir_all(root.join(name)).unwrap();
        std::fs::write(root.join(name).join("SKILL.md"), format!("---\nname: {name}\ndescription: The {name} skill\n{front}---\n{body}\n")).unwrap();
    }

    #[tokio::test]
    async fn a_slash_invocation_loads_the_skill_with_its_arguments() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().to_path_buf();
        skill_dir(&root, "impeccable", "argument-hint: \"[command] [target]\"\n", "No argument: show the menu.");
        let hit = invoke_in(std::slice::from_ref(&root), &[], "impeccable", "polish the header", None).await.unwrap();
        assert_eq!(hit.name, "impeccable");
        assert_eq!(hit.arguments, "polish the header");
        assert!(hit.text.contains(&format!("Skill directory: {}", resolve(&root.join("impeccable")).display())), "{}", hit.text);
        assert!(hit.text.ends_with("No argument: show the menu.\n\nARGUMENTS: polish the header"), "{}", hit.text);
        assert!(hit.text.starts_with("The user ran `/impeccable`"), "{}", hit.text);
        let info = discover_in(std::slice::from_ref(&root), &[], None);
        assert_eq!(info[0].argument_hint.as_deref(), Some("[command] [target]"));
    }

    /// A profile loads its skills for the model whoever may run them by hand.
    #[tokio::test]
    async fn a_profile_loads_a_skill_the_user_cannot_run() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().to_path_buf();
        skill_dir(&root, "background", "user-invocable: false\n", "Only the model runs this.");
        let (name, text) = profile_skill_in(std::slice::from_ref(&root), &[], "background", None).await.unwrap();
        assert_eq!(name, "background");
        assert!(text.contains("Skill directory:") && text.ends_with("Only the model runs this."), "{text}");
        assert!(profile_skill_in(std::slice::from_ref(&root), &[], "missing", None).await.is_none());
    }

    /// A skill turned off in its SKILL.md (both flags, here under `metadata`)
    /// is not loaded by a profile that names it; one only the user runs is.
    #[tokio::test]
    async fn a_profile_does_not_load_a_skill_that_is_turned_off() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().to_path_buf();
        skill_dir(&root, "off", "metadata:\n  disable-model-invocation: \"true\"\n  user-invocable: \"false\"\n", "body");
        skill_dir(&root, "slash-only", "disable-model-invocation: true\n", "body");
        assert!(profile_skill_in(std::slice::from_ref(&root), &[], "off", None).await.is_none());
        assert!(profile_skill_in(std::slice::from_ref(&root), &[], "slash-only", None).await.is_some());
    }

    #[tokio::test]
    async fn no_invocation_for_an_unknown_name_or_a_skill_only_the_model_runs() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().to_path_buf();
        skill_dir(&root, "background", "user-invocable: false\n", "body");
        skill_dir(&root, "background-metadata", "metadata:\n  user-invocable: \"False\"\n", "body");
        std::fs::create_dir_all(root.join("broken")).unwrap();
        std::fs::write(root.join("broken/SKILL.md"), "---\nname: [unclosed\n---\nbody").unwrap();
        skill_dir(&root, "fine", "", "body");
        assert!(invoke_in(std::slice::from_ref(&root), &[], "nope", "", None).await.is_none());
        assert!(invoke_in(std::slice::from_ref(&root), &[], "background", "", None).await.is_none());
        assert!(invoke_in(std::slice::from_ref(&root), &[], "background-metadata", "", None).await.is_none(), "the flag under metadata counts too");
        assert!(invoke_in(std::slice::from_ref(&root), &[], "fine", "", None).await.is_some(), "a broken skill before it does not block it");
        let skills = discover_in(std::slice::from_ref(&root), &[], None);
        for name in ["background", "background-metadata"] {
            assert!(!skills.iter().find(|s| s.name == name).unwrap().user_invocable, "{name} stays out of the / menu");
        }
    }
}
