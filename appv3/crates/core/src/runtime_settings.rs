//! `settings.yaml`.
//!
//! Field set, defaults and serialisation order are fixed, so saving a file
//! with no changes rewrites it byte for byte.

use crate::secret_files::write_secret_file;
use crate::settings::settings;
use anyhow::{bail, Result};
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use std::path::Path;

pub mod permissions;
pub mod questions;

pub const PROVIDER_MODEL_PLACEHOLDER: &str = "__PROVIDER_MODEL__";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct TitleGenerationSettings {
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Retitle a session from its summary after each compaction
    /// (opt-in). Written only when on, so existing files stay unchanged.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub update_after_compaction: bool,
}
impl Default for TitleGenerationSettings {
    fn default() -> Self {
        Self { enabled: true, model: None, update_after_compaction: false }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct SummarizationSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_token_threshold: Option<i64>,
    /// Compact an idle session (lead or member) before its prompt cache
    /// expires. Written only when off, so existing files stay unchanged.
    #[serde(skip_serializing_if = "skip_if_on")]
    pub idle_compaction: bool,
    /// Share of the effective compaction trigger (1-100) a session must reach
    /// before idle compaction runs; `None` means
    /// [`DEFAULT_IDLE_COMPACTION_PERCENT`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub idle_compaction_percent: Option<i64>,
}

pub const DEFAULT_IDLE_COMPACTION_PERCENT: i64 = 70;

impl Default for SummarizationSettings {
    fn default() -> Self {
        Self { prompt_token_threshold: None, idle_compaction: true, idle_compaction_percent: None }
    }
}

impl SummarizationSettings {
    /// The effective idle-compaction percent. A hand-edited value outside
    /// 1-100 falls back to the default rather than failing settings loads.
    pub fn idle_compaction_percent(&self) -> i64 {
        match self.idle_compaction_percent {
            Some(p) if (1..=100).contains(&p) => p,
            Some(p) => {
                tracing::warn!("idle_compaction_percent_out_of_range value={} using={}", p, DEFAULT_IDLE_COMPACTION_PERCENT);
                DEFAULT_IDLE_COMPACTION_PERCENT
            }
            None => DEFAULT_IDLE_COMPACTION_PERCENT,
        }
    }
}

/// `goals` — limits of the goal an approved plan runs ("Approve and
/// keep going"), whether goal turns may ask questions, and whether that
/// is the main button on a plan review. Written only when it differs
/// from the default, so files stay unchanged. The completion check always
/// runs on the session's own model, so it reuses the turn's prompt cache.
/// A goal has no token budget; a `token_budget` left in an older file is
/// ignored and dropped on the next save.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct GoalSettings {
    /// Turns a new goal may run; `None` means [`DEFAULT_GOAL_MAX_TURNS`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_turns: Option<i64>,
    /// Let the agent ask the user questions during a goal. Off: goal turns
    /// run unattended: `ask_human` refuses, and `plan` saves without a review.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub allow_questions: bool,
    /// "Approve and keep going" is the main button on a plan review. On by
    /// default; off is written only when turned off, so existing files stay
    /// unchanged.
    #[serde(skip_serializing_if = "skip_if_on")]
    pub keep_going_default: bool,
}

pub const DEFAULT_GOAL_MAX_TURNS: i64 = 50;
/// Largest accepted `max_turns`.
pub const MAX_GOAL_MAX_TURNS: i64 = 1000;

/// `skip_serializing_if` for a field whose default is on: only "off" is
/// written, so a file without the key reads the default and files stay
/// unchanged until the user turns it off.
fn skip_if_on(v: &bool) -> bool {
    *v
}

impl Default for GoalSettings {
    fn default() -> Self {
        Self { max_turns: None, allow_questions: false, keep_going_default: true }
    }
}

impl GoalSettings {
    /// `keep_going_default` is on by default; the block is written only when
    /// it differs (off, a turn limit, or questions on).
    fn is_default(&self) -> bool {
        *self == Self::default()
    }
    /// The effective turn limit. A hand-edited value outside
    /// 1..=[`MAX_GOAL_MAX_TURNS`] falls back to the default.
    pub fn max_turns(&self) -> i64 {
        match self.max_turns {
            Some(n) if (1..=MAX_GOAL_MAX_TURNS).contains(&n) => n,
            _ => DEFAULT_GOAL_MAX_TURNS,
        }
    }
}

/// `telemetry` — how long local spans are kept.
/// Written only when it differs from the default, so files stay unchanged.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct TelemetrySettings {
    /// Days to keep telemetry; 0 keeps it forever (no sweep deletes it).
    /// `None` means [`DEFAULT_TELEMETRY_RETENTION_DAYS`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retention_days: Option<i64>,
}

