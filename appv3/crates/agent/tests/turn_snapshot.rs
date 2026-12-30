//! The snapshot captured before a turn must precede its workspace edits,
//! and undo/redo must restore the corresponding workspace boundary — or,
//! for a messages-only undo, leave the files alone.

use appv3_agent::loader::ProviderFactory;
use appv3_agent::revert::{self, BoundaryShift};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::{snapshot, Agent};
use appv3_db::DbPool;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::LlmProvider;
use appv3_tools::{Tool, ToolContext, ToolOutput, ToolResult};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// Writes `turn N` on its Nth call, so each turn leaves a distinct file.
struct EditFile {
    path: PathBuf,
    calls: AtomicUsize,
}

#[async_trait::async_trait]
impl Tool for EditFile {
    fn name(&self) -> &str {
        "edit_test_file"
    }

    async fn run(&self, _: &ToolContext, _: Value) -> ToolResult {
        let n = self.calls.fetch_add(1, Ordering::SeqCst) + 1;
        tokio::fs::write(&self.path, format!("turn {n}\n")).await.unwrap();
        Ok(ToolOutput::text("Updated."))
    }
}

/// The age limit the sweeps here run with.
const MONTH: Duration = Duration::from_secs(30 * 24 * 3600);

struct Fixture {
    session: Arc<AgentSession>,
    pool: DbPool,
    sid: String,
    file: PathBuf,
}

impl Fixture {
    /// A session in `root/<name>` whose file starts as `turn 0` and that has
    /// run `turns` editing turns.
    async fn new(root: &Path, name: &str, turns: usize) -> Self {
        let fixture = Self::ready(root, name, turns).await;
        for n in 1..=turns {
            fixture.turn(n).await;
        }
        fixture
    }

