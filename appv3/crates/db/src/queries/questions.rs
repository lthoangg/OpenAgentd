//! `pending_questions` queries.

use crate::codec::{db_id, json_db, new_id, now_db};
use crate::models::{PendingQuestion, SessionMessage};
use crate::pool::DbPool;
use crate::queries::messages::{save_message_id, NewMessage};
use crate::queries::sessions::bump_history_revision;
use anyhow::Result;
use serde_json::{Map, Value};

pub const ASK_HUMAN_TOOL: &str = "ask_human";

/// Stand-in tool result held while the user has not replied.
pub const PLACEHOLDER_RESULT: &str = "Waiting for the human to answer. Do not continue until their reply arrives.";

/// Whether a tool row still holds [`PLACEHOLDER_RESULT`], in the wording of
/// any release: a question can stay open across an upgrade.
pub fn is_placeholder(result: &str) -> bool {
    result.starts_with(PLACEHOLDER_RESULT) || result.starts_with("Waiting for the user to answer.")
}

fn resolution_text(status: &str) -> &'static str {
    match status {
        "dismissed" => "Question(s) being dismissed.",
        "superseded" => "Superseded — the human sent a new instruction instead of answering.",
        _ => "This question is no longer relevant and was discarded.",
    }
}

/// Format the user's answers as text for the model.
pub fn format_answers_for_model(questions: &[Value], answers: Option<&Value>) -> String {
    let answers = answers.and_then(|a| a.as_array()).cloned().unwrap_or_default();
    let parts: Vec<String> = questions
        .iter()
        .enumerate()
        .map(|(i, q)| {
            let selected: Vec<String> = answers.get(i).and_then(|a| a.as_array()).map(|a| a.iter().filter_map(|s| s.as_str().map(str::to_string)).collect()).unwrap_or_default();
            let rendered = if selected.is_empty() { "Unanswered".to_string() } else { selected.join(", ") };
            format!("\"{}\"=\"{}\"", q.get("question").and_then(|s| s.as_str()).unwrap_or(""), rendered)
        })
        .collect();
    format!("The human has answered your questions: {}. Continue with the human's answers in mind.", parts.join(", "))
}

/// Record a suspension and its placeholder tool result.
pub async fn create_pending_question(pool: &DbPool, session_id: &str, tool_call_id: &str, questions: &[Value]) -> Result<PendingQuestion> {
    let payload = serde_json::json!({ "questions": questions });
    create_pending_question_with(pool, session_id, tool_call_id, ASK_HUMAN_TOOL, &payload).await
}

/// [`create_pending_question`] for any suspending tool: `payload` is stored
/// as-is (it must carry `questions`), and the placeholder tool message is
/// named `tool_name` so it pairs with the call that suspended.
pub async fn create_pending_question_with(pool: &DbPool, session_id: &str, tool_call_id: &str, tool_name: &str, payload: &Value) -> Result<PendingQuestion> {
    let sid = db_id(session_id);
    let id = new_id();
    // One transaction: a question without its placeholder row would wait for
    // an answer the model's history never shows.
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::query(
        "INSERT INTO pending_questions (id, session_id, tool_call_id, payload, status, answers, created_at, answered_at) \
         VALUES (?, ?, ?, ?, 'pending', 'null', ?, NULL)",
    )
    .bind(&id)
    .bind(&sid)
    .bind(tool_call_id)
    .bind(json_db(Some(payload)))
    .bind(now_db())
    .execute(&mut *tx)
    .await?;
    let mut extra = Map::new();
    extra.insert("pending_question".into(), Value::Bool(true));
    save_message_id(&mut tx, &sid, NewMessage { extra: Some(extra), ..NewMessage::tool(tool_call_id, tool_name, PLACEHOLDER_RESULT) }).await?;
    tx.commit().await?;
    Ok(get_question(pool, &id).await?.expect("row just inserted"))
}

pub async fn get_question(pool: &DbPool, id: &str) -> Result<Option<PendingQuestion>> {
    Ok(sqlx::query_as::<_, PendingQuestion>("SELECT * FROM pending_questions WHERE id = ?").bind(db_id(id)).fetch_optional(pool).await?)
}

/// Open question for a session, if it is waiting.
pub async fn get_pending_question(pool: &DbPool, session_id: &str) -> Result<Option<PendingQuestion>> {
    Ok(sqlx::query_as::<_, PendingQuestion>("SELECT * FROM pending_questions WHERE session_id = ? AND status = 'pending' LIMIT 1")
        .bind(db_id(session_id))
        .fetch_optional(pool)
        .await?)
}

/// The ids of the open questions whose `payload.kind` is `kind`.
pub async fn pending_question_ids_of_kind(pool: &DbPool, kind: &str) -> Result<Vec<String>> {
    Ok(sqlx::query_scalar("SELECT id FROM pending_questions WHERE status = 'pending' AND json_extract(payload, '$.kind') = ?").bind(kind).fetch_all(pool).await?)
}

/// The ids of the open plain `ask_human` questions (no `payload.kind`).
pub async fn pending_plain_question_ids(pool: &DbPool) -> Result<Vec<String>> {
    Ok(sqlx::query_scalar("SELECT id FROM pending_questions WHERE status = 'pending' AND json_extract(payload, '$.kind') IS NULL").fetch_all(pool).await?)
}

