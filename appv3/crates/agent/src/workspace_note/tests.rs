use super::*;
use crate::workspace_files::WORKSPACE_FILES_KEY;
use appv3_core::machine::check_table;

/// The rules a row's record names are stripped from its content for the
/// reader; a file whose content carries the marker text without the record
/// is shown as it is.
#[test]
fn the_rules_a_record_names_are_stripped_and_nothing_else() {
    let rules = "\n\n<project_instructions source=\"crates/AGENTS.md\">\nCrates rule.\n</project_instructions>";
    let content = format!("[1-1/1]\nhello{rules}");
    let extra = json!({"nested_rules_bytes": rules.len()});
    assert_eq!(content_without_nested_rules(&content, Some(&extra)), "[1-1/1]\nhello");
    // No record: nothing is stripped.
    assert_eq!(content_without_nested_rules(&content, None), content);
    // Record and content disagree: the content is shown as it is.
    let wrong = json!({"nested_rules_bytes": rules.len() + 5});
    assert_eq!(content_without_nested_rules(&content, Some(&wrong)), content);
    // Marker text inside a file's content is content.
    let marker = "see <project_instructions source=\"x/AGENTS.md\">docs</project_instructions> inside";
    assert_eq!(content_without_nested_rules(marker, None), marker);
}

/// A record that disagrees with the content can point inside a character:
/// the content is shown as it is, and the request does not panic.
#[test]
fn a_rules_record_that_points_inside_a_character_changes_nothing() {
    let content = "[1-1/1]\ncà phê";
    assert_eq!(content_without_nested_rules(content, Some(&json!({ NESTED_RULES_BYTES_EXTRA: 1 }))), content);
}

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

/// The session's whole model window, oldest first, as `(marker key, text)`;
/// the key is `""` for a row that is none of these notes.
async fn window(pool: &DbPool, sid: &str) -> Vec<(&'static str, String)> {
    let rows = db::llm_window_rows(pool, sid, true).await.unwrap();
    rows.into_iter()
        .map(|r| {
            let extra = r.extra_json().unwrap_or_default();
            let key = [WORKSPACE_NOTE_KEY, PROJECT_INSTRUCTIONS_KEY, WORKSPACE_FILES_KEY].into_iter().find(|k| extra.get(*k).is_some()).unwrap_or("");
            if !key.is_empty() {
                assert!(r.pinned && r.kind == db::kind::NOTE && extra.get("hidden_from_user") == Some(&serde_json::json!(true)), "{key} is a hidden, pinned note");
            }
            (key, r.content.unwrap_or_default())
        })
        .collect()
}

/// A project's `AGENTS.md` and its files are said once, right after the
/// first `<workspace>` note and before anything the user says.
#[tokio::test]
async fn a_project_session_is_given_its_agents_md_after_the_workspace_note() {
    let (dir, pool) = pool().await;
    let app = dir.path().join("app");
    std::fs::create_dir_all(&app).unwrap();
    std::fs::write(app.join("AGENTS.md"), "\nRun make verify.\n\n").unwrap();
    let ws = resolved(&app);
    let sid = session(&pool, &ws).await;
    assert!(transition(&pool, &sid, AnnounceEvent::sync(&ws)).await.unwrap());
    db::save_message(&pool, &sid, NewMessage::user("hi")).await.unwrap();
    std::fs::write(app.join("AGENTS.md"), "Edited mid-session.").unwrap();
    std::fs::write(app.join("new.rs"), "").unwrap();
    assert!(!transition(&pool, &sid, AnnounceEvent::sync(&ws)).await.unwrap());

    let instructions = instructions_note("AGENTS.md", "Run make verify.", false);
    assert_eq!(instructions, "<project_instructions source=\"AGENTS.md\">\nRun make verify.\n</project_instructions>");
    let files = "<workspace_files>\nFiles in the workspace at the start (ignored folders left out):\nAGENTS.md\n</workspace_files>".to_string();
    assert_eq!(
        window(&pool, &sid).await,
        [(WORKSPACE_NOTE_KEY, first_note(&ws, false)), (PROJECT_INSTRUCTIONS_KEY, instructions), (WORKSPACE_FILES_KEY, files), ("", "hi".into())]
    );
}

