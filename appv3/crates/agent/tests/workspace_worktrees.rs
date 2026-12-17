//! Worktrees and the `team` tool, end to end on a real git repo:
//! folders file under their repository by git's own link, a lead opens a
//! worktree per feature with `worktree='<name>'`, follow-ups reuse it, and a
//! worktree session reaches the main checkout with `worktree='main'`.

use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::tools::team::TeamTool;
use appv3_agent::workspace_messages::{self as wm, Delivery, SendRequest};
use appv3_agent::worktrees::{self as wt, Placement};
use appv3_providers::mock::MockProvider;
use appv3_providers::LlmProvider;
use appv3_tools::{Tool, ToolContext, ToolOutput};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// The tool's text. Not `{:?}`: Debug doubles the backslashes of Windows paths.
fn text(out: ToolOutput) -> String {
    match out {
        ToolOutput::Text(s) => s,
        other => panic!("expected text output, got {other:?}"),
    }
}

fn setup_roots(root: &Path) {
    for (k, d) in [
        ("OPENAGENTD_DATA_DIR", "data"),
        ("OPENAGENTD_CONFIG_DIR", "config"),
        ("OPENAGENTD_STATE_DIR", "state"),
        ("OPENAGENTD_CACHE_DIR", "cache"),
        ("OPENAGENTD_WORKSPACE_DIR", "ws"),
        // Apart from the data dir, as for the installed app (`~/.openagentd/worktrees`).
        ("OPENAGENTD_WORKTREES_DIR", "worktrees"),
    ] {
        std::env::set_var(k, root.join(d));
    }
    std::env::set_var("HOME", root.join("home"));
    std::env::set_var("USERPROFILE", root.join("home"));
    std::env::remove_var("CHAT_WORKSPACE_DIR");
    std::fs::create_dir_all(root.join("home")).unwrap();
    let config = root.join("config");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(config.join("settings.yaml"), "title_generation:\n  enabled: false\n").unwrap();
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    crate::common::set_default_model("mock:mock");
}

fn git(dir: &Path, args: &[&str]) -> String {
    let o = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
    assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
    String::from_utf8_lossy(&o.stdout).trim().to_string()
}

fn init_repo(dir: &Path) {
    std::fs::create_dir_all(dir.join("web")).unwrap();
    git(dir, &["init", "-q", "-b", "main"]);
    for (k, v) in [("user.name", "t"), ("user.email", "t@t"), ("commit.gpgsign", "false")] {
        git(dir, &["config", k, v]);
    }
    std::fs::write(dir.join("web/index.html"), "hi\n").unwrap();
    git(dir, &["add", "."]);
    git(dir, &["commit", "-qm", "init"]);
}

async fn user_rows(pool: &appv3_db::DbPool, sid: &str) -> Vec<(String, Value)> {
    let rows: Vec<(Option<String>, Option<String>)> = sqlx::query_as("SELECT content, extra FROM session_messages WHERE session_id = ? AND role = 'user' ORDER BY seq, id")
        .bind(appv3_db::codec::db_id(sid))
        .fetch_all(pool)
        .await
        .unwrap();
    rows.into_iter().map(|(c, e)| (c.unwrap_or_default(), e.and_then(|e| serde_json::from_str(&e).ok()).unwrap_or(Value::Null))).collect()
}

async fn wait_turn(ws: &str, sid: &str) {
    let s = manager::find_live_session(ws, Some(sid)).expect("live session");
    tokio::time::timeout(Duration::from_secs(20), s.wait_turn_finished()).await.expect("turn finishes");
}

fn ctx(ws: &str, sid: &str) -> ToolContext {
    ToolContext {
        session_id: Some(sid.into()),
        agent_name: "code".into(),
        tool_call_id: "c1".into(),
        paths: Arc::new(appv3_tools::WorkspacePaths::new(Path::new(ws), None)),
        workspace: Some(ws.into()),
        output: None,
        metadata: Default::default(),
        messages: None,
    }
}

