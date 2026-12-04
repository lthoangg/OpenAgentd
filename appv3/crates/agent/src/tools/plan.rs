//! `plan` — the lead's session plan and its review gate.
//!
//! `action` writes the plan file ([`crate::plan`]) in either mode: `write`
//! and `edit` revise the current plan, `new` closes it (its file stays) and
//! starts a fresh one for different work;
//! `submit: true` then opens a plan review, a `pending_questions` row with
//! `payload.kind = "plan_review"`, and pauses the turn like `ask_user`. The
//! answer route closes it ([`crate::plan::resolve_review`]). A failed save
//! opens no review. The review was a separate `submit_plan` tool before;
//! old transcripts and reviews still carry that name.

use super::{invalid_args, lax_bool, publish_input_needed};
use crate::events;
use crate::plan::{self, PlanChange, PlanEdit, PlanTarget, APPROVE_LABEL, PLAN_REVIEW_KIND, REQUEST_CHANGES_LABEL};
use crate::stream_store::store;
use appv3_db::DbPool;
use appv3_tools::{denied, Suspension, Tool, ToolContext, ToolError, ToolOutput, ToolResult};
use async_trait::async_trait;
use serde_json::{json, Value};
use std::path::Path;

pub const PLAN_TOOL: &str = "plan";
/// The review tool before it merged into `plan`.
pub const LEGACY_SUBMIT_PLAN_TOOL: &str = "submit_plan";
/// Turn metadata: tool call id → why that call's `submit` is held back. The
/// agent loop sets it for the submissions it does not open (another call in
/// the response asks or submits); the call still saves its change.
pub const HELD_SUBMITS_META: &str = "plan_submits_held";
/// Why a `plan` call in a turn nobody watches saves without a review.
pub const UNATTENDED_SUBMIT: &str =
    "Not submitted for review: a scheduled task started this turn, so nobody is there to review it. Decide on your own and explain your choices in your final reply.";
const ONE_SHOT_RUN_SUBMIT: &str =
    "Not submitted for review: this is a one-shot run, so nobody is there to review it. Decide on your own and explain your choices in your final reply.";
const MAX_EDITS: usize = 20;
const MAX_SUMMARY_CHARS: usize = 600;

fn in_plan_mode(ctx: &ToolContext) -> bool {
    ctx.metadata.lock().unwrap().get("interaction_mode").and_then(Value::as_str) == Some("plan")
}

fn submit_flag(v: Option<&Value>) -> Result<bool, String> {
    match v {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        Some(Value::String(s)) if s.trim().eq_ignore_ascii_case("true") => Ok(true),
        Some(Value::String(s)) if s.trim().eq_ignore_ascii_case("false") => Ok(false),
        Some(_) => Err("submit: Input should be a valid boolean".into()),
    }
}

/// Whether a `plan` call's raw arguments ask for a review, so the agent
/// loop runs it last and pauses on it.
pub fn submits(arguments: &str) -> bool {
    serde_json::from_str::<Value>(arguments).ok().is_some_and(|a| submit_flag(a.get("submit")) == Ok(true))
}

/// Hold back `call_id`'s review for `reason`; see [`HELD_SUBMITS_META`].
pub fn hold_submit(meta: &std::sync::Mutex<serde_json::Map<String, Value>>, call_id: &str, reason: &str) {
    let mut m = meta.lock().unwrap();
    let held = m.entry(HELD_SUBMITS_META).or_insert_with(|| json!({}));
    if let Some(held) = held.as_object_mut() {
        held.insert(call_id.to_string(), json!(reason));
    }
}

/// Why this call's review is held back, if it is; consumes the entry.
fn take_held_submit(ctx: &ToolContext) -> Option<String> {
    let mut m = ctx.metadata.lock().unwrap();
    let held = m.get_mut(HELD_SUBMITS_META)?.as_object_mut()?;
    let reason = held.remove(&ctx.tool_call_id)?.as_str().map(String::from);
    if held.is_empty() {
        m.remove(HELD_SUBMITS_META);
    }
    reason
}