/// No file, an empty one, or one over the size cap: no note. The
/// `.agents/AGENTS.md` fallback is read when the root has none.
#[tokio::test]
async fn instructions_come_from_the_first_file_with_text_within_the_cap() {
    let (dir, pool) = pool().await;
    type Files<'a> = &'a [(&'a str, &'a str)];
    let cases: [(&str, Files, Option<&str>); 4] = [
        ("none", &[], None),
        ("empty", &[("AGENTS.md", "  \n")], None),
        ("fallback", &[("AGENTS.md", ""), (".agents/AGENTS.md", "Nested rule.")], Some(".agents/AGENTS.md")),
        ("root first", &[("AGENTS.md", "Root rule."), (".agents/AGENTS.md", "Nested rule.")], Some("AGENTS.md")),
    ];
    for (name, files, source) in cases {
        let root = dir.path().join(name);
        std::fs::create_dir_all(root.join(".agents")).unwrap();
        for (f, text) in files {
            std::fs::write(root.join(f), text).unwrap();
        }
        let ws = resolved(&root);
        let sid = session(&pool, &ws).await;
        transition(&pool, &sid, AnnounceEvent::sync(&ws)).await.unwrap();
        let said: Vec<String> = window(&pool, &sid).await.into_iter().filter(|(k, _)| *k == PROJECT_INSTRUCTIONS_KEY).map(|(_, t)| t).collect();
        match source {
            None => assert!(said.is_empty(), "{name}: {said:?}"),
            Some(src) => assert!(said.len() == 1 && said[0].starts_with(&format!("<project_instructions source=\"{src}\">")), "{name}: {said:?}"),
        }
    }

    let big = dir.path().join("big");
    std::fs::create_dir_all(&big).unwrap();
    std::fs::write(big.join("AGENTS.md"), "x".repeat(crate::hooks::basic::MAX_AGENTS_MD_BYTES as usize + 1)).unwrap();
    assert_eq!(project_instructions(&big), None, "a file over the cap is skipped");
}

/// `CLAUDE.md` is the last instruction file: the workspace's instructions
/// only when neither `AGENTS.md` nor `.agents/AGENTS.md` has text.
#[tokio::test]
async fn claude_md_is_read_only_when_the_agents_files_have_no_text() {
    let (dir, _pool) = pool().await;
    let only = dir.path().join("only-claude");
    std::fs::create_dir_all(&only).unwrap();
    std::fs::write(only.join("CLAUDE.md"), "Claude rule.\n").unwrap();
    assert_eq!(project_instructions(&only), Some(("CLAUDE.md", "Claude rule.".to_string())));

    let root_wins = dir.path().join("root-wins");
    std::fs::create_dir_all(&root_wins).unwrap();
    std::fs::write(root_wins.join("AGENTS.md"), "Root rule.").unwrap();
    std::fs::write(root_wins.join("CLAUDE.md"), "Claude rule.").unwrap();
    assert_eq!(project_instructions(&root_wins).map(|(s, _)| s), Some("AGENTS.md"));

    let nested_wins = dir.path().join("nested-wins");
    std::fs::create_dir_all(nested_wins.join(".agents")).unwrap();
    std::fs::write(nested_wins.join(".agents/AGENTS.md"), "Nested rule.").unwrap();
    std::fs::write(nested_wins.join("CLAUDE.md"), "Claude rule.").unwrap();
    assert_eq!(project_instructions(&nested_wins).map(|(s, _)| s), Some(".agents/AGENTS.md"));

    let empty_agents = dir.path().join("empty-agents");
    std::fs::create_dir_all(empty_agents.join(".agents")).unwrap();
    std::fs::write(empty_agents.join("AGENTS.md"), "  \n").unwrap();
    std::fs::write(empty_agents.join(".agents/AGENTS.md"), "").unwrap();
    std::fs::write(empty_agents.join("CLAUDE.md"), "Claude rule.").unwrap();
    assert_eq!(project_instructions(&empty_agents).map(|(s, _)| s), Some("CLAUDE.md"));
}