    /// [`Fixture::new`] before its first turn, able to run `turns` of them.
    /// The workspace also holds a file over 1 KiB: git reports a repo's size
    /// in whole KiB, on Windows from file bytes, and the sweep skips a repo
    /// of size 0.
    async fn ready(root: &Path, name: &str, turns: usize) -> Self {
        let workspace = root.join(name);
        std::fs::create_dir_all(&workspace).unwrap();
        std::fs::write(workspace.join("asset.bin"), crate::common::noise(8 * 1024, 1)).unwrap();
        let file = workspace.join("example.txt");
        std::fs::write(&file, "turn 0\n").unwrap();
        let pool = appv3_db::create_pool(root.join(format!("{name}.db"))).await.unwrap();
        let script: Vec<MockTurn> = (0..turns).flat_map(|i| [MockProvider::tool_call(&format!("edit_{i}"), "edit_test_file", "{}"), MockProvider::text("Done.")]).collect();
        let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(script));
        let shared = provider.clone();
        let factory: ProviderFactory = Arc::new(move |_, _| Ok(shared.clone()));
        let tool = Arc::new(EditFile { path: file.clone(), calls: AtomicUsize::new(0) });
        let agent = Agent::new(provider, "worker", "You are a test agent.", vec![tool], Some("mock:mock".into()));
        let session = AgentSession::new(agent, None, Some(workspace.display().to_string()), pool.clone(), factory, None);
        Self { session, pool, sid: uuid::Uuid::now_v7().to_string(), file }
    }

    /// Runs the `n`th editing turn.
    async fn turn(&self, n: usize) {
        let message = UserMessage { content: format!("edit {n}"), session_id: self.sid.clone(), origin: "user".into(), ..Default::default() };
        self.session.handle_user_message(message).await.unwrap();
        tokio::time::timeout(Duration::from_secs(10), self.session.wait_turn_finished()).await.expect("the editing turn finishes");
        assert_eq!(self.session.state(), "idle", "the turn failed: {:?}", self.session.last_error());
        assert_eq!(self.read(), format!("turn {n}\n"), "the tool did not edit its fixture");
    }

    /// The background sweep over every session, as the timer runs it.
    async fn sweep(&self) {
        let (swept, _) = snapshot::retention::sweep_snapshots(&self.pool, Some(256 * 1024 * 1024), Some(MONTH)).await.unwrap();
        assert_eq!(swept, 1);
    }

    /// Makes every message so far older than [`MONTH`].
    async fn age(&self) {
        let old = appv3_db::codec::dt_db(&(chrono::Utc::now() - chrono::Duration::days(31)));
        sqlx::query("UPDATE session_messages SET created_at = ?").bind(old).execute(&self.pool).await.unwrap();
    }

    fn read(&self) -> String {
        std::fs::read_to_string(&self.file).unwrap()
    }

    async fn undo(&self, keep_files: bool) -> BoundaryShift {
        let shift = self.try_undo(keep_files).await.unwrap();
        assert!(shift.applied);
        shift
    }

    /// The undo, or the message a refused one shows.
    async fn try_undo(&self, keep_files: bool) -> Result<BoundaryShift, String> {
        let op = move |pool, sid| revert::undo_session_messages(pool, sid, keep_files);
        self.session.handle_boundary_command(&self.sid, "undo", "Nothing to undo.", op).await.map_err(|e| e.to_string())
    }

    async fn redo(&self) {
        assert!(self.session.handle_boundary_command(&self.sid, "redo", "Nothing to redo.", revert::redo_session_messages).await.unwrap().applied);
    }

    async fn redo_all(&self) {
        assert!(self.session.handle_boundary_command(&self.sid, "redo", "Nothing to redo.", revert::redo_all_session_messages).await.unwrap().applied);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_and_redo_restore_the_boundaries_around_a_turns_edits() {
    // Settings and env are process-wide, so every scenario shares this one test.
    let root = tempfile::tempdir().unwrap();
    for (key, directory) in [
        ("OPENAGENTD_DATA_DIR", "data"),
        ("OPENAGENTD_CONFIG_DIR", "config"),
        ("OPENAGENTD_STATE_DIR", "state"),
        ("OPENAGENTD_CACHE_DIR", "cache"),
        ("OPENAGENTD_WORKSPACE_DIR", "ws"),
    ] {
        std::env::set_var(key, root.path().join(directory));
    }
    std::env::set_var("HOME", root.path().join("home"));
    std::fs::create_dir_all(root.path().join("config")).unwrap();
    std::fs::write(root.path().join("config/settings.yaml"), "title_generation:\n  enabled: false\n").unwrap();
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());

    // Undo and redo with files: the workspace follows the boundary.
    let f = Fixture::new(root.path(), "files", 1).await;
    let rows = crate::common::without_context_notes(appv3_db::llm_window_rows(&f.pool, &f.sid, false).await.unwrap());
    assert!(rows[0].snapshot().is_some(), "the prompt owns its pre-edit snapshot");
    f.undo(false).await;
    assert_eq!(f.read(), "turn 0\n");
    f.redo().await;
    assert_eq!(f.read(), "turn 1\n");

    // Undo messages: the turn leaves the conversation, its edit stays, and
    // neither redo nor redo-all touches files edited in the meantime.
    let f = Fixture::new(root.path(), "messages", 1).await;
    let shift = f.undo(true).await;
    assert!(shift.added.is_empty() && shift.modified.is_empty() && shift.removed.is_empty());
    assert_eq!(f.read(), "turn 1\n");
    std::fs::write(&f.file, "mine\n").unwrap();
    f.redo().await;
    assert_eq!(f.read(), "mine\n", "redo after a messages-only undo leaves files alone");
    f.undo(true).await;
    f.redo_all().await;
    assert_eq!(f.read(), "mine\n", "redo all after a messages-only undo leaves files alone");

    // Messages-only, then files: the file step rolls back to before turn 1,
    // and redo walks the files forward to the live tip.
    let f = Fixture::new(root.path(), "kept-then-files", 2).await;
    f.undo(true).await;
    assert_eq!(f.read(), "turn 2\n");
    f.undo(false).await;
    assert_eq!(f.read(), "turn 0\n");
    f.redo().await;
    assert_eq!(f.read(), "turn 1\n");
    f.redo().await;
    assert_eq!(f.read(), "turn 2\n");

    // Files, then messages-only: the messages step leaves the rolled-back
    // files, and redo all still returns to the live tip.
    let f = Fixture::new(root.path(), "files-then-kept", 2).await;
    f.undo(false).await;
    assert_eq!(f.read(), "turn 1\n");
    f.undo(true).await;
    assert_eq!(f.read(), "turn 1\n");
    f.redo().await;
    assert_eq!(f.read(), "turn 1\n");
    f.redo_all().await;
    assert_eq!(f.read(), "turn 2\n");
}

/// The background sweep may run at any point between a turn, its undo and the
/// redo: it keeps every snapshot they still restore.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_and_redo_still_work_after_a_sweep() {
    let root = tempfile::tempdir().unwrap();
    crate::common::setup_roots(root.path());
    if !snapshot::is_available() {
        return;
    }

    // The redo point is no message's snapshot.
    let f = Fixture::new(root.path(), "undo-sweep-redo", 1).await;
    f.undo(false).await;
    f.sweep().await;
    f.redo_all().await;
    assert_eq!(f.read(), "turn 1\n");

    // Two undos, and a sweep after each.
    let f = Fixture::new(root.path(), "two-undos", 2).await;
    f.undo(false).await;
    f.sweep().await;
    f.undo(false).await;
    f.sweep().await;
    assert_eq!(f.read(), "turn 0\n");
    f.redo_all().await;
    assert_eq!(f.read(), "turn 2\n");

    // The turn's end was snapshotted for its file list, and the sweep drops
    // that snapshot. The undo's redo point is the same tree: taken again.
    let f = Fixture::new(root.path(), "sweep-undo-redo", 1).await;
    f.sweep().await;
    f.undo(false).await;
    f.redo_all().await;
    assert_eq!(f.read(), "turn 1\n");

    // And so is the snapshot before the next turn.
    let f = Fixture::ready(root.path(), "sweep-turn-undo", 2).await;
    f.turn(1).await;
    f.sweep().await;
    f.turn(2).await;
    f.undo(false).await;
    assert_eq!(f.read(), "turn 1\n");
}

