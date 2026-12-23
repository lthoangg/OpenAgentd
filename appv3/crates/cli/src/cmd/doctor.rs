//! `agentd doctor`: credentials, database, port, and agents checks, then the
//! modules of the local server when it is running.

use crate::net::{display_host, http_get_with_headers, resolve_addr};
use crate::ui::{self, tilde, tilde_text, Checks};
use anyhow::Result;
use appv3_agent::profiles::{self, Loaded, PluginAgents, Roots};
use appv3_core::server_yaml::ServerYaml;
use serde_json::Value;
use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

/// Lead-agent providers that need neither an API key nor an OAuth login.
const KEYLESS_PROVIDERS: &[&str] = &["vertexai", "cliproxy", "router9", "local"];

/// Longest wait for the module list; a running server answers at once.
const MODULES_TIMEOUT: Duration = Duration::from_secs(2);

/// `(provider id, API key variable)` in catalog order.
fn provider_key_vars() -> Vec<(String, String)> {
    appv3_providers::catalog::builtin_providers()
        .iter()
        .filter_map(|e| {
            let var = e.get("env_var").and_then(|v| v.as_str()).filter(|s| !s.is_empty())?;
            Some((e["id"].as_str().unwrap_or("").to_string(), var.to_string()))
        })
        .collect()
}

/// Where a provider's key comes from: the exported environment or the store.
fn key_source(provider: &str, var: &str) -> Option<&'static str> {
    if appv3_core::credentials::env_override(var).is_some() {
        return Some("environment");
    }
    appv3_core::credentials::stored(Some(provider), var).map(|_| "credentials.yaml")
}

/// The default agent's model: `model:` in `<agents_dir>/openagentd.md`, or
/// an older install's that the next start moves there.
fn read_default_model(agents_dir: &Path, settings_path: &Path) -> Option<String> {
    use appv3_agent::profiles::default;
    default::settings_of(&default::default_file(agents_dir)).model.or_else(|| default::legacy_settings(agents_dir, settings_path).model)
}

/// The profile files of the plugins that are on: each one's `agents/`.
fn plugin_agents(s: &appv3_core::settings::Settings) -> Vec<Arc<PluginAgents>> {
    let off = appv3_plugins::disabled(&s.config_dir);
    let data_root = s.data_dir.join("plugin-data");
    appv3_plugins::discover(&s.plugins_dirs)
        .iter()
        .filter_map(|root| appv3_plugins::load(root, &data_root).ok())
        .filter(|b| !off.contains(&b.name) && !b.agents.is_empty())
        .map(|b| Arc::new(PluginAgents { plugin: b.name.clone(), files: b.agents.iter().map(|a| a.file.clone()).collect() }))
        .collect()
}

/// The Agent profiles section: each profile with where it comes from and
/// its model, then its warnings, then the files that are not profiles.
fn profile_lines(loaded: &Loaded) -> Vec<(Mark, String)> {
    let width = loaded.profiles.iter().map(|p| p.name.len()).max().unwrap_or(0);
    let mut out = vec![];
    for p in &loaded.profiles {
        let from = match (&p.plugin, p.overrides) {
            (Some(plugin), _) => format!("plugin {plugin}"),
            (None, Some(lower)) => format!("{}, overrides {}", p.source.as_str(), lower.as_str()),
            (None, None) => p.source.as_str().to_string(),
        };
        let default = if p.is_default { "  (default)" } else { "" };
        out.push((Mark::Ok, format!("{:width$}  {}  {from}{default}", p.name, p.model)));
        out.extend(p.warnings.iter().map(|w| (Mark::Warn, format!("{}: {w}", p.name))));
    }
    for s in &loaded.skipped {
        out.push((Mark::Warn, format!("Skipped {}: {}", tilde(&s.path), s.reason)));
    }
    out
}

