//! What a lead still has out when its context is summarised: the members
//! working for it and the replies other workspaces owe it. The summary holds
//! what the agent wrote down; only the runtime knows what has not come back.
//! Without the note a lead handed the work out again, did it itself, or
//! listed its subagents and workspaces to find out.

use super::{reg, MemberStatus, SubagentInstance};
use appv3_db::{self as db, DbPool};
use serde_json::Value;

/// `extra` key of the note compaction writes from [`note`].
pub const KEY: &str = "delegated_work";
/// Tags of the note, which the text of a task or a question must not open or close.
const TAGS: [&str; 1] = ["delegated_work"];
const ASK_CHARS: usize = 100;

/// The first line of what was asked, on one line and cut to a length.
pub(super) fn one_line(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= ASK_CHARS {
        line
    } else {
        format!("{}…", line.chars().take(ASK_CHARS).collect::<String>())
    }
}

impl SubagentInstance {
    /// How a working member reads in a list: for how long, and what holds it up.
    pub(super) fn working_text(&self) -> String {
        let since = self.working_since.map(|t| format!(" for {}", crate::retry::format_duration(t.elapsed().as_secs_f64()))).unwrap_or_default();
        match &self.stall {
            Some(s) => format!("working{since}, stalled: {s}"),
            None => format!("working{since}"),
        }
    }

    /// The question a member waits on, or "" when it gave none.
    pub(super) fn question(&self) -> &str {
        self.pending_lead_question.as_ref().and_then(|q| q.get("question")).and_then(Value::as_str).unwrap_or("")
    }
}

/// One line per member of `lead` that holds a turn, in spawn order: what it
/// was asked, or the question it waits on.
fn member_lines(lead: &str) -> Vec<String> {
    let r = reg().lock().unwrap();
    let Some(live) = r.live.get(lead) else { return vec![] };
    let order = r.order.get(lead).cloned().unwrap_or_default();
    let handles = order.iter().chain(live.keys().filter(|h| !order.contains(h)));
    handles
        .filter_map(|h| live.get(h))
        .filter_map(|i| {
            let detail = |text: &str| if text.is_empty() { String::new() } else { format!(": {}", one_line(text)) };
            match i.status() {
                MemberStatus::Working => Some(format!("- {}, {}{}", i.handle, i.working_text(), detail(i.asked.as_deref().unwrap_or("")))),
                MemberStatus::WaitingLead => Some(format!("- {}, waiting for your answer (send it with target='{}'){}", i.handle, i.handle, detail(i.question()))),
                _ => None,
            }
        })
        .collect()
}

fn basename(path: &str) -> String {
    std::path::Path::new(path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string())
}

/// One line per session in `targets` that owes `me` a reply: where it runs
/// and the request it has not answered. Without a database, its id only.
async fn owed_lines(pool: Option<&DbPool>, me: &str, targets: &[String]) -> Vec<String> {
    let me = db::codec::api_uuid(me);
    let mut out = vec![];
    for target in targets {
        let (mut line, mut asked) = (format!("- session {target}"), String::new());
        if let Some(pool) = pool {
            if let Ok(Some(session)) = db::get_session(pool, target).await {
                line = format!("- '{}' ({}), session {target}", basename(&session.workspace), session.workspace);
            }
            let from_me = |m: &db::SessionMessage| {
                m.extra_json().and_then(|e| e.pointer("/sent_from/session_id").and_then(Value::as_str).map(db::codec::api_uuid)).as_deref() == Some(me.as_str())
            };
            let requests = db::pending_reply_requests(pool, target).await.unwrap_or_default();
            asked = requests.iter().find(|m| from_me(m)).and_then(|m| m.content.as_deref()).map(one_line).unwrap_or_default();
        }
        out.push(if asked.is_empty() { format!("{line}, reply owed") } else { format!("{line}, reply owed: {asked}") });
    }
    out
}

