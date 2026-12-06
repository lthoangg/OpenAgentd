//! `questions.py`, `todos.py`, and the v3 session plan.

use super::helpers::{get_or_start, goal_err, resolve_agent_for_existing_session};
use crate::error::{loc, verr, ApiError, ApiResult};
use crate::util::*;
use crate::AppState;
use appv3_agent::plan::{self, PlanDoc, PlanError, ReviewDecision};
use appv3_agent::{broadcaster, events, manager, store, Envelope};
use appv3_db::{self as db, DbPool};
use axum::extract::{Path as AxPath, State};
use axum::response::Response;
use axum::routing::{get, post};
use axum::Router;
use bytes::Bytes;
use serde_json::{json, Value};

pub const MAX_ANSWER_CHARS: usize = 2000;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{session_id}/question", get(get_question))
        .route("/{session_id}/question/{question_id}/answer", post(answer))
        .route("/{session_id}/seen", post(seen))
        .route("/sessions/{session_id}/todos", get(todos))
        .route("/sessions/{session_id}/plan", get(get_plan).put(put_plan).delete(delete_plan))
}

async fn get_question(State(st): State<AppState>, AxPath(raw): AxPath<String>) -> ApiResult<Response> {
    let sid = path_uuid("session_id", &raw)?;
    let q = db::get_pending_question(&st.pool, &sid).await?;
    Ok(json(json!({"question": q.map(|q| db::api::pending_question_response(&q))})))
}

/// A client shows the session in a focused window: its notification was
/// seen, so the phone is not told (`cloud::letters`). Memory only, no row.
/// Every client hears it (`session_seen`), so a Done or Failed mark drawn
/// on another device, or in the desktop notch, clears there too.
async fn seen(AxPath(raw): AxPath<String>) -> ApiResult<Response> {
    let sid = path_uuid("session_id", &raw)?;
    crate::cloud::letters::mark_seen(&sid);
    broadcaster::publish("session_seen", json!({"session_id": sid}));
    tracing::info!("session_seen session_id={}", sid);
    Ok(json(json!({"status": "ok"})))
}

async fn open_question(pool: &DbPool, sid: &str, qid: &str) -> ApiResult<db::PendingQuestion> {
    let row = db::get_pending_question(pool, sid).await?;
    match row {
        None => Err(ApiError::new(409, "Question is not open.")),
        Some(r) if db::codec::api_uuid(&r.id) != qid => Err(ApiError::new(404, "Question is not open.")),
        Some(r) => Ok(r),
    }
}

fn parse_answers(b: &Value) -> ApiResult<Vec<Vec<String>>> {
    let Some(v) = b.get("answers") else { return Err(ApiError::validation(vec![verr("missing", &loc(&["body", "answers"]), "Field required", b.clone())])) };
    let Some(groups) = v.as_array() else { return Err(ApiError::validation(vec![verr("list_type", &loc(&["body", "answers"]), "Input should be a valid list", v.clone())])) };
    let mut out = vec![];
    let mut errs = vec![];
    for (i, g) in groups.iter().enumerate() {
        match g.as_array() {
            None => errs.push(verr("list_type", &[json!("body"), json!("answers"), json!(i)], "Input should be a valid list", g.clone())),
            Some(items) => {
                let mut grp = vec![];
                for (j, it) in items.iter().enumerate() {
                    match it.as_str() {
                        Some(s) => grp.push(s.to_string()),
                        None => errs.push(verr("string_type", &[json!("body"), json!("answers"), json!(i), json!(j)], "Input should be a valid string", it.clone())),
                    }
                }
                out.push(grp);
            }
        }
    }
    if !errs.is_empty() {
        return Err(ApiError::validation(errs));
    }
    Ok(out)
}

fn validate_answers(questions: &[Value], answers: &[Vec<String>], max_chars: usize) -> ApiResult<()> {
    if answers.len() > questions.len() {
        return Err(ApiError::unprocessable(format!("Expected at most {} answer groups, got {}.", questions.len(), answers.len())));
    }
    for (i, selected) in answers.iter().enumerate() {
        let q = &questions[i];
        let mut labels: Vec<String> = vec![];
        for o in q.get("options").and_then(|o| o.as_array()).into_iter().flatten() {
            let l = match o.get("label") {
                Some(Value::String(s)) => s.clone(),
                Some(other) => appv3_agent::pystr::py_str(other),
                None => String::new(),
            };
            if !labels.contains(&l) {
                labels.push(l);
            }
        }
        if selected.len() > 1 && q.get("multiple") != Some(&Value::Bool(true)) {
            return Err(ApiError::unprocessable(format!("Question {i} accepts a single answer.")));
        }
        // Every question also takes one typed answer, including rows stored
        // with `custom: false` before that was unconditional.
        let max = labels.len() + 1;
        if selected.len() > max {
            return Err(ApiError::unprocessable(format!("Question {i} accepts at most {max} answers.")));
        }
        for v in selected {
            if v.chars().count() > max_chars {
                return Err(ApiError::unprocessable(format!("Answer to question {i} exceeds {max_chars} characters.")));
            }
        }
    }
    Ok(())
}

