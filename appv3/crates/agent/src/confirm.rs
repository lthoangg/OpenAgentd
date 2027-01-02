//! Changes the user confirms on a card before they apply.
//!
//! A tool that changes OpenAgentd's setup (an MCP server, a repository's
//! workspace groups, the sidebar's workspaces) does not apply the change itself: it validates it,
//! stores it on a pending question of kind [`CONFIRM_KIND`] and pauses the
//! turn. The card is the ordinary question card with **Apply** and
//! **Cancel**. When the user answers, [`answer`] runs on the server: only
//! **Apply** runs the stored change, through the applier registered for its
//! `type`, which checks it against the current state first. The model never
//! sees an "apply" step it could take on its own.

use appv3_db::{self as db, DbPool, PendingQuestion};
use appv3_tools::{Suspension, ToolContext, ToolError, ToolOutput, ToolResult};
use futures::future::BoxFuture;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, OnceLock, RwLock};

pub const CONFIRM_KIND: &str = "confirm_change";
pub const APPLY_LABEL: &str = "Apply";
pub const CANCEL_LABEL: &str = "Cancel";
/// Longest typed answer (the user's reason for not applying).
pub const MAX_ANSWER_CHARS: usize = 2000;

/// The tool result of a confirming call that was not run because another
/// call in the same response already waits on the user.
pub const CONFIRM_DEFERRED: &str =
    "Not run: this response already waits on the human (a question or another change to confirm), and they confirm one change at a time. Call it again after they answer.";

/// A change ready for the card: what the user reads, and what applies.
pub struct Proposal {
    /// One paragraph (inline Markdown) saying exactly what changes.
    pub question: String,
    /// The Apply option's description: the effect of applying.
    pub apply: String,
    /// Stored on the question; `type` names its applier.
    pub change: Value,
}

/// Applies a stored change, or says why it no longer can. `Ok` is the
/// outcome the agent reads (with no secrets in it).
pub type Applier = Arc<dyn Fn(DbPool, Value) -> BoxFuture<'static, Result<String, String>> + Send + Sync>;

fn appliers() -> &'static RwLock<HashMap<String, Applier>> {
    static A: OnceLock<RwLock<HashMap<String, Applier>>> = OnceLock::new();
    A.get_or_init(Default::default)
}

/// Register how changes of `change_type` apply (the MCP crate registers its own).
pub fn register_applier(change_type: &str, f: Applier) {
    appliers().write().unwrap().insert(change_type.to_string(), f);
}

fn applier(change_type: &str) -> Option<Applier> {
    use crate::workspace_changes as wc;
    match change_type {
        crate::workspace_groups::SET_GROUPS_CHANGE => return Some(Arc::new(|pool, change| Box::pin(async move { crate::workspace_groups::apply(&pool, &change).await }))),
        wc::ADD_CHANGE => return Some(Arc::new(|pool, change| Box::pin(async move { wc::apply_add(&pool, &change).await }))),
        wc::HIDE_CHANGE => return Some(Arc::new(|pool, change| Box::pin(async move { wc::apply_hide(&pool, &change).await }))),
        wc::RELOCATE_CHANGE => return Some(Arc::new(|pool, change| Box::pin(async move { wc::apply_relocate(&pool, &change).await }))),
        _ => {}
    }
    appliers().read().unwrap().get(change_type).cloned()
}

/// Whether `name(arguments)` opens a confirmation card, so the agent loop
/// runs it last, like a question.
pub fn opens(name: &str, arguments: &str) -> bool {
    let action = serde_json::from_str::<Value>(arguments).ok().and_then(|a| a.get("action").and_then(Value::as_str).map(|s| s.trim().to_string())).unwrap_or_default();
    match name {
        "mcp" => matches!(action.as_str(), "save" | "remove"),
        "team" => matches!(action.as_str(), "set_groups" | "add_workspace" | "hide_workspace" | "relocate_workspace"),
        _ => false,
    }
}

/// The `pending_questions` payload of a confirmation card.
pub fn payload(p: &Proposal) -> Value {
    json!({
        "kind": CONFIRM_KIND,
        "change": p.change,
        "questions": [{
            "question": p.question,
            "header": "Confirm change",
            "options": [
                {"label": APPLY_LABEL, "description": p.apply, "recommended": false},
                {"label": CANCEL_LABEL, "description": "Change nothing.", "recommended": false},
            ],
            "multiple": false,
            "custom": true,
        }],
    })
}

