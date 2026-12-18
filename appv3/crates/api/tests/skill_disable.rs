//! `PATCH /api/skills/{name}` switches a skill off for this app without
//! writing a byte of its folder, and Delete still removes the folder and the
//! entry with it.

use crate::local_app;

use appv3_api::{create_app, AppState, Policy};
use axum::http::StatusCode;
use local_app::call;
use serde_json::{json, Value};

fn row<'a>(list: &'a Value, name: &str) -> &'a Value {
    list["skills"].as_array().and_then(|rows| rows.iter().find(|s| s["name"] == name)).unwrap_or_else(|| panic!("no row {name}: {list}"))
}

fn skill_file(name: &str) -> std::path::PathBuf {
    appv3_core::settings().skills_dir.join(name).join("SKILL.md")
}

/// The names the composer's `/` menu offers.
fn menu_names(menu: &Value) -> Vec<String> {
    menu["commands"].as_array().map(|rows| rows.iter().filter_map(|c| c["name"].as_str().map(str::to_string)).collect()).unwrap_or_default()
}

fn config_state() -> appv3_core::skill_state::SkillState {
    appv3_core::skill_state::load_from(&appv3_core::skill_state::path()).unwrap()
}

const CONTENT: &str = "---\nname: deploy\ndescription: Ship it\n---\nRun the deploy.\n";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_skill_turns_off_and_on_without_its_files_changing_and_delete_clears_it() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    std::env::set_var("OPENAGENTD_SNAPSHOT_MAINTENANCE_ENABLED", "false");
    let pool = local_app::migrated_pool().await;
    appv3_api::startup::startup(&pool).await.unwrap();
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());

    let (st, created) = call(&app, "POST", "/api/skills", Some(json!({"name": "deploy", "content": CONTENT}))).await;
    assert_eq!(st, StatusCode::CREATED, "{created}");
    let file = skill_file("deploy");
    let folder = file.parent().unwrap().to_path_buf();
    let bytes = std::fs::read(&file).unwrap();

    // Off: one entry in this app's own config, and not one byte of the folder changed.
    let (st, v) = call(&app, "PATCH", "/api/skills/deploy", Some(json!({"disabled": true}))).await;
    assert_eq!((st, &v["disabled"]), (StatusCode::OK, &json!(true)), "{v}");
    assert_eq!(std::fs::read(&file).unwrap(), bytes, "the skill's file is byte-identical after a toggle");
    let saved = config_state();
    assert_eq!(saved.disabled.len(), 1, "{saved:?}");
    assert!(std::path::Path::new(&saved.disabled[0]).ends_with("skills/deploy"), "the entry names the skill's folder: {saved:?}");
    assert!(folder.is_dir(), "the folder stays");

    // The `/` menu must not offer it: its body asks the model to load the skill
    // through the tool, which now refuses it.
    let (_, menu) = call(&app, "GET", "/api/commands", None).await;
    assert!(!menu_names(&menu).contains(&"deploy".to_string()), "a disabled skill is out of the / menu: {menu}");

    // The list keeps the row, marked off, with the file's own flag beside it.
    let (st, list) = call(&app, "GET", "/api/skills", None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!((row(&list, "deploy")["disabled"].clone(), row(&list, "deploy")["model_invocable"].clone()), (json!(true), json!(true)), "{list}");
    let (st, detail) = call(&app, "GET", "/api/skills/deploy", None).await;
    assert_eq!((st, &detail["disabled"], &detail["editable"]), (StatusCode::OK, &json!(true), &json!(true)), "{detail}");

    // On: the entry is gone, and the file is still the one the user wrote.
    let (st, v) = call(&app, "PATCH", "/api/skills/deploy", Some(json!({"disabled": false}))).await;
    assert_eq!((st, &v["disabled"]), (StatusCode::OK, &json!(false)), "{v}");
    assert!(config_state().disabled.is_empty(), "Enable removes exactly that entry");
    assert_eq!(std::fs::read(&file).unwrap(), bytes);
    let (_, list) = call(&app, "GET", "/api/skills", None).await;
    assert_eq!(row(&list, "deploy")["disabled"], json!(false));
    let (_, menu) = call(&app, "GET", "/api/commands", None).await;
    assert!(menu_names(&menu).contains(&"deploy".to_string()), "a skill that is on is back in the / menu: {menu}");

    // A built-in skill can be quieted too: the switch writes this app's config,
    // never the read-only file the launch rewrites.
    let builtin = appv3_agent::skills::builtin_skills_dir().join("self-healing/SKILL.md");
    let builtin_bytes = std::fs::read(&builtin).unwrap();
    let (st, v) = call(&app, "PATCH", "/api/skills/self-healing", Some(json!({"disabled": true}))).await;
    assert_eq!((st, &v["disabled"]), (StatusCode::OK, &json!(true)), "{v}");
    assert_eq!(std::fs::read(&builtin).unwrap(), builtin_bytes, "a built-in's file is not written");
    let (st, v) = call(&app, "PATCH", "/api/skills/self-healing", Some(json!({"disabled": false}))).await;
    assert_eq!((st, &v["disabled"]), (StatusCode::OK, &json!(false)), "{v}");

    // An unknown name, and a body without the flag, are refused.
    let (st, _) = call(&app, "PATCH", "/api/skills/nope", Some(json!({"disabled": true}))).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, v) = call(&app, "PATCH", "/api/skills/deploy", Some(json!({}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert!(config_state().disabled.is_empty(), "a refused request writes nothing");

    // Delete is still the only action that removes the folder, and the entry goes with it.
    let (st, _) = call(&app, "PATCH", "/api/skills/deploy", Some(json!({"disabled": true}))).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(config_state().disabled.len(), 1);
    let (st, _) = call(&app, "DELETE", "/api/skills/deploy", None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(!folder.exists(), "Delete removes the folder");
    assert!(config_state().disabled.is_empty(), "Delete clears the entry: no trap for a skill made here later");

    let (st, _) = call(&app, "POST", "/api/skills", Some(json!({"name": "deploy", "content": CONTENT}))).await;
    assert_eq!(st, StatusCode::CREATED);
    let (_, list) = call(&app, "GET", "/api/skills", None).await;
    assert_eq!(row(&list, "deploy")["disabled"], json!(false), "a skill made again at that path is on");
}
