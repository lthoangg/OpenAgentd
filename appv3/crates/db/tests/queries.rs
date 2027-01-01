//! Query behaviour against a fresh database.

use appv3_db::codec::{api_uuid, db_id};
use appv3_db::migrations::{SchemaState, ALEMBIC_HEAD};
use appv3_db::queries::*;
use appv3_db::{api, create_pool, SnapshotMark};

async fn fresh() -> (tempfile::TempDir, appv3_db::DbPool) {
    let dir = tempfile::tempdir().unwrap();
    let pool = create_pool(dir.path().join("oad.db")).await.unwrap();
    (dir, pool)
}

/// A session from before profiles has no copy and reads as the default
/// profile; the first copy stored stays.
#[tokio::test]
async fn a_session_keeps_the_profile_copy_it_first_stored() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    assert_eq!((s.agent_profile.clone(), s.agent_profile_name()), (None, "openagentd".to_string()));

    assert!(set_session_agent_profile_if_unset(&pool, &s.id, r#"{"name":"media","body":"Cut."}"#).await.unwrap());
    assert!(!set_session_agent_profile_if_unset(&pool, &s.id, r#"{"name":"other"}"#).await.unwrap());

    let row = get_session(&pool, &s.id).await.unwrap().unwrap();
    assert_eq!(row.agent_profile_name(), "media");
    let started = create_session(&pool, NewSession { workspace: "/w".into(), agent_profile: Some(r#"{"name":"writer"}"#.into()), ..Default::default() }).await.unwrap();
    assert_eq!(started.agent_profile_name(), "writer");
}

/// Deleting a session tree takes its `/btw` side questions and goal
/// goals with it.
#[tokio::test]
async fn deleting_a_session_removes_its_side_questions() {
    let (_d, pool) = fresh().await;
    let lead = create_session(&pool, NewSession { workspace: "/tmp/ws".into(), ..Default::default() }).await.unwrap();
    let child = create_session(&pool, NewSession { workspace: "/tmp/ws".into(), parent_session_id: Some(lead.id.clone()), ..Default::default() }).await.unwrap();
    let other = create_session(&pool, NewSession { workspace: "/tmp/ws".into(), ..Default::default() }).await.unwrap();
    for s in [&lead, &child, &other] {
        insert_side_question(&pool, &s.id, "why?").await.unwrap();
        insert_session_goal(&pool, &s.id, "done", 50).await.unwrap();
    }
    delete_session_rows(&pool, &lead.id).await.unwrap();
    assert_eq!(count_side_questions(&pool, &lead.id).await.unwrap(), 0);
    assert_eq!(count_side_questions(&pool, &child.id).await.unwrap(), 0);
    assert_eq!(count_side_questions(&pool, &other.id).await.unwrap(), 1);
    assert!(latest_session_goal(&pool, &lead.id).await.unwrap().is_none());
    assert!(latest_session_goal(&pool, &child.id).await.unwrap().is_none());
    assert!(live_session_goal(&pool, &other.id).await.unwrap().is_some());
}

/// A workspace send records who sent it; the first sender keeps the link, and
/// deleting it leaves the started sessions in place, unlinked.
#[tokio::test]
async fn a_send_links_its_session_to_the_first_sender() {
    let (_d, pool) = fresh().await;
    let new = |ws: &str| NewSession { workspace: ws.into(), ..Default::default() };
    let app = create_session(&pool, new("/r/app")).await.unwrap();
    let infra = create_session(&pool, new("/r/infra")).await.unwrap();
    let web = create_session(&pool, new("/r/web")).await.unwrap();
    let seed = create_session(&pool, new("/r/web")).await.unwrap();
    let other = create_session(&pool, new("/r/app")).await.unwrap();
    set_sent_from_session(&pool, &api_uuid(&infra.id), &api_uuid(&app.id)).await.unwrap();
    set_sent_from_session(&pool, &web.id, &app.id).await.unwrap();
    set_sent_from_session(&pool, &seed.id, &infra.id).await.unwrap();
    // A later sender does not take the session over.
    set_sent_from_session(&pool, &infra.id, &other.id).await.unwrap();
    // Nor can a session link to itself or to a session that does not exist.
    set_sent_from_session(&pool, &other.id, &other.id).await.unwrap();
    set_sent_from_session(&pool, &other.id, "00000000000000000000000000000001").await.unwrap();

    assert_eq!(get_session(&pool, &infra.id).await.unwrap().unwrap().sent_from_session_id.as_deref(), Some(app.id.as_str()));
    assert_eq!(get_session(&pool, &other.id).await.unwrap().unwrap().sent_from_session_id, None);

    delete_session_rows(&pool, &app.id).await.unwrap();
    assert_eq!(get_session(&pool, &infra.id).await.unwrap().unwrap().sent_from_session_id, None);
    assert_eq!(get_session(&pool, &seed.id).await.unwrap().unwrap().sent_from_session_id.as_deref(), Some(infra.id.as_str()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_saves_get_distinct_positions() {
    // A queued user message and the agent's reply can be written at the
    // same time; each row must still get its own `seq`.
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/tmp/ws".into(), ..Default::default() }).await.unwrap();
    let handles: Vec<_> = (0..40)
        .map(|i| {
            let (pool, sid) = (pool.clone(), s.id.clone());
            tokio::spawn(async move { save_message(&pool, &sid, NewMessage::user(format!("m{i}"))).await.unwrap().seq })
        })
        .collect();
    let mut seqs = vec![];
    for h in handles {
        seqs.push(h.await.unwrap());
    }
    seqs.sort();
    let n = seqs.len();
    seqs.dedup();
    assert_eq!(seqs.len(), n, "duplicate seq values");
}

/// Transcript order is `seq`; `created_at` can step back with the clock.
#[tokio::test]
async fn interrupt_marks_the_last_assistant_row_by_position() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/tmp/ws".into(), ..Default::default() }).await.unwrap();
    let earlier = save_message(&pool, &s.id, NewMessage::assistant(Some("first".into()))).await.unwrap();
    let last = save_message(&pool, &s.id, NewMessage::assistant(Some("second".into()))).await.unwrap();
    sqlx::query("UPDATE session_messages SET created_at = '2000-01-01 00:00:00.000000' WHERE id = ?").bind(&last.id).execute(&pool).await.unwrap();
    mark_last_assistant_interrupted(&pool, &s.id).await.unwrap();
    let interrupted = |id: String| {
        let pool = pool.clone();
        async move { get_message(&pool, &id).await.unwrap().unwrap().extra_json().and_then(|e| e.get("interrupted").cloned()) }
    };
    assert_eq!(interrupted(last.id.clone()).await, Some(serde_json::json!(true)));
    assert_eq!(interrupted(earlier.id.clone()).await, None);
}

/// A turn's changed files land on its newest assistant row, after its
/// prompt (the newest `chat` user row), whose snapshot the comparison starts
/// from; a turn with no tool row changed nothing.
#[tokio::test]
async fn changed_files_go_on_the_turns_last_reply() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/tmp/ws".into(), ..Default::default() }).await.unwrap();
    assert_eq!(turn_prompt_snapshot(&pool, &s.id).await.unwrap(), None);
    let prompt = |text: &str, snapshot: Option<&str>| {
        let mut m = NewMessage::user(text);
        if let Some(snap) = snapshot {
            m.extra = Some(serde_json::Map::from_iter([("snapshot".to_string(), serde_json::json!(snap))]));
        }
        m
    };
    save_message(&pool, &s.id, prompt("first", Some("t1"))).await.unwrap();
    let earlier = save_message(&pool, &s.id, NewMessage::assistant(Some("done".into()))).await.unwrap();
    let second = save_message(&pool, &s.id, prompt("second", Some("t2"))).await.unwrap();
    let (seq, snap) = turn_prompt_snapshot(&pool, &s.id).await.unwrap().unwrap();
    assert_eq!((seq, snap.as_deref()), (second.seq, Some("t2")));
    assert!(!has_tool_rows_after(&pool, &s.id, seq).await.unwrap());
    let files = serde_json::json!([{"path": "a.txt", "status": "A", "additions": 1, "deletions": 0}]);
    // No reply yet in this turn: nothing to put the list on.
    assert!(!set_turn_changed_files(&pool, &s.id, seq, &files).await.unwrap());

    save_message(&pool, &s.id, NewMessage::assistant(None)).await.unwrap();
    save_message(&pool, &s.id, NewMessage::tool("c1", "shell", "ok")).await.unwrap();
    let last = save_message(&pool, &s.id, NewMessage::assistant(Some("edited".into()))).await.unwrap();
    assert!(has_tool_rows_after(&pool, &s.id, seq).await.unwrap());
    let before = get_session(&pool, &s.id).await.unwrap().unwrap().history_revision;
    assert!(set_turn_changed_files(&pool, &s.id, seq, &files).await.unwrap());
    let changed = |id: String| {
        let pool = pool.clone();
        async move { get_message(&pool, &id).await.unwrap().unwrap().extra_json().and_then(|e| e.get("changed_files").cloned()) }
    };
    assert_eq!(changed(last.id.clone()).await, Some(files));
    assert_eq!(changed(earlier.id.clone()).await, None);
    assert!(get_session(&pool, &s.id).await.unwrap().unwrap().history_revision > before);
    // A prompt without a snapshot (a chat workspace) is still the turn's start.
    save_message(&pool, &s.id, prompt("third", None)).await.unwrap();
    assert_eq!(turn_prompt_snapshot(&pool, &s.id).await.unwrap().map(|(_, snap)| snap), Some(None));
}

/// The checkpointer saves through `save_message_id`; the stored row must be
/// the one `save_message` writes.
#[tokio::test]
async fn save_message_id_stores_what_save_message_stores() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/tmp/ws".into(), ..Default::default() }).await.unwrap();
    let note = || {
        let mut m = NewMessage::user("ctx");
        m.extra = Some(serde_json::json!({"hidden_from_user": true, "hidden_from_summary": true}).as_object().unwrap().clone());
        m
    };
    let by_row = save_message(&pool, &s.id, note()).await.unwrap();
    let mut conn = pool.acquire().await.unwrap();
    let id = save_message_id(&mut conn, &s.id, note()).await.unwrap();
    drop(conn);
    let by_id = get_message(&pool, &id).await.unwrap().unwrap();
    assert_eq!((by_id.kind.as_str(), by_id.pinned, by_id.extra.clone()), (by_row.kind.as_str(), by_row.pinned, by_row.extra.clone()));
    assert_eq!(by_id.seq, by_row.seq + appv3_db::SEQ_STEP);

    let before = get_session(&pool, &s.id).await.unwrap().unwrap().history_structure_revision;
    let mut conn = pool.acquire().await.unwrap();
    save_message_id(&mut conn, &s.id, NewMessage { is_summary: true, ..NewMessage::user("summary") }).await.unwrap();
    drop(conn);
    assert_eq!(get_session(&pool, &s.id).await.unwrap().unwrap().history_structure_revision, before + 1);
}

#[tokio::test]
async fn save_message_returns_the_stored_row() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/tmp/ws".into(), ..Default::default() }).await.unwrap();
    let mut extra = serde_json::Map::new();
    extra.insert("usage".into(), serde_json::json!({"input": 12, "note": "héllo"}));
    let msg = NewMessage {
        reasoning_content: Some("thinking…".into()),
        tool_calls: Some(serde_json::json!([{"id": "c1", "type": "function", "function": {"name": "read", "arguments": "{}"}}])),
        extra: Some(extra),
        ..NewMessage::assistant(Some("naïve ✓".into()))
    };
    let saved = save_message(&pool, &s.id, msg).await.unwrap();
    let stored = get_message(&pool, &saved.id).await.unwrap().unwrap();
    assert_eq!(serde_json::to_value(&saved).unwrap(), serde_json::to_value(&stored).unwrap());
    assert_eq!(saved.session_id, stored.session_id);
    assert_eq!(saved.content.as_deref(), Some("naïve ✓"));
}

#[tokio::test]
async fn sessions_by_ids_accepts_both_id_forms_and_skips_missing() {
    let (_d, pool) = fresh().await;
    let a = create_session(&pool, NewSession { workspace: "/w".into(), title: Some("Fix login".into()), ..Default::default() }).await.unwrap();
    let b = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let ids = vec![api_uuid(&a.id), db_id(&b.id), "0190a1b2-0000-7000-8000-000000000000".to_string()];
    let mut rows = get_sessions_by_ids(&pool, &ids).await.unwrap();
    rows.sort_by(|x, y| x.id.cmp(&y.id));
    let mut expected = vec![a.id.clone(), b.id.clone()];
    expected.sort();
    assert_eq!(rows.iter().map(|r| r.id.clone()).collect::<Vec<_>>(), expected);
    assert!(get_sessions_by_ids(&pool, &[]).await.unwrap().is_empty());
}

#[tokio::test]
async fn session_workspaces_lists_every_session_with_its_workspace() {
    let (_d, pool) = fresh().await;
    let a = create_session(&pool, NewSession { workspace: "/w/app".into(), ..Default::default() }).await.unwrap();
    let b = create_session(&pool, NewSession { workspace: "/w/site".into(), parent_session_id: Some(a.id.clone()), ..Default::default() }).await.unwrap();
    let mut rows = session_workspaces(&pool).await.unwrap();
    rows.sort();
    let mut expected = vec![(a.id.clone(), "/w/app".to_string()), (b.id.clone(), "/w/site".to_string())];
    expected.sort();
    assert_eq!(rows, expected);
}

/// The list holds delegated sessions as it holds any other: paged, counted,
/// filtered by workspace and pinned like the rest.
#[tokio::test]
async fn session_lists_include_delegated_sessions() {
    let (_d, pool) = fresh().await;
    let lead = create_session(&pool, NewSession { workspace: "/w/app".into(), ..Default::default() }).await.unwrap();
    let child = create_session(&pool, NewSession { workspace: "/w/app".into(), parent_session_id: Some(lead.id.clone()), ..Default::default() }).await.unwrap();
    let elsewhere = create_session(&pool, NewSession { workspace: "/w/web".into(), parent_session_id: Some(lead.id.clone()), ..Default::default() }).await.unwrap();
    let ids = |rows: Vec<appv3_db::ChatSession>| rows.into_iter().map(|s| s.id).collect::<Vec<_>>();

    let all = SessionListFilter::default();
    let (first, cursor, more) = list_sessions_page(&pool, None, 2, &all).await.unwrap();
    assert_eq!((ids(first), more), (vec![elsewhere.id.clone(), child.id.clone()], true));
    assert_eq!(count_sessions_before(&pool, &cursor.unwrap(), &all).await.unwrap(), 1);
    let scoped = ["/w/web".to_string()];
    let only_web = SessionListFilter { workspaces: &scoped, ..Default::default() };
    assert_eq!(ids(list_sessions_page(&pool, None, 10, &only_web).await.unwrap().0), vec![elsewhere.id.clone()]);

    // Agents' own lists leave delegated sessions out.
    let top = SessionListFilter { top_level_only: true, ..Default::default() };
    assert_eq!(ids(list_sessions_page(&pool, None, 10, &top).await.unwrap().0), vec![lead.id.clone()]);

    set_session_pinned(&pool, &child.id, true).await.unwrap();
    assert_eq!(ids(list_pinned_sessions(&pool, &[]).await.unwrap()), vec![child.id.clone()]);
}

#[tokio::test]
async fn session_pages_follow_their_cursor() {
    let (_d, pool) = fresh().await;
    let mut ids = vec![];
    for i in 0..3 {
        ids.push(create_session(&pool, NewSession { workspace: "/tmp/ws".into(), title: Some(format!("s{i}")), ..Default::default() }).await.unwrap().id);
    }
    let all = SessionListFilter::default();
    let (first, cursor, more) = list_sessions_page(&pool, None, 2, &all).await.unwrap();
    assert!(more);
    assert_eq!(first.iter().map(|s| s.id.clone()).collect::<Vec<_>>(), [ids[2].clone(), ids[1].clone()]);
    let cursor = cursor.expect("next cursor");
    let (rest, _, more) = list_sessions_page(&pool, Some(&cursor), 2, &all).await.unwrap();
    assert!(!more);
    assert_eq!(rest.iter().map(|s| s.id.clone()).collect::<Vec<_>>(), [ids[0].clone()]);
    // Only the `<created_at>|<uuid>` form the server hands out is accepted.
    let bare = cursor.split('|').next().unwrap();
    assert!(list_sessions_page(&pool, Some(bare), 2, &all).await.is_err());
}

// The sidebar's "Show N more" counts what lies past the page it has.
#[tokio::test]
async fn sessions_past_a_cursor_are_counted_with_the_same_filters() {
    let (_d, pool) = fresh().await;
    for i in 0..5 {
        create_session(&pool, NewSession { workspace: "/tmp/ws".into(), title: Some(format!("s{i}")), ..Default::default() }).await.unwrap();
    }
    create_session(&pool, NewSession { workspace: "/tmp/other".into(), ..Default::default() }).await.unwrap();
    let ws = vec!["/tmp/ws".to_string()];
    let filter = SessionListFilter { workspaces: &ws, sort: SessionSort::Activity, ..Default::default() };
    let (_, cursor, _) = list_sessions_page(&pool, None, 2, &filter).await.unwrap();
    let cursor = cursor.expect("next cursor");
    assert_eq!(count_sessions_before(&pool, &cursor, &filter).await.unwrap(), 3);
    let (_, cursor, more) = list_sessions_page(&pool, Some(&cursor), 2, &filter).await.unwrap();
    assert!(more);
    assert_eq!(count_sessions_before(&pool, &cursor.expect("next cursor"), &filter).await.unwrap(), 1);
    assert!(count_sessions_before(&pool, "not-a-cursor", &filter).await.is_err());
}

#[tokio::test]
async fn activity_sort_pages_by_last_message() {
    let (_d, pool) = fresh().await;
    let mut ids = vec![];
    for i in 0..3 {
        ids.push(create_session(&pool, NewSession { workspace: "/tmp/ws".into(), title: Some(format!("s{i}")), ..Default::default() }).await.unwrap().id);
    }
    // A message in the oldest makes it the most recently active.
    save_message(&pool, &ids[0], NewMessage::user("hi")).await.unwrap();
    let filter = SessionListFilter { sort: SessionSort::Activity, ..Default::default() };
    let (first, cursor, more) = list_sessions_page(&pool, None, 2, &filter).await.unwrap();
    assert!(more);
    assert_eq!(first.iter().map(|s| s.id.clone()).collect::<Vec<_>>(), [ids[0].clone(), ids[2].clone()]);
    let cursor = cursor.expect("next cursor");
    let (rest, _, more) = list_sessions_page(&pool, Some(&cursor), 2, &filter).await.unwrap();
    assert!(!more);
    assert_eq!(rest.iter().map(|s| s.id.clone()).collect::<Vec<_>>(), [ids[1].clone()]);
    assert!(list_sessions_page(&pool, Some("not-a-cursor"), 2, &filter).await.is_err());
}

// "Recent activity" follows messages, not edits: it used to sort on
// updated_at, which messages never moved and renames or model switches did.
#[tokio::test]
async fn saving_a_message_bumps_session_activity() {
    let (_d, pool) = fresh().await;
    let old = create_session(&pool, NewSession { workspace: "/tmp/ws".into(), ..Default::default() }).await.unwrap();
    let new = create_session(&pool, NewSession { workspace: "/tmp/ws".into(), ..Default::default() }).await.unwrap();
    assert_eq!(new.last_message_at.as_deref(), Some(new.created_at.as_str()), "an empty session is active from creation");

    save_message(&pool, &old.id, NewMessage::user("one more question")).await.unwrap();

    let touched = get_session(&pool, &old.id).await.unwrap().unwrap();
    assert!(touched.last_message_at > new.last_message_at, "a saved message must move last_message_at forward");
    assert_eq!(touched.updated_at, old.updated_at, "a message is not an edit to the session row");
    let filter = SessionListFilter { sort: SessionSort::Activity, ..Default::default() };
    let (first, _, _) = list_sessions_page(&pool, None, 2, &filter).await.unwrap();
    assert_eq!(first[0].id, old.id);

    // Edits to the row (a rename, a model switch) do not count as activity.
    update_session(&pool, &new.id, SessionUpdate { model: Some(Some("other".into())), ..SessionUpdate::title("renamed") }).await.unwrap().unwrap();
    let (first, _, _) = list_sessions_page(&pool, None, 2, &filter).await.unwrap();
    assert_eq!(first[0].id, old.id, "a rename must not reorder recent activity");

    // The batch path (one connection) and a tool result count too.
    let mut conn = pool.acquire().await.unwrap();
    save_message_id(&mut conn, &new.id, NewMessage::assistant(Some("reply".into()))).await.unwrap();
    drop(conn);
    let (first, _, _) = list_sessions_page(&pool, None, 2, &filter).await.unwrap();
    assert_eq!(first[0].id, new.id);
    save_message(&pool, &old.id, NewMessage::tool("call-1", "ask_lead", "answer")).await.unwrap();
    let (first, _, _) = list_sessions_page(&pool, None, 2, &filter).await.unwrap();
    assert_eq!(first[0].id, old.id);

    // A back-dated row (an import) never moves it backwards.
    let before = get_session(&pool, &old.id).await.unwrap().unwrap().last_message_at;
    let dated = NewMessage { created_at: Some("2020-01-01T00:00:00Z".into()), ..NewMessage::user("imported") };
    save_message(&pool, &old.id, dated).await.unwrap();
    assert_eq!(get_session(&pool, &old.id).await.unwrap().unwrap().last_message_at, before);
    assert!(api::session_response(&touched, &Default::default())["last_message_at"].as_str().unwrap().ends_with('Z'));
}

#[tokio::test]
async fn the_last_error_shows_only_while_no_turn_runs_and_keeps_updated_at() {
    let (_d, pool) = fresh().await;
    let a = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    set_session_last_error(&pool, &api_uuid(&a.id), Some("HTTP 500 from the provider")).await.unwrap();
    let failed = get_session(&pool, &a.id).await.unwrap().unwrap();
    assert_eq!(failed.last_error.as_deref(), Some("HTTP 500 from the provider"));
    assert_eq!(failed.updated_at, a.updated_at, "an error is not an edit to the chat");
    assert_eq!(api::session_response(&failed, &Default::default())["last_error"], "HTTP 500 from the provider");
    let running = api::SessionOverlay { running: true, ..Default::default() };
    assert!(api::session_response(&failed, &running).get("last_error").is_none());
    set_session_last_error(&pool, &a.id, None).await.unwrap();
    let cleared = get_session(&pool, &a.id).await.unwrap().unwrap();
    assert!(api::session_response(&cleared, &Default::default()).get("last_error").is_none());
}

#[tokio::test]
async fn pinning_filters_lists_and_keeps_updated_at() {
    let (_d, pool) = fresh().await;
    let a = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let b = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let pinned = set_session_pinned(&pool, &api_uuid(&a.id), true).await.unwrap().unwrap();
    assert!(pinned.pinned_at.is_some());
    assert_eq!(pinned.updated_at, a.updated_at, "pinning must not bump updated_at");
    // Re-pinning keeps the original pin time.
    let again = set_session_pinned(&pool, &a.id, true).await.unwrap().unwrap();
    assert_eq!(again.pinned_at, pinned.pinned_at);
    assert!(api::session_response(&pinned, &Default::default())["pinned_at"].as_str().unwrap().ends_with('Z'));
    assert!(api::session_response(&b, &Default::default()).get("pinned_at").is_none());

    let ids = |rows: Vec<appv3_db::ChatSession>| rows.into_iter().map(|s| s.id).collect::<Vec<_>>();
    let only = SessionListFilter { pinned: Some(true), ..Default::default() };
    assert_eq!(ids(list_sessions_page(&pool, None, 10, &only).await.unwrap().0), vec![a.id.clone()]);
    let unpinned = SessionListFilter { pinned: Some(false), ..Default::default() };
    assert_eq!(ids(list_sessions_page(&pool, None, 10, &unpinned).await.unwrap().0), vec![b.id.clone()]);
    assert_eq!(ids(list_pinned_sessions(&pool, &[]).await.unwrap()), vec![a.id.clone()]);
    assert!(list_pinned_sessions(&pool, &["/elsewhere".to_string()]).await.unwrap().is_empty());

    let cleared = set_session_pinned(&pool, &a.id, false).await.unwrap().unwrap();
    assert!(cleared.pinned_at.is_none());
    assert_eq!(cleared.updated_at, a.updated_at);
    assert!(list_pinned_sessions(&pool, &[]).await.unwrap().is_empty());
    assert!(set_session_pinned(&pool, "0190a1b2-0000-7000-8000-000000000000", true).await.unwrap().is_none());
}

#[tokio::test]
async fn a_user_title_locks_the_session_and_an_auto_title_does_not() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    assert!(!s.title_locked);
    let auto = update_session(&pool, &s.id, SessionUpdate::title("Generated")).await.unwrap().unwrap();
    assert_eq!((auto.title.as_deref(), auto.title_locked), (Some("Generated"), false));
    let typed = update_session(&pool, &s.id, SessionUpdate::user_title("Mine")).await.unwrap().unwrap();
    assert_eq!((typed.title.as_deref(), typed.title_locked), (Some("Mine"), true));
    // Retyping the same title still locks an unlocked session.
    let t = create_session(&pool, NewSession { workspace: "/w".into(), title: Some("Same".into()), ..Default::default() }).await.unwrap();
    assert!(update_session(&pool, &t.id, SessionUpdate::user_title("Same")).await.unwrap().unwrap().title_locked);
}

#[tokio::test]
async fn released_queued_messages_move_to_the_tail() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/tmp/ws".into(), ..Default::default() }).await.unwrap();
    let queued = save_message(&pool, &s.id, NewMessage { kind: Some("queued".into()), ..NewMessage::user("later") }).await.unwrap();
    let reply = save_message(&pool, &s.id, NewMessage::user("meanwhile")).await.unwrap();
    let revision = |pool: appv3_db::DbPool, id: String| async move { get_session(&pool, &id).await.unwrap().unwrap().history_structure_revision };
    let before = revision(pool.clone(), s.id.clone()).await;
    let released = release_queued_user_messages(&pool, &s.id, Some(&SnapshotMark::Taken("abc".into()))).await.unwrap();
    assert_eq!(released.len(), 1);
    assert_eq!(released[0].id, queued.id);
    assert_eq!(released[0].kind, "chat");
    assert!(released[0].seq > reply.seq, "{} <= {}", released[0].seq, reply.seq);
    // The returned row is the stored one.
    assert_eq!(released[0].snapshot().as_deref(), Some("abc"));
    let stored = get_message(&pool, &queued.id).await.unwrap().unwrap();
    assert_eq!((stored.seq, &stored.created_at, &stored.extra), (released[0].seq, &released[0].created_at, &released[0].extra));
    assert!(revision(pool.clone(), s.id.clone()).await > before);
}

#[tokio::test]
async fn queued_attachments_follow_their_owner_in_order_or_roll_back_together() {
    let (_dir, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/tmp/ws".into(), ..Default::default() }).await.unwrap();
    let a = save_queued_user_message(&pool, &s.id, "a", None).await.unwrap();
    let b = save_queued_user_message(&pool, &s.id, "b", None).await.unwrap();
    for (name, owner) in [("b1", b.id.clone()), ("a1", api_uuid(&a.id)), ("other", "unrelated".into()), ("a2", a.id.clone())] {
        let mut note = NewMessage::user(name);
        note.extra = Some(serde_json::Map::from_iter([("attachment_for_message_id".into(), owner.into())]));
        save_message(&pool, &s.id, note).await.unwrap();
    }
    sqlx::query("CREATE TRIGGER fail_attachment BEFORE UPDATE ON session_messages WHEN OLD.content = 'b1' BEGIN SELECT RAISE(ABORT, 'fail'); END").execute(&pool).await.unwrap();
    assert!(release_queued_user_messages(&pool, &s.id, None).await.is_err());
    assert_eq!(list_queued_messages(&pool, &s.id).await.unwrap().len(), 2);
    sqlx::query("DROP TRIGGER fail_attachment").execute(&pool).await.unwrap();
    let rows = release_queued_user_messages(&pool, &s.id, None).await.unwrap();
    assert_eq!(rows.iter().map(|r| r.content.as_deref().unwrap()).collect::<Vec<_>>(), ["a", "a1", "a2", "b", "b1"]);
}

#[tokio::test]
async fn fresh_db_is_stamped_at_alembic_head() {
    let (_d, pool) = fresh().await;
    let v: String = sqlx::query_scalar("SELECT version_num FROM alembic_version").fetch_one(&pool).await.unwrap();
    assert_eq!(v, ALEMBIC_HEAD);
    // Re-opening detects it as current rather than recreating.
    assert_eq!(appv3_db::migrations::upgrade(&mut pool.acquire().await.unwrap()).await.unwrap(), SchemaState::Current);
}

#[tokio::test]
async fn fresh_db_writes_the_on_disk_encoding() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/tmp/ws".into(), agent_name: Some("code".into()), ..Default::default() }).await.unwrap();
    assert_eq!(s.id.len(), 32, "uuid must be stored as 32-char hex");
    assert!(!s.id.contains('-'));
    assert_eq!(s.created_at.len(), 26, "datetime must be 'YYYY-MM-DD HH:MM:SS.ffffff'");
    assert_eq!(&s.created_at[10..11], " ");
    let m = save_message(&pool, &s.id, NewMessage::user("hi")).await.unwrap();
    assert_eq!(m.id.len(), 32);
    assert_eq!(m.seq, appv3_db::SEQ_STEP);
    // Lookup works with the hyphenated API spelling.
    let hy = api_uuid(&s.id);
    assert!(get_session(&pool, &hy).await.unwrap().is_some());
    let resp = api::session_response(&s, &Default::default());
    assert_eq!(resp["id"], hy);
    assert!(resp["created_at"].as_str().unwrap().ends_with('Z'));
    assert!(resp.get("revert").is_none(), "JSON null revert must be omitted");
}

#[tokio::test]
async fn undo_boundary_then_cleanup() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let u1 = save_message(&pool, &s.id, NewMessage::user("one")).await.unwrap();
    save_message(&pool, &s.id, NewMessage::assistant(Some("a1".into()))).await.unwrap();
    let u2 = save_message(&pool, &s.id, NewMessage::user("two")).await.unwrap();
    save_message(&pool, &s.id, NewMessage::assistant(Some("a2".into()))).await.unwrap();

    let target = find_undo_target(&pool, &s).await.unwrap().unwrap();
    assert_eq!(target.id, u2.id);
    let s = update_session(&pool, &s.id, SessionUpdate { revert: Some(Some(revert_state(&target, None, false))), ..Default::default() }).await.unwrap().unwrap();
    // Boundary hides u2+a2 from the LLM window without mutating rows.
    let win = llm_window_rows(&pool, &s.id, true).await.unwrap();
    assert_eq!(win.len(), 2);
    // Undo again walks back to u1.
    assert_eq!(find_undo_target(&pool, &s).await.unwrap().unwrap().id, u1.id);
    // Sending a new message materialises the undo.
    assert_eq!(cleanup_reverted_tail(&pool, &s.id).await.unwrap(), 2);
    let s = get_session(&pool, &s.id).await.unwrap().unwrap();
    assert!(s.revert_json().is_none());
    let (page, _, _) = history_page(&pool, &s.id, None).await.unwrap();
    assert_eq!(page.len(), 2);
}

/// A redo that lands while a send materialises the undo wins: the send
/// reads the boundary inside its own write transaction, so it never turns
/// the redone rows into `reverted` from a boundary already gone.
#[tokio::test]
async fn cleanup_reads_the_boundary_a_concurrent_redo_left() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    save_message(&pool, &s.id, NewMessage::user("one")).await.unwrap();
    save_message(&pool, &s.id, NewMessage::assistant(Some("a1".into()))).await.unwrap();
    let u2 = save_message(&pool, &s.id, NewMessage::user("two")).await.unwrap();
    save_message(&pool, &s.id, NewMessage::assistant(Some("a2".into()))).await.unwrap();
    update_session(&pool, &s.id, SessionUpdate { revert: Some(Some(revert_state(&u2, None, false))), ..Default::default() }).await.unwrap();

    // The redo holds the write lock while the send starts.
    let mut redo = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
    sqlx::query("UPDATE chat_sessions SET revert = 'null' WHERE id = ?").bind(db_id(&s.id)).execute(&mut *redo).await.unwrap();
    let send = tokio::spawn({
        let (pool, sid) = (pool.clone(), s.id.clone());
        async move { cleanup_reverted_tail(&pool, &sid).await.unwrap() }
    });
    // Long enough for a send that reads before it locks to have read.
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    redo.commit().await.unwrap();

    assert_eq!(send.await.unwrap(), 0, "no boundary is left to materialise");
    let (page, _, _) = history_page(&pool, &s.id, None).await.unwrap();
    assert_eq!(page.len(), 4, "the redone turn stays");
}

/// Who wrote into a turn: a request from another workspace's agent or a
/// subagent's report is not the user's; a steer the user typed is.
#[tokio::test]
async fn turn_prompt_authors_tell_the_user_from_agents() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    assert_eq!(last_assistant_seq(&pool, &s.id).await.unwrap(), 0);
    save_message(&pool, &s.id, NewMessage::user("mine")).await.unwrap();
    assert_eq!(turn_prompt_authors(&pool, &s.id, 0).await.unwrap(), TurnPromptAuthors { user: true, workspace_agent: false });
    let a1 = save_message(&pool, &s.id, NewMessage::assistant(Some("a1".into()))).await.unwrap();
    let boundary = last_assistant_seq(&pool, &s.id).await.unwrap();
    assert_eq!(boundary, a1.seq);
    let a1_id = appv3_db::codec::api_uuid(&a1.id);
    assert_eq!(turn_reply_span(&pool, &s.id, 0).await.unwrap(), Some((a1_id.clone(), a1_id)));
    assert_eq!(turn_reply_span(&pool, &s.id, boundary).await.unwrap(), None, "no reply since");
    assert_eq!(turn_prompt_authors(&pool, &s.id, boundary).await.unwrap(), TurnPromptAuthors::default(), "nothing since");

    let with = |k: &str, v: serde_json::Value| {
        let mut e = serde_json::Map::new();
        e.insert(k.into(), v);
        Some(e)
    };
    save_message(&pool, &s.id, NewMessage { extra: with("sent_from", serde_json::json!({"session_id": "s1", "workspace": "/r/app"})), ..NewMessage::user("from app") })
        .await
        .unwrap();
    save_message(&pool, &s.id, NewMessage { extra: with("from_agent", serde_json::json!("explorer#1")), ..NewMessage::user("report") }).await.unwrap();
    save_message(&pool, &s.id, NewMessage { extra: with("hidden_from_user", serde_json::json!(true)), ..NewMessage::user("<note>") }).await.unwrap();
    assert_eq!(turn_prompt_authors(&pool, &s.id, boundary).await.unwrap(), TurnPromptAuthors { user: false, workspace_agent: true }, "only agents and notes");

    save_message(&pool, &s.id, NewMessage::user("my steer")).await.unwrap();
    assert_eq!(turn_prompt_authors(&pool, &s.id, boundary).await.unwrap(), TurnPromptAuthors { user: true, workspace_agent: true });
    // The user's earlier prompt, before the boundary, is not this turn's.
    let later = save_message(&pool, &s.id, NewMessage::assistant(Some("a2".into()))).await.unwrap();
    assert_eq!(turn_prompt_authors(&pool, &s.id, later.seq).await.unwrap(), TurnPromptAuthors::default());
}

