use super::*;
use appv3_core::machine::check_table;

async fn session(pool: &DbPool, workspace: &str) -> String {
    let id = uuid::Uuid::now_v7();
    db::create_session(pool, db::NewSession { id: Some(id), workspace: workspace.into(), ..Default::default() }).await.unwrap();
    id.to_string()
}

async fn pool() -> (tempfile::TempDir, DbPool) {
    let dir = tempfile::tempdir().unwrap();
    let pool = db::create_pool(dir.path().join("t.db")).await.unwrap();
    (dir, pool)
}

/// The workspace notes in the session's model window, oldest first.
async fn notes(pool: &DbPool, sid: &str) -> Vec<String> {
    let rows = db::llm_window_rows(pool, sid, true).await.unwrap();
    rows.into_iter()
        .filter(|r| r.extra_json().is_some_and(|e| e.get(WORKSPACE_NOTE_KEY).is_some()))
        .map(|r| {
            assert!(r.pinned && r.kind == db::kind::NOTE, "a workspace note is a pinned note");
            r.content.unwrap_or_default()
        })
        .collect()
}

fn resolved(p: &Path) -> String {
    match AnnounceEvent::sync(&p.display().to_string()) {
        AnnounceEvent::Sync { workspace } => workspace,
        AnnounceEvent::Inherit { .. } => unreachable!(),
    }
}

#[test]
fn step_allows_exactly_the_table() {
    let states = [Announcement::Unannounced, Announcement::Announced { path: "/a".into() }];
    let events = [AnnounceEvent::Sync { workspace: "/b".into() }, AnnounceEvent::Inherit { path: "/c".into() }];
    check_table::<AnnouncementMachine>(&states, &events);
}

#[test]
fn nothing_new_to_say_is_refused() {
    let at_a = Announcement::Announced { path: "/a".into() };
    assert_eq!(AnnouncementMachine::step(&at_a, &AnnounceEvent::Sync { workspace: "/a".into() }), None, "the same workspace");
    assert_eq!(AnnouncementMachine::step(&Announcement::Unannounced, &AnnounceEvent::Sync { workspace: String::new() }), None, "no workspace");
    assert_eq!(AnnouncementMachine::step(&Announcement::Unannounced, &AnnounceEvent::Inherit { path: String::new() }), None, "a sender told nothing");
}

#[tokio::test]
async fn a_new_session_is_told_its_workspace_once() {
    let (dir, pool) = pool().await;
    let ws = resolved(dir.path());
    let sid = session(&pool, &ws).await;
    assert!(transition(&pool, &sid, AnnounceEvent::sync(&ws)).await.unwrap());
    assert!(!transition(&pool, &sid, AnnounceEvent::sync(&ws)).await.unwrap(), "the same workspace again says nothing");
    assert_eq!(notes(&pool, &sid).await, [first_note(&ws, false)]);
    let row = db::get_session(&pool, &sid).await.unwrap().unwrap();
    assert_eq!(Announcement::of(&row), Announcement::Announced { path: ws });
}

#[tokio::test]
async fn a_session_that_moves_is_told_where_it_works_now() {
    let (dir, pool) = pool().await;
    let (old, new) = (dir.path().join("old"), dir.path().join("new"));
    std::fs::create_dir_all(&old).unwrap();
    std::fs::create_dir_all(&new).unwrap();
    let (old, new) = (resolved(&old), resolved(&new));
    let sid = session(&pool, &old).await;
    transition(&pool, &sid, AnnounceEvent::sync(&old)).await.unwrap();
    assert!(transition(&pool, &sid, AnnounceEvent::sync(&new)).await.unwrap());
    let notes = notes(&pool, &sid).await;
    assert_eq!(notes.len(), 2, "{notes:?}");
    assert_eq!(notes[1], moved_note(&old, &new, false, false));
    assert!(notes[1].contains(&format!("now `{new}`")) && notes[1].contains(&format!("before: `{old}`")), "{}", notes[1]);
}