/// A turn that started without a snapshot cannot give its files back: undo
/// says so and changes nothing, and undoing its messages still works.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn undo_refuses_a_turn_whose_snapshot_was_skipped() {
    let root = tempfile::tempdir().unwrap();
    crate::common::setup_roots(root.path());

    // More new files than a snapshot takes, for the second turn only.
    let f = Fixture::ready(root.path(), "many-files", 3).await;
    f.turn(1).await;
    let runs = f.file.with_file_name("runs");
    std::fs::create_dir(&runs).unwrap();
    for i in 0..20_001 {
        std::fs::File::create(runs.join(i.to_string())).unwrap();
    }
    f.turn(2).await;
    std::fs::remove_dir_all(&runs).unwrap();
    f.turn(3).await;

    f.undo(false).await;
    assert_eq!(f.read(), "turn 2\n");
    let refusal = f.try_undo(false).await.unwrap_err();
    assert!(refusal.contains("more than 20000 new files") && refusal.contains("/undo-messages"), "{refusal}");
    assert_eq!(f.read(), "turn 2\n");
    // Nothing moved: messages-only steps over that same turn, and the one
    // before it has a snapshot.
    f.undo(true).await;
    f.undo(false).await;
    assert_eq!(f.read(), "turn 0\n");
    // Redo cannot stop where there is no snapshot, but the tip comes back.
    let redo = f.session.handle_boundary_command(&f.sid, "redo", "Nothing to redo.", revert::redo_session_messages).await.unwrap_err().to_string();
    assert!(redo.contains("/redo-all"), "{redo}");
    assert_eq!(f.read(), "turn 0\n");
    f.redo_all().await;
    assert_eq!(f.read(), "turn 3\n");

    // The snapshot failed: the repo's folder cannot be made.
    let f = Fixture::ready(root.path(), "failed", 1).await;
    let gitdir = snapshot::snapshot_dir(&f.sid);
    std::fs::create_dir_all(gitdir.parent().unwrap()).unwrap();
    std::fs::write(&gitdir, "in the way").unwrap();
    f.turn(1).await;
    let refusal = f.try_undo(false).await.unwrap_err();
    assert!(refusal.starts_with("This turn started without a file snapshot."), "{refusal}");
}

/// Past the age limit only the last prompt can still be undone. The others'
/// files are gone: undo says so, changes nothing, and names the way on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_old_session_keeps_its_last_undo_point_only() {
    let root = tempfile::tempdir().unwrap();
    crate::common::setup_roots(root.path());
    if !snapshot::is_available() {
        return;
    }
    let f = Fixture::new(root.path(), "old", 3).await;
    f.age().await;
    f.sweep().await;
    f.undo(false).await;
    assert_eq!(f.read(), "turn 2\n");
    let refusal = f.try_undo(false).await.unwrap_err();
    assert!(refusal.contains("no longer kept") && refusal.contains("/undo-messages"), "{refusal}");
    assert_eq!(f.read(), "turn 2\n");
    f.undo(true).await;
    f.redo_all().await;
    assert_eq!(f.read(), "turn 3\n");

    // With an undo staged, nothing is dropped for its age.
    let f = Fixture::new(root.path(), "old-undone", 3).await;
    f.undo(false).await;
    f.age().await;
    f.sweep().await;
    f.undo(false).await;
    assert_eq!(f.read(), "turn 1\n");
    f.redo().await;
    f.redo_all().await;
    assert_eq!(f.read(), "turn 3\n");

    // A redo point an earlier version's sweep dropped: redo says it is gone.
    let f = Fixture::new(root.path(), "lost-tip", 1).await;
    f.undo(false).await;
    snapshot::prune(&f.sid, &[], None, &[]).await;
    std::fs::remove_file(snapshot::snapshot_dir(&f.sid).join("index")).unwrap();
    snapshot::prune(&f.sid, &[], None, &[]).await;
    let refusal = f.session.handle_boundary_command(&f.sid, "redo", "Nothing to redo.", revert::redo_all_session_messages).await.unwrap_err().to_string();
    assert!(refusal.contains("no longer kept"), "{refusal}");
    assert_eq!(f.read(), "turn 0\n");
}