/// Why a submission in a turn nobody watches saves without a review, if this
/// turn is one: a scheduled task's, a one-shot run's, or a goal turn's own
/// wording.
fn unattended_submit(ctx: &ToolContext) -> Option<String> {
    let meta = ctx.metadata.lock().unwrap();
    if !meta.get(crate::agent::UNATTENDED_META).and_then(Value::as_bool).unwrap_or(false) {
        return None;
    }
    Some(match meta.get(crate::agent::UNATTENDED_REASON_META).and_then(Value::as_str) {
        Some(crate::agent::UNATTENDED_GOAL) => crate::prompts::s("goal_unattended_submit").to_string(),
        Some(crate::agent::UNATTENDED_RUN) => ONE_SHOT_RUN_SUBMIT.to_string(),
        Some(crate::agent::UNATTENDED_DELEGATE) => "Not submitted for review: you work for the agent that sent your task. Put the plan in your final answer.".to_string(),
        _ => UNATTENDED_SUBMIT.to_string(),
    })
}

/// A JSON value models sometimes send as a string holding JSON.
fn unstring(v: &Value) -> Value {
    match v {
        Value::String(s) => serde_json::from_str(s.trim()).unwrap_or_else(|_| v.clone()),
        other => other.clone(),
    }
}

enum PlanArgs {
    Write(String),
    Edit(Vec<PlanEdit>),
    New(String),
}

/// One `plan` call: an optional change, then an optional review.
struct PlanCall {
    change: Option<PlanArgs>,
    submit: bool,
    summary: Option<String>,
}

fn parse_call(args: &Value) -> Result<PlanCall, Vec<String>> {
    let submit = submit_flag(args.get("submit")).map_err(|e| vec![e]);
    let summary = parse_summary(args);
    let change = match args.get("action") {
        None | Some(Value::Null) => Ok(None),
        Some(_) => parse_plan_args(args).map(Some),
    };
    match (change, submit, summary) {
        (Ok(None), Ok(false), _) => Err(vec!["action: Field required unless submit is true".into()]),
        (Ok(change), Ok(submit), Ok(summary)) => Ok(PlanCall { change, submit, summary }),
        (c, s, m) => Err([c.err(), s.err(), m.err()].into_iter().flatten().flatten().collect()),
    }
}

fn parse_plan_args(args: &Value) -> Result<PlanArgs, Vec<String>> {
    let text = |v: Option<&Value>, loc: &str| -> Result<String, String> {
        match v {
            None | Some(Value::Null) => Err(format!("{loc}: Field required")),
            Some(Value::String(s)) => Ok(s.clone()),
            Some(_) => Err(format!("{loc}: Input should be a valid string")),
        }
    };
    match args.get("action").and_then(Value::as_str) {
        Some("write") => text(args.get("content"), "content").map(PlanArgs::Write).map_err(|e| vec![e]),
        Some("new") => text(args.get("content"), "content").map(PlanArgs::New).map_err(|e| vec![e]),
        Some("edit") => {
            let raw = args.get("edits").map(unstring);
            let items = match raw {
                None | Some(Value::Null) => return Err(vec!["edits: Field required".into()]),
                Some(Value::Array(a)) => a,
                Some(_) => return Err(vec!["edits: Input should be a valid list".into()]),
            };
            if items.is_empty() || items.len() > MAX_EDITS {
                return Err(vec![format!("edits: List should have 1 to {MAX_EDITS} items, not {}", items.len())]);
            }
            let mut errs = vec![];
            let mut edits = vec![];
            for (i, e) in items.iter().enumerate() {
                match (text(e.get("old"), &format!("edits -> {i} -> old")), text(e.get("new"), &format!("edits -> {i} -> new"))) {
                    (Ok(old), Ok(new)) => edits.push(PlanEdit { old, new }),
                    (a, b) => errs.extend([a.err(), b.err()].into_iter().flatten()),
                }
            }
            if errs.is_empty() {
                Ok(PlanArgs::Edit(edits))
            } else {
                Err(errs)
            }
        }
        _ => Err(vec!["action: Input should be 'write', 'edit' or 'new'".into()]),
    }
}

/// The lead's session plan and its review (both modes).
pub struct PlanTool {
    pub session_id: String,
    /// A project workspace: the plan lives in `.agents/plans/`.
    pub coding: bool,
    pub pool: DbPool,
}