/// A request from another workspace's agent is that agent's turn, not the
/// user's: undo and redo step over it like a subagent's report.
#[tokio::test]
async fn undo_and_redo_skip_another_workspace_agents_requests() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let u1 = save_message(&pool, &s.id, NewMessage::user("mine")).await.unwrap();
    save_message(&pool, &s.id, NewMessage::assistant(Some("a1".into()))).await.unwrap();
    let mut extra = serde_json::Map::new();
    extra.insert("sent_from".into(), serde_json::json!({"session_id": "s1", "workspace": "/r/app", "reply": true, "hops": 1}));
    save_message(&pool, &s.id, NewMessage { extra: Some(extra), ..NewMessage::user("from app") }).await.unwrap();
    save_message(&pool, &s.id, NewMessage::assistant(Some("a2".into()))).await.unwrap();

    assert_eq!(find_undo_target(&pool, &s).await.unwrap().unwrap().id, u1.id);
    // Nothing of the user's follows their prompt, so there is nothing to redo.
    assert!(find_redo_target(&pool, &s, &u1).await.unwrap().is_none());
}

/// The model window, defined row by row: not reverted, not queued (when
/// asked), the active summary and no other, pinned rows from before it and
/// every row from it on, all before the undo boundary, in `(seq, id)` order.
fn window_by_definition(all: &[appv3_db::SessionMessage], boundary: Option<&appv3_db::SessionMessage>, exclude_queued: bool) -> Vec<String> {
    let key = |r: &appv3_db::SessionMessage| (r.seq, r.id.clone());
    let before_boundary = |r: &appv3_db::SessionMessage| boundary.is_none_or(|b| key(r) < key(b));
    let summary = all.iter().filter(|r| r.kind == "summary" && before_boundary(r)).max_by(|a, b| a.id.cmp(&b.id));
    let mut rows: Vec<&appv3_db::SessionMessage> = all
        .iter()
        .filter(|r| r.kind != "reverted" && !(exclude_queued && (r.kind == "queued" || r.kind == "queued_held")) && before_boundary(r))
        .filter(|r| match summary {
            Some(s) => (r.kind != "summary" || r.id == s.id) && (r.pinned || key(r) >= key(s)),
            None => r.kind != "summary",
        })
        .collect();
    rows.sort_by_key(|r| key(r));
    rows.into_iter().map(|r| r.id.clone()).collect()
}