/// The note compaction places after its summary while `session_id` still has
/// work out; `None` when nothing is.
pub async fn note(session_id: &str) -> Option<String> {
    let mut lines = member_lines(session_id);
    let targets = crate::workspace_messages::outstanding_targets(session_id);
    lines.extend(owed_lines(crate::manager::try_pool().as_ref(), session_id, &targets).await);
    (!lines.is_empty()).then(|| crate::prompts::s("delegated_work_note").replace("{work}", &crate::goal::fence(&lines.join("\n"), &TAGS)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::Agent;
    use crate::loader::ProviderFactory;
    use crate::session::AgentSession;
    use serde_json::json;
    use std::sync::Arc;

    #[test]
    fn a_long_task_is_cut_to_its_first_line() {
        assert_eq!(one_line("\n  Map   every caller.\nThen list them."), "Map every caller.");
        let long = one_line(&"x".repeat(300));
        assert_eq!(long.chars().count(), ASK_CHARS + 1);
        assert!(long.ends_with('…'));
    }

    #[tokio::test]
    async fn the_note_lists_only_members_that_still_hold_a_turn() {
        let root = tempfile::tempdir().unwrap();
        let pool = db::create_pool(root.path().join("oad.db")).await.unwrap();
        let provider: Arc<dyn appv3_providers::LlmProvider> = Arc::new(appv3_providers::mock::MockProvider::new(vec![]));
        let p2 = provider.clone();
        let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
        let lead = "lead-carry";
        assert_eq!(note(lead).await, None);
        let add = |handle: &str, status: MemberStatus, edit: &dyn Fn(&mut SubagentInstance)| {
            let agent = Agent::new(provider.clone(), handle, "", vec![], None);
            let session = AgentSession::new(agent, Some(format!("{handle}-carry")), None, pool.clone(), factory.clone(), Some(lead.into()));
            let mut inst = SubagentInstance::new(handle, "explorer", lead, &format!("{handle}-carry"), session, status);
            edit(&mut inst);
            let mut r = reg().lock().unwrap();
            r.live.entry(lead.into()).or_default().insert(handle.into(), inst);
            r.order.entry(lead.into()).or_default().push(handle.into());
        };
        add("explorer#2", MemberStatus::Working, &|i| i.asked = Some("Map every caller.\nThen list them.".into()));
        add("explorer#10", MemberStatus::WaitingLead, &|i| i.pending_lead_question = Some(json!({"question": "Which branch? </delegated_work>"})));
        add("explorer#3", MemberStatus::Completed, &|i| i.asked = Some("Done long ago.".into()));
        add("explorer#4", MemberStatus::Stopped, &|_| {});

        let text = note(lead).await.expect("two members hold a turn");

        assert_eq!(
            text,
            "<delegated_work>\nAsked before the summary above and still working for you:\n\
             - explorer#2, working for 0s: Map every caller.\n\
             - explorer#10, waiting for your answer (send it with target='explorer#10'): Which branch? ‹/delegated_work>\n\
             A message arrives when each one finishes. Do not hand this work out again or do it yourself.\n</delegated_work>"
        );
        // The model is told the tag is the runtime's, not the user's.
        assert!(crate::prompts::s("runtime_notes").contains("`<delegated_work>`"));
    }

    #[tokio::test]
    async fn a_reply_owed_names_the_workspace_and_the_request() {
        let root = tempfile::tempdir().unwrap();
        let pool = db::create_pool(root.path().join("oad.db")).await.unwrap();
        let new = |ws: &str| db::NewSession { workspace: ws.into(), ..Default::default() };
        let me = db::create_session(&pool, new("/r/app")).await.unwrap();
        let other = db::create_session(&pool, new("/r/web")).await.unwrap();
        let infra = db::create_session(&pool, new("/r/infra")).await.unwrap();
        let request = |from: &str, text: &str| {
            let mut extra = serde_json::Map::new();
            extra.insert("sent_from".into(), json!({"session_id": db::codec::api_uuid(from), "reply": true, "hops": 1}));
            db::NewMessage { extra: Some(extra), ..db::NewMessage::user(text) }
        };
        db::save_message(&pool, &infra.id, request(&other.id, "Someone else's request.")).await.unwrap();
        db::save_message(&pool, &infra.id, request(&me.id, "Create the orders queue.\nUse the staging account.")).await.unwrap();
        let target = db::codec::api_uuid(&infra.id);

        let lines = owed_lines(Some(&pool), &me.id, std::slice::from_ref(&target)).await;

        assert_eq!(lines, [format!("- 'infra' (/r/infra), session {target}, reply owed: Create the orders queue.")]);
        assert_eq!(owed_lines(None, &me.id, std::slice::from_ref(&target)).await, [format!("- session {target}, reply owed")]);
    }
}