/// Save a `plan` call's change and describe the result for the model.
/// `hints` adds the Plan-mode next steps (attachments, then submit).
fn save_plan(dir: &Path, target: PlanTarget, parsed: &PlanArgs, hints: bool) -> Result<String, plan::PlanError> {
    let change = match parsed {
        PlanArgs::Write(body) => PlanChange::Write(body),
        PlanArgs::Edit(edits) => PlanChange::Edit(edits),
        PlanArgs::New(body) => PlanChange::New(body),
    };
    let out = plan::save_agent(dir, target, change)?;
    let doc = &out.doc;
    if !out.changed {
        return Ok(format!("Plan unchanged (revision {}).", doc.revision));
    }
    let lines = doc.content.lines().count();
    let plural = if lines == 1 { "" } else { "s" };
    let mut text = match (parsed, &out.closed) {
        (PlanArgs::New(_), Some(old)) => {
            format!("Started a new plan as revision {} ({lines} line{plural}) at {}. The previous plan stays at {old}.", doc.revision, doc.display_path())
        }
        (PlanArgs::New(_), None) => format!("Started a new plan as revision {} ({lines} line{plural}) at {}.", doc.revision, doc.display_path()),
        _ => format!("Plan saved as revision {} ({lines} line{plural}) at {}.", doc.revision, doc.display_path()),
    };
    if out.included_user_edits {
        text.push_str(" This revision includes the user's edits.");
    }
    if hints {
        if let Some(dir) = doc.attachments_dir() {
            text.push_str(&format!(" Put its mockups and diagrams in {dir}/ (write them with patch) and link them by that path."));
        }
        text.push_str(" Call plan with submit: true when it is ready for review.");
    }
    tracing::info!("plan_saved dir={} revision={} path={}", dir.display(), doc.revision, doc.path.display());
    Ok(text)
}

#[async_trait]
impl Tool for PlanTool {
    fn name(&self) -> &str {
        PLAN_TOOL
    }

    async fn run(&self, ctx: &ToolContext, args: Value) -> ToolResult {
        let call = parse_call(&args).map_err(|e| invalid_args(PLAN_TOOL, &e))?;
        // A held-back review still saves; the reason leads the result.
        let held = if call.submit { take_held_submit(ctx).or_else(|| unattended_submit(ctx)) } else { None };
        let dir = denied::session_artifacts_dir(Some(&self.session_id));
        let saved = match &call.change {
            Some(change) => {
                let target = if self.coding {
                    PlanTarget::Workspace { root: &ctx.denied.workspace_root, session_id: &self.session_id, denied: Some(&ctx.denied) }
                } else {
                    PlanTarget::DataDir
                };
                let hints = in_plan_mode(ctx) && (!call.submit || held.is_some());
                Some(save_plan(&dir, target, change, hints).map_err(ToolError::exec)?)
            }
            None => None,
        };
        if let Some(reason) = held {
            return Ok(ToolOutput::text(saved.map_or(reason.clone(), |s| format!("{reason}\n{s}"))));
        }
        if !call.submit {
            return Ok(ToolOutput::text(saved.unwrap_or_default()));
        }
        if let Some(reason) = self.agent_only_submit(ctx, &dir).await {
            return Ok(ToolOutput::text(saved.map_or(reason.clone(), |s| format!("{reason}\n{s}"))));
        }
        self.open_review(ctx, &dir, call.summary).await
    }
}

impl PlanTool {
    /// In a turn only agents worked in (another workspace's request, nothing
    /// the user typed), the user is not following the session, so a review
    /// would wait for nobody: the plan goes back to the sending agent in the
    /// final answer instead, as `ask_user` sends its question back.
    async fn agent_only_submit(&self, ctx: &ToolContext, dir: &Path) -> Option<String> {
        let floor = ctx.metadata.lock().unwrap().get(crate::session::TURN_FLOOR_META).and_then(Value::as_i64)?;
        if !crate::session::agent_only_since(&self.pool, &self.session_id, floor).await {
            return None;
        }
        let sender = appv3_db::latest_sent_from(&self.pool, &self.session_id).await.ok().flatten();
        let path = plan::sync(dir).map(|d| d.display_path()).unwrap_or_else(|| "the session plan".into());
        tracing::info!("plan_submit_agent_only session_id={}", self.session_id);
        Some(agent_only_submit_text(sender.as_ref(), &path))
    }