/// The window query (two index ranges once a summary exists) returns
/// exactly the rows its definition names, through every shape a session
/// takes: no summary, pinned rows on both sides of one, an older summary,
/// notes, reverted and queued rows, and an undo boundary.
#[tokio::test]
async fn the_model_window_is_the_rows_its_definition_names() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let pinned = |text: &str| NewMessage { pinned: Some(true), ..NewMessage::user(text) };
    let summary = |text: &str| NewMessage { is_summary: true, ..NewMessage::user(text) };
    let call = |id: &str| NewMessage {
        tool_calls: Some(serde_json::json!([{"id": id, "type": "function", "function": {"name": "shell", "arguments": "{}"}}])),
        ..NewMessage::assistant(None)
    };
    let steps: Vec<NewMessage> = vec![
        pinned("p1"),
        call("c1"),
        NewMessage::tool("c1", "shell", "r1"),
        NewMessage::assistant(Some("a1".into())),
        summary("s1"),
        pinned("p2"),
        NewMessage { kind: Some("note".into()), ..NewMessage::user("note") },
        NewMessage { kind: Some("reverted".into()), ..NewMessage::user("gone") },
        NewMessage::assistant(Some("a2".into())),
        summary("s2"),
        call("c2"),
        NewMessage::tool("c2", "shell", "r2"),
        pinned("p3"),
        NewMessage { kind: Some("queued".into()), ..NewMessage::user("q") },
        NewMessage::user("u4"),
        NewMessage::assistant(Some("a4".into())),
    ];
    let mut boundary_row = None;
    for (i, step) in steps.into_iter().enumerate() {
        let row = save_message(&pool, &s.id, step).await.unwrap();
        if row.content.as_deref() == Some("u4") {
            boundary_row = Some(row);
        }
        let mut checks = vec![None];
        if let Some(b) = boundary_row.clone() {
            checks.push(Some(b));
        }
        for boundary in checks {
            let revert = boundary.as_ref().map(|b| revert_state(b, None, false));
            update_session(&pool, &s.id, SessionUpdate { revert: Some(revert), ..Default::default() }).await.unwrap();
            let all: Vec<appv3_db::SessionMessage> = sqlx::query_as("SELECT * FROM session_messages WHERE session_id = ?").bind(&s.id).fetch_all(&pool).await.unwrap();
            for exclude_queued in [true, false] {
                let want = window_by_definition(&all, boundary.as_ref(), exclude_queued);
                let got: Vec<String> = llm_window_rows(&pool, &s.id, exclude_queued).await.unwrap().into_iter().map(|r| r.id).collect();
                assert_eq!(got, want, "step {i}, boundary {}, exclude_queued {exclude_queued}", boundary.is_some());
            }
            let tool_rows: std::collections::HashSet<String> =
                all.iter().filter(|r| r.role == "tool" || (r.role == "assistant" && r.tool_calls.is_some())).map(|r| r.id.clone()).collect();
            let want_pairs: Vec<i64> = window_by_definition(&all, boundary.as_ref(), false)
                .into_iter()
                .filter(|id| tool_rows.contains(id))
                .map(|id| all.iter().find(|r| r.id == id).unwrap().seq)
                .collect();
            let got_pairs: Vec<i64> = llm_window_tool_pairs(&pool, &s.id).await.unwrap().into_iter().map(|r| r.seq).collect();
            assert_eq!(got_pairs, want_pairs, "tool pairs at step {i}, boundary {}", boundary.is_some());
        }
    }
}