/// Open the card for `proposal` and pause the turn. `pool` falls back to
/// the agent manager's.
pub async fn ask(ctx: &ToolContext, pool: Option<&DbPool>, tool_name: &str, proposal: Proposal) -> ToolResult {
    let pool = match pool.cloned().or_else(crate::manager::try_pool) {
        Some(p) => p,
        None => return Err(ToolError::Execution("This change needs the human's confirmation, and there is no session to ask in.".into())),
    };
    let Some(session_id) = ctx.session_id.clone().filter(|s| !s.is_empty()) else {
        return Err(ToolError::Execution("This change needs the human's confirmation, and there is no session to ask in.".into()));
    };
    if ctx.tool_call_id.is_empty() {
        return Ok(ToolOutput::text("The change could not be shown to the human (no tool call id). Nothing changed."));
    }
    let payload = payload(&proposal);
    let row = db::create_pending_question_with(&pool, &session_id, &ctx.tool_call_id, tool_name, &payload).await.map_err(ToolError::exec)?;
    let sid = db::codec::api_uuid(&db::codec::db_id(&session_id));
    let qid = db::codec::api_uuid(&row.id);
    crate::store().push_event(&sid, &crate::events::question_asked(&row), false);
    let headline = proposal.question.clone();
    crate::tools::publish_input_needed(&pool, &session_id, Some(&qid), "Confirm change", crate::tools::Ask::Open, |_| headline).await;
    tracing::info!("confirm_change_opened session_id={} question_id={} type={}", sid, qid, proposal.change["type"].as_str().unwrap_or(""));
    Err(ToolError::Suspended(Suspension::Question { question_id: qid, session_id: sid }))
}

/// The user's answer to a card.
#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    Apply,
    /// Cancel, with what they typed instead, if anything.
    Cancel(Option<String>),
}

/// Only a lone **Apply** applies; anything typed is a reason not to.
pub fn decision(answers: &[Vec<String>]) -> Decision {
    let picked: Vec<String> = answers.first().into_iter().flatten().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    if picked.len() == 1 && picked[0] == APPLY_LABEL {
        return Decision::Apply;
    }
    let typed: Vec<&str> = picked.iter().map(String::as_str).filter(|s| *s != CANCEL_LABEL && *s != APPLY_LABEL).collect();
    Decision::Cancel(if typed.is_empty() { None } else { Some(typed.join("\n")) })
}

/// The tool result the agent reads after the user answered.
pub fn result_text(decision: &Decision, applied: Option<&Result<String, String>>) -> String {
    match (decision, applied) {
        (Decision::Apply, Some(Ok(outcome))) => format!("The human applied the change. {outcome}"),
        (Decision::Apply, Some(Err(why))) => format!("The human chose Apply, but the change was not applied: {why} Nothing changed."),
        (Decision::Apply, None) => "The human chose Apply, but the change was not applied. Nothing changed.".into(),
        (Decision::Cancel(None), _) => "The human cancelled the change; nothing changed. Don't propose it again unless they ask.".into(),
        (Decision::Cancel(Some(said)), _) => format!("The human did not apply the change; nothing changed. They said:\n\n{said}"),
    }
}

/// The change a card stores.
pub fn change_of(row: &PendingQuestion) -> Option<Value> {
    serde_json::from_str::<Value>(&row.payload).ok().and_then(|p| p.get("change").cloned()).filter(Value::is_object)
}

/// Close the open card `question_id` with `answers`, applying its change on
/// **Apply**. `None` when it was no longer open (already answered, or the
/// user moved on). The card is held from the check to the close
/// ([`db::hold_question`]), so a change applies at most once and only on a
/// card nothing else closed meanwhile.
pub async fn answer(pool: &DbPool, session_id: &str, question_id: &str, answers: &[Vec<String>]) -> anyhow::Result<Option<String>> {
    let hold = db::hold_question(question_id).await;
    let Some(row) = db::get_question(pool, question_id).await?.filter(|r| crate::question::QuestionState::of(r).is_pending()) else { return Ok(None) };
    let decision = decision(answers);
    let applied = match decision {
        Decision::Apply => Some(apply(pool, &row).await),
        Decision::Cancel(_) => None,
    };
    let text = result_text(&decision, applied.as_ref());
    let av = json!(answers);
    if crate::question::answer(pool, &hold, &av, Some(&text)).await?.is_none() {
        return Ok(None);
    }
    tracing::info!("confirm_change_answered session_id={} question_id={} applied={}", session_id, question_id, matches!(applied, Some(Ok(_))));
    Ok(Some(text))
}