async fn end_turn(pool: &DbPool, sid: &str) {
    store().push_event(sid, &Envelope::from_parts("done", json!({})), false);
    store().mark_done(sid);
    let payload = appv3_agent::session_activity::with_activity(pool, sid, json!({"session_id": sid, "status": "completed"})).await;
    broadcaster::publish("session_turn_completed", payload);
}

async fn resume_agent(pool: &DbPool, sid: &str, qid: &str) -> bool {
    // Resume only a live session in the row's workspace; another one bound
    // to this id would run the resumed turn's tools in the wrong directory.
    let row = db::get_session(pool, sid).await.ok().flatten();
    let persisted = row.as_ref().filter(|r| !r.workspace.is_empty()).map(|r| manager::validate_workspace(&r.workspace, false).unwrap_or_else(|_| r.workspace.clone()));
    let live = manager::find_live_session_serving_session(sid).filter(|a| match &persisted {
        Some(ws) if a.workspace() != *ws => {
            tracing::warn!("question_resume_workspace_mismatch session_id={} live={} persisted={}", sid, a.workspace(), ws);
            false
        }
        _ => true,
    });
    let agent = match live {
        Some(a) => a,
        None => {
            let Some(row) = row else {
                tracing::warn!("question_resume_session_not_resumable session_id={}", sid);
                return false;
            };
            if row.workspace.is_empty() {
                tracing::warn!("question_resume_session_not_resumable session_id={} workspace=None", sid);
                return false;
            }
            match get_or_start(&row.workspace, Some(sid)).await {
                Ok(Some(a)) => a,
                _ => {
                    tracing::warn!("question_resume_no_live_agent session_id={}", sid);
                    return false;
                }
            }
        }
    };
    if agent.session_id() != sid {
        if agent.is_busy() {
            tracing::warn!("question_resume_agent_busy_elsewhere session_id={} current_sid={}", sid, agent.session_id());
            return false;
        }
        if agent.attach_to_session(sid, None).await.is_err() {
            return false;
        }
    }
    // A turn still running (the question opened beside other tool calls)
    // takes the answer itself; it counts as resumed.
    agent.resume_after_answer(qid).await;
    true
}

async fn answer(State(st): State<AppState>, AxPath((sid_raw, qid_raw)): AxPath<(String, String)>, body: Bytes) -> ApiResult<Response> {
    let sid = path_uuid("session_id", &sid_raw)?;
    let qid = path_uuid("question_id", &qid_raw)?;
    let b = body_value(&body)?;
    let row = open_question(&st.pool, &sid, &qid).await?;
    if row.kind().as_deref() == Some(appv3_agent::secret_request::SECRET_KIND) {
        crate::cloud::letters::mark_seen(&sid);
        return answer_secret_request(&st.pool, &sid, &qid, &b).await;
    }
    let answers = parse_answers(&b)?;
    // Answered on some screen: its "Needs you" letter need not reach the phone.
    crate::cloud::letters::mark_seen(&sid);
    if row.kind().as_deref() == Some(plan::PLAN_REVIEW_KIND) {
        let keep_going = parse_keep_going(&b)?;
        return answer_plan_review(&st.pool, &sid, &qid, &row, &answers, keep_going).await;
    }
    if row.kind().as_deref() == Some(appv3_agent::confirm::CONFIRM_KIND) {
        return answer_confirm_change(&st.pool, &sid, &qid, &row, &answers).await;
    }
    if row.kind().as_deref() == Some(appv3_agent::site_access::SITE_ACCESS_KIND) {
        return answer_site_access(&st.pool, &sid, &qid, &row, &answers).await;
    }
    if row.kind().as_deref() == Some(appv3_agent::browser_handoff::HANDOFF_KIND) {
        return answer_browser_handoff(&st.pool, &sid, &qid, &row, &answers).await;
    }
    validate_answers(&row.questions(), &answers, MAX_ANSWER_CHARS)?;
    let av = json!(answers);
    if appv3_agent::question::answer_by_id(&st.pool, &qid, &av).await?.is_none() {
        return Err(ApiError::conflict("Question already resolved."));
    }
    store().push_event(&sid, &events::question_answered(&qid, &sid, &av), true);
    let resumed = resume_agent(&st.pool, &sid, &qid).await;
    if !resumed {
        end_turn(&st.pool, &sid).await;
    }
    tracing::info!("question_answered session_id={} question_id={} resumed={}", sid, qid, resumed);
    Ok(json(json!({"status": "ok", "resumed": resumed})))
}