fn report_profiles(checks: &mut Checks, s: &appv3_core::settings::Settings) {
    checks.section("Agent profiles");
    let plugins = plugin_agents(s);
    let loaded = profiles::load(&Roots { project: None, global: &s.agents_dir, plugins: &plugins });
    for (mark, text) in profile_lines(&loaded) {
        match mark {
            Mark::Warn => checks.warn(&text),
            Mark::Fail => checks.fail(&text),
            _ => checks.ok(&text),
        }
    }
    checks.note(&format!("Files in {}; a project adds its own in .agents/agents/", tilde(&s.agents_dir)));
}

/// Provider prefix of a `<provider>:<model>` id.
fn provider_of(model: &str) -> Option<String> {
    let (provider, _) = model.split_once(':')?;
    Some(provider.trim().to_string()).filter(|p| !p.is_empty())
}

/// Accounts of the builtin OAuth provider `p` that hold a login (copilot
/// also counts an exported GitHub token).
fn oauth_accounts(p: &str) -> usize {
    let stored = appv3_core::credentials::snapshot().enabled(p).iter().filter(|c| c.has_secret()).count();
    stored + usize::from(p == "copilot" && appv3_providers::copilot::env_github_token().is_some())
}

/// How a line of the Modules section is drawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mark {
    /// A ✓ check.
    Ok,
    /// A ⚠ check.
    Warn,
    /// A ✗ check.
    Fail,
    /// Dim text, not a check.
    Dim,
}

/// The Modules section: lines under its title, then an optional dim note
/// (the module counts, or why there is no list).
#[derive(Debug, PartialEq, Eq)]
struct ModulesSection {
    lines: Vec<(Mark, String)>,
    note: Option<String>,
}

impl ModulesSection {
    fn note_only(text: &str) -> Self {
        Self { lines: vec![], note: Some(text.into()) }
    }

    fn warning_only(text: impl Into<String>) -> Self {
        Self { lines: vec![(Mark::Warn, text.into())], note: None }
    }
}