/// Every session id (on-disk form) with an open question.
pub async fn sessions_awaiting_input(pool: &DbPool) -> Result<std::collections::HashSet<String>> {
    let rows: Vec<String> = sqlx::query_scalar("SELECT session_id FROM pending_questions WHERE status = 'pending'").fetch_all(pool).await?;
    Ok(rows.into_iter().collect())
}

/// Close an open question and rewrite its placeholder. `None` when it was
/// already resolved (lost race) — the caller must then not resume the turn.
pub async fn resolve_pending_question(pool: &DbPool, question_id: &str, status: &str, answers: Option<&Value>) -> Result<Option<PendingQuestion>> {
    resolve_pending_question_with(pool, question_id, status, answers, None).await
}

/// A question's resolution in progress: while one is held, nothing else
/// resolves that question. An answer that changes something (a confirmed
/// change, a saved site rule, a stored key) holds it from its check that
/// the question is still open, through the change, to the resolve
/// ([`resolve_held_question`]), so a Stop or a new message cannot close the
/// card in between and leave a change applied that the agent is told never
/// happened.
pub struct QuestionHold {
    id: String,
    _guard: tokio::sync::OwnedMutexGuard<()>,
}

fn question_locks() -> &'static std::sync::Mutex<std::collections::HashMap<String, std::sync::Weak<tokio::sync::Mutex<()>>>> {
    static LOCKS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, std::sync::Weak<tokio::sync::Mutex<()>>>>> = std::sync::OnceLock::new();
    LOCKS.get_or_init(Default::default)
}

/// Hold the resolution of `question_id` (waits for another holder).
pub async fn hold_question(question_id: &str) -> QuestionHold {
    let id = db_id(question_id);
    let lock = {
        let mut map = question_locks().lock().unwrap();
        map.retain(|_, w| w.strong_count() > 0);
        match map.get(&id).and_then(std::sync::Weak::upgrade) {
            Some(l) => l,
            None => {
                let l = std::sync::Arc::new(tokio::sync::Mutex::new(()));
                map.insert(id.clone(), std::sync::Arc::downgrade(&l));
                l
            }
        }
    };
    QuestionHold { id, _guard: lock.lock_owned().await }
}

/// [`resolve_pending_question`] with the tool result an answer writes:
/// `answered_content` replaces the default answer summary, or an expired
/// question's sentence (other statuses keep their standard sentence).
pub async fn resolve_pending_question_with(
    pool: &DbPool,
    question_id: &str,
    status: &str,
    answers: Option<&Value>,
    answered_content: Option<&str>,
) -> Result<Option<PendingQuestion>> {
    let hold = hold_question(question_id).await;
    resolve_held_question(pool, &hold, status, answers, answered_content).await
}

/// [`resolve_pending_question_with`] for the question `hold` holds. The
/// only write of `pending_questions.status` after the insert: `pending` to
/// a closed status, once.
pub async fn resolve_held_question(pool: &DbPool, hold: &QuestionHold, status: &str, answers: Option<&Value>, answered_content: Option<&str>) -> Result<Option<PendingQuestion>> {
    let qid = hold.id.clone();
    let answers_v = answers.filter(|a| a.as_array().map(|x| !x.is_empty()).unwrap_or(false));
    let updated = sqlx::query("UPDATE pending_questions SET status = ?, answers = ?, answered_at = ? WHERE id = ? AND status = 'pending'")
        .bind(status)
        .bind(json_db(answers_v))
        .bind(now_db())
        .bind(&qid)
        .execute(pool)
        .await?
        .rows_affected();
    if updated == 0 {
        return Ok(None);
    }
    let Some(row) = get_question(pool, &qid).await? else { return Ok(None) };
    let content = match (status, answered_content) {
        // A caller that knows what the agent should read says it.
        (_, Some(text)) => text.to_string(),
        ("answered", None) => format_answers_for_model(&row.questions(), row.answers_json().as_ref()),
        _ => resolution_text(status).to_string(),
    };
    // The id alone may name an earlier question's result too; only the open one is marked.
    let placeholder = sqlx::query_as::<_, SessionMessage>(
        "SELECT * FROM session_messages WHERE session_id = ? AND tool_call_id = ? AND json_extract(extra, '$.pending_question') ORDER BY seq DESC, id DESC LIMIT 1",
    )
    .bind(&row.session_id)
    .bind(&row.tool_call_id)
    .fetch_optional(pool)
    .await?;
    if let Some(p) = placeholder {
        let mut extra = match p.extra_json() {
            Some(Value::Object(m)) => m,
            _ => Map::new(),
        };
        extra.remove("pending_question");
        crate::queries::messages::update_message_content(pool, &p.id, Some(&content), Some(&extra)).await?;
        bump_history_revision(pool, &row.session_id, true).await?;
    }
    Ok(Some(row))
}

#[cfg(test)]
mod hold_tests {
    use super::*;

    /// A resolve waits for the holder: a dismissal that comes while an
    /// answer applies its change lands after it, on a closed question.
    #[tokio::test]
    async fn a_held_question_is_resolved_only_by_its_holder() {
        let hold = hold_question("q1").await;
        let other = tokio::spawn(async { hold_question("q1").await.id.clone() });
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        assert!(!other.is_finished(), "a second holder waits");
        let unrelated = tokio::time::timeout(std::time::Duration::from_secs(1), hold_question("q2")).await;
        assert!(unrelated.is_ok(), "other questions are not held");
        drop(hold);
        assert_eq!(other.await.unwrap(), "q1");
    }
}