    /// Hand the plan to the user for review and pause the turn.
    async fn open_review(&self, ctx: &ToolContext, dir: &Path, summary: Option<String>) -> ToolResult {
        let doc = reviewable(dir)?;
        if ctx.tool_call_id.is_empty() {
            return Ok(ToolOutput::text("The plan could not be submitted (no tool call id). Ask the user to review it in the Plan panel."));
        }
        let in_plan = in_plan_mode(ctx);
        let payload = review_payload(doc.revision, summary.as_deref(), in_plan);
        let row = appv3_db::create_pending_question_with(&self.pool, &self.session_id, &ctx.tool_call_id, PLAN_TOOL, &payload).await.map_err(ToolError::exec)?;
        let sid = appv3_db::codec::api_uuid(&appv3_db::codec::db_id(&self.session_id));
        let qid = appv3_db::codec::api_uuid(&row.id);
        plan::open_review(dir, doc.revision, &row.id);
        let questions = payload["questions"].as_array().cloned().unwrap_or_default();
        store().push_event(&sid, &events::plan_review_asked(&qid, &sid, &ctx.tool_call_id, &questions, doc.revision), false);
        publish_input_needed(&self.pool, &self.session_id, &qid, "Plan ready", |_| summary.clone().unwrap_or_else(|| "Review the agent's plan".into())).await;
        tracing::info!("plan_review_opened session_id={} question_id={} revision={}", sid, qid, doc.revision);
        Err(ToolError::Suspended(Suspension::Question { question_id: qid, session_id: sid }))
    }
}

/// What a submit in an agent-only turn returns; `sender` is the request's
/// `extra.sent_from`.
fn agent_only_submit_text(sender: Option<&Value>, path: &str) -> String {
    let name = sender.and_then(|s| s.get("workspace_name")).and_then(Value::as_str).filter(|n| !n.is_empty()).unwrap_or("another workspace");
    let reply = sender.and_then(|s| s.get("reply")).is_some_and(|v| lax_bool(v).unwrap_or(false));
    let head = format!("Not submitted for review: the agent in workspace '{name}' sent this request, and the user is not following this session.");
    if reply {
        format!("{head} End your turn with the plan (or its path, {path}) as your final answer; it goes back to that agent, which replies with a follow-up in this session.")
    } else {
        format!("{head} No reply was asked for, so nothing goes back to it: the plan stays saved at {path} for the user. Say so in your final answer.")
    }
}

/// The `pending_questions` payload of a plan review.
pub fn review_payload(revision: u64, summary: Option<&str>, in_plan_mode: bool) -> Value {
    let question = match summary {
        Some(s) => format!("Review plan revision {revision}. {s}"),
        None => format!("Review plan revision {revision}."),
    };
    let approve_desc = if in_plan_mode { "Switch to Code mode and implement this plan." } else { "Approve and implement this plan." };
    let changes_desc = if in_plan_mode { "Stay in Plan mode and describe what to change." } else { "Describe what to change in the plan." };
    json!({
        "kind": PLAN_REVIEW_KIND,
        "plan_revision": revision,
        "summary": summary,
        "questions": [{
            "question": question,
            "header": "Plan review",
            "options": [
                {"label": APPROVE_LABEL, "description": approve_desc, "recommended": false},
                {"label": REQUEST_CHANGES_LABEL, "description": changes_desc, "recommended": false},
            ],
            "multiple": false,
            "custom": true,
        }],
    })
}

fn parse_summary(args: &Value) -> Result<Option<String>, Vec<String>> {
    match args.get("summary") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s.chars().count() > MAX_SUMMARY_CHARS => Err(vec![format!("summary: String should have at most {MAX_SUMMARY_CHARS} characters")]),
        Some(Value::String(s)) => Ok(Some(s.trim().to_string()).filter(|s| !s.is_empty())),
        Some(_) => Err(vec!["summary: Input should be a valid string".into()]),
    }
}

