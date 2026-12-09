//! Session interaction modes: Code (the default) and Plan, where only the
//! read-only tools and the plan tools run.

use anyhow::{anyhow, Result};
use appv3_db::{self as db, DbPool, NewMessage};
use appv3_tools::ToolContext;
use serde_json::{json, Map, Value};

/// `extra.interaction_mode_prompt_version` of the notes written now. Notes
/// without it are version 1 (the `<proposed_plan>` instructions); version 2
/// wrote implementation-shaped plans; version 3 wrote reviewer-shaped plans
/// with visuals in the plan's attachments folder; version 4 submits with
/// `plan` (`submit: true`) instead of `submit_plan`.
pub const MODE_PROMPT_VERSION: u64 = 4;
const MODE_PROMPT_VERSION_KEY: &str = "interaction_mode_prompt_version";

/// Appended to the Plan-mode note that replaces a version-1 one.
pub const PLAN_PROMPT_UPGRADE: &str = "These Plan mode instructions replace the earlier ones in this conversation: write the plan with the `plan` tool and submit it with `submit: true` instead of a `<proposed_plan>` block.";

/// Run-metadata key the turn's mode travels under, to its tools.
const RUN_META: &str = "interaction_mode";

/// A session's mode. Stored, sent and put in a turn's metadata as `"code"`
/// or `"plan"`; any other value reads as Code, as it always has.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum InteractionMode {
    #[default]
    Code,
    Plan,
}

impl InteractionMode {
    pub fn parse(value: &str) -> Self {
        if value == "plan" {
            Self::Plan
        } else {
            Self::Code
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Code => "code",
            Self::Plan => "plan",
        }
    }

    /// The running turn's mode, from its metadata.
    pub(crate) fn of_run(meta: &Map<String, Value>) -> Self {
        meta.get(RUN_META).and_then(Value::as_str).map(Self::parse).unwrap_or_default()
    }

    /// The mode of the turn a tool call runs in.
    pub(crate) fn of_call(ctx: &ToolContext) -> Self {
        Self::of_run(&ctx.metadata.lock().unwrap())
    }

    pub(crate) fn insert_into(self, meta: &mut Map<String, Value>) {
        meta.insert(RUN_META.into(), json!(self.as_str()));
    }
}

pub fn tool_allowed_in_mode(mode: InteractionMode, tool: &str) -> bool {
    mode != InteractionMode::Plan || crate::tool_registry::allowed_in_plan_mode(tool)
}

/// The mode note for `mode`. A member (delegated agent) follows its lead's
/// mode but has none of the plan or question tools, so it gets its own note.
pub fn transition_instruction(mode: InteractionMode, member: bool) -> &'static str {
    crate::prompts::s(match (mode, member) {
        (InteractionMode::Plan, false) => "mode_plan",
        (InteractionMode::Code, false) => "mode_code",
        (InteractionMode::Plan, true) => "mode_plan_member",
        (InteractionMode::Code, true) => "mode_code_member",
    })
}

/// The newest instruction-note version for `mode`, or `None` without one.
async fn mode_prompt_version(pool: &DbPool, sid: &str, mode: InteractionMode) -> Result<Option<u64>> {
    let rows: Vec<Option<String>> =
        sqlx::query_scalar("SELECT extra FROM session_messages WHERE session_id = ? AND kind = 'note'").bind(db::codec::db_id(sid)).fetch_all(pool).await?;
    Ok(rows
        .iter()
        .filter_map(|e| {
            let v = db::codec::json_col(e.as_deref())?;
            let is_prompt = v.get("interaction_mode").and_then(|m| m.as_str()) == Some(mode.as_str()) && v.get("interaction_mode_prompt") == Some(&Value::Bool(true));
            is_prompt.then(|| v.get(MODE_PROMPT_VERSION_KEY).and_then(Value::as_u64).unwrap_or(1))
        })
        .max())
}

async fn append_mode_prompt(pool: &DbPool, sid: &str, mode: InteractionMode, transition: bool, upgrade: bool) -> Result<()> {
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert("interaction_mode".into(), json!(mode.as_str()));
    extra.insert("interaction_mode_prompt".into(), json!(true));
    extra.insert(MODE_PROMPT_VERSION_KEY.into(), json!(MODE_PROMPT_VERSION));
    if transition {
        extra.insert("interaction_mode_transition".into(), json!(true));
    }
    let member = db::get_session(pool, sid).await?.is_some_and(|s| s.parent_session_id.is_some());
    let mut text = transition_instruction(mode, member).to_string();
    if upgrade {
        text.push_str("\n\n");
        text.push_str(PLAN_PROMPT_UPGRADE);
    }
    db::save_message(pool, sid, NewMessage { kind: Some("note".into()), pinned: Some(true), extra: Some(extra), ..NewMessage::user(text) }).await?;
    db::bump_history_revision(pool, sid, true).await
}

