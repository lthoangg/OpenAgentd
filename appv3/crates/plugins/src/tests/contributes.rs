//! `extensions["dev.openagentd"]`: the API version gate and what a plugin
//! adds to the app's UI.

use serde_json::{json, Value};

use super::{warned, Fixture};
use crate::{settings, Contributes, PLUGIN_API};

fn extension(fixture: &Fixture, ext: Value) -> &Fixture {
    fixture.manifest("notes", json!({ "extensions": { "dev.openagentd": ext } }));
    fixture
}

#[test]
fn a_plugin_without_the_extension_is_api_1_and_quiet() {
    let bundle = Fixture::agent_plugins("plain").bundle();
    assert_eq!(bundle.api, 1);
    assert_eq!(bundle.contributes, Contributes::default());
    assert!(bundle.warnings.is_empty(), "{:?}", bundle.warnings);
}

#[test]
fn a_missing_api_means_1_with_a_note() {
    let fixture = Fixture::empty();
    let bundle = extension(&fixture, json!({ "permissions": {} })).bundle();
    assert_eq!(bundle.api, 1);
    assert!(warned(&bundle, "has no 'api'; assuming 1"), "{:?}", bundle.warnings);
}

#[test]
fn api_1_loads_without_warnings() {
    let fixture = Fixture::empty();
    let bundle = extension(&fixture, json!({ "api": 1 })).bundle();
    assert_eq!(bundle.api, 1);
    assert!(bundle.warnings.is_empty(), "{:?}", bundle.warnings);
}

#[test]
fn a_newer_api_is_refused_with_a_clear_message() {
    let fixture = Fixture::empty();
    let future = PLUGIN_API + 1;
    let err = extension(&fixture, json!({ "api": future })).load().unwrap_err();
    assert!(err.contains(&format!("needs plugin API {future}")), "{err}");
    assert!(err.contains(&format!("supports plugin API {PLUGIN_API}")), "{err}");
    assert!(err.contains("Update OpenAgentd"), "{err}");
}

#[test]
fn an_api_that_is_not_a_known_number_is_refused() {
    for bad in [json!("1"), json!(0), json!(1.5), json!(-1)] {
        let fixture = Fixture::empty();
        let err = extension(&fixture, json!({ "api": bad })).load().unwrap_err();
        assert!(err.contains(".api must be"), "{bad}: {err}");
    }
}

#[test]
fn an_unknown_extension_key_warns() {
    let fixture = Fixture::empty();
    let bundle = extension(&fixture, json!({ "api": 1, "menus": [] })).bundle();
    assert!(warned(&bundle, "unknown key extensions[\"dev.openagentd\"].menus"), "{:?}", bundle.warnings);
}

fn full() -> Value {
    json!({
        "api": 1,
        "contributes": {
            "commands": [{ "id": "draft", "title": "Draft release notes", "keywords": ["changelog"], "run": "draftNotes" }],
            "panels": [{ "id": "notes", "title": "Release notes", "icon": "scroll-text", "entry": "panels/notes.html",
                         "csp": { "connectDomains": ["https://api.github.com"], "resourceDomains": ["https://cdn.example.com"] } }],
            "settings": { "type": "object", "properties": {
                "repo": { "type": "string", "title": "Repository" },
                "token": { "type": "string", "title": "GitHub token", "format": "secret" } } }
        }
    })
}

#[test]
fn contributions_load() {
    let fixture = Fixture::empty();
    fixture.write("dev.openagentd/panels/notes.html", "<p>hi</p>");
    let bundle = extension(&fixture, full()).bundle();
    assert!(bundle.warnings.is_empty(), "{:?}", bundle.warnings);
    let c = &bundle.contributes;
    assert_eq!(c.commands.len(), 1);
    assert_eq!((c.commands[0].id.as_str(), c.commands[0].title.as_str(), c.commands[0].run.as_str()), ("draft", "Draft release notes", "draftNotes"));
    assert_eq!(c.commands[0].keywords, ["changelog"]);
    assert_eq!(c.panels.len(), 1);
    let panel = &c.panels[0];
    assert_eq!(panel.icon.as_deref(), Some("scroll-text"));
    assert_eq!(panel.entry, fixture.real_root().join("dev.openagentd/panels/notes.html"));
    assert_eq!(panel.connect_domains, ["https://api.github.com"]);
    assert_eq!(panel.resource_domains, ["https://cdn.example.com"]);
    assert_eq!(settings::secret_keys(c.settings.as_ref().unwrap()), ["token"]);
}