#[tokio::test]
async fn queued_messages_promote_to_tail() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    save_message(&pool, &s.id, NewMessage::user("first")).await.unwrap();
    let q = save_queued_user_message(&pool, &s.id, "later", None).await.unwrap();
    assert_eq!(q.kind, "queued");
    assert!(q.extra_json().is_none_or(|e| e.get("queue_status").is_none()), "the status lives in `kind` alone");
    assert!(llm_window_rows(&pool, &s.id, true).await.unwrap().iter().all(|r| r.kind != "queued"));
    save_message(&pool, &s.id, NewMessage::assistant(Some("reply".into()))).await.unwrap();
    let released = release_queued_user_messages(&pool, &s.id, Some(&SnapshotMark::Taken("snap1".into()))).await.unwrap();
    assert_eq!(released.len(), 1);
    let win = llm_window_rows(&pool, &s.id, true).await.unwrap();
    assert_eq!(win.last().unwrap().content.as_deref(), Some("later"));
    assert_eq!(win.last().unwrap().snapshot().as_deref(), Some("snap1"));
    // Without a snapshot the row says why, and is not taken for one.
    save_message(&pool, &s.id, NewMessage { kind: Some("queued".into()), ..NewMessage::user("last") }).await.unwrap();
    let row = release_queued_user_messages(&pool, &s.id, Some(&SnapshotMark::Skipped(SnapshotMark::TOO_MANY_NEW_FILES))).await.unwrap().remove(0);
    assert_eq!((row.snapshot(), row.snapshot_skipped().as_deref()), (None, Some("too_many_new_files")));
}

