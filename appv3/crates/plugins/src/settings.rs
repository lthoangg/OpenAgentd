//! A plugin's saved settings, checked against the schema its manifest
//! declares (`contributes.settings`). Storing them is the host's job; this
//! only decides what a change does and what the app may be shown.
//!
//! A secret (`"format": "secret"`) is write-only: the app is told whether
//! one is set, never its value.

use serde_json::{Map, Value};

fn properties(schema: &Value) -> Option<&Map<String, Value>> {
    schema.get("properties").and_then(Value::as_object)
}

fn is_secret(prop: &Value) -> bool {
    prop.get("format").and_then(Value::as_str) == Some("secret")
}

/// The names of the secret properties.
pub fn secret_keys(schema: &Value) -> Vec<String> {
    properties(schema).into_iter().flatten().filter(|(_, p)| is_secret(p)).map(|(k, _)| k.clone()).collect()
}

/// `current` with `changes` applied. A key set to `null` is cleared (back to
/// its default); a key left out keeps its value, so a form can save without
/// sending the secrets it never saw. An unknown key or a value of the wrong
/// type is an error naming the setting.
pub fn apply(schema: &Value, current: &Map<String, Value>, changes: &Map<String, Value>) -> Result<Map<String, Value>, String> {
    let Some(props) = properties(schema) else { return Err("this plugin has no settings".to_string()) };
    let mut out: Map<String, Value> = current.iter().filter(|(k, _)| props.contains_key(*k)).map(|(k, v)| (k.clone(), v.clone())).collect();
    for (key, value) in changes {
        let Some(prop) = props.get(key) else { return Err(format!("unknown setting '{key}'")) };
        if value.is_null() {
            out.remove(key);
            continue;
        }
        let kind = prop.get("type").and_then(Value::as_str).unwrap_or("");
        let ok = match kind {
            "string" => value.as_str().is_some_and(|s| s.len() <= 64 * 1024 && prop.get("enum").and_then(Value::as_array).is_none_or(|options| options.contains(value))),
            "number" => value.is_number(),
            "integer" => value.is_i64() || value.is_u64(),
            "boolean" => value.is_boolean(),
            _ => false,
        };
        if !ok {
            let label = prop.get("title").and_then(Value::as_str).unwrap_or(key);
            return Err(format!("setting '{label}' must be a valid {kind}"));
        }
        out.insert(key.clone(), value.clone());
    }
    Ok(out)
}

/// What the app may see: the values without secrets, and for each secret
/// whether it is set.
pub fn public(schema: &Value, values: &Map<String, Value>) -> (Map<String, Value>, Map<String, Value>) {
    let secrets = secret_keys(schema);
    let shown = values.iter().filter(|(k, _)| !secrets.contains(k)).map(|(k, v)| (k.clone(), v.clone())).collect();
    let set = secrets.iter().map(|k| (k.clone(), Value::Bool(values.get(k).is_some_and(|v| !v.is_null())))).collect();
    (shown, set)
}

/// What the plugin's code sees: every declared default, overlaid with the
/// saved values (secrets included).
pub fn effective(schema: &Value, values: &Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    for (key, prop) in properties(schema).into_iter().flatten() {
        if let Some(v) = values.get(key).or_else(|| prop.get("default")) {
            out.insert(key.clone(), v.clone());
        }
    }
    out
}