#[test]
fn a_panel_page_must_exist_inside_the_extension_folder() {
    for entry in ["panels/missing.html", "../outside.html", "/abs.html", "panels/notes.txt"] {
        let fixture = Fixture::empty();
        fixture.write("outside.html", "x").write("dev.openagentd/panels/notes.txt", "x");
        let ext = json!({ "api": 1, "contributes": { "panels": [{ "id": "p", "title": "P", "entry": entry }] } });
        let bundle = extension(&fixture, ext).bundle();
        assert!(bundle.contributes.panels.is_empty(), "{entry}");
        assert!(warned(&bundle, "contributes.panels[0] 'p'"), "{entry}: {:?}", bundle.warnings);
    }
}

#[test]
fn a_panel_csp_must_name_https_origins() {
    let fixture = Fixture::empty();
    fixture.write("dev.openagentd/p.html", "x");
    let ext = json!({ "api": 1, "contributes": { "panels": [{ "id": "p", "title": "P", "entry": "p.html", "csp": { "connectDomains": ["https://a.com; script-src *"] } }] } });
    let bundle = extension(&fixture, ext).bundle();
    assert!(bundle.contributes.panels.is_empty());
    assert!(warned(&bundle, "is not an https:// origin"), "{:?}", bundle.warnings);
}

#[test]
fn bad_commands_are_left_out_and_the_rest_load() {
    let fixture = Fixture::empty();
    let ext = json!({ "api": 1, "contributes": { "commands": [
        { "id": "Bad Id", "title": "x", "run": "a" },
        { "id": "ok", "title": "OK", "run": "ok" },
        { "id": "ok", "title": "Twice", "run": "ok" },
        { "id": "norun", "title": "No run" },
        { "id": "evil", "title": "Evil", "run": "a.b" }
    ] } });
    let bundle = extension(&fixture, ext).bundle();
    assert_eq!(bundle.contributes.commands.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["ok"]);
    assert!(warned(&bundle, "contributes.commands[0] needs an 'id'"));
    assert!(warned(&bundle, "id 'ok' is used twice"));
    assert!(warned(&bundle, "contributes.commands[3] 'norun': 'run' must name"));
    assert!(warned(&bundle, "contributes.commands[4] 'evil': 'run' must name"));
}

#[test]
fn a_settings_schema_the_app_cannot_draw_is_ignored() {
    let fixture = Fixture::empty();
    let ext = json!({ "api": 1, "contributes": { "settings": { "type": "object", "properties": { "nested": { "type": "object" } } } } });
    let bundle = extension(&fixture, ext).bundle();
    assert_eq!(bundle.contributes.settings, None);
    assert!(warned(&bundle, "contributes.settings ignored (property 'nested'"), "{:?}", bundle.warnings);
    assert!(crate::check_settings_schema(&json!({ "type": "object", "properties": { "schema_version": { "type": "integer" } } }))
        .unwrap_err()
        .contains("kept for the settings file"));
}