/// `ensure_session_interaction_mode_prompt`. A Plan-mode session whose note
/// is older than [`MODE_PROMPT_VERSION`] gets a new note that replaces it.
/// Only a version-1 note (before the plan tools) also gets the upgrade line.
pub async fn ensure_prompt(pool: &DbPool, sid: &str, mode: InteractionMode) -> Result<bool> {
    if mode != InteractionMode::Plan {
        return Ok(false);
    }
    let upgrade = match mode_prompt_version(pool, sid, mode).await? {
        Some(v) if v >= MODE_PROMPT_VERSION => return Ok(false),
        Some(v) => v == 1,
        None => false,
    };
    append_mode_prompt(pool, sid, mode, false, upgrade).await?;
    Ok(true)
}

/// `set_session_interaction_mode` → `(session, changed)`. `mode` is the
/// API's `"code"` or `"plan"`; a row holding any other string changes to it.
pub async fn set_mode(pool: &DbPool, sid: &str, mode: &str) -> Result<(db::ChatSession, bool)> {
    let mode = InteractionMode::parse(mode);
    let session = db::get_session(pool, sid).await?.ok_or_else(|| anyhow!("Session not found."))?;
    if session.parent_session_id.is_some() {
        return Err(anyhow!("Session not found."));
    }
    if session.interaction_mode == mode.as_str() {
        return Ok((session, false));
    }
    db::update_session(pool, sid, db::SessionUpdate { interaction_mode: Some(mode.as_str().to_string()), ..Default::default() }).await?;
    append_mode_prompt(pool, sid, mode, true, false).await?;
    let s = db::get_session(pool, sid).await?.ok_or_else(|| anyhow!("Session not found."))?;
    Ok((s, true))
}

