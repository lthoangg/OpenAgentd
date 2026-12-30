//! `/api/settings/permissions`: the preset in use and each preset's rules
//! (`appv3_core::runtime_settings::permissions`). Rules are stored as sent;
//! one that does not parse is kept and reported in `problems`, never
//! applied.

use crate::error::{ApiError, ApiResult};
use crate::util::*;
use appv3_core::runtime_settings::permissions::{self as perm, PermissionSettings, Preset, RawRule};
use axum::response::Response;
use bytes::Bytes;
use serde_json::{json, Value};

/// Most rules a preset keeps.
pub const MAX_RULES: usize = 500;
/// Longest text in one rule field.
const MAX_FIELD_CHARS: usize = 1000;

fn preset_json(p: &PermissionSettings, preset: Preset) -> Value {
    let raw = p.raw_rules(preset);
    let (_, problems) = perm::parse_rules(&raw);
    json!({
        "rules": raw,
        "edited": p.is_edited(preset),
        "problems": problems.iter().map(|x| json!({"index": x.index, "message": x.message})).collect::<Vec<_>>(),
    })
}

fn permissions_json(p: &PermissionSettings, unreadable: Option<&str>) -> Value {
    let tools: Vec<&str> = appv3_agent::tool_registry::TOOLS.iter().map(|t| t.name).collect();
    json!({
        "preset": p.preset.as_str(),
        "presets": {
            "developer": preset_json(p, Preset::Developer),
            "ask_first": preset_json(p, Preset::AskFirst),
            "restricted": preset_json(p, Preset::Restricted),
        },
        "tools": tools,
        // Why settings.yaml could not be read: the permissions above are the last that were.
        "unreadable": unreadable,
    })
}

pub async fn get_permissions() -> ApiResult<Response> {
    let now = perm::in_use();
    Ok(json(permissions_json(&now.settings, now.unreadable.as_deref())))
}

/// `{"preset"?: "developer" | "ask_first" | "restricted", "rules"?: [...], "reset"?: true}`:
/// switch the preset in use, replace the rules of the preset in use (after
/// any switch), or put the rules of the preset in use back to its defaults.
pub async fn put_permissions(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let Some(obj) = v.as_object() else { return Err(ApiError::unprocessable("Expected a JSON object.")) };
    if let Some(k) = obj.keys().find(|k| !["preset", "rules", "reset"].contains(&k.as_str())) {
        return Err(ApiError::unprocessable(format!("Unknown field '{k}'.")));
    }
    let preset = match obj.get("preset") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(Preset::parse(s).ok_or_else(|| ApiError::unprocessable("preset must be \"developer\", \"ask_first\" or \"restricted\""))?),
        Some(_) => return Err(ApiError::unprocessable("preset must be a string")),
    };
    let rules: Option<Vec<RawRule>> = match obj.get("rules") {
        None | Some(Value::Null) => None,
        Some(Value::Array(items)) => {
            if items.len() > MAX_RULES {
                return Err(ApiError::unprocessable(format!("At most {MAX_RULES} rules.")));
            }
            let mut out = vec![];
            for (i, item) in items.iter().enumerate() {
                let r: RawRule = serde_json::from_value(item.clone()).map_err(|_| ApiError::unprocessable(format!("Rule {i} must be an object.")))?;
                let long = [&r.tool, &r.server, &r.name, &r.command, &r.action].iter().any(|f| f.as_ref().is_some_and(|s| s.chars().count() > MAX_FIELD_CHARS));
                if long {
                    return Err(ApiError::unprocessable(format!("Rule {i} has a field over {MAX_FIELD_CHARS} characters.")));
                }
                out.push(r);
            }
            Some(out)
        }
        Some(_) => return Err(ApiError::unprocessable("rules must be a list")),
    };
    let reset = obj.get("reset").and_then(Value::as_bool).unwrap_or(false);
    let saved = blocking(move || {
        perm::update_permissions(|p| {
            if let Some(preset) = preset {
                p.preset = preset;
            }
            if reset {
                p.reset(p.preset);
            }
            if let Some(rules) = rules {
                let active = p.preset;
                p.set_raw_rules(active, rules);
            }
            Ok(p.clone())
        })
    })
    .await
    .map_err(ApiError::internal)?;
    tracing::info!("permissions_saved preset={} rules={}", saved.preset.as_str(), saved.raw_rules(saved.preset).len());
    Ok(json(permissions_json(&saved, None)))
}