/// `s` on one line: control characters and runs of whitespace become one space.
fn one_line(s: &str) -> String {
    s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The string field `key` of `m` on one line, or `missing` when it is absent
/// or blank.
fn text_field(m: &Value, key: &str, missing: &str) -> String {
    let text = m.get(key).and_then(Value::as_str).map(one_line).unwrap_or_default();
    if text.is_empty() {
        missing.to_string()
    } else {
        text
    }
}

/// `16 modules, 14 running, 1 failed, 1 blocked`: failed, blocked, stopped
/// and pending only when there are any, any other state as `other`.
fn module_counts(states: &[&str]) -> String {
    let count = |state: &str| states.iter().filter(|s| **s == state).count();
    let total = states.len();
    let mut out = format!("{total} module{}, {} running", if total == 1 { "" } else { "s" }, count("running"));
    let mut named = count("running");
    for state in ["failed", "blocked", "stopped", "pending"] {
        let n = count(state);
        if n > 0 {
            out += &format!(", {n} {state}");
            named += n;
        }
    }
    if total > named {
        out += &format!(", {} other", total - named);
    }
    out
}

/// One line per module of a `GET /api/modules` body, then the module counts;
/// `None` when the body holds no module list. A running module is a ✓, a
/// failed one a ✗ and a blocked one a ⚠ (both with the server's reason);
/// any other state is dim.
fn module_lines(body: &Value) -> Option<ModulesSection> {
    let modules = body.get("modules")?.as_array()?;
    let rows: Vec<(String, String, String)> = modules.iter().map(|m| (text_field(m, "id", "?"), text_field(m, "state", "unknown"), text_field(m, "error", ""))).collect();
    let width = rows.iter().map(|(id, ..)| id.chars().count()).max().unwrap_or(0);
    let lines = rows
        .iter()
        .map(|(id, state, why)| {
            let (mark, reason) = match state.as_str() {
                "running" => (Mark::Ok, ""),
                "failed" => (Mark::Fail, why.as_str()),
                "blocked" => (Mark::Warn, why.as_str()),
                _ => (Mark::Dim, ""),
            };
            let because = if reason.is_empty() { String::new() } else { format!(" — {reason}") };
            (mark, format!("{id:<width$}  {state}{because}"))
        })
        .collect();
    let states: Vec<&str> = rows.iter().map(|(_, state, _)| state.as_str()).collect();
    Some(ModulesSection { lines, note: Some(module_counts(&states)) })
}

/// The section for the server's answer to `GET /api/modules`: `None` when
/// nothing answered, `key_sent` when the request carried an access key.
fn modules_section(answer: Option<(u16, &[u8])>, key_sent: bool) -> ModulesSection {
    match answer {
        None => ModulesSection::note_only("Start the server to see its modules."),
        Some((200, body)) => {
            serde_json::from_slice::<Value>(body).ok().as_ref().and_then(module_lines).unwrap_or_else(|| ModulesSection::warning_only("The server's module list could not be read"))
        }
        Some((401, _)) if key_sent => ModulesSection::warning_only("The server did not accept the access key — set OPENAGENTD_ACCESS_KEY to its key to see its modules"),
        Some((401, _)) => ModulesSection::warning_only("The server needs an access key — set OPENAGENTD_ACCESS_KEY to see its modules"),
        Some((404, _)) => ModulesSection::note_only("This server does not report modules."),
        Some((status, _)) => ModulesSection::warning_only(format!("Could not list the server's modules (HTTP {status})")),
    }
}

/// All running: one ✓ line instead of one per module. Anything else is
/// listed in full, so the module that needs a look stands out.
fn collapsed(section: ModulesSection) -> ModulesSection {
    let all_ok = !section.lines.is_empty() && section.lines.iter().all(|(m, _)| *m == Mark::Ok);
    if !all_ok {
        return section;
    }
    let n = section.lines.len();
    ModulesSection { lines: vec![(Mark::Ok, format!("{n} of {n} modules running"))], note: None }
}

/// The Modules section: the local server's modules and their state, or why
/// they are not listed. Its lines count in the summary and the exit code
/// like any other check.
fn report_modules(checks: &mut Checks, cfg: &ServerYaml) {
    let (host, port) = resolve_addr(None, None, cfg);
    // The key the server enforces: desktop token, then OPENAGENTD_ACCESS_KEY,
    // then server.yaml.
    let key = appv3_core::auth::configured_access_token();
    let bearer = format!("Bearer {key}");
    let headers: Vec<(&str, &str)> = if key.is_empty() { vec![] } else { vec![("Authorization", bearer.as_str())] };
    let answer = http_get_with_headers(&display_host(&host), port, "/api/modules", &headers, MODULES_TIMEOUT);
    let section = collapsed(modules_section(answer.as_ref().map(|(status, body)| (*status, body.as_slice())), !key.is_empty()));
    checks.section("Modules");
    for (mark, text) in &section.lines {
        match mark {
            Mark::Ok => checks.ok(text),
            Mark::Warn => checks.warn(text),
            Mark::Fail => checks.fail(text),
            Mark::Dim => checks.info(text),
        }
    }
    if let Some(note) = &section.note {
        if section.lines.is_empty() {
            checks.info(note);
        } else {
            checks.note(note);
        }
    }
}

/// Whether a newer agentd is out. An update is a warning; a failed check
/// (offline, a mirror down) is only a dim note.
fn report_update(checks: &mut Checks) {
    let current = appv3_core::VERSION;
    let latest = tokio::runtime::Builder::new_current_thread().enable_all().build().ok().and_then(|rt| {
        rt.block_on(async {
            let client = reqwest::Client::builder().user_agent(format!("openagentd/{current}")).timeout(UPDATE_TIMEOUT).build().ok()?;
            crate::cmd::self_update::latest_version(&client, &appv3_core::release::releases_base()).await.ok()
        })
    });
    match latest {
        Some(v) if appv3_core::release::is_newer(&v, current) => {
            let how = if appv3_core::release::is_desktop_bundled(&appv3_core::release::current_exe()) { "update the desktop app" } else { "run `agentd upgrade`" };
            checks.warn(&format!("agentd v{v} is out (this is v{current}) — {how}"));
        }
        Some(_) => checks.ok(&format!("agentd v{current} is the latest release")),
        None => checks.info("Could not check for a newer release"),
    }
}

/// Longest wait for the latest-release lookup.
const UPDATE_TIMEOUT: Duration = Duration::from_secs(3);

/// The files the app reads with defaults when they are broken: without this
/// check, a mistake in one only shows as settings that do nothing.
fn report_files(checks: &mut Checks, s: &appv3_core::settings::Settings) {
    let shortcuts = s.config_dir.join(appv3_core::keybindings::FORMAT.file);
    for (name, path, error) in [
        ("Settings", s.runtime_settings_path(), appv3_core::runtime_settings::load_runtime_settings_from(&s.runtime_settings_path()).err()),
        ("Shortcuts", shortcuts.clone(), appv3_core::keybindings::load_from(&shortcuts).err()),
    ] {
        match error {
            Some(e) => checks.fail(&format!("{name}: {} is not used: {}", tilde(&path), one_line(&format!("{e:#}")))),
            None if path.exists() => checks.ok(&format!("{name}: {}", tilde(&path))),
            None => {}
        }
    }
}

pub fn doctor(json: bool) -> Result<ExitCode> {
    // Non-secret settings may still come from a dotenv file; provider keys
    // live in credentials.yaml.
    appv3_core::env::init_env();
    let s = appv3_core::settings();
    appv3_core::env::load_config_env(&s.config_dir);

    if !json {
        ui::header("agentd doctor", &format!("v{}", appv3_core::VERSION));
    }
    let mut checks = Checks::new(json);
    checks.section("Config");
    report_files(&mut checks, s);

    // Provider credentials.
    match appv3_core::credentials::load() {
        Ok(f) => {
            let n: usize = f.providers.values().map(Vec::len).sum();
            if n > 0 || appv3_core::credentials::path().exists() {
                checks.ok(&format!("Credentials: {}  ({n} stored)", tilde(&appv3_core::credentials::path())));
            }
        }
        Err(e) => checks.fail(&format!("{e}")),
    }
    let ignored = appv3_providers::credentials_migration::ignored_dotenv_credentials();
    if !ignored.is_empty() {
        checks.warn(&format!("Ignored provider keys from a .env file: {}", ignored.join(", ")));
        checks.note("Add them in Settings → Model providers, or run `agentd credentials import <file>`");
    }
    for n in appv3_core::env::env_notices() {
        checks.warn(&tilde_text(&n));
    }
    // Database.
    if s.database_path.exists() {
        checks.ok(&format!("Database: {}", tilde(&s.database_path)));
    } else {
        checks.warn(&format!("Database not found: {}  (created on first start)", tilde(&s.database_path)));
    }
    // The default agent's model.
    let default_model = read_default_model(&s.agents_dir, &s.runtime_settings_path());
    match &default_model {
        Some(m) => checks.ok(&format!("Default model: {m}")),
        None => checks.fail(&format!("No default model  (set `model:` in {})", tilde(&appv3_agent::profiles::default::default_file(&s.agents_dir)))),
    }

    checks.section("Providers");
    let key_vars = provider_key_vars();
    let lead = default_model.as_deref().and_then(provider_of);
    let mut found: Vec<&str> = vec![];
    for (id, var) in key_vars.iter().map(|(p, v)| (p.as_str(), v.as_str())).chain([("vertexai", "VERTEXAI_API_KEY")]) {
        if let Some(src) = key_source(id, var) {
            let n = appv3_core::credentials::snapshot().enabled(id).len();
            let more = if src == "credentials.yaml" && n > 1 { format!(", {n} keys") } else { String::new() };
            checks.ok(&format!("API key: {var}  ({src}{more})"));
            found.push(var);
        }
    }
    let lead_oauth = lead.as_deref().filter(|p| appv3_providers::oauth::is_builtin(p));
    let lead_keyless = lead.as_deref().is_some_and(|p| KEYLESS_PROVIDERS.contains(&p));
    if found.is_empty() && lead_oauth.is_none() && !lead_keyless {
        if lead.is_none() {
            checks.warn("No default model — cannot verify provider credentials");
        } else {
            checks.fail("No LLM provider API key configured");
            let names: Vec<&str> = key_vars.iter().map(|(_, v)| v.as_str()).collect();
            checks.note(&format!("Add one in Settings → Model providers, or export one of: {}", names.join(", ")));
        }
    }
    if let Some(p) = lead_oauth {
        let n = oauth_accounts(p);
        if n > 0 {
            let more = if n > 1 { format!(" ({n} accounts)") } else { String::new() };
            checks.ok(&format!("Default agent provider '{p}' is logged in{more}"));
        } else {
            checks.fail(&format!("Default agent provider '{p}' is not logged in — run `agentd auth {p}`"));
        }
    } else if let Some(p) = lead.as_deref() {
        if lead_keyless {
            checks.ok(&format!("Default agent provider '{p}' needs no API key"));
        } else {
            match key_vars.iter().find(|(id, _)| id == p).map(|(_, v)| v.as_str()) {
                None => checks.warn(&format!("Default agent uses an unknown provider: {p}")),
                Some(k) if found.contains(&k) => checks.ok(&format!("Default agent key is set: {k}")),
                Some(k) => checks.fail(&format!("Default agent uses '{p}' but {k} is not set")),
            }
        }
    }

    report_profiles(&mut checks, s);

    checks.section("Server");
    let server = crate::net::server_settings();
    match &server {
        Err(e) => checks.fail(&format!("{e:#}")),
        Ok(cfg) => {
            let (_, port) = resolve_addr(None, None, cfg);
            if let Some(live) = crate::server_process::probe().live() {
                checks.ok(&format!("Port {port}: used by the running server (pid {})", live.pid()));
            } else if std::net::TcpListener::bind(("127.0.0.1", port)).is_ok() {
                checks.ok(&format!("Port {port} is available"));
            } else {
                checks.warn(&format!("Port {port} is in use by another process"));
            }
        }
    }

    report_update(&mut checks);

    // Modules of the running server.
    if let Ok(cfg) = &server {
        report_modules(&mut checks, cfg);
    }

    if json {
        println!("{}", serde_json::to_string_pretty(&checks.json())?);
    } else {
        println!();
        println!("  {}", checks.summary());
        println!();
    }
    Ok(if checks.failures > 0 { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}

#[cfg(test)]
mod tests {
    use super::{collapsed, module_lines, modules_section, profile_lines, provider_of, read_default_model, Mark, ModulesSection};
    use appv3_agent::profiles::{self, Roots};
    use serde_json::{json, Value};

    #[test]
    fn the_default_model_comes_from_openagentd_md() {
        let dir = tempfile::tempdir().unwrap();
        let (p, yaml) = (dir.path().join("openagentd.md"), dir.path().join("settings.yaml"));
        assert_eq!(read_default_model(dir.path(), &yaml), None, "no file");
        std::fs::write(&p, "---\nname: openagentd\ndescription: d\n---\n").unwrap();
        assert_eq!(read_default_model(dir.path(), &yaml), None, "no model line");
        std::fs::write(&yaml, "agent:\n  model: openai:gpt-5\n").unwrap();
        assert_eq!(read_default_model(dir.path(), &yaml).as_deref(), Some("openai:gpt-5"), "an older install's, before the next start moves it");
        std::fs::write(&p, "---\nname: openagentd\ndescription: d\nmodel: anthropic:claude\n---\n").unwrap();
        assert_eq!(read_default_model(dir.path(), &yaml).as_deref(), Some("anthropic:claude"));
        assert_eq!(provider_of("anthropic:claude").as_deref(), Some("anthropic"));
        assert_eq!(provider_of(":x"), None);
    }

    #[test]
    fn the_profiles_section_lists_each_profile_its_warnings_and_the_skipped_files() {
        let dir = tempfile::tempdir().unwrap();
        let write = |name: &str, text: &str| std::fs::write(dir.path().join(name), text).unwrap();
        write("openagentd.md", "---\nname: openagentd\ndescription: The default.\nmodel: p:big\n---\n");
        write("media.md", "---\nname: media\ndescription: Edits video.\nmodel: p:small\ncolor: blue\n---\n");
        write("draft.md", "---\nname: draft\ndescription: No model yet.\n---\n");

        let loaded = profiles::load(&Roots { project: None, global: dir.path(), plugins: &[] });
        let lines = profile_lines(&loaded);

        assert_eq!(lines[0], (Mark::Ok, "openagentd  p:big  global  (default)".to_string()));
        assert_eq!(lines[1], (Mark::Ok, "media       p:small  global".to_string()));
        assert_eq!(lines[2], (Mark::Warn, "media: color: not supported here; ignored".to_string()));
        assert_eq!(lines[3].0, Mark::Warn);
        assert!(lines[3].1.starts_with("Skipped ") && lines[3].1.contains("draft.md: no model"), "{:?}", lines[3]);
        assert_eq!(lines.len(), 4);
    }

    fn module(id: &str, state: &str, error: Option<&str>) -> Value {
        json!({"id": id, "deps": [], "critical": false, "state": state, "error": error, "start_ms": 0.4})
    }

    fn section(modules: &[Value]) -> ModulesSection {
        module_lines(&json!({ "modules": modules })).expect("a module list")
    }

    fn line(mark: Mark, text: &str) -> (Mark, String) {
        (mark, text.to_string())
    }

    #[test]
    fn running_modules_are_ok_checks_aligned_on_the_longest_id() {
        let s = section(&[module("workspace", "running", None), module("restart_resume", "running", None)]);
        assert_eq!(s.lines, [line(Mark::Ok, "workspace       running"), line(Mark::Ok, "restart_resume  running")]);
        assert_eq!(s.note.as_deref(), Some("2 modules, 2 running"));
    }

    #[test]
    fn a_failed_module_is_an_error_with_its_reason_on_one_line() {
        let s = section(&[module("mcp", "failed", Some("spawn foo:\nNo such file\t(os error 2)")), module("lsp", "failed", None)]);
        assert_eq!(s.lines, [line(Mark::Fail, "mcp  failed — spawn foo: No such file (os error 2)"), line(Mark::Fail, "lsp  failed")]);
        assert_eq!(s.note.as_deref(), Some("2 modules, 0 running, 2 failed"));
    }

    #[test]
    fn a_blocked_module_is_a_warning_naming_what_it_waits_for() {
        let s = section(&[module("mcp", "failed", Some("bad config")), module("scheduler", "blocked", Some("needs mcp, which is failed"))]);
        assert_eq!(s.lines[1], line(Mark::Warn, "scheduler  blocked — needs mcp, which is failed"));
        assert_eq!(s.note.as_deref(), Some("2 modules, 0 running, 1 failed, 1 blocked"));
    }

    #[test]
    fn other_states_are_dim_and_show_no_reason() {
        let s = section(&[module("lsp", "pending", None), module("mcp", "stopped", Some("not shown")), module("foo", "starting", None)]);
        assert_eq!(s.lines, [line(Mark::Dim, "lsp  pending"), line(Mark::Dim, "mcp  stopped"), line(Mark::Dim, "foo  starting")]);
    }

    #[test]
    fn the_summary_counts_modules_by_state() {
        let running: Vec<Value> = (0..16).map(|i| module(&format!("m{i}"), "running", None)).collect();
        assert_eq!(section(&running).note.as_deref(), Some("16 modules, 16 running"));
        assert_eq!(section(&running[..1]).note.as_deref(), Some("1 module, 1 running"));
        assert_eq!(section(&[]).note.as_deref(), Some("0 modules, 0 running"));
        let mixed = section(&[
            module("a", "running", None),
            module("b", "failed", Some("x")),
            module("c", "blocked", Some("y")),
            module("d", "stopped", None),
            module("e", "pending", None),
            module("f", "starting", None),
        ]);
        assert_eq!(mixed.note.as_deref(), Some("6 modules, 1 running, 1 failed, 1 blocked, 1 stopped, 1 pending, 1 other"));
    }

    #[test]
    fn all_running_modules_fold_into_one_line() {
        let all = collapsed(section(&[module("lsp", "running", None), module("mcp", "running", None)]));
        assert_eq!((all.lines, all.note), (vec![line(Mark::Ok, "2 of 2 modules running")], None));
        let mixed = collapsed(section(&[module("lsp", "running", None), module("mcp", "failed", Some("x"))]));
        assert_eq!(mixed.lines.len(), 2, "a failure lists every module");
        assert_eq!(mixed.note.as_deref(), Some("2 modules, 1 running, 1 failed"));
        let none = collapsed(ModulesSection::note_only("Start the server to see its modules."));
        assert_eq!((none.lines.len(), none.note.as_deref()), (0, Some("Start the server to see its modules.")));
    }

    #[test]
    fn a_reason_cannot_smuggle_terminal_escapes() {
        let s = section(&[module("mcp", "failed", Some("a\u{1b}[31mb\r\n\tc"))]);
        assert_eq!(s.lines, [line(Mark::Fail, "mcp  failed — a [31mb c")]);
        assert!(!s.lines[0].1.chars().any(char::is_control));
    }

    #[test]
    fn odd_entries_do_not_break_the_section() {
        let s = section(&[json!({"state": "running"}), json!({"id": "x"}), json!(7)]);
        assert_eq!(s.lines, [line(Mark::Ok, "?  running"), line(Mark::Dim, "x  unknown"), line(Mark::Dim, "?  unknown")]);
        assert_eq!(s.note.as_deref(), Some("3 modules, 1 running, 2 other"));
        for body in [json!({"modules": "nope"}), json!({}), json!([])] {
            assert_eq!(module_lines(&body), None, "{body}");
        }
    }

    #[test]
    fn the_servers_answer_decides_what_the_section_says() {
        let body = br#"{"modules": [{"id": "lsp", "state": "running", "error": null}]}"#;
        let listed = modules_section(Some((200, body)), false);
        assert_eq!((listed.lines, listed.note.as_deref()), (vec![line(Mark::Ok, "lsp  running")], Some("1 module, 1 running")));

        let none = modules_section(None, false);
        assert_eq!((none.lines.len(), none.note.as_deref()), (0, Some("Start the server to see its modules.")));
        let old = modules_section(Some((404, b"{}")), true);
        assert_eq!((old.lines.len(), old.note.as_deref()), (0, Some("This server does not report modules.")));

        for key_sent in [false, true] {
            let s = modules_section(Some((401, b"{}")), key_sent);
            assert_eq!((s.lines.len(), s.lines[0].0, s.note), (1, Mark::Warn, None));
            assert!(s.lines[0].1.contains("OPENAGENTD_ACCESS_KEY"), "{:?}", s.lines);
        }
        assert!(modules_section(Some((401, b"")), false).lines[0].1.contains("needs an access key"));
        assert!(modules_section(Some((401, b"")), true).lines[0].1.contains("did not accept the access key"));

        let broken = modules_section(Some((500, b"boom")), false);
        assert_eq!((broken.lines[0].0, broken.lines[0].1.contains("HTTP 500")), (Mark::Warn, true));
        for body in [&b"not json"[..], b"{}", br#"{"modules": 3}"#] {
            assert_eq!(modules_section(Some((200, body)), false).lines[0].0, Mark::Warn, "{}", String::from_utf8_lossy(body));
        }
    }
}