/// Another folder (not a checkout of the same repository) brings its own
/// instructions, which say they replace the earlier ones, and its files.
#[tokio::test]
async fn a_move_to_another_project_brings_its_instructions() {
    let (dir, pool) = pool().await;
    let (old, new) = (dir.path().join("old"), dir.path().join("new"));
    for (d, rule) in [(&old, "Old rule."), (&new, "New rule.")] {
        std::fs::create_dir_all(d).unwrap();
        std::fs::write(d.join("AGENTS.md"), rule).unwrap();
    }
    std::fs::write(new.join("main.rs"), "").unwrap();
    let (old, new) = (resolved(&old), resolved(&new));
    let sid = session(&pool, &old).await;
    transition(&pool, &sid, AnnounceEvent::sync(&old)).await.unwrap();
    transition(&pool, &sid, AnnounceEvent::sync(&new)).await.unwrap();

    let files = |paths: &str| format!("<workspace_files>\nFiles in the workspace at the start (ignored folders left out):\n{paths}\n</workspace_files>");
    assert_eq!(
        window(&pool, &sid).await,
        [
            (WORKSPACE_NOTE_KEY, first_note(&old, false)),
            (PROJECT_INSTRUCTIONS_KEY, instructions_note("AGENTS.md", "Old rule.", false)),
            (WORKSPACE_FILES_KEY, files("AGENTS.md")),
            (WORKSPACE_NOTE_KEY, moved_note(&old, &new, false, false)),
            (PROJECT_INSTRUCTIONS_KEY, instructions_note("AGENTS.md", "New rule.", true)),
            (WORKSPACE_FILES_KEY, files("AGENTS.md\nmain.rs")),
        ]
    );
    assert!(instructions_note("AGENTS.md", "New rule.", true).contains("These replace any project instructions given earlier"));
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
    std::fs::write(moved.join("AGENTS.md"), "Moved rule.").unwrap();
    let (old, new) = (resolved(dir.path()), resolved(&moved));
    let sid = session(&pool, &old).await;
    transition(&pool, &sid, AnnounceEvent::sync(&old)).await.unwrap();
    let first = db::save_message(&pool, &sid, NewMessage::user("first")).await.unwrap();
    transition(&pool, &sid, AnnounceEvent::sync(&new)).await.unwrap();
    db::save_message(&pool, &sid, NewMessage::user("second")).await.unwrap();

    let boundary = db::revert_state(&first, None, true);
    db::update_session(&pool, &sid, db::SessionUpdate { revert: Some(Some(boundary)), ..Default::default() }).await.unwrap();
    db::cleanup_reverted_tail(&pool, &sid).await.unwrap();

    let window: Vec<(&str, String)> = window(&pool, &sid).await.into_iter().map(|(k, t)| (k, if k == WORKSPACE_FILES_KEY { String::new() } else { t })).collect();
    assert_eq!(
        window,
        [
            (WORKSPACE_NOTE_KEY, first_note(&old, false)),
            (WORKSPACE_FILES_KEY, String::new()),
            (WORKSPACE_NOTE_KEY, moved_note(&old, &new, false, false)),
            (PROJECT_INSTRUCTIONS_KEY, instructions_note("AGENTS.md", "Moved rule.", true)),
            (WORKSPACE_FILES_KEY, String::new()),
        ],
        "the user messages are undone, the notes stay"
    );
    assert!(!transition(&pool, &sid, AnnounceEvent::sync(&new)).await.unwrap(), "the agent was told already");
}

/// Two callers announcing at once: one note, not two, and one copy of the
/// instructions.
#[tokio::test]
async fn two_turns_racing_write_one_note() {
    let (dir, pool) = pool().await;
    std::fs::write(dir.path().join("AGENTS.md"), "Rule.").unwrap();
    let ws = resolved(dir.path());
    let sid = session(&pool, &ws).await;
    let runs = (0..8).map(|_| transition(&pool, &sid, AnnounceEvent::sync(&ws)));
    let wins = futures::future::join_all(runs).await.into_iter().filter(|r| *r.as_ref().unwrap()).count();
    assert_eq!(wins, 1);
    assert_eq!(window(&pool, &sid).await.len(), 3, "one `<workspace>` note, one `<project_instructions>` and one `<workspace_files>`");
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