pub const DEFAULT_TELEMETRY_RETENTION_DAYS: i64 = 90;
/// Largest accepted `retention_days` (ten years).
pub const MAX_TELEMETRY_RETENTION_DAYS: i64 = 3650;

impl TelemetrySettings {
    fn is_default(&self) -> bool {
        *self == Self::default()
    }
    /// The effective retention. A hand-edited value outside
    /// 0..=[`MAX_TELEMETRY_RETENTION_DAYS`] falls back to the default.
    pub fn retention_days(&self) -> i64 {
        match self.retention_days {
            Some(n) if (0..=MAX_TELEMETRY_RETENTION_DAYS).contains(&n) => n,
            _ => DEFAULT_TELEMETRY_RETENTION_DAYS,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ProviderUiSettings {
    pub visible_models: Vec<String>,
    pub cached_models: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_listed_at: Option<i64>,
    pub is_disconnected: bool,
    /// The user was told this provider is an online service that receives
    /// their prompts, and chose to use it. Only the hosted model asks.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hosted_notice_accepted: bool,
    /// The user's choices for one model of this provider, by model id.
    /// Kept when the model list is forgotten: they outlive a lost login.
    #[serde(skip_serializing_if = "IndexMap::is_empty")]
    pub model_settings: IndexMap<String, ModelUiSettings>,
}

/// Per-model choices (`providers.<id>.model_settings.<model>`).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ModelUiSettings {
    /// Call the model over the Responses API (`true`) or chat completions
    /// (`false`); unset follows the provider's default.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub responses_api: Option<bool>,
}

impl ModelUiSettings {
    fn is_empty(&self) -> bool {
        self.responses_api.is_none()
    }
}

impl ProviderUiSettings {
    fn worth_keeping(&self) -> bool {
        self.is_disconnected
            || self.hosted_notice_accepted
            || !self.visible_models.is_empty()
            || !self.cached_models.is_empty()
            || self.last_listed_at.is_some()
            || !self.model_settings.is_empty()
    }
    /// `effective_visible_models`.
    pub fn effective_visible_models(&self) -> Vec<String> {
        if self.cached_models.is_empty() {
            return self.visible_models.clone();
        }
        self.visible_models.iter().filter(|m| self.cached_models.contains(m)).cloned().collect()
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct AgentSettings {
    /// `<provider>:<model>` new sessions start with; `None` until chosen.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thinking_level: Option<String>,
}

/// `tools` — tools taken away from every agent (no UI;
/// `appv3_agent::tool_registry::Held` applies it). Written only when set,
/// so existing files stay unchanged.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ToolSettings {
    /// Tool names (`team`, `memory`, …); names no tool has are ignored.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub remove: Vec<String>,
}

impl ToolSettings {
    fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct RuntimeSettings {
    /// The file's format version (`crate::schema_version`); written first.
    pub schema_version: crate::schema_version::SchemaVersion<{ SETTINGS_FORMAT.current }>,
    pub title_generation: TitleGenerationSettings,
    pub summarization: SummarizationSettings,
    pub providers: IndexMap<String, ProviderUiSettings>,
    pub lsp: IndexMap<String, Vec<String>>,
    /// `false` turns language servers off (Settings → Tools → Code checks,
    /// `appv3_tools::lsp::set_enabled`). Written only when off.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lsp_enabled: Option<bool>,
    #[serde(skip_serializing_if = "GoalSettings::is_default")]
    pub goals: GoalSettings,
    #[serde(skip_serializing_if = "questions::QuestionSettings::is_default")]
    pub questions: questions::QuestionSettings,
    /// Which tool calls run, ask first, or are refused (Settings →
    /// Permissions). Written only when it differs from the default.
    #[serde(skip_serializing_if = "permissions::PermissionSettings::is_default")]
    pub permissions: permissions::PermissionSettings,
    #[serde(skip_serializing_if = "ToolSettings::is_default")]
    pub tools: ToolSettings,
    #[serde(skip_serializing_if = "TelemetrySettings::is_default")]
    pub telemetry: TelemetrySettings,
    /// `false` turns off the daily anonymous usage count (Settings →
    /// About, `appv3_api::usage_count`). Written only when off.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage_count: Option<bool>,
    /// `false` turns off automatic plugin updates (Settings → Plugins,
    /// `appv3_api::plugin_updates`). Written only when off.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plugin_auto_update: Option<bool>,
    /// `false` disables commit trailers and their reminder in new sessions.
    /// Existing sessions keep their setting. The PR footer is independent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit_co_author: Option<bool>,
    /// What this computer is called in the apps' lists; its host name when
    /// unset (`GET|PUT /api/server/name`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub computer_name: Option<String>,
    /// Where the `web` tool's search gets results. Written only when it
    /// differs from the default, so existing files stay unchanged.
    #[serde(skip_serializing_if = "WebSearchSettings::is_default")]
    pub web_search: WebSearchSettings,
    /// An older install's default model and thinking level. The default
    /// agent's profile (`openagentd.md`) holds them now; this block is read
    /// only to move them there, and kept as it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentSettings>,
}

/// `web_search` in `settings.yaml` (Settings → Web search): the sources the
/// `web` tool's search tries, top to bottom, moving on when one fails.
///
/// Source ids are `free`, `exa`, `firecrawl`, `treg`, or a model provider id
/// (`codex`, `anthropic`, a plugin's id, …) whose built-in search runs on
/// the model in `models`. Ids stay strings so a hand-edited or newer value
/// never fails the whole file; the tool skips ids it does not know.
///
/// Files written before the ordered list (`source`, `model`, `fallback`)
/// are read into the same behavior and written back in the new shape.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(from = "RawWebSearchSettings")]
pub struct WebSearchSettings {
    /// Source ids in the order they are tried. Empty means `[free]`.
    pub order: Vec<String>,
    /// The model each provider source searches with: provider id → model.
    #[serde(skip_serializing_if = "IndexMap::is_empty")]
    pub models: IndexMap<String, String>,
}

/// Every shape `web_search` has had on disk.
#[derive(Deserialize, Default)]
#[serde(default)]
struct RawWebSearchSettings {
    order: Option<Vec<String>>,
    models: IndexMap<String, String>,
    /// Legacy: the single source.
    source: Option<String>,
    /// Legacy: `<provider>:<model>` for `source: model`.
    model: Option<String>,
    /// Legacy: use the free search when the source failed (default on).
    fallback: Option<bool>,
}

impl From<RawWebSearchSettings> for WebSearchSettings {
    fn from(raw: RawWebSearchSettings) -> Self {
        let mut models = raw.models;
        let order = match raw.order {
            Some(order) => order,
            None => {
                let fallback = raw.fallback.unwrap_or(true);
                let mut order = match raw.source.as_deref().map(str::trim) {
                    None | Some("" | "free") => vec![],
                    Some("model") => match raw.model.as_deref().and_then(|m| m.split_once(':')).map(|(p, m)| (p.trim(), m.trim())) {
                        Some((p, m)) if !p.is_empty() && !m.is_empty() => {
                            models.entry(p.to_string()).or_insert_with(|| m.to_string());
                            vec![p.to_string()]
                        }
                        _ => vec![],
                    },
                    Some(other) => vec![other.to_string()],
                };
                if order.is_empty() || fallback {
                    order.push("free".into());
                }
                order
            }
        };
        let mut out = Self { order: vec![], models };
        for id in order.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
            if !out.order.iter().any(|o| o == id) {
                out.order.push(id.to_string());
            }
        }
        out
    }
}

impl Default for WebSearchSettings {
    fn default() -> Self {
        Self { order: vec!["free".into()], models: IndexMap::new() }
    }
}

impl WebSearchSettings {
    fn is_default(&self) -> bool {
        *self == Self::default()
    }
    /// The order searches use: the stored one, or `[free]` when it is empty.
    pub fn effective_order(&self) -> Vec<String> {
        if self.order.is_empty() {
            vec!["free".into()]
        } else {
            self.order.clone()
        }
    }
}

/// Web search settings (defaults when the file is unreadable).
pub fn web_search_settings() -> WebSearchSettings {
    load_runtime_settings().map(|c| c.web_search).unwrap_or_default()
}

pub fn load_runtime_settings_from(path: &Path) -> Result<RuntimeSettings> {
    if !path.exists() {
        return Ok(RuntimeSettings::default());
    }
    let text = std::fs::read_to_string(path)?;
    let mut raw = load_yaml_or_empty(&text, "settings.yaml")?;
    if !raw.is_object() {
        bail!("settings.yaml must contain a YAML mapping.");
    }
    SETTINGS_FORMAT.upgrade_value(&mut raw).map_err(anyhow::Error::msg)?;
    Ok(serde_json::from_value(raw)?)
}

/// `settings.yaml`'s format. Add a migration here when a key changes shape.
pub const SETTINGS_FORMAT: crate::schema_version::Format = crate::schema_version::Format { file: "settings.yaml", current: 1, oldest: 1, migrations: &[] };

pub fn load_runtime_settings() -> Result<RuntimeSettings> {
    load_runtime_settings_from(&settings().runtime_settings_path())
}

pub fn save_runtime_settings_to(cfg: &RuntimeSettings, path: &Path) -> Result<()> {
    let text = to_pyyaml(cfg)?;
    write_secret_file(path, &text)?;
    Ok(())
}

pub fn save_runtime_settings(cfg: &RuntimeSettings) -> Result<()> {
    save_runtime_settings_to(cfg, &settings().runtime_settings_path())
}

/// Held for every read-modify-write of `settings.yaml` in this process. Each
/// writer saves the whole file as it read it, so two at once (a Settings
/// page and a model list, an agent default and a permission rule) would put
/// back what the other had just changed.
static UPDATES: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Change the settings in `path`: read the file again under the lock, apply
/// `f`, and save when it changed something. An error from `f` saves nothing.
pub fn update_runtime_settings_at<T, E: From<anyhow::Error>>(path: &Path, f: impl FnOnce(&mut RuntimeSettings) -> std::result::Result<T, E>) -> std::result::Result<T, E> {
    let _updating = UPDATES.lock().unwrap_or_else(|e| e.into_inner());
    let before = load_runtime_settings_from(path)?;
    let mut cfg = before.clone();
    let out = f(&mut cfg)?;
    if cfg != before {
        save_runtime_settings_to(&cfg, path)?;
    }
    Ok(out)
}

/// [`update_runtime_settings_at`] the process's `settings.yaml`.
pub fn update_runtime_settings<T, E: From<anyhow::Error>>(f: impl FnOnce(&mut RuntimeSettings) -> std::result::Result<T, E>) -> std::result::Result<T, E> {
    update_runtime_settings_at(&settings().runtime_settings_path(), f)
}

/// One provider's entry, changed by `f` and stored back (dropped when empty).
fn update_provider<T>(provider_id: &str, f: impl FnOnce(&mut ProviderUiSettings) -> T) -> Result<T> {
    update_runtime_settings(|cfg| {
        let mut ui = cfg.providers.get(provider_id).cloned().unwrap_or_default();
        let out = f(&mut ui);
        store(cfg, provider_id, ui);
        Ok(out)
    })
}

/// Goal settings (defaults when the file is unreadable).
pub fn goal_settings() -> GoalSettings {
    load_runtime_settings().map(|c| c.goals).unwrap_or_default()
}

/// An older install's default model and thinking level from `path`
/// (`agent:`); an empty value counts as unset.
pub fn agent_settings_from(path: &Path) -> Result<AgentSettings> {
    let a = load_runtime_settings_from(path)?.agent.unwrap_or_default();
    let some = |v: Option<String>| v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    Ok(AgentSettings { model: some(a.model), thinking_level: some(a.thinking_level) })
}

/// Telemetry settings (defaults when the file is unreadable).
pub fn telemetry_settings() -> TelemetrySettings {
    load_runtime_settings().map(|c| c.telemetry).unwrap_or_default()
}

fn cleaned_sorted(models: &[String]) -> Vec<String> {
    let mut set: Vec<String> = models.iter().map(|m| m.trim().to_string()).filter(|m| !m.is_empty()).collect();
    set.sort();
    set.dedup();
    set
}

pub fn provider_ui(provider_id: &str) -> ProviderUiSettings {
    load_runtime_settings().ok().and_then(|c| c.providers.get(provider_id).cloned()).unwrap_or_default()
}

fn store(cfg: &mut RuntimeSettings, provider_id: &str, ui: ProviderUiSettings) {
    if ui.worth_keeping() {
        cfg.providers.insert(provider_id.to_string(), ui);
    } else {
        cfg.providers.shift_remove(provider_id);
    }
}

pub fn set_provider_visible_models(provider_id: &str, models: &[String]) -> Result<Vec<String>> {
    update_provider(provider_id, |ui| {
        ui.visible_models = cleaned_sorted(models);
        ui.visible_models.clone()
    })
}

pub fn set_provider_cached_models(provider_id: &str, models: &[String]) -> Result<()> {
    update_provider(provider_id, |ui| {
        let cleaned = cleaned_sorted(models);
        ui.visible_models.retain(|m| cleaned.contains(m));
        ui.cached_models = cleaned;
        ui.last_listed_at = Some(chrono::Utc::now().timestamp());
    })
}

/// A provider with no entry is left without one.
fn update_existing_provider(provider_id: &str, f: impl FnOnce(&mut ProviderUiSettings)) -> Result<()> {
    update_runtime_settings(|cfg| {
        if let Some(mut ui) = cfg.providers.get(provider_id).cloned() {
            f(&mut ui);
            store(cfg, provider_id, ui);
        }
        Ok(())
    })
}

pub fn clear_provider_cached_models(provider_id: &str) -> Result<()> {
    update_existing_provider(provider_id, |ui| {
        ui.cached_models.clear();
        ui.last_listed_at = None;
        if ui.visible_models.is_empty() {
            *ui = ProviderUiSettings { model_settings: std::mem::take(&mut ui.model_settings), hosted_notice_accepted: ui.hosted_notice_accepted, ..Default::default() };
        }
    })
}

pub fn forget_provider_models(provider_id: &str) -> Result<()> {
    update_existing_provider(provider_id, |ui| {
        if ui.cached_models.is_empty() && ui.visible_models.is_empty() {
            return;
        }
        ui.cached_models.clear();
        ui.visible_models.clear();
        ui.last_listed_at = None;
        if !ui.is_disconnected {
            *ui = ProviderUiSettings { model_settings: std::mem::take(&mut ui.model_settings), hosted_notice_accepted: ui.hosted_notice_accepted, ..Default::default() };
        }
    })
}

pub fn remove_provider_model(provider_id: &str, model: &str) -> Result<()> {
    let name = model.split_once(':').map(|(_, m)| m.trim()).unwrap_or(model.trim()).to_string();
    update_existing_provider(provider_id, |ui| {
        ui.cached_models.retain(|m| m != &name && m != model);
        ui.visible_models.retain(|m| m != &name && m != model);
    })
}

pub fn provider_is_disconnected(provider_id: &str) -> bool {
    provider_ui(provider_id).is_disconnected
}

pub fn set_provider_disconnected(provider_id: &str, disconnected: bool) -> Result<()> {
    update_provider(provider_id, |ui| ui.is_disconnected = disconnected)
}

pub fn set_hosted_notice_accepted(provider_id: &str, accepted: bool) -> Result<()> {
    update_provider(provider_id, |ui| ui.hosted_notice_accepted = accepted)
}

/// Set (`Some`) or clear (`None`) whether `model` of `provider_id` uses the
/// Responses API.
pub fn set_model_responses_api(provider_id: &str, model: &str, responses_api: Option<bool>) -> Result<()> {
    update_provider(provider_id, |ui| set_responses_api(ui, model, responses_api))
}

fn set_responses_api(ui: &mut ProviderUiSettings, model: &str, responses_api: Option<bool>) {
    let mut entry = ui.model_settings.shift_remove(model).unwrap_or_default();
    entry.responses_api = responses_api;
    if !entry.is_empty() {
        ui.model_settings.insert(model.to_string(), entry);
    }
}

/// `ensure_runtime_settings` — seed a fresh file on first run.
pub fn ensure_runtime_settings(path: &Path, provider_model: &str) -> Result<bool> {
    if path.exists() {
        return Ok(false);
    }
    let pm = provider_model.trim();
    let model = if pm.is_empty() || pm == PROVIDER_MODEL_PLACEHOLDER { None } else { Some(pm.to_string()) };
    let cfg = RuntimeSettings { title_generation: TitleGenerationSettings { model, ..Default::default() }, ..Default::default() };
    save_runtime_settings_to(&cfg, path)?;
    Ok(true)
}

/// The YAML in `text`, or `{}` when it is empty; a parse error reads
/// `"{file} YAML parse error: …"`.
pub(crate) fn load_yaml_or_empty(text: &str, file: &str) -> Result<serde_json::Value> {
    match crate::pyyaml::safe_load_py(text) {
        Ok(p) if !p.truthy() => Ok(serde_json::Value::Object(Default::default())),
        Ok(p) => Ok(p.to_json()),
        Err(e) if e.is_yaml_error() => bail!("{file} YAML parse error: {e}"),
        Err(e) => bail!("{e}"),
    }
}

/// Serialize like `yaml.safe_dump(model.model_dump(), sort_keys=False)`.
pub fn to_pyyaml<T: Serialize>(v: &T) -> Result<String> {
    Ok(crate::pyyaml::safe_dump(&serde_json::to_value(v)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn web_search_from(v: serde_json::Value) -> WebSearchSettings {
        serde_json::from_value::<RuntimeSettings>(serde_json::json!({ "web_search": v })).unwrap().web_search
    }

    #[test]
    fn legacy_web_search_settings_read_into_the_same_order() {
        let cases = [
            (serde_json::json!({}), vec!["free"], vec![]),
            (serde_json::json!({"source": "free", "fallback": false}), vec!["free"], vec![]),
            (serde_json::json!({"source": "exa"}), vec!["exa", "free"], vec![]),
            (serde_json::json!({"source": "exa", "fallback": true}), vec!["exa", "free"], vec![]),
            (serde_json::json!({"source": "firecrawl", "fallback": false}), vec!["firecrawl"], vec![]),
            (serde_json::json!({"source": "model", "model": "openai:gpt-6-luna", "fallback": true}), vec!["openai", "free"], vec![("openai", "gpt-6-luna")]),
            (serde_json::json!({"source": "model", "model": "anthropic:claude-haiku-4-5", "fallback": false}), vec!["anthropic"], vec![("anthropic", "claude-haiku-4-5")]),
            (serde_json::json!({"source": "model", "fallback": false}), vec!["free"], vec![]),
        ];
        for (raw, order, models) in cases {
            let w = web_search_from(raw.clone());
            assert_eq!(w.order, order, "{raw}");
            assert_eq!(w.models.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect::<Vec<_>>(), models, "{raw}");
        }
        assert!(serde_json::from_value::<RuntimeSettings>(serde_json::json!({})).unwrap().web_search.is_default());
    }

    #[test]
    fn web_search_order_is_written_in_the_new_shape_only() {
        let w = web_search_from(serde_json::json!({"source": "model", "model": "codex:gpt-5.4-mini"}));
        let out = serde_json::to_value(&w).unwrap();
        assert_eq!(out, serde_json::json!({"order": ["codex", "free"], "models": {"codex": "gpt-5.4-mini"}}));
        assert_eq!(web_search_from(out), w, "it reads back unchanged");
        let w = web_search_from(serde_json::json!({"order": [" exa ", "exa", "", "free"], "source": "firecrawl"}));
        assert_eq!(w.order, ["exa", "free"], "order wins over legacy fields; blanks and repeats go");
        let empty = web_search_from(serde_json::json!({"order": []}));
        assert_eq!(empty.effective_order(), ["free"]);
    }

    #[test]
    fn serialises_like_pydantic_model_dump() {
        let mut cfg = RuntimeSettings::default();
        cfg.providers.insert("openai".into(), ProviderUiSettings { visible_models: vec!["gpt-6-luna".into()], ..Default::default() });
        let text = to_pyyaml(&cfg).unwrap();
        assert_eq!(
            text,
            "schema_version: 1\ntitle_generation:\n  enabled: true\nsummarization: {}\nproviders:\n  openai:\n    visible_models:\n    - gpt-6-luna\n    cached_models: []\n    is_disconnected: false\nlsp: {}\n"
        );
    }

    #[test]
    fn the_hosted_notice_is_kept_only_when_accepted_and_is_read_back() {
        let mut cfg = RuntimeSettings::default();
        cfg.providers.insert("agentd".into(), ProviderUiSettings { hosted_notice_accepted: true, ..Default::default() });
        let text = to_pyyaml(&cfg).unwrap();
        assert!(text.contains("hosted_notice_accepted: true"), "{text}");
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, text).unwrap();
        assert!(load_runtime_settings_from(&p).unwrap().providers["agentd"].hosted_notice_accepted);
        assert!(!to_pyyaml(&RuntimeSettings::default()).unwrap().contains("hosted_notice_accepted"));
    }

    #[test]
    fn a_file_without_a_version_loads_and_a_newer_one_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, "usage_count: false\n").unwrap();
        let cfg = load_runtime_settings_from(&p).unwrap();
        assert_eq!(cfg.usage_count, Some(false));
        assert!(to_pyyaml(&cfg).unwrap().starts_with("schema_version: 1\n"));
        std::fs::write(&p, "schema_version: 2\nusage_count: false\n").unwrap();
        let err = load_runtime_settings_from(&p).unwrap_err().to_string();
        assert!(err.contains("settings.yaml was written by a newer OpenAgentd"), "{err}");
        // A refused file is not rewritten by an update.
        assert!(update_runtime_settings_at(&p, |c: &mut RuntimeSettings| -> anyhow::Result<()> {
            c.usage_count = None;
            Ok(())
        })
        .is_err());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "schema_version: 2\nusage_count: false\n");
    }

    #[test]
    fn reads_a_file_with_unknown_keys() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, "title_generation:\n  model: codex:gpt-5.4-mini\nsomething_else: 1\n").unwrap();
        let cfg = load_runtime_settings_from(&p).unwrap();
        assert_eq!(cfg.title_generation.model.as_deref(), Some("codex:gpt-5.4-mini"));
        assert!(cfg.title_generation.enabled);
    }

    /// Messages between workspaces have no switch any more: a file that
    /// still turns them off loads, and the next save drops the key.
    #[test]
    fn an_old_workspace_messages_switch_is_read_and_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, "workspace_messages:\n  enabled: false\n").unwrap();
        let cfg = load_runtime_settings_from(&p).unwrap();
        assert!(!to_pyyaml(&cfg).unwrap().contains("workspace_messages"));
    }

    /// The title wait is gone: a file that still sets it loads, and the next
    /// save drops the key.
    #[test]
    fn a_saved_title_wait_is_read_and_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, "title_generation:\n  enabled: false\n  wait_timeout_seconds: 3.0\n").unwrap();
        let cfg = load_runtime_settings_from(&p).unwrap();
        assert!(!cfg.title_generation.enabled);
        assert!(!to_pyyaml(&cfg).unwrap().contains("wait_timeout_seconds"));
    }

    #[test]
    fn removed_tools_are_written_only_when_set() {
        let mut cfg = RuntimeSettings::default();
        assert!(!to_pyyaml(&cfg).unwrap().contains("tools"));
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, "tools: { remove: [team, preview] }\n").unwrap();
        cfg = load_runtime_settings_from(&p).unwrap();
        assert_eq!(cfg.tools.remove, ["team", "preview"]);
        assert!(to_pyyaml(&cfg).unwrap().ends_with("tools:\n  remove:\n  - team\n  - preview\n"));
    }

    #[test]
    fn update_after_compaction_written_only_when_on() {
        let mut cfg = RuntimeSettings::default();
        assert!(!to_pyyaml(&cfg).unwrap().contains("update_after_compaction"));
        cfg.title_generation.update_after_compaction = true;
        let text = to_pyyaml(&cfg).unwrap();
        assert!(text.starts_with("schema_version: 1\ntitle_generation:\n  enabled: true\n  update_after_compaction: true\n"), "{text}");
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, &text).unwrap();
        assert!(load_runtime_settings_from(&p).unwrap().title_generation.update_after_compaction);
    }

    #[test]
    fn goal_settings_written_only_when_set() {
        let mut cfg = RuntimeSettings::default();
        // The default (keep_going_default: true) is the default, so no goals block.
        assert!(!to_pyyaml(&cfg).unwrap().contains("goals"));
        assert_eq!(cfg.goals.max_turns(), DEFAULT_GOAL_MAX_TURNS);
        assert!(cfg.goals.keep_going_default, "keep going is on by default");
        assert!(!cfg.goals.allow_questions);
        // Turning it off writes the block with keep_going_default: false.
        cfg.goals.keep_going_default = false;
        let text = to_pyyaml(&cfg).unwrap();
        assert!(text.contains("goals:\n  keep_going_default: false\n"), "{text}");
        // A non-default combination is written in full.
        cfg.goals = GoalSettings { max_turns: Some(20), allow_questions: true, keep_going_default: true };
        let text = to_pyyaml(&cfg).unwrap();
        // keep_going_default is on by default, so it is not written.
        assert!(text.ends_with("goals:\n  max_turns: 20\n  allow_questions: true\n"), "{text}");
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, &text).unwrap();
        let back = load_runtime_settings_from(&p).unwrap().goals;
        assert_eq!((back.max_turns(), back.allow_questions, back.keep_going_default), (20, true, true));
    }

    #[test]
    fn an_old_goal_token_budget_is_ignored() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, "goals:\n  max_turns: 20\n  token_budget: 500000\n").unwrap();
        let cfg = load_runtime_settings_from(&p).unwrap();
        assert_eq!(cfg.goals.max_turns(), 20);
        assert!(!to_pyyaml(&cfg).unwrap().contains("token_budget"));
    }

    #[test]
    fn goal_max_turns_out_of_range_falls_back_to_default() {
        let with = |n: Option<i64>| GoalSettings { max_turns: n, ..Default::default() }.max_turns();
        assert_eq!(with(None), 50);
        assert_eq!(with(Some(0)), 50);
        assert_eq!(with(Some(5000)), 50);
        assert_eq!(with(Some(7)), 7);
    }

    #[test]
    fn idle_compaction_keys_written_only_when_set() {
        let mut cfg = RuntimeSettings::default();
        // idle_compaction is on by default, so it is skipped (not written).
        assert!(to_pyyaml(&cfg).unwrap().contains("summarization: {}\n"));
        // Turning it off writes it, so the choice survives a reload.
        cfg.summarization.idle_compaction = false;
        cfg.summarization.idle_compaction_percent = Some(60);
        let text = to_pyyaml(&cfg).unwrap();
        assert!(text.contains("summarization:\n  idle_compaction: false\n  idle_compaction_percent: 60\n"), "{text}");
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, &text).unwrap();
        let back = load_runtime_settings_from(&p).unwrap().summarization;
        assert!(!back.idle_compaction);
        assert_eq!(back.idle_compaction_percent(), 60);
    }

    #[test]
    fn idle_compaction_percent_falls_back_to_default() {
        let with = |p: Option<i64>| SummarizationSettings { idle_compaction_percent: p, ..Default::default() }.idle_compaction_percent();
        assert_eq!(with(None), DEFAULT_IDLE_COMPACTION_PERCENT);
        assert_eq!(with(Some(0)), 70);
        assert_eq!(with(Some(150)), 70);
        assert_eq!(with(Some(85)), 85);
        assert_eq!(with(Some(100)), 100);
    }

    #[test]
    fn telemetry_retention_written_only_when_set() {
        let mut cfg = RuntimeSettings::default();
        assert!(!to_pyyaml(&cfg).unwrap().contains("telemetry"));
        assert_eq!(cfg.telemetry.retention_days(), DEFAULT_TELEMETRY_RETENTION_DAYS);
        cfg.telemetry.retention_days = Some(14);
        let text = to_pyyaml(&cfg).unwrap();
        assert!(text.ends_with("telemetry:\n  retention_days: 14\n"), "{text}");
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, &text).unwrap();
        assert_eq!(load_runtime_settings_from(&p).unwrap().telemetry.retention_days(), 14);
    }

    #[test]
    fn telemetry_retention_out_of_range_falls_back_to_default() {
        let with = |n: Option<i64>| TelemetrySettings { retention_days: n }.retention_days();
        assert_eq!(with(None), 90);
        assert_eq!(with(Some(0)), 0, "0 keeps telemetry forever");
        assert_eq!(with(Some(-1)), 90);
        assert_eq!(with(Some(MAX_TELEMETRY_RETENTION_DAYS + 1)), 90);
        assert_eq!(with(Some(1)), 1);
        assert_eq!(with(Some(365)), 365);
    }

    /// An older install's `agent:` block reads back, empty values as unset,
    /// and a write of another section keeps it.
    #[test]
    fn an_older_agent_block_reads_back_and_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, "goals:\n  max_turns: 20\n").unwrap();
        assert_eq!(agent_settings_from(&p).unwrap(), AgentSettings::default());

        std::fs::write(&p, "agent:\n  model: openai:gpt-5\n  thinking_level: high\n").unwrap();
        update_runtime_settings_at::<(), anyhow::Error>(&p, |cfg| {
            cfg.computer_name = Some("mini".into());
            Ok(())
        })
        .unwrap();
        let back = agent_settings_from(&p).unwrap();
        assert_eq!((back.model.as_deref(), back.thinking_level.as_deref()), (Some("openai:gpt-5"), Some("high")));
        std::fs::write(&p, "agent:\n  model: ''\n  thinking_level: ' '\n").unwrap();
        assert_eq!(agent_settings_from(&p).unwrap(), AgentSettings::default(), "empty values are unset");
    }

    /// A model's Responses API choice is written only once made, reads
    /// back, and clearing it drops the entry and an otherwise empty provider.
    #[test]
    fn model_responses_api_choice_round_trips() {
        let mut ui = ProviderUiSettings::default();
        assert!(!to_pyyaml(&ui).unwrap().contains("model_settings"));
        set_responses_api(&mut ui, "org/model-a", Some(true));
        set_responses_api(&mut ui, "model-b", Some(false));
        let mut cfg = RuntimeSettings::default();
        cfg.providers.insert("local".into(), ui.clone());
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        save_runtime_settings_to(&cfg, &p).unwrap();
        let back = load_runtime_settings_from(&p).unwrap().providers["local"].clone();
        assert_eq!(back.model_settings["org/model-a"].responses_api, Some(true));
        assert_eq!(back.model_settings["model-b"].responses_api, Some(false));
        assert!(back.worth_keeping());
        set_responses_api(&mut ui, "org/model-a", None);
        set_responses_api(&mut ui, "model-b", None);
        assert!(ui.model_settings.is_empty());
        assert!(!ui.worth_keeping());
    }

    /// Two writers of different sections at once: every change of each
    /// survives (each saved the whole file as it read it, and could put back
    /// what the other had just changed).
    #[test]
    fn concurrent_writes_to_different_sections_both_survive() {
        const N: usize = 40;
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, "goals:\n  max_turns: 20\n").unwrap();
        let rules = {
            let p = p.clone();
            std::thread::spawn(move || {
                for i in 0..N {
                    permissions::update_permissions_at(&p, |perm| {
                        perm.developer.push(permissions::RawRule { tool: Some(format!("tool-{i}")), action: Some("allow".into()), ..Default::default() });
                        Ok(())
                    })
                    .unwrap();
                }
            })
        };
        let names = {
            let p = p.clone();
            std::thread::spawn(move || {
                for i in 1..=N {
                    update_runtime_settings_at::<(), anyhow::Error>(&p, |cfg| {
                        cfg.computer_name = Some(format!("m{i}"));
                        Ok(())
                    })
                    .unwrap();
                }
            })
        };
        rules.join().unwrap();
        names.join().unwrap();
        let cfg = load_runtime_settings_from(&p).unwrap();
        assert_eq!(cfg.permissions.developer.len(), N, "every rule is kept");
        assert_eq!(cfg.computer_name, Some(format!("m{N}")), "the last name is kept");
        assert_eq!(cfg.goals.max_turns(), 20, "an untouched section is kept");
    }
}