/// A message held until the turn ends is skipped by a running turn's read,
/// released with everything else at turn end, and appended at the tail (no
/// earlier row moves). It is a chat row once it is in history.
#[tokio::test]
async fn held_messages_wait_for_the_turn_to_end() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    save_message(&pool, &s.id, NewMessage::user("first")).await.unwrap();
    async fn held(pool: &appv3_db::DbPool, sid: &str, text: &str) {
        let row = save_held_user_message(pool, sid, text, None).await.unwrap();
        assert_eq!(row.kind, "queued_held");
    }
    held(&pool, &s.id, "held one").await;
    assert!(has_queued_user_messages(&pool, &s.id).await.unwrap());
    assert!(!has_queued_steers(&pool, &s.id).await.unwrap());
    assert!(release_queued_user_messages_with(&pool, &s.id, None, false).await.unwrap().is_empty());
    // A steer sent after the held message is the only one a running turn reads.
    save_queued_user_message(&pool, &s.id, "steer", None).await.unwrap();
    assert!(has_queued_steers(&pool, &s.id).await.unwrap());
    let read = release_queued_user_messages_with(&pool, &s.id, None, false).await.unwrap();
    assert_eq!(read.iter().map(|r| r.content.clone().unwrap()).collect::<Vec<_>>(), ["steer"]);
    let before: Vec<_> = llm_window_rows(&pool, &s.id, true).await.unwrap().into_iter().map(|r| (r.id, r.seq, r.content)).collect();
    held(&pool, &s.id, "held two").await;
    let released = release_queued_user_messages(&pool, &s.id, None).await.unwrap();
    assert_eq!(released.iter().map(|r| r.content.clone().unwrap()).collect::<Vec<_>>(), ["held one", "held two"]);
    assert!(released.iter().all(|r| r.kind == "chat"), "a held message is a chat row once it is in history");
    let after: Vec<_> = llm_window_rows(&pool, &s.id, true).await.unwrap().into_iter().map(|r| (r.id, r.seq, r.content)).collect();
    assert_eq!(&after[..before.len()], &before[..], "an earlier row moved");
    assert_eq!(after.len(), before.len() + 2);
}