/// The plan a submitting `plan` call would put up for review.
fn reviewable(dir: &Path) -> Result<plan::PlanDoc, ToolError> {
    plan::sync(dir).ok_or_else(|| ToolError::Execution("There is no plan to submit. Write it first (action \"write\").".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SID: &str = "01a0ecf9-22d0-7665-96c1-611316df61f9";

    fn args(v: Value) -> PlanArgs {
        parse_plan_args(&v).unwrap()
    }

    #[test]
    fn plan_arguments_are_validated() {
        let err = |v: Value| parse_call(&v).err().unwrap();
        assert_eq!(err(json!({})), vec!["action: Field required unless submit is true"]);
        assert_eq!(err(json!({"submit": false})), vec!["action: Field required unless submit is true"]);
        assert_eq!(err(json!({"submit": 1})), vec!["submit: Input should be a valid boolean"]);
        assert_eq!(err(json!({"action": "replace"})), vec!["action: Input should be 'write', 'edit' or 'new'"]);
        assert_eq!(err(json!({"action": "write"})), vec!["content: Field required"]);
        assert_eq!(err(json!({"action": "new"})), vec!["content: Field required"]);
        assert!(matches!(parse_call(&json!({"action": "new", "content": "# B", "submit": true})), Ok(PlanCall { change: Some(PlanArgs::New(_)), submit: true, .. })));
        assert_eq!(err(json!({"action": "write", "submit": true, "summary": 3})), vec!["content: Field required", "summary: Input should be a valid string"]);
        assert_eq!(err(json!({"action": "edit", "edits": []})), vec!["edits: List should have 1 to 20 items, not 0"]);
        assert_eq!(err(json!({"action": "edit", "edits": [{"old": "a"}]})), vec!["edits -> 0 -> new: Field required"]);
        let edits = json!({"action": "edit", "edits": "[{\"old\": \"a\", \"new\": \"b\"}]"});
        assert!(matches!(parse_plan_args(&edits), Ok(PlanArgs::Edit(e)) if e == vec![PlanEdit { old: "a".into(), new: "b".into() }]));
    }

    #[test]
    fn submit_alone_or_with_a_change_asks_for_review() {
        let only = parse_call(&json!({"submit": true, "summary": "Ready."})).unwrap();
        assert!(only.change.is_none() && only.submit);
        assert_eq!(only.summary.as_deref(), Some("Ready."));
        let both = parse_call(&json!({"action": "write", "content": "# P", "submit": "true"})).unwrap();
        assert!(matches!(both.change, Some(PlanArgs::Write(_))) && both.submit);
        assert!(!parse_call(&json!({"action": "write", "content": "# P"})).unwrap().submit);

        assert!(submits(r##"{"action": "write", "content": "# P", "submit": true}"##));
        assert!(submits(r#"{"submit": "true"}"#));
        assert!(!submits(r##"{"action": "write", "content": "# P"}"##));
        assert!(!submits(r#"{"submit": true"#), "unparsable arguments do not pause");
    }

    #[test]
    fn summaries_are_optional_and_capped() {
        assert_eq!(parse_summary(&json!({})), Ok(None));
        assert_eq!(parse_summary(&json!({"summary": "  "})), Ok(None));
        assert_eq!(parse_summary(&json!({"summary": "Split step 2"})), Ok(Some("Split step 2".into())));
        assert_eq!(parse_summary(&json!({"summary": "x".repeat(600)})), Ok(Some("x".repeat(600))), "a 600-char summary fits");
        assert!(parse_summary(&json!({"summary": "x".repeat(601)})).is_err());
    }

    #[test]
    fn the_review_payload_offers_approve_and_request_changes() {
        let p = review_payload(3, Some("Now with tests."), true);
        assert_eq!(p["kind"], "plan_review");
        assert_eq!(p["plan_revision"], 3);
        assert_eq!(p["questions"][0]["question"], "Review plan revision 3. Now with tests.");
        let labels: Vec<&str> = p["questions"][0]["options"].as_array().unwrap().iter().map(|o| o["label"].as_str().unwrap()).collect();
        assert_eq!(labels, ["Approve", "Request changes"]);
        assert_eq!(review_payload(1, None, true)["summary"], Value::Null);

        let code_p = review_payload(1, None, false);
        assert_eq!(code_p["questions"][0]["options"][0]["description"], "Approve and implement this plan.");
        assert_eq!(code_p["questions"][0]["options"][1]["description"], "Describe what to change in the plan.");
    }

    #[test]
    fn plan_results_name_the_revision_and_path() {
        let d = tempfile::tempdir().unwrap();
        let (dir, root) = (d.path().join("sid"), d.path().join("ws"));
        std::fs::create_dir_all(&root).unwrap();
        let ws = || PlanTarget::Workspace { root: &root, session_id: SID, denied: None };
        let wrote = save_plan(&dir, ws(), &args(json!({"action": "write", "content": "# Ship it\n1. a"})), true).unwrap();
        assert_eq!(
            wrote,
            "Plan saved as revision 1 (2 lines) at .agents/plans/ship-it-16df61f9.md. Put its mockups and diagrams in .agents/plans/ship-it-16df61f9/ (write them with patch) and link them by that path. Call plan with submit: true when it is ready for review."
        );
        let same = save_plan(&dir, ws(), &args(json!({"action": "edit", "edits": [{"old": "1. a", "new": "1. a"}]})), false).unwrap();
        assert_eq!(same, "Plan unchanged (revision 1).");
        let edited = save_plan(&dir, ws(), &args(json!({"action": "edit", "edits": [{"old": "1. a", "new": "1. b"}]})), false).unwrap();
        assert_eq!(edited, "Plan saved as revision 2 (2 lines) at .agents/plans/ship-it-16df61f9.md.");
        let missing = save_plan(&dir, ws(), &args(json!({"action": "edit", "edits": [{"old": "zzz", "new": "y"}]})), false).unwrap_err();
        assert_eq!(missing.to_string(), "edits -> 0: old text not found in the plan.");
        let started = save_plan(&dir, ws(), &args(json!({"action": "new", "content": "# Next thing"})), false).unwrap();
        assert_eq!(started, "Started a new plan as revision 1 (1 line) at .agents/plans/next-thing-16df61f9.md. The previous plan stays at .agents/plans/ship-it-16df61f9.md.");
    }

    #[test]
    fn the_write_guard_refuses_once_over_user_edits() {
        let d = tempfile::tempdir().unwrap();
        let write = |body: &str| args(json!({"action": "write", "content": body}));
        save_plan(d.path(), PlanTarget::DataDir, &write("# P\n1. a"), true).unwrap();
        let path = plan::data_plan_path(d.path());
        std::fs::write(&path, "# P\n1. a (user)").unwrap();
        let refused = save_plan(d.path(), PlanTarget::DataDir, &write("# P\n1. mine"), true).unwrap_err();
        assert_eq!(
            refused.to_string(),
            format!(
                "The user edited the plan since you last saw it (revision 2). Read {} and apply your change with action \"edit\", or call write again to replace their version.",
                path.display()
            )
        );
        let replaced = save_plan(d.path(), PlanTarget::DataDir, &write("# P\n1. mine"), true).unwrap();
        assert!(replaced.starts_with("Plan saved as revision 3 "), "{replaced}");

        std::fs::write(&path, "# P\n1. mine\n2. theirs").unwrap();
        let merged = save_plan(d.path(), PlanTarget::DataDir, &args(json!({"action": "edit", "edits": [{"old": "mine", "new": "ours"}]})), false).unwrap();
        assert!(merged.ends_with(" This revision includes the user's edits."), "{merged}");
    }

    #[test]
    fn submitting_needs_a_plan() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(reviewable(d.path()).unwrap_err().to_string(), "There is no plan to submit. Write it first (action \"write\").");
        save_plan(d.path(), PlanTarget::DataDir, &args(json!({"action": "write", "content": "# P"})), true).unwrap();
        assert_eq!(reviewable(d.path()).unwrap().revision, 1);
    }

    /// The sender gets the plan when it asked for a reply; otherwise the
    /// plan stays saved for the user.
    #[test]
    fn an_agent_only_submit_names_who_gets_the_plan() {
        let asked = agent_only_submit_text(Some(&json!({"workspace_name": "app", "reply": true})), "p.md");
        assert!(asked.contains("'app'") && asked.contains("final answer; it goes back to that agent"), "{asked}");
        let fire_and_forget = agent_only_submit_text(Some(&json!({"workspace_name": "app", "reply": false})), "p.md");
        assert!(fire_and_forget.contains("No reply was asked for") && fire_and_forget.contains("saved at p.md"), "{fire_and_forget}");
        assert!(agent_only_submit_text(None, "p.md").contains("'another workspace'"));
    }
}