/// Close a confirmation card: **Apply** runs its stored change on the
/// server (never the agent), then the turn resumes with the outcome.
async fn answer_confirm_change(pool: &DbPool, sid: &str, qid: &str, row: &db::PendingQuestion, answers: &[Vec<String>]) -> ApiResult<Response> {
    validate_answers(&row.questions(), answers, appv3_agent::confirm::MAX_ANSWER_CHARS)?;
    let Some(_) = appv3_agent::confirm::answer(pool, sid, qid, answers).await.map_err(ApiError::internal)? else {
        return Err(ApiError::conflict("Question already resolved."));
    };
    store().push_event(sid, &events::question_answered(qid, sid, &json!(answers)), true);
    let resumed = resume_agent(pool, sid, qid).await;
    if !resumed {
        end_turn(pool, sid).await;
    }
    tracing::info!("confirm_change_answer_handled session_id={} question_id={} resumed={}", sid, qid, resumed);
    Ok(json(json!({"status": "ok", "resumed": resumed})))
}

/// Close a site access card: the user's choice is applied on the server
/// (the site is allowed for this chat or saved to the list), then the turn
/// resumes with the outcome.
async fn answer_site_access(pool: &DbPool, sid: &str, qid: &str, row: &db::PendingQuestion, answers: &[Vec<String>]) -> ApiResult<Response> {
    validate_answers(&row.questions(), answers, appv3_agent::site_access::MAX_ANSWER_CHARS)?;
    let Some(_) = appv3_agent::site_access::answer(pool, sid, qid, answers).await.map_err(ApiError::internal)? else {
        return Err(ApiError::conflict("Question already resolved."));
    };
    store().push_event(sid, &events::question_answered(qid, sid, &json!(answers)), true);
    let resumed = resume_agent(pool, sid, qid).await;
    if !resumed {
        end_turn(pool, sid).await;
    }
    tracing::info!("site_access_answer_handled session_id={} question_id={} resumed={}", sid, qid, resumed);
    Ok(json(json!({"status": "ok", "resumed": resumed})))
}

/// Close a browser handoff card: the turn resumes with whether the user
/// did the step (and their note), never with what they typed on the page.
async fn answer_browser_handoff(pool: &DbPool, sid: &str, qid: &str, row: &db::PendingQuestion, answers: &[Vec<String>]) -> ApiResult<Response> {
    validate_answers(&row.questions(), answers, appv3_agent::browser_handoff::MAX_ANSWER_CHARS)?;
    let Some(_) = appv3_agent::browser_handoff::answer(pool, sid, qid, answers).await.map_err(ApiError::internal)? else {
        return Err(ApiError::conflict("Question already resolved."));
    };
    store().push_event(sid, &events::question_answered(qid, sid, &json!(answers)), true);
    let resumed = resume_agent(pool, sid, qid).await;
    if !resumed {
        end_turn(pool, sid).await;
    }
    tracing::info!("browser_handoff_answer_handled session_id={} question_id={} resumed={}", sid, qid, resumed);
    Ok(json(json!({"status": "ok", "resumed": resumed})))
}