/// `n` assistant rows, as one long agent run writes them.
async fn save_steps(pool: &appv3_db::DbPool, sid: &str, n: usize) {
    for i in 0..n {
        save_message(pool, sid, NewMessage::assistant(Some(format!("step {i}")))).await.unwrap();
    }
}

/// A user row another agent sent, in the given `extra` shape.
fn from_agent(text: &str, extra: serde_json::Value) -> NewMessage {
    NewMessage { extra: extra.as_object().cloned(), ..NewMessage::user(text) }
}

/// Reopening a run longer than one page starts at the prompt it answers.
#[tokio::test]
async fn first_history_page_reaches_back_to_the_latest_prompt() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    save_steps(&pool, &s.id, 50).await;
    let prompt = save_message(&pool, &s.id, NewMessage::user("go")).await.unwrap();
    save_steps(&pool, &s.id, 150).await;

    let page = first_history_page(&pool, &s).await.unwrap();
    assert_eq!(page.rows.len(), 151);
    assert_eq!(page.rows[0].id, prompt.id);
    assert!(page.has_more);
    assert_eq!(page.boundary.as_ref().map(|b| &b.id), Some(&prompt.id));
    assert!(page.latest_prompt.is_none(), "the prompt is in the page");
}

/// A short run still loads a full page, so the turns before it show too.
#[tokio::test]
async fn first_history_page_keeps_a_full_page_for_a_short_run() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    save_steps(&pool, &s.id, 150).await;
    save_message(&pool, &s.id, NewMessage::user("go")).await.unwrap();
    save_steps(&pool, &s.id, 10).await;

    let page = first_history_page(&pool, &s).await.unwrap();
    assert_eq!(page.rows.len(), HISTORY_PAGE_SIZE as usize);
    assert!(page.has_more);
    assert!(page.latest_prompt.is_none());
}

/// A run over the cap loads its newest rows and hands back the prompt to pin.
#[tokio::test]
async fn first_history_page_caps_a_long_run_and_returns_its_prompt() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let prompt = save_message(&pool, &s.id, NewMessage::user("keep going")).await.unwrap();
    save_steps(&pool, &s.id, FIRST_PAGE_MAX as usize + 20).await;

    let page = first_history_page(&pool, &s).await.unwrap();
    assert_eq!(page.rows.len(), FIRST_PAGE_MAX as usize);
    assert!(page.has_more);
    assert_eq!(page.latest_prompt.map(|p| p.id), Some(prompt.id));
}

