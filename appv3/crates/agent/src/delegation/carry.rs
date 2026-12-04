//! What a session still has out when its context is summarised: the
//! delegates whose reports it waits on. The summary holds what the agent
//! wrote down; only the runtime knows what has not come back. Without the
//! note a sender handed the work out again, did it itself, or listed its
//! team to find out.

use appv3_db::{self as db, DbPool};

/// `extra` key of the note compaction writes from [`note`].
pub const KEY: &str = "delegated_work";
/// Tags of the note, which the text of a task must not open or close.
const TAGS: [&str; 1] = ["delegated_work"];
const ASK_CHARS: usize = 100;

/// The first line of what was asked, on one line and cut to a length.
fn one_line(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= ASK_CHARS {
        line
    } else {
        format!("{}…", line.chars().take(ASK_CHARS).collect::<String>())
    }
}

fn basename(path: &str) -> String {
    std::path::Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string())
}

/// One line per delegate `me` waits on a report from: where it runs and
/// what it was asked last.
async fn owed_lines(pool: &DbPool, me: &str) -> Vec<String> {
    let me_api = db::codec::api_uuid(me);
    let mut out = vec![];
    for link in super::waiting_on(pool, me).await {
        let target = db::codec::api_uuid(&link.session_id);
        let mut line = format!("- {} (session {target})", link.handle);
        if let Ok(Some(session)) = db::get_session(pool, &target).await {
            line = format!("- {} in '{}' ({}), session {target}", link.handle, basename(&session.workspace), session.workspace);
        }
        if let super::state::DelegationState::Stalled { reason } = super::state::DelegationState::of(&link) {
            line.push_str(&format!(", stalled: {reason}"));
        }
        let asked = db::latest_request_from(pool, &target, &me_api).await.ok().flatten().as_deref().map(one_line).unwrap_or_default();
        out.push(if asked.is_empty() { format!("{line}, report owed") } else { format!("{line}, report owed: {asked}") });
    }
    out
}

/// The note compaction places after its summary while `session_id` still
/// waits on reports; `None` when it waits on nothing.
pub async fn note(session_id: &str) -> Option<String> {
    let pool = crate::manager::try_pool()?;
    let lines = owed_lines(&pool, session_id).await;
    (!lines.is_empty()).then(|| crate::prompts::s("delegated_work_note").replace("{work}", &crate::goal::fence(&lines.join("\n"), &TAGS)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_long_task_is_cut_to_its_first_line() {
        assert_eq!(one_line("\n  Map   every caller.\nThen list them."), "Map every caller.");
        let long = one_line(&"x".repeat(300));
        assert_eq!(long.chars().count(), ASK_CHARS + 1);
        assert!(long.ends_with('…'));
    }

    #[tokio::test]
    async fn a_report_owed_names_the_delegate_where_it_runs_and_the_request() {
        let root = tempfile::tempdir().unwrap();
        let pool = db::create_pool(root.path().join("oad.db")).await.unwrap();
        let new = |ws: &str| db::NewSession { workspace: ws.into(), ..Default::default() };
        let me = db::create_session(&pool, new("/r/app")).await.unwrap();
        let other = db::create_session(&pool, new("/r/web")).await.unwrap();
        let infra = db::create_session(&pool, new("/r/infra")).await.unwrap();
        let done = db::create_session(&pool, new("/r/done")).await.unwrap();
        let request = |from: &str, text: &str| {
            let mut extra = serde_json::Map::new();
            extra.insert("sent_from".into(), json!({"session_id": db::codec::api_uuid(from), "reply": true, "hops": 1}));
            db::NewMessage { extra: Some(extra), ..db::NewMessage::user(text) }
        };
        db::save_message(&pool, &infra.id, request(&other.id, "Someone else's request.")).await.unwrap();
        db::save_message(&pool, &infra.id, request(&me.id, "Create the orders queue.\nUse the staging account.")).await.unwrap();
        let target = db::codec::api_uuid(&infra.id);
        super::super::link(&pool, &me.id, &infra.id, None, true).await.unwrap();
        super::super::link(&pool, &me.id, &done.id, None, false).await.unwrap();

        let lines = owed_lines(&pool, &me.id).await;

        assert_eq!(lines, [format!("- code#1 in 'infra' (/r/infra), session {target}, report owed: Create the orders queue.")], "a handed-off delegate owes nothing");
    }
}