/// Close a secret card. Its answer names keys and choices only: values go
/// to `PUT /api/secrets` before it, so this route never receives one. A
/// typed `answers` (an older client's free text) is refused, not stored.
async fn answer_secret_request(pool: &DbPool, sid: &str, qid: &str, b: &Value) -> ApiResult<Response> {
    let Some(raw) = b.get("secret").filter(|v| v.is_object()) else {
        return Err(ApiError::unprocessable("This card asks for secrets; answer it in an up-to-date OpenAgentd, which sends each value to the secret store, not the chat."));
    };
    let a: appv3_agent::secret_request::SecretAnswer = serde_json::from_value(raw.clone()).map_err(|e| ApiError::unprocessable(format!("Invalid secret answer: {e}")))?;
    if a.keys.iter().any(|k| !matches!(k.action.as_str(), "provided" | "reuse" | "skip")) {
        return Err(ApiError::unprocessable("Each key's action must be 'provided', 'reuse' or 'skip'."));
    }
    let Some(_) = appv3_agent::secret_request::answer(pool, sid, qid, &a).await.map_err(ApiError::internal)? else {
        return Err(ApiError::conflict("Question already resolved."));
    };
    let summary = appv3_agent::secret_request::answered_summary(pool, qid).await;
    store().push_event(sid, &events::question_answered(qid, sid, &summary), true);
    let resumed = resume_agent(pool, sid, qid).await;
    if !resumed {
        end_turn(pool, sid).await;
    }
    tracing::info!("secret_request_answer_handled session_id={} question_id={} resumed={}", sid, qid, resumed);
    Ok(json(json!({"status": "ok", "resumed": resumed})))
}

/// A plan review answer's `keep_going`: absent, `null` or `false` for none;
/// `true` or `{}` for a goal with the default turn limit; `{"max_turns": n}`
/// for one with `n` turns. `Some(max_turns)` asks for a goal.
fn parse_keep_going(b: &Value) -> ApiResult<Option<Option<i64>>> {
    let bad = |msg: &str, v: &Value| ApiError::validation(vec![verr("value_error", &loc(&["body", "keep_going"]), msg, v.clone())]);
    match b.get("keep_going") {
        None | Some(Value::Null) | Some(Value::Bool(false)) => Ok(None),
        Some(Value::Bool(true)) => Ok(Some(None)),
        Some(Value::Object(o)) => match o.get("max_turns") {
            None | Some(Value::Null) => Ok(Some(None)),
            Some(n) => n.as_i64().map(|n| Some(Some(n))).ok_or_else(|| bad("max_turns should be a valid integer", n)),
        },
        Some(v) => Err(bad("keep_going should be a boolean or an object", v)),
    }
}

/// Close a plan review. Approval switches a Plan-mode session to Code mode
/// before the turn resumes, so the resumed turn implements with full tool
/// access. `keep_going` (an approval only): also start a goal that runs the
/// plan to its Done when, so the resumed turn is the goal's first.
async fn answer_plan_review(pool: &DbPool, sid: &str, qid: &str, row: &db::PendingQuestion, answers: &[Vec<String>], keep_going: Option<Option<i64>>) -> ApiResult<Response> {
    validate_answers(&row.questions(), answers, plan::PLAN_REVIEW_MAX_ANSWER_CHARS)?;
    let decision = plan::review_decision(answers).map_err(ApiError::unprocessable)?;
    // Checked before the review closes, so a refused goal leaves it open.
    let goal = match keep_going.filter(|_| decision == ReviewDecision::Approve) {
        Some(max_turns) => {
            let dir = appv3_tools::denied::session_artifacts_dir(Some(sid));
            let objective = plan::sync(&dir).and_then(|d| plan::done_when(&d.content)).unwrap_or_default();
            appv3_agent::goal::validate(&objective, max_turns).map_err(goal_err)?;
            Some((objective, max_turns))
        }
        None => None,
    };
    let live = manager::find_live_session_serving_session(sid);
    if decision == ReviewDecision::Approve && db::get_session(pool, sid).await?.is_some_and(|s| s.interaction_mode == "plan") {
        // A toggle queued during the review would undo the approval's switch
        // when the resumed turn ends. A Code-mode approval switches nothing,
        // so a queued toggle still applies when that turn ends.
        if let Some(a) = &live {
            a.clear_pending_interaction_mode();
        }
    }
    let av = json!(answers);
    let Some(outcome) = plan::resolve_review(pool, sid, row, &decision, &av, goal.is_some()).await? else {
        return Err(ApiError::conflict("Question already resolved."));
    };
    store().push_event(sid, &events::question_answered(qid, sid, &av), true);
    if outcome.mode_changed {
        store().push_event(sid, &events::interaction_mode(&live.as_ref().map(|a| a.name()).unwrap_or_default(), "code"), true);
    }
    let goal_agent = match &goal {
        Some((objective, max_turns)) => {
            let agent = resolve_agent_for_existing_session(pool, sid).await?;
            agent.start_goal_from_plan(sid, objective, *max_turns).await.map_err(goal_err)?;
            Some(agent)
        }
        None => None,
    };
    let resumed = resume_agent(pool, sid, qid).await;
    if !resumed {
        end_turn(pool, sid).await;
        // No turn to resume (the server restarted during the review): the
        // goal starts its first turn on its own.
        if let Some(agent) = &goal_agent {
            agent.kick_goal(sid, false).await;
        }
    }
    tracing::info!("plan_review_answered session_id={} question_id={} approved={} keep_going={} resumed={}", sid, qid, outcome.approved, goal.is_some(), resumed);
    Ok(json(json!({"status": "ok", "resumed": resumed})))
}