/// Only a prompt the user wrote counts: not an agent's report, a queued
/// message, or a compaction summary.
#[tokio::test]
async fn first_history_page_skips_rows_the_user_did_not_write() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let prompt = save_message(&pool, &s.id, NewMessage::user("real")).await.unwrap();
    save_steps(&pool, &s.id, 150).await;
    save_message(&pool, &s.id, from_agent("report", serde_json::json!({"from_agent": "explorer"}))).await.unwrap();
    save_message(&pool, &s.id, from_agent("legacy report", serde_json::json!({"routing": {"from_agent": "worker"}}))).await.unwrap();
    save_message(&pool, &s.id, from_agent("old report", serde_json::json!({"from_agents": ["worker"]}))).await.unwrap();
    save_queued_user_message(&pool, &s.id, "later", None).await.unwrap();
    save_message(&pool, &s.id, NewMessage { is_summary: true, ..NewMessage::user("summary") }).await.unwrap();
    save_steps(&pool, &s.id, 10).await;

    let page = first_history_page(&pool, &s).await.unwrap();
    assert_eq!(page.rows[0].id, prompt.id);
    assert_eq!(page.rows.len(), 1 + 150 + 5 + 10);
}

/// A staged undo hides the newest prompt, so the page reaches the one before.
#[tokio::test]
async fn first_history_page_reaches_past_a_staged_undo() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let first = save_message(&pool, &s.id, NewMessage::user("first")).await.unwrap();
    save_steps(&pool, &s.id, 150).await;
    let undone = save_message(&pool, &s.id, NewMessage::user("second")).await.unwrap();
    save_steps(&pool, &s.id, 20).await;
    assert_eq!(first_history_page(&pool, &s).await.unwrap().rows.len(), HISTORY_PAGE_SIZE as usize);

    let s = update_session(&pool, &s.id, SessionUpdate { revert: Some(Some(revert_state(&undone, None, false))), ..Default::default() }).await.unwrap().unwrap();
    let page = first_history_page(&pool, &s).await.unwrap();
    assert_eq!(page.rows[0].id, first.id);
    assert_eq!(page.rows.len(), 1 + 150 + 1 + 20);
}

/// A goal turn starts from a hidden reminder, not a prompt the user wrote:
/// a long goal run pins its objective.
#[tokio::test]
async fn first_history_page_pins_a_goals_objective_not_its_turns() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let objective = save_message(&pool, &s.id, from_agent("tests pass", serde_json::json!({"goal": {"id": "g1"}}))).await.unwrap();
    save_steps(&pool, &s.id, FIRST_PAGE_MAX as usize).await;
    let reminder = serde_json::json!({"goal_turn": {"id": "g1", "turn": 2, "max_turns": 50, "why": "unclaimed"}});
    save_message(&pool, &s.id, from_agent("<goal_reminder turn=\"2\">", reminder)).await.unwrap();
    save_steps(&pool, &s.id, 20).await;

    let page = first_history_page(&pool, &s).await.unwrap();
    assert_eq!(page.rows.len(), FIRST_PAGE_MAX as usize);
    assert_eq!(page.latest_prompt.map(|p| p.id), Some(objective.id));
}

/// A run of large tool results stops at the byte budget, not at its prompt:
/// the prompt is pinned and the rest pages in.
#[tokio::test]
async fn first_history_page_stops_at_its_byte_budget() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let prompt = save_message(&pool, &s.id, NewMessage::user("read everything")).await.unwrap();
    let big = "x".repeat(100 * 1024);
    for i in 0..60 {
        save_message(&pool, &s.id, NewMessage::tool(format!("call_{i}"), "plan", big.clone())).await.unwrap();
    }

    let page = first_history_page(&pool, &s).await.unwrap();
    let bytes: usize = page.rows.iter().map(|r| r.content.as_ref().map_or(0, String::len)).sum();
    assert!(bytes <= FIRST_PAGE_MAX_BYTES, "{bytes} bytes");
    assert_eq!(page.rows.len(), FIRST_PAGE_MAX_BYTES / big.len());
    assert!(page.has_more);
    assert_eq!(page.boundary.as_ref().map(|b| &b.id), Some(&page.rows[0].id), "the oldest kept row is the cursor");
    assert_eq!(page.latest_prompt.map(|p| p.id), Some(prompt.id));
}

/// The budget never empties a page of a few very large rows.
#[tokio::test]
async fn first_history_page_keeps_its_newest_rows_past_the_budget() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let huge = "x".repeat(FIRST_PAGE_MAX_BYTES);
    for i in 0..(FIRST_PAGE_MIN_ROWS + 5) {
        save_message(&pool, &s.id, NewMessage::tool(format!("call_{i}"), "plan", huge.clone())).await.unwrap();
    }
    let page = first_history_page(&pool, &s).await.unwrap();
    assert_eq!(page.rows.len(), FIRST_PAGE_MIN_ROWS);
    assert_rendered_once(&page);
}

/// The rows a page rendered for its budget are its rows, one for one, as
/// rendering them again would send them.
fn assert_rendered_once(page: &FirstHistoryPage) {
    assert_eq!(page.rendered.len(), page.rows.len());
    let again = serde_json::to_vec(&api::MessagesView(&page.rows)).unwrap();
    assert_eq!(serde_json::to_vec(&api::RenderedMessages(&page.rendered)).unwrap(), again);
}

/// The budget counts what the page sends: a tool result's image parts are
/// stripped from history, so megabytes of them do not cut the page short.
#[tokio::test]
async fn first_history_page_budget_skips_what_display_strips() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    // A page of these is three times the budget, were the images counted.
    let parts = serde_json::json!({"parts": [{"type": "image", "data": "x".repeat(3 * FIRST_PAGE_MAX_BYTES / HISTORY_PAGE_SIZE as usize)}]});
    for i in 0..(HISTORY_PAGE_SIZE as usize) {
        save_message(&pool, &s.id, NewMessage { extra: parts.as_object().cloned(), ..NewMessage::tool(format!("call_{i}"), "preview", "Screenshot taken.") }).await.unwrap();
    }
    let page = first_history_page(&pool, &s).await.unwrap();
    assert_eq!(page.rows.len(), HISTORY_PAGE_SIZE as usize);
    assert_rendered_once(&page);
}

/// Output that history leaves out (a read's text) does not count either.
#[tokio::test]
async fn first_history_page_budget_skips_left_out_tool_output() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let big = "x".repeat(100 * 1024);
    for i in 0..60 {
        save_message(&pool, &s.id, NewMessage::tool(format!("call_{i}"), "read", big.clone())).await.unwrap();
    }
    assert_eq!(first_history_page(&pool, &s).await.unwrap().rows.len(), 60);
}

#[tokio::test]
async fn pending_question_round_trip() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let qs = vec![serde_json::json!({"question": "Proceed?", "header": "Go", "options": []})];
    let q = create_pending_question(&pool, &s.id, "call_1", &qs).await.unwrap();
    assert!(sessions_awaiting_input(&pool).await.unwrap().contains(&s.id));
    let answers = serde_json::json!([["Yes"]]);
    let r = resolve_pending_question(&pool, &q.id, "answered", Some(&answers)).await.unwrap();
    assert!(r.is_some());
    // Second resolution loses the race.
    assert!(resolve_pending_question(&pool, &q.id, "answered", Some(&answers)).await.unwrap().is_none());
    let win = llm_window_rows(&pool, &s.id, true).await.unwrap();
    assert_eq!(win.last().unwrap().content.as_deref(), Some("The human has answered your questions: \"Proceed?\"=\"Yes\". Continue with the human's answers in mind."));
}