/// Close a confirmation card: **Apply** runs its stored change on the
/// server (never the agent), then the turn resumes with the outcome. The
/// answer is `false` when no live agent took it and the turn ended instead.
/// The caller has checked the answers' length.
pub async fn answer_and_resume(pool: &DbPool, session_id: &str, question_id: &str, answers: &[Vec<String>]) -> Result<bool, ConfirmAnswerError> {
    let Some(_) = answer(pool, session_id, question_id, answers).await? else {
        return Err(ConfirmAnswerError::AlreadyResolved);
    };
    crate::store().push_event(session_id, &crate::events::question_answered(question_id, session_id, &json!(answers)), true);
    let resumed = crate::question::resume_agent(pool, session_id, question_id).await;
    if !resumed {
        crate::question::end_turn(pool, session_id).await;
    }
    tracing::info!("confirm_change_answer_handled session_id={} question_id={} resumed={}", session_id, question_id, resumed);
    Ok(resumed)
}

/// Why closing a confirmation card failed.
#[derive(Debug, thiserror::Error)]
pub enum ConfirmAnswerError {
    /// The card is no longer open: the 409 detail.
    #[error("Question already resolved.")]
    AlreadyResolved,
    /// Storing or announcing the answer failed: the plain 500.
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

async fn apply(pool: &DbPool, row: &PendingQuestion) -> Result<String, String> {
    let change = change_of(row).ok_or("the card holds no change.")?;
    let ty = change["type"].as_str().unwrap_or_default().to_string();
    let f = applier(&ty).ok_or_else(|| format!("no way to apply a '{ty}' change."))?;
    f(pool.clone(), change).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(items: &[&str]) -> Vec<Vec<String>> {
        vec![items.iter().map(|s| s.to_string()).collect()]
    }

    #[test]
    fn only_a_lone_apply_applies() {
        assert_eq!(decision(&a(&["Apply"])), Decision::Apply);
        assert_eq!(decision(&a(&[" Apply "])), Decision::Apply);
        assert_eq!(decision(&a(&["Cancel"])), Decision::Cancel(None));
        assert_eq!(decision(&[]), Decision::Cancel(None));
        assert_eq!(decision(&a(&["apply"])), Decision::Cancel(Some("apply".into())), "a typed answer is not the option");
        assert_eq!(decision(&a(&["Apply", "but only on Monday"])), Decision::Cancel(Some("but only on Monday".into())));
        assert_eq!(decision(&a(&["Use port 9000"])), Decision::Cancel(Some("Use port 9000".into())));
    }

    #[test]
    fn the_result_says_whether_anything_changed() {
        assert_eq!(result_text(&Decision::Apply, Some(&Ok("Server 'x' is ready.".into()))), "The human applied the change. Server 'x' is ready.");
        assert!(result_text(&Decision::Apply, Some(&Err("it changed since.".into()))).ends_with("not applied: it changed since. Nothing changed."));
        assert!(result_text(&Decision::Cancel(None), None).starts_with("The human cancelled the change; nothing changed."));
        assert!(result_text(&Decision::Cancel(Some("Not now".into())), None).ends_with("They said:\n\nNot now"));
    }

    #[test]
    fn mutating_actions_open_a_card() {
        assert!(opens("mcp", r#"{"action": "save", "server": "x"}"#));
        assert!(opens("mcp", r#"{"action": "remove"}"#));
        assert!(!opens("mcp", r#"{"action": "servers"}"#));
        assert!(!opens("mcp", r#"{"action": "call"}"#));
        assert!(opens("team", r#"{"action": "set_groups"}"#));
        assert!(opens("team", r#"{"action": "relocate_workspace"}"#));
        assert!(opens("team", r#"{"action": "add_workspace"}"#));
        assert!(opens("team", r#"{"action": "hide_workspace"}"#));
        assert!(!opens("team", r#"{"action": "list"}"#));
        assert!(!opens("workspace", r#"{"action": "list"}"#));
        assert!(!opens("workspace", "not json"));
        assert!(!opens("shell", r#"{"action": "save"}"#));
    }

    #[test]
    fn the_card_is_a_question_with_apply_and_cancel() {
        let p = payload(&Proposal { question: "Add `x`.".into(), apply: "Starts it now.".into(), change: json!({"type": "t"}) });
        assert_eq!(p["kind"], CONFIRM_KIND);
        assert_eq!(p["change"], json!({"type": "t"}));
        let labels: Vec<&str> = p["questions"][0]["options"].as_array().unwrap().iter().map(|o| o["label"].as_str().unwrap()).collect();
        assert_eq!(labels, vec![APPLY_LABEL, CANCEL_LABEL]);
    }
}