/// Align a subagent session with its lead's current mode; returns the mode.
///
/// Members persist across delegations and each turn reads the member's own
/// row, so a mode copied at spawn goes stale when the lead switches: a member
/// spawned in Code mode could still edit files after the lead entered Plan
/// mode, where `team` stays available. The member gets the same
/// transition note its lead got.
pub async fn follow_lead(pool: &DbPool, sid: &str, session: &db::ChatSession) -> Result<InteractionMode> {
    let own = InteractionMode::parse(&session.interaction_mode);
    let Some(lead_id) = session.parent_session_id.as_deref() else {
        return Ok(own);
    };
    let Some(lead) = db::get_session(pool, lead_id).await? else {
        return Ok(own);
    };
    let mode = InteractionMode::parse(&lead.interaction_mode);
    if mode != own {
        db::update_session(pool, sid, db::SessionUpdate { interaction_mode: Some(mode.as_str().to_string()), ..Default::default() }).await?;
        append_mode_prompt(pool, sid, mode, true, false).await?;
    }
    Ok(mode)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn pool(dir: &tempfile::TempDir) -> DbPool {
        db::create_pool(dir.path().join("oad.db")).await.unwrap()
    }

    async fn session(pool: &DbPool, parent: Option<&str>, mode: &str) -> String {
        let id = uuid::Uuid::now_v7();
        db::create_session(
            pool,
            db::NewSession { id: Some(id), parent_session_id: parent.map(String::from), workspace: "/tmp/ws".into(), interaction_mode: Some(mode.into()), ..Default::default() },
        )
        .await
        .unwrap();
        id.to_string()
    }

    async fn mode_notes(pool: &DbPool, sid: &str) -> Vec<String> {
        let rows = db::llm_window_rows(pool, sid, false).await.unwrap();
        rows.iter()
            .filter_map(|r| {
                let e = r.extra_json()?;
                (e.get("interaction_mode_prompt") == Some(&Value::Bool(true))).then(|| e["interaction_mode"].as_str().unwrap_or_default().to_string())
            })
            .collect()
    }

    async fn follow(pool: &DbPool, sid: &str) -> InteractionMode {
        let row = db::get_session(pool, sid).await.unwrap().unwrap();
        follow_lead(pool, sid, &row).await.unwrap()
    }

    async fn last_note(pool: &DbPool, sid: &str) -> String {
        let rows = db::llm_window_rows(pool, sid, false).await.unwrap();
        rows.last().and_then(|r| r.content.clone()).unwrap_or_default()
    }

    /// A member has no `plan`, `ask_human` or `todo`, so
    /// it gets its own notes rather than the lead's instructions for them.
    #[tokio::test]
    async fn subagent_mode_notes_are_written_for_a_subagent() {
        let dir = tempfile::tempdir().unwrap();
        let pool = pool(&dir).await;
        let lead = session(&pool, None, "code").await;
        let child = session(&pool, Some(&lead), "code").await;

        set_mode(&pool, &lead, "plan").await.unwrap();
        follow(&pool, &child).await;
        let plan = last_note(&pool, &child).await;
        set_mode(&pool, &lead, "code").await.unwrap();
        follow(&pool, &child).await;
        let code = last_note(&pool, &child).await;

        assert_eq!(plan, transition_instruction(InteractionMode::Plan, true));
        assert_eq!(code, transition_instruction(InteractionMode::Code, true));
        for note in [&plan, &code] {
            for lead_only in ["submit: true", "ask_human", "`todo`", "`plan` tool"] {
                assert!(!note.contains(lead_only), "a subagent note names {lead_only}: {note}");
            }
        }
        assert!(plan.contains("The agent that handed you this work is in Plan mode"), "{plan}");
        assert_eq!(last_note(&pool, &lead).await, transition_instruction(InteractionMode::Code, false), "the lead keeps its own note");
    }

    #[tokio::test]
    async fn a_subagent_resumed_in_plan_mode_gets_the_subagent_note() {
        let dir = tempfile::tempdir().unwrap();
        let pool = pool(&dir).await;
        let lead = session(&pool, None, "plan").await;
        let child = session(&pool, Some(&lead), "plan").await;

        assert!(ensure_prompt(&pool, &child, InteractionMode::Plan).await.unwrap());

        assert_eq!(last_note(&pool, &child).await, transition_instruction(InteractionMode::Plan, true));
    }

    /// The Plan note says every other tool returns an error, so it must name
    /// each tool Plan mode allows.
    #[test]
    fn the_plan_note_names_every_tool_plan_mode_allows() {
        let note = transition_instruction(InteractionMode::Plan, false);
        assert!(note.contains("Other tools return an error in Plan mode."), "{note}");
        for tool in crate::tool_registry::plan_mode_tools() {
            assert!(note.contains(&format!("`{tool}`")), "the Plan note does not name `{tool}`");
        }
    }

    #[test]
    fn modes_keep_their_strings_and_anything_else_is_code() {
        // The stored and wire strings stay `"code"` and `"plan"`; anything
        // else (or no mode in a turn's metadata) is Code.
        for mode in [InteractionMode::Code, InteractionMode::Plan] {
            let mut meta = Map::new();
            mode.insert_into(&mut meta);
            assert_eq!(meta["interaction_mode"], json!(mode.as_str()));
            assert_eq!(InteractionMode::of_run(&meta), mode);
            assert_eq!(InteractionMode::parse(mode.as_str()), mode);
        }
        assert_eq!(InteractionMode::parse(""), InteractionMode::Code);
        assert_eq!(InteractionMode::parse("Plan"), InteractionMode::Code);
        assert_eq!(InteractionMode::of_run(&Map::new()), InteractionMode::Code);
    }

    /// A member spawned in Code mode must not keep write access after the
    /// lead enters Plan mode (`team` stays available in Plan mode).
    #[tokio::test]
    async fn subagent_enters_plan_mode_with_its_lead() {
        let dir = tempfile::tempdir().unwrap();
        let pool = pool(&dir).await;
        let lead = session(&pool, None, "code").await;
        let child = session(&pool, Some(&lead), "code").await;
        set_mode(&pool, &lead, "plan").await.unwrap();

        assert_eq!(follow(&pool, &child).await, InteractionMode::Plan);
        assert_eq!(db::get_session(&pool, &child).await.unwrap().unwrap().interaction_mode, "plan");
        assert_eq!(mode_notes(&pool, &child).await, vec!["plan"]);
    }

    #[tokio::test]
    async fn subagent_leaves_plan_mode_with_its_lead() {
        let dir = tempfile::tempdir().unwrap();
        let pool = pool(&dir).await;
        let lead = session(&pool, None, "plan").await;
        let child = session(&pool, Some(&lead), "plan").await;
        ensure_prompt(&pool, &child, InteractionMode::Plan).await.unwrap();
        set_mode(&pool, &lead, "code").await.unwrap();

        assert_eq!(follow(&pool, &child).await, InteractionMode::Code);
        assert_eq!(db::get_session(&pool, &child).await.unwrap().unwrap().interaction_mode, "code");
        assert_eq!(mode_notes(&pool, &child).await, vec!["plan", "code"]);
    }

    #[tokio::test]
    async fn following_an_unchanged_lead_adds_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let pool = pool(&dir).await;
        let lead = session(&pool, None, "plan").await;
        let child = session(&pool, Some(&lead), "plan").await;
        ensure_prompt(&pool, &child, InteractionMode::Plan).await.unwrap();

        assert_eq!(follow(&pool, &child).await, InteractionMode::Plan);
        assert_eq!(follow(&pool, &lead).await, InteractionMode::Plan);
        assert_eq!(mode_notes(&pool, &child).await, vec!["plan"]);
        assert!(mode_notes(&pool, &lead).await.is_empty());
    }

    /// A Plan-mode session from before the plan tools still has the
    /// `<proposed_plan>` instructions; its next turn gets the new ones once.
    #[tokio::test]
    async fn an_outdated_plan_note_is_replaced_once() {
        let dir = tempfile::tempdir().unwrap();
        let pool = pool(&dir).await;
        let sid = session(&pool, None, "plan").await;
        let mut extra = Map::new();
        extra.insert("hidden_from_user".into(), json!(true));
        extra.insert("interaction_mode".into(), json!("plan"));
        extra.insert("interaction_mode_prompt".into(), json!(true));
        db::save_message(&pool, &sid, NewMessage { kind: Some("note".into()), pinned: Some(true), extra: Some(extra), ..NewMessage::user("<proposed_plan> rules") }).await.unwrap();

        assert!(ensure_prompt(&pool, &sid, InteractionMode::Plan).await.unwrap());
        assert!(!ensure_prompt(&pool, &sid, InteractionMode::Plan).await.unwrap());
        let rows = db::llm_window_rows(&pool, &sid, false).await.unwrap();
        let last = rows.last().unwrap();
        assert!(last.content.as_deref().unwrap().ends_with(PLAN_PROMPT_UPGRADE));
        assert_eq!(last.extra_json().unwrap()[MODE_PROMPT_VERSION_KEY], json!(MODE_PROMPT_VERSION));
        assert_eq!(mode_notes(&pool, &sid).await, vec!["plan", "plan"]);
    }

    #[tokio::test]
    async fn a_new_plan_session_gets_the_current_note_without_the_upgrade_line() {
        let dir = tempfile::tempdir().unwrap();
        let pool = pool(&dir).await;
        let sid = session(&pool, None, "plan").await;
        assert!(ensure_prompt(&pool, &sid, InteractionMode::Plan).await.unwrap());
        let rows = db::llm_window_rows(&pool, &sid, false).await.unwrap();
        let text = rows.last().unwrap().content.clone().unwrap();
        assert!(text.contains("`submit: true`") && !text.contains("submit_plan") && !text.contains(PLAN_PROMPT_UPGRADE));
        for section in ["**Outcome:**", "**Decisions:**", "**Preview:**", "## Appendix", "### Visuals", "`mermaid`", ".agents/plans/"] {
            assert!(text.contains(section), "missing {section}");
        }
    }

    /// A Plan-mode session with a version-2 note gets the current one once,
    /// without the `<proposed_plan>` upgrade line.
    #[tokio::test]
    async fn an_outdated_v2_plan_note_is_refreshed_once() {
        let dir = tempfile::tempdir().unwrap();
        let pool = pool(&dir).await;
        let sid = session(&pool, None, "plan").await;
        let mut extra = Map::new();
        extra.insert("hidden_from_user".into(), json!(true));
        extra.insert("interaction_mode".into(), json!("plan"));
        extra.insert("interaction_mode_prompt".into(), json!(true));
        extra.insert(MODE_PROMPT_VERSION_KEY.into(), json!(2));
        db::save_message(&pool, &sid, NewMessage { kind: Some("note".into()), pinned: Some(true), extra: Some(extra), ..NewMessage::user("v2 rules") }).await.unwrap();

        assert!(ensure_prompt(&pool, &sid, InteractionMode::Plan).await.unwrap());
        assert!(!ensure_prompt(&pool, &sid, InteractionMode::Plan).await.unwrap());
        let rows = db::llm_window_rows(&pool, &sid, false).await.unwrap();
        let text = rows.last().unwrap().content.clone().unwrap();
        assert_eq!(text, transition_instruction(InteractionMode::Plan, false));
    }
}
