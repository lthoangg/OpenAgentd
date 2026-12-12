//! The date reaches a session as hidden `<current_date>` notes in its
//! history, never in the system prompt (`appv3_agent::date_note`): the
//! system prompt is the same bytes on every day, and the history only
//! grows when the date changes.

use crate::common;

use appv3_agent::date_note::{self, DATE_NOTE_KEY};
use appv3_agent::delegation::engine::{self, Job};
use appv3_agent::loader::{self, ProviderFactory};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_providers::mock::MockProvider;
use appv3_providers::LlmProvider;
use chrono::NaiveDate;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

fn roots(tmp: &Path) -> String {
    common::setup_roots(tmp);
    let project = tmp.join("project");
    std::fs::create_dir_all(&project).unwrap();
    appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap()
}

fn day(d: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2031, 3, d).unwrap()
}

async fn date_notes(pool: &appv3_db::DbPool, sid: &str) -> Vec<String> {
    let rows = appv3_db::llm_window_rows(pool, sid, true).await.unwrap();
    rows.into_iter().filter(|r| r.extra_json().is_some_and(|e| e.get(DATE_NOTE_KEY).is_some())).filter_map(|r| r.content).collect()
}

fn live(pool: &appv3_db::DbPool, workspace: &str, mock: &Arc<MockProvider>) -> Arc<AgentSession> {
    let provider: Arc<dyn LlmProvider> = mock.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    let md = appv3_core::settings::settings().runtime_settings_path();
    let agent = loader::rebuild_agent_from_disk(&md, &factory).unwrap();
    AgentSession::new(agent, None, Some(workspace.to_string()), pool.clone(), factory, None)
}

async fn send(live: &AgentSession, sid: &str, content: &str) {
    live.handle_user_message(UserMessage { content: content.into(), session_id: sid.into(), origin: "user".into(), ..Default::default() }).await.unwrap();
    tokio::time::timeout(Duration::from_secs(20), live.wait_turn_finished()).await.expect("turn finishes");
}

fn sent(mock: &MockProvider) -> Vec<Vec<(String, String)>> {
    mock.calls.lock().unwrap().iter().map(|(messages, _, _)| messages.iter().map(|m| (m.role().to_string(), m.content().unwrap_or_default().to_string())).collect()).collect()
}

/// Across two days and a restart: one system prompt, without a date; a
/// note before the first message, nothing more the same day, one more
/// appended the next day, and every request extends the one before it.
/// The clock is process-wide, so this relies on nextest's process per test.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_date_is_a_note_added_once_per_day_and_the_system_prompt_never_changes() {
    let tmp = tempfile::tempdir().unwrap();
    let workspace = roots(tmp.path());
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let sid = uuid::Uuid::now_v7().to_string();
    let mock = Arc::new(MockProvider::new((1..=5).map(|i| MockProvider::text(&format!("A{i}."))).collect()));

    date_note::set_today(Some(day(10)));
    let first = live(&pool, &workspace, &mock);
    send(&first, &sid, "one").await;
    assert_eq!(date_notes(&pool, &sid).await, [date_note::text(day(10))]);
    send(&first, &sid, "two").await;
    assert_eq!(date_notes(&pool, &sid).await, [date_note::text(day(10))], "the same day adds nothing");

    date_note::set_today(Some(day(11)));
    send(&first, &sid, "three").await;
    assert_eq!(date_notes(&pool, &sid).await, [date_note::text(day(10)), date_note::text(day(11))], "the next day appends one, the first unchanged");

    drop(first);
    let restarted = live(&pool, &workspace, &mock);
    send(&restarted, &sid, "four").await;
    date_note::set_today(Some(day(9)));
    send(&restarted, &sid, "five").await;
    date_note::set_today(None);
    assert_eq!(date_notes(&pool, &sid).await.len(), 2, "a restart or a clock set back adds nothing");

    let sent = sent(&mock);
    assert_eq!(sent.len(), 5, "{sent:#?}");
    for pair in sent.windows(2) {
        let (before, after) = (&pair[0], &pair[1]);
        assert_eq!(&after[..before.len()], &before[..], "a request must start with the one before it, unchanged:\nbefore: {before:#?}\nafter: {after:#?}");
    }
    let system = &sent[0][0].1;
    assert!(sent.iter().all(|r| &r[0].1 == system), "the system prompt is the same bytes every day");
    assert!(!system.contains("2031-") && !system.to_lowercase().contains("current date") && !system.contains("current_date"), "no date in the system prompt");
    let all: String = sent[4][1..].iter().map(|(_, c)| c.as_str()).collect::<Vec<_>>().join("\n---\n");
    let (d10, one, d11, three) = (all.find("2031-03-10").unwrap(), all.find("\n\none").unwrap(), all.find("2031-03-11").unwrap(), all.find("\n\nthree").unwrap());
    assert!(d10 < one && one < d11 && d11 < three, "each note comes before its day's first message: {all}");
}

/// A fork holds its sender's note, copied with the conversation; a fresh
/// copy is given its own. Neither gets a second one the same day.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn copies_get_one_date_note_each() {
    let tmp = tempfile::tempdir().unwrap();
    let workspace = roots(tmp.path());
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let lead = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(lead), workspace: workspace.clone(), ..Default::default() }).await.unwrap();
    let lead = lead.to_string();
    let today = date_note::today();
    assert!(date_note::ensure_on(&pool, &lead, today).await.unwrap());
    assert!(!date_note::ensure_on(&pool, &lead, today).await.unwrap(), "said once a day");
    appv3_db::save_message(&pool, &lead, appv3_db::NewMessage::user("map the code")).await.unwrap();

    let (fork, _, _) = engine::create_session(&pool, &lead, &workspace, false, true, Job::Full).await.unwrap();
    let (fresh, _, _) = engine::create_session(&pool, &lead, &workspace, false, false, Job::Full).await.unwrap();
    for sid in [&lead, &fork, &fresh] {
        assert_eq!(date_notes(&pool, sid).await, [date_note::text(today)], "{sid}");
    }
}