async fn todos(AxPath(sid): AxPath<String>) -> ApiResult<Response> {
    if py_uuid(&sid).is_none() {
        return Err(ApiError::bad_request("Invalid session id."));
    }
    let path = appv3_tools::todo::todos_path(&appv3_tools::denied::session_artifacts_dir(Some(&sid)));
    if !path.exists() {
        return Ok(json(json!({"todos": []})));
    }
    let parsed = || -> Option<Vec<Value>> {
        let data: Value = serde_json::from_str(&std::fs::read_to_string(&path).ok()?).ok()?;
        let items = data.get("items").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let mut out = vec![];
        for it in items.iter().filter(|i| i.is_object()) {
            let f = |k: &str| it.get(k).and_then(|v| v.as_str()).map(String::from);
            out.push(json!({"task_id": f("task_id")?, "content": f("content")?, "status": f("status")?}));
        }
        Some(out)
    };
    Ok(json(json!({"todos": parsed().unwrap_or_default()})))
}

fn plan_json(doc: &PlanDoc) -> Value {
    json!({
        "content": doc.content,
        "updated_at": doc.updated_at.to_rfc3339(),
        "revision": doc.revision,
        "approved_revision": doc.approved_revision,
        "path": doc.path.display().to_string(),
        "workspace_path": doc.workspace_path(),
        "done_when": plan::done_when(&doc.content),
    })
}

/// The session plan (`appv3_agent::plan`), with outside edits folded into
/// its revision; v2 has no such route.
async fn get_plan(AxPath(sid): AxPath<String>) -> ApiResult<Response> {
    if py_uuid(&sid).is_none() {
        return Err(ApiError::bad_request("Invalid session id."));
    }
    let dir = appv3_tools::denied::session_artifacts_dir(Some(&sid));
    Ok(json(json!({"plan": plan::sync(&dir).as_ref().map(plan_json)})))
}

/// Save the user's edit from the Plan panel; `base_revision` is the
/// revision they opened. The agent is told on its next turn or in the
/// review result.
async fn put_plan(AxPath(sid): AxPath<String>, body: Bytes) -> ApiResult<Response> {
    if py_uuid(&sid).is_none() {
        return Err(ApiError::bad_request("Invalid session id."));
    }
    let b = body_value(&body)?;
    let content = match b.get("content") {
        Some(Value::String(s)) => s.clone(),
        None => return Err(ApiError::validation(vec![verr("missing", &loc(&["body", "content"]), "Field required", b.clone())])),
        Some(o) => return Err(ApiError::validation(vec![verr("string_type", &loc(&["body", "content"]), "Input should be a valid string", o.clone())])),
    };
    let base_revision = match b.get("base_revision") {
        Some(v) if v.as_u64().is_some() => v.as_u64().unwrap_or_default(),
        None => return Err(ApiError::validation(vec![verr("missing", &loc(&["body", "base_revision"]), "Field required", b.clone())])),
        Some(o) => return Err(ApiError::validation(vec![verr("int_type", &loc(&["body", "base_revision"]), "Input should be a valid integer", o.clone())])),
    };
    let dir = appv3_tools::denied::session_artifacts_dir(Some(&sid));
    match plan::save_user(&dir, &content, base_revision) {
        Ok(doc) => {
            tracing::info!("plan_saved_by_user session_id={} revision={}", sid, doc.revision);
            Ok(json(json!({"plan": plan_json(&doc)})))
        }
        Err(PlanError::NoPlan) => Err(ApiError::not_found("No plan to edit.")),
        Err(e @ PlanError::Conflict) => Err(ApiError::conflict(e.to_string())),
        Err(e @ (PlanError::Empty | PlanError::TooLong)) => Err(ApiError::unprocessable(e.to_string())),
        Err(e @ (PlanError::Escapes | PlanError::Denied(_))) => Err(ApiError::new(403, e.to_string())),
        Err(e) => Err(ApiError::new(500, e.to_string())),
    }
}