async fn new_session(pool: &appv3_db::DbPool, ws: &str) -> String {
    let id = uuid::Uuid::now_v7();
    appv3_db::create_session(pool, appv3_db::NewSession { id: Some(id), workspace: ws.into(), ..Default::default() }).await.unwrap();
    id.to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn worktrees_file_under_their_repo_and_leads_open_them() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    let mock = Arc::new(MockProvider::new(vec![
        MockProvider::text("Auth done."),
        MockProvider::text("Got auth."),
        MockProvider::text("Billing done."),
        MockProvider::text("Got billing."),
        MockProvider::text("Logout added."),
        MockProvider::text("Tests added."),
        MockProvider::text("Merged on main."),
        MockProvider::text("Mapped here."),
        MockProvider::text("Notes read."),
    ]));
    let provider: Arc<dyn LlmProvider> = mock.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    manager::init(pool.clone(), factory);

    let app = root.join("app");
    init_repo(&app);
    let app_ws = manager::validate_workspace(&app.display().to_string(), true).unwrap();
    wt::register_workspace(&pool, &app_ws).await.unwrap();

    // ── a worktree made outside the app, and a subfolder ────────────────
    let fix = root.join("app-fix");
    git(&app, &["worktree", "add", "-q", "-b", "fix", fix.to_str().unwrap()]);
    let fix_ws = manager::validate_workspace(&fix.display().to_string(), true).unwrap();
    assert_eq!(wt::placement(&fix).await, Placement::Worktree { source: app_ws.clone(), managed: false });
    wt::register_workspace(&pool, &fix_ws).await.unwrap();
    let row = appv3_db::get_workspace_by_path(&pool, &fix_ws).await.unwrap().unwrap();
    assert_eq!((row.kind.as_str(), row.source_path.as_deref(), row.managed), ("worktree", Some(app_ws.as_str()), false));
    let web_ws = manager::validate_workspace(&app.join("web").display().to_string(), true).unwrap();
    wt::register_workspace(&pool, &web_ws).await.unwrap();
    let row = appv3_db::get_workspace_by_path(&pool, &web_ws).await.unwrap().unwrap();
    assert_eq!((row.kind.as_str(), row.source_path.as_deref()), ("folder", Some(app_ws.as_str())));
    // A folder outside any repository stays a repository row.
    let plain = root.join("notes");
    std::fs::create_dir_all(&plain).unwrap();
    assert_eq!(wt::placement(&plain).await, Placement::Repo);

    // The outside worktree reaches its repository with no group.
    let fix_sid = new_session(&pool, &fix_ws).await;
    let listing = wm::list(&pool, &fix_ws, None).await.unwrap();
    assert!(listing.contains("(worktree of app)") && listing.contains("(folder of app)") && listing.contains("worktree='<name>'"), "{listing}");

    // ── the lead opens a worktree per feature ───────────────────────────
    let app_sid = new_session(&pool, &app_ws).await;
    let tool = TeamTool::new(app_sid.clone(), pool.clone());
    let c = ctx(&app_ws, &app_sid);
    let mut sessions = vec![];
    for (feature, reply) in [("auth", "Auth done."), ("billing", "Billing done.")] {
        let out = text(tool.run(&c, json!({"worktree": feature, "message": format!("Build {feature}."), "reply": true})).await.unwrap());
        assert!(out.contains(&format!("Created worktree '{feature}' on branch oad/{feature}")), "{out}");
        assert!(out.starts_with(&format!("agent#{} started in '{feature}'", sessions.len() + 1)), "{out}");
        let dir = appv3_db::list_visible_coding_workspaces(&pool).await.unwrap().into_iter().find(|r| r.name.as_deref() == Some(feature)).expect("registered");
        assert_eq!((dir.kind.as_str(), dir.source_path.as_deref(), dir.managed), ("worktree", Some(app_ws.as_str()), true));
        assert_eq!(git(Path::new(&dir.path), &["rev-parse", "--abbrev-ref", "HEAD"]), format!("oad/{feature}"));
        assert!(Path::new(&dir.path).starts_with(wt::resolve(&root.join("worktrees"))), "new worktrees go to the worktrees dir: {}", dir.path);
        // A delegated session lists under its sender, so its link names it.
        let handle = out.split(' ').next().unwrap();
        let link = appv3_db::get_delegation_by_handle(&pool, &app_sid, handle).await.unwrap().expect("a link");
        let sid = appv3_db::codec::api_uuid(&link.session_id);
        let row = appv3_db::get_session(&pool, &sid).await.unwrap().unwrap();
        assert_eq!((row.workspace.as_str(), row.agent_name.as_deref()), (dir.path.as_str(), Some(handle)));
        wait_turn(&dir.path, &sid).await;
        wait_turn(&app_ws, &app_sid).await;
        let replies: Vec<_> = user_rows(&pool, &app_sid).await.into_iter().filter(|r| r.1["reply_from"]["session_id"] == sid.as_str()).collect();
        assert_eq!(replies.len(), 1, "{feature} reports back");
        assert_eq!(replies[0].0, reply);
        assert_eq!(replies[0].1["from_agent"], handle, "the report names the agent that wrote it");
        sessions.push((dir.path, sid));
    }

    // ── a follow-up reuses the feature's worktree ───────────────────────
    let (auth_ws, auth_sid) = sessions[0].clone();
    let sent = wm::send(
        &pool,
        SendRequest {
            source_session_id: app_sid.clone(),
            source_workspace: app_ws.clone(),
            workspace: "app".into(),
            worktree: Some("Auth".into()),
            session_id: Some(auth_sid.clone()),
            message: "Also add logout.".into(),
            ..Default::default()
        },
    )
    .await
    .unwrap();
    assert_eq!((sent.target.path.as_str(), sent.created_worktree.is_none(), sent.delivery), (auth_ws.as_str(), true, Delivery::Delivered));
    wait_turn(&auth_ws, &auth_sid).await;

    // The repository and the session id are enough: the session's own
    // checkout is where the message goes.
    let to_auth = |session_id: &str| SendRequest {
        source_session_id: app_sid.clone(),
        source_workspace: app_ws.clone(),
        workspace: "app".into(),
        session_id: Some(session_id.into()),
        message: "Add tests too.".into(),
        ..Default::default()
    };
    let sent = wm::send(&pool, to_auth(&auth_sid)).await.unwrap();
    assert_eq!((sent.target.path.as_str(), sent.other_checkout, sent.delivery), (auth_ws.as_str(), true, Delivery::Delivered));
    wait_turn(&auth_ws, &auth_sid).await;
    // A session in a folder of no checkout of the repository is still refused.
    let elsewhere = root.join("elsewhere");
    std::fs::create_dir_all(&elsewhere).unwrap();
    let elsewhere_sid = new_session(&pool, &manager::validate_workspace(&elsewhere.display().to_string(), true).unwrap()).await;
    let refused = wm::send(&pool, to_auth(&elsewhere_sid)).await.unwrap_err();
    assert!(refused.contains("belongs to workspace") && refused.contains("not 'app'"), "{refused}");
    let worktrees = git(&app, &["worktree", "list", "--porcelain"]);
    assert_eq!(worktrees.matches("\nworktree ").count() + 1, 4, "main, app-fix, auth and billing only: {worktrees}");

    // ── a worktree made before v3.50.0, under the data dir ──────────────
    // It stays where it is and is still one OpenAgentd manages.
    let folder = wt::worktree_root(Path::new(&app_ws), false).file_name().unwrap().to_owned();
    let legacy = root.join("data").join("worktrees").join(folder).join("old");
    std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
    git(&app, &["worktree", "add", "-q", "-b", "oad/old", legacy.to_str().unwrap()]);
    assert_eq!(wt::placement(&legacy).await, Placement::Worktree { source: app_ws.clone(), managed: true });
    assert_eq!(wt::find_managed_worktree_source(&legacy).await.as_deref(), Some(app_ws.as_str()));
    git(&app, &["worktree", "remove", "--force", legacy.to_str().unwrap()]);

    // ── a worktree session reaches the main checkout ────────────────────
    let wt_tool = TeamTool::new(fix_sid.clone(), pool.clone());
    let out = text(wt_tool.run(&ctx(&fix_ws, &fix_sid), json!({"worktree": "main", "message": "Merge fix."})).await.unwrap());
    assert!(out.starts_with("agent#1 started in 'app'") && out.contains(&format!("({app_ws})")) && !out.contains("Created worktree"), "{out}");
    let main_sid = appv3_db::codec::api_uuid(&appv3_db::get_delegation_by_handle(&pool, &fix_sid, "agent#1").await.unwrap().expect("a link").session_id);
    assert_eq!(appv3_db::get_session(&pool, &main_sid).await.unwrap().unwrap().workspace, app_ws, "a new session on the main checkout");
    wait_turn(&app_ws, &main_sid).await;

    // ── guards ──────────────────────────────────────────────────────────
    let notes_ws = manager::validate_workspace(&plain.display().to_string(), true).unwrap();
    wt::register_workspace(&pool, &notes_ws).await.unwrap();
    let notes_sid = new_session(&pool, &notes_ws).await;
    let notes_tool = TeamTool::new(notes_sid.clone(), pool.clone());
    let out = text(notes_tool.run(&ctx(&notes_ws, &notes_sid), json!({"worktree": "x", "message": "y"})).await.unwrap());
    assert!(out.contains("not a git repository, so it cannot have worktrees"), "{out}");

    // ── a call with every field filled in, as models write them ─────────
    // Naming this workspace and its own checkout ('main') means here.
    let app_tool = TeamTool::new(app_sid.clone(), pool.clone());
    let filled = json!({"action": "send", "message": "Map the callers.", "target": "", "profile": "explorer", "workspace": app_ws, "worktree": "main", "model": "", "reply": true, "join": [], "leave": [], "brief": ""});
    let out = text(app_tool.run(&ctx(&app_ws, &app_sid), filled).await.unwrap());
    assert!(out.starts_with("agent#") && out.contains(&format!("started in 'app' ({app_ws})")) && !out.contains("Created worktree"), "{out}");
    let here_sid = out.split("session ").nth(1).unwrap().split('.').next().unwrap().to_string();
    wait_turn(&app_ws, &here_sid).await;
    // 'main' in a folder that is no repository also means that folder.
    let out = text(notes_tool.run(&ctx(&notes_ws, &notes_sid), json!({"workspace": "notes", "worktree": "main", "message": "Read the notes."})).await.unwrap());
    assert!(out.starts_with("agent#1 started in 'notes'"), "{out}");
    let notes_child = out.split("session ").nth(1).unwrap().split('.').next().unwrap().to_string();
    wait_turn(&notes_ws, &notes_child).await;
    // `list` naming this workspace shows the team, not this folder's sessions.
    let out = text(app_tool.run(&ctx(&app_ws, &app_sid), json!({"action": "list", "workspace": app_ws, "worktree": "main"})).await.unwrap());
    assert!(out.starts_with("Your team") && out.contains("- agent#"), "{out}");
    // A handle it never had says how to start one.
    let out = text(app_tool.run(&ctx(&app_ws, &app_sid), json!({"target": "explorer#1", "message": "Map it."})).await.unwrap());
    assert!(out.contains("No agent called 'explorer#1' works for this session (yours: agent#") && out.contains("To start a new agent, call team again without target."), "{out}");
}