#[test]
fn settings_changes_are_checked_and_secrets_stay_hidden() {
    let schema = json!({ "type": "object", "properties": {
        "repo": { "type": "string" }, "limit": { "type": "integer", "default": 10 },
        "mode": { "type": "string", "enum": ["fast", "safe"] },
        "token": { "type": "string", "format": "secret" } } });
    let first = settings::apply(&schema, &Default::default(), json!({ "repo": "a/b", "token": "s3cret" }).as_object().unwrap()).unwrap();
    // Leaving the secret out keeps it; null clears a value.
    let second = settings::apply(&schema, &first, json!({ "repo": null, "limit": 5 }).as_object().unwrap()).unwrap();
    assert_eq!(Value::Object(second.clone()), json!({ "limit": 5, "token": "s3cret" }));
    let (shown, secrets) = settings::public(&schema, &second);
    assert_eq!(Value::Object(shown), json!({ "limit": 5 }));
    assert_eq!(Value::Object(secrets), json!({ "token": true }));
    assert_eq!(Value::Object(settings::effective(&schema, &first)), json!({ "repo": "a/b", "limit": 10, "token": "s3cret" }));

    for bad in [json!({ "limit": "5" }), json!({ "mode": "other" }), json!({ "nope": 1 })] {
        assert!(settings::apply(&schema, &first, bad.as_object().unwrap()).is_err(), "{bad}");
    }
}

#[test]
fn engines_inside_the_range_load_and_outside_are_refused() {
    let fixture = Fixture::empty();
    let bundle = extension(&fixture, json!({ "api": 2, "engines": { "openagentd": ">=1.0.0" } })).bundle();
    assert!(bundle.warnings.is_empty(), "{:?}", bundle.warnings);
    let fixture = Fixture::empty();
    let err = extension(&fixture, json!({ "api": 2, "engines": { "openagentd": ">=999.0.0" } })).load().unwrap_err();
    assert!(err.contains("works with OpenAgentd >=999.0.0") && err.contains("Update OpenAgentd or the plugin"), "{err}");
    let fixture = Fixture::empty();
    let err = extension(&fixture, json!({ "api": 2, "engines": { "openagentd": "soon" } })).load().unwrap_err();
    assert!(err.contains("not a version comparator"), "{err}");
}

#[test]
fn engines_ranges_compare_versions_numerically() {
    use crate::contributes::engines_allow;
    assert!(engines_allow(">=4.1.0 <5", "4.10.2").unwrap());
    assert!(!engines_allow(">=4.1.0 <5", "5.0.0").unwrap());
    assert!(engines_allow("4.0", "4.0.0").unwrap(), "a bare version means >=");
    assert!(!engines_allow(">4.0.0", "4.0.0-beta.1").unwrap());
    assert!(engines_allow("=4.2.1", "4.2.1").unwrap());
}

#[test]
fn a_key_newer_than_the_declared_api_says_which_api_to_declare() {
    let fixture = Fixture::empty();
    let bundle = extension(&fixture, json!({ "api": 1, "contributes": { "statusItems": [] } })).bundle();
    assert!(warned(&bundle, "contributes.statusItems needs plugin API 2"), "{:?}", bundle.warnings);
}

#[test]
fn keybindings_need_a_declared_command_and_a_modifier_that_is_not_typing() {
    let fixture = Fixture::empty();
    let bundle = extension(
        &fixture,
        json!({ "api": 2, "contributes": {
            "commands": [{ "id": "next", "title": "Next theme", "run": "next" }],
            "keybindings": [
                { "command": "next", "key": "Mod+Alt+T" },
                { "command": "next", "key": "Mod+Alt+Y" },
                { "command": "missing", "key": "Mod+M" },
                { "command": "next", "key": "Alt+Shift+G" },
                { "command": "next", "key": "Mod+V" }
            ]
        } }),
    )
    .bundle();
    assert_eq!(bundle.contributes.keybindings, vec![crate::Keybinding { command: "next".into(), key: "Mod+Alt+T".into() }]);
    assert!(warned(&bundle, "already has a shortcut"), "{:?}", bundle.warnings);
    assert!(warned(&bundle, "no command 'missing'"), "{:?}", bundle.warnings);
    assert!(warned(&bundle, "never fires while someone types"), "{:?}", bundle.warnings);
    assert!(warned(&bundle, "kept for copy, paste, undo and quit"), "{:?}", bundle.warnings);
}