/// A fork's copied conversation already names its sender's workspace: on
/// another folder it is told only that it moved.
#[tokio::test]
async fn a_fork_inherits_its_senders_workspace_and_hears_only_the_move() {
    let (dir, pool) = pool().await;
    let elsewhere = dir.path().join("elsewhere");
    std::fs::create_dir_all(&elsewhere).unwrap();
    let (sender_ws, fork_ws) = (resolved(dir.path()), resolved(&elsewhere));
    let sid = session(&pool, &fork_ws).await;
    assert!(transition(&pool, &sid, AnnounceEvent::Inherit { path: sender_ws.clone() }).await.unwrap());
    assert!(notes(&pool, &sid).await.is_empty(), "inheriting writes no note");
    transition(&pool, &sid, AnnounceEvent::sync(&fork_ws)).await.unwrap();
    assert_eq!(notes(&pool, &sid).await, [moved_note(&sender_ws, &fork_ws, false, false)]);
}

#[test]
fn a_chat_session_hears_it_is_not_a_project() {
    assert!(first_note("/home/u", true).contains("This is a Chat session"));
    assert!(!first_note("/repo", false).contains("Chat session"));
}

/// An undo takes back messages, not a move: the note that announced the
/// move stays, so the column and the history keep agreeing.
#[tokio::test]
async fn an_undo_keeps_the_note_of_a_move() {
    let (dir, pool) = pool().await;
    let moved = dir.path().join("moved");
    std::fs::create_dir_all(&moved).unwrap();
    let (old, new) = (resolved(dir.path()), resolved(&moved));
    let sid = session(&pool, &old).await;
    transition(&pool, &sid, AnnounceEvent::sync(&old)).await.unwrap();
    let first = db::save_message(&pool, &sid, NewMessage::user("first")).await.unwrap();
    transition(&pool, &sid, AnnounceEvent::sync(&new)).await.unwrap();
    db::save_message(&pool, &sid, NewMessage::user("second")).await.unwrap();

    let boundary = db::revert_state(&first, None, true);
    db::update_session(&pool, &sid, db::SessionUpdate { revert: Some(Some(boundary)), ..Default::default() }).await.unwrap();
    db::cleanup_reverted_tail(&pool, &sid).await.unwrap();

    let window: Vec<String> = db::llm_window_rows(&pool, &sid, true).await.unwrap().into_iter().filter_map(|r| r.content).collect();
    assert_eq!(window, [first_note(&old, false), moved_note(&old, &new, false, false)], "the user messages are undone, the notes stay");
    assert!(!transition(&pool, &sid, AnnounceEvent::sync(&new)).await.unwrap(), "the agent was told already");
}

/// Two callers announcing at once: one note, not two.
#[tokio::test]
async fn two_turns_racing_write_one_note() {
    let (dir, pool) = pool().await;
    let ws = resolved(dir.path());
    let sid = session(&pool, &ws).await;
    let runs = (0..8).map(|_| transition(&pool, &sid, AnnounceEvent::sync(&ws)));
    let wins = futures::future::join_all(runs).await.into_iter().filter(|r| *r.as_ref().unwrap()).count();
    assert_eq!(wins, 1);
    assert_eq!(notes(&pool, &sid).await.len(), 1);
}

/// `announced_workspace` is written only by [`transition`] (`appv3/AGENTS.md`
/// → State machines).
#[test]
fn only_the_machine_writes_the_announced_workspace() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut offenders = Vec::new();
    let mut stack = vec![src];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                stack.push(path);
            } else if path.extension().is_some_and(|e| e == "rs") && !path.ends_with("workspace_note.rs") && !path.ends_with("workspace_note/tests.rs") {
                let text = std::fs::read_to_string(&path).unwrap();
                if text.lines().any(|l| !l.trim_start().starts_with("//") && (l.contains("move_announced_workspace") || l.contains("announced_workspace ="))) {
                    offenders.push(path.display().to_string());
                }
            }
        }
    }
    assert!(offenders.is_empty(), "move it through workspace_note::transition instead: {offenders:#?}");
}