/// Stop using the plan in this session. A workspace plan file stays; it is
/// the user's.
async fn delete_plan(State(st): State<AppState>, AxPath(sid): AxPath<String>) -> ApiResult<Response> {
    if py_uuid(&sid).is_none() {
        return Err(ApiError::bad_request("Invalid session id."));
    }
    if db::get_pending_question(&st.pool, &sid).await?.is_some_and(|q| q.kind().as_deref() == Some(plan::PLAN_REVIEW_KIND)) {
        return Err(ApiError::conflict("The plan is awaiting review."));
    }
    let deleted = plan::detach(&appv3_tools::denied::session_artifacts_dir(Some(&sid)))?;
    Ok(json(json!({"deleted": deleted})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answer_rules() {
        let qs = vec![json!({"question": "q", "options": [{"label": "A"}, {"label": "B"}], "custom": false})];
        let check = |a: &[Vec<String>]| validate_answers(&qs, a, MAX_ANSWER_CHARS);
        assert!(check(&[vec!["A".into()]]).is_ok());
        assert_eq!(check(&[vec!["A".into(), "B".into()]]).unwrap_err().detail, json!("Question 0 accepts a single answer."));
        assert_eq!(check(&[vec![], vec![]]).unwrap_err().detail, json!("Expected at most 1 answer groups, got 2."));

        // Plan-review feedback may be longer than an `ask_user` answer.
        let review = appv3_agent::tools::plan::review_payload(1, None, true)["questions"].as_array().unwrap().clone();
        let long = vec![vec!["x".repeat(MAX_ANSWER_CHARS + 1)]];
        assert!(validate_answers(&review, &long, MAX_ANSWER_CHARS).is_err());
        assert!(validate_answers(&review, &long, plan::PLAN_REVIEW_MAX_ANSWER_CHARS).is_ok());
        let too_long = vec![vec!["x".repeat(plan::PLAN_REVIEW_MAX_ANSWER_CHARS + 1)]];
        assert_eq!(validate_answers(&review, &too_long, plan::PLAN_REVIEW_MAX_ANSWER_CHARS).unwrap_err().detail, json!("Answer to question 0 exceeds 8000 characters."));
    }

    // Every question takes a typed answer, including rows stored before that
    // was unconditional (`custom: false`): the client always offers one.
    #[test]
    fn typed_answers_are_accepted_even_where_a_stored_question_said_custom_false() {
        let qs = vec![json!({"question": "q", "options": [{"label": "A"}, {"label": "B"}], "multiple": true, "custom": false})];
        let check = |a: &[Vec<String>]| validate_answers(&qs, a, MAX_ANSWER_CHARS);
        assert!(check(&[vec!["Z".into()]]).is_ok());
        assert!(check(&[vec!["A".into(), "B".into(), "Z".into()]]).is_ok());
        assert_eq!(check(&[vec!["A".into(), "B".into(), "Y".into(), "Z".into()]]).unwrap_err().detail, json!("Question 0 accepts at most 3 answers."));
    }

    #[tokio::test]
    async fn a_session_reported_seen_keeps_its_letter_off_the_phone() {
        let sid = "0192f5a0-b1c2-7d3e-8f40-a1b2c3d4e5f7"; // gitleaks:allow (a session id)
        let raised = tokio::time::Instant::now();
        tokio::time::sleep(std::time::Duration::from_millis(2)).await;
        assert!(seen(AxPath(sid.to_string())).await.is_ok());
        assert!(!crate::cloud::letters::unseen(crate::cloud::letters::seen_at(sid), raised));
        assert!(seen(AxPath("not-a-session".to_string())).await.is_err(), "422 for an id that is not a UUID");
    }

    /// Every other client of this server (a phone, another computer on the
    /// account, the desktop shell) hears the read and clears its Done mark.
    #[tokio::test]
    async fn a_seen_report_is_announced_to_every_client() {
        let sid = "0192f5a0-b1c2-7d3e-8f40-a1b2c3d4e5f8"; // gitleaks:allow (a session id)
        let mut heard = broadcaster::broadcaster().tap("session_seen");
        assert!(seen(AxPath(sid.to_string())).await.is_ok());
        let event = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                let data = heard.recv().await.expect("the tap stays open");
                if data["session_id"] == sid {
                    return data;
                }
            }
        })
        .await
        .expect("session_seen was published");
        assert_eq!(event, json!({"session_id": sid}));
    }
}