#[tokio::test]
async fn a_question_whose_placeholder_cannot_be_saved_is_not_left_open() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    sqlx::query("CREATE TRIGGER refuse_messages BEFORE INSERT ON session_messages BEGIN SELECT RAISE(ABORT, 'refused'); END").execute(&pool).await.unwrap();
    let qs = vec![serde_json::json!({"question": "Proceed?", "header": "Go", "options": []})];
    assert!(create_pending_question(&pool, &s.id, "call_1", &qs).await.is_err());
    assert!(get_pending_question(&pool, &s.id).await.unwrap().is_none(), "an open question with no placeholder row would wait for ever");
}

#[tokio::test]
async fn plan_approval_question_names_its_tool_and_takes_the_answer_text() {
    let (_d, pool) = fresh().await;
    let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let payload = serde_json::json!({"kind": "plan_approval", "plan_revision": 3});
    let q = create_pending_question_with(&pool, &s.id, "call_p", "plan", &payload).await.unwrap();
    assert_eq!(q.kind().as_deref(), Some("plan_approval"));
    assert_eq!(q.plan_revision(), Some(3));
    let placeholder = llm_window_rows(&pool, &s.id, true).await.unwrap();
    assert_eq!(placeholder.last().unwrap().name.as_deref(), Some("plan"));

    let resp = api::pending_question_response(&q);
    assert_eq!(resp["kind"], "plan_approval");
    assert_eq!(resp["plan_revision"], 3);
    let plain = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let asked = create_pending_question(&pool, &plain.id, "call_q", &[serde_json::json!({"question": "Q?", "header": "H", "options": []})]).await.unwrap();
    assert!(api::pending_question_response(&asked).get("kind").is_none(), "ask_human rows carry no kind");

    let answers = serde_json::json!([["Approve"]]);
    resolve_pending_question_with(&pool, &q.id, "answered", Some(&answers), Some("The user approved plan revision 3.")).await.unwrap().unwrap();
    let win = llm_window_rows(&pool, &s.id, true).await.unwrap();
    assert_eq!(win.last().unwrap().content.as_deref(), Some("The user approved plan revision 3."));
}

#[tokio::test]
async fn refuses_unstamped_foreign_schema() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.db");
    {
        let pool = sqlx::SqlitePool::connect(&format!("sqlite://{}?mode=rwc", path.display())).await.unwrap();
        sqlx::query("CREATE TABLE chat_sessions (id TEXT)").execute(&pool).await.unwrap();
    }
    let err = create_pool(&path).await.unwrap_err().to_string();
    assert!(err.contains("alembic_version"), "{err}");
}

// An automation's runs fold to its newest run per workspace and task, and
// paging and the count past a page see the same rows; one task's runs list
// on their own.
#[tokio::test]
async fn automation_runs_fold_to_their_newest_run() {
    let (_d, pool) = fresh().await;
    let run = |ws: &str, task: &str| NewSession { workspace: ws.into(), scheduled_task_name: Some(task.into()), ..Default::default() };
    let mut made = vec![];
    for s in [
        run("/w/api", "nightly"),
        NewSession { workspace: "/w/api".into(), ..Default::default() },
        run("/w/api", "nightly"),
        run("/w/api", "triage"),
        run("/w/web", "nightly"),
        run("/w/api", "nightly"),
    ] {
        made.push(create_session(&pool, s).await.unwrap().id);
    }
    let ids = |rows: Vec<appv3_db::ChatSession>| rows.into_iter().map(|s| s.id).collect::<Vec<_>>();
    for sort in [SessionSort::Created, SessionSort::Activity] {
        let folded = SessionListFilter { sort, fold_runs: true, ..Default::default() };
        let (first, cursor, more) = list_sessions_page(&pool, None, 2, &folded).await.unwrap();
        assert_eq!((ids(first), more), (vec![made[5].clone(), made[4].clone()], true), "{sort:?}");
        assert_eq!(count_sessions_before(&pool, &cursor.clone().unwrap(), &folded).await.unwrap(), 2, "{sort:?}");
        let (rest, _, _) = list_sessions_page(&pool, cursor.as_deref(), 10, &folded).await.unwrap();
        assert_eq!(ids(rest), vec![made[3].clone(), made[1].clone()], "{sort:?}");
    }
    let api = ["/w/api".to_string()];
    let one = SessionListFilter { workspaces: &api, scheduled_task: Some("nightly"), ..Default::default() };
    assert_eq!(ids(list_sessions_page(&pool, None, 10, &one).await.unwrap().0), vec![made[5].clone(), made[2].clone(), made[0].clone()]);
    let mut run_ids = task_run_ids(&pool, "/w/api", "nightly").await.unwrap();
    run_ids.sort();
    let mut want = vec![made[0].clone(), made[2].clone(), made[5].clone()];
    want.sort();
    assert_eq!(run_ids, want);
}

// A pinned run leaves the unpinned list: the automation's row there is its
// newest unpinned run, and the pinned list holds the pinned one.
#[tokio::test]
async fn a_pinned_newest_run_leaves_its_automation_in_the_unpinned_list() {
    let (_d, pool) = fresh().await;
    let mut made = vec![];
    for _ in 0..3 {
        made.push(create_session(&pool, NewSession { workspace: "/w/api".into(), scheduled_task_name: Some("nightly".into()), ..Default::default() }).await.unwrap().id);
    }
    set_session_pinned(&pool, &made[2], true).await.unwrap();
    set_session_pinned(&pool, &made[0], true).await.unwrap();
    let ids = |rows: Vec<appv3_db::ChatSession>| rows.into_iter().map(|s| s.id).collect::<Vec<_>>();
    let unpinned = SessionListFilter { pinned: Some(false), fold_runs: true, ..Default::default() };
    assert_eq!(ids(list_sessions_page(&pool, None, 10, &unpinned).await.unwrap().0), vec![made[1].clone()]);
    let pinned = SessionListFilter { pinned: Some(true), fold_runs: true, ..Default::default() };
    assert_eq!(ids(list_sessions_page(&pool, None, 10, &pinned).await.unwrap().0), vec![made[2].clone()]);
}

// A folder's last activity is its newest message, or its newest session's
// creation when that has no message.
#[tokio::test]
async fn last_activity_is_the_newest_per_workspace() {
    let (_d, pool) = fresh().await;
    let mut made = vec![];
    for ws in ["/w/api", "/w/api", "/w/web"] {
        made.push(create_session(&pool, NewSession { workspace: ws.into(), ..Default::default() }).await.unwrap().id);
    }
    for (id, at) in [(&made[0], Some("2026-01-02 00:00:00.000000")), (&made[1], Some("2026-01-01 00:00:00.000000")), (&made[2], None)] {
        sqlx::query("UPDATE chat_sessions SET last_message_at = ?, created_at = '2025-06-01 00:00:00.000000' WHERE id = ?").bind(at).bind(id).execute(&pool).await.unwrap();
    }
    let at = last_activity_by_workspace(&pool).await.unwrap();
    assert_eq!(at.len(), 2);
    assert!(at["/w/api"].starts_with("2026-01-02 00:00:00"), "{at:?}");
    assert!(at["/w/web"].starts_with("2025-06-01 00:00:00"), "{at:?}");
}

/// Some models number their calls per conversation, so an id repeats across
/// sessions and, after a compaction, within one.
#[tokio::test]
async fn a_repeated_tool_call_id_opens_and_answers_its_own_question() {
    let (_d, pool) = fresh().await;
    let id = "functions.ask_human:0";
    let qs = vec![serde_json::json!({"question": "Which?", "header": "Which", "options": []})];
    for session in 0..2 {
        let s = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
        for answer in ["first", "second"] {
            let q = create_pending_question(&pool, &s.id, id, &qs).await.unwrap_or_else(|e| panic!("session {session}, {answer}: {e}"));
            resolve_pending_question(&pool, &q.id, "answered", Some(&serde_json::json!([[answer]]))).await.unwrap().unwrap();
        }
        let rows = llm_window_rows(&pool, &s.id, false).await.unwrap();
        let answers: Vec<String> = rows.into_iter().filter(|r| r.role == "tool").map(|r| r.content.unwrap_or_default()).collect();
        assert_eq!(answers.len(), 2);
        assert!(answers[0].contains("first") && answers[1].contains("second"), "{answers:?}");
    }
}
