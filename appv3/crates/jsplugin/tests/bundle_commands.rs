//! Plugin API v1 for folder plugins: palette commands (`commands`) and the
//! plugin's settings (`settings()`).

use appv3_jsplugin::{set_settings_source, CommandCtx, JsPlugin, LoadOptions, Sandbox};
use appv3_plugins::Permissions;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;

fn load(dir: &Path, src: &str, sandboxed: bool) -> Result<Arc<JsPlugin>, String> {
    let root = dir.join("bundle");
    std::fs::create_dir_all(&root).unwrap();
    let entry = root.join("index.ts");
    std::fs::write(&entry, src).unwrap();
    let sandbox = sandboxed.then(|| Sandbox { plugin: "notes".into(), root, data_dir: dir.join("data"), permissions: Permissions::default() });
    JsPlugin::load_with(&entry, LoadOptions { sandbox, ..Default::default() })
}

const COMMANDS: &str = r#"
import { settings } from "openagentd";

export default {
  commands: {
    async draftNotes(ctx: any) {
      ctx.toast(`Drafting for ${ctx.settings.repo}`);
      ctx.openPanel("notes");
      ctx.composeMessage(`Write release notes for ${ctx.settings.repo} in ${ctx.workspace}`);
      return { saw: settings() };
    },
    fails() { throw new Error("no repo set"); },
  },
};
"#;

fn ctx() -> CommandCtx {
    CommandCtx { settings: json!({"repo": "acme/app"}), workspace: Some("/w".into()), session_id: None }
}

#[tokio::test]
async fn a_command_runs_with_its_settings_and_returns_what_the_app_should_do() {
    set_settings_source(Arc::new(|plugin: &str| if plugin == "notes" { json!({"repo": "acme/app", "token": "t"}) } else { Value::Null }));
    let d = tempfile::tempdir().unwrap();
    let p = load(d.path(), COMMANDS, true).unwrap();
    assert_eq!(p.commands(), ["draftNotes", "fails"]);

    let out = p.run_command("draftNotes", ctx()).await.unwrap();
    assert_eq!(out["result"], json!({"saw": {"repo": "acme/app", "token": "t"}}));
    assert_eq!(
        out["actions"],
        json!([
            {"type": "toast", "message": "Drafting for acme/app", "kind": "info"},
            {"type": "open_panel", "panel": "notes"},
            {"type": "compose_message", "text": "Write release notes for acme/app in /w"},
        ])
    );

    let e = p.run_command("fails", ctx()).await.unwrap_err();
    assert_eq!(e.message, "no repo set");
    let e = p.run_command("missing", ctx()).await.unwrap_err();
    assert!(e.message.contains("no command named 'missing'"), "{}", e.message);
}

#[test]
fn commands_must_be_functions() {
    let d = tempfile::tempdir().unwrap();
    let e = load(d.path(), "export default { commands: { draft: 1 } };", true).unwrap_err();
    assert!(e.contains("commands.draft must be a function"), "{e}");
    let e = load(d.path(), "export default { commands: [] };", true).unwrap_err();
    assert!(e.contains("commands must be an object"), "{e}");
}

#[test]
fn a_single_file_plugin_has_no_settings() {
    let d = tempfile::tempdir().unwrap();
    let p = load(d.path(), "import { settings } from \"openagentd\";\nexport const seen = settings();\nexport default { commands: {} };", false).unwrap();
    assert!(p.commands().is_empty());
}
