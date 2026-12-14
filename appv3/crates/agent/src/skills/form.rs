//! A skill's form (`form:` in its frontmatter): the fields the app asks for
//! before it runs `/name`, as the `/onboard` form does. The app draws it with
//! its own controls and sends `/name` with one `- Label: answer` line per
//! answer, which the skill reads as its ARGUMENTS. A form that breaks a rule
//! is ignored, and the skill runs without one.

use serde::Serialize;
use serde_json::{Map, Value};

pub const MAX_FIELDS: usize = 8;
const MAX_LABEL: usize = 60;
const MAX_TEXT: usize = 120;
const MAX_OPTIONS: usize = 20;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SkillForm {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub submit: Option<String>,
    pub fields: Vec<FormField>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FormField {
    pub id: String,
    pub label: String,
    /// `text`, `text-long`, `choice` (2 to 4 options), `select` or `toggle`.
    #[serde(rename = "type")]
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    /// A string, one of `options` for a choice or select, a bool for a toggle.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default: Option<Value>,
    pub required: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
}

const KINDS: [&str; 5] = ["text", "text-long", "choice", "select", "toggle"];

/// The form `meta` declares: `None` when it has none, `Err` with the first
/// rule it breaks.
pub fn parse_form(meta: &Map<String, Value>) -> Option<Result<SkillForm, String>> {
    let form = meta.get("form")?;
    Some(parse(form).map_err(|e| format!("Form ignored: {e}")))
}

fn parse(form: &Value) -> Result<SkillForm, String> {
    let Value::Object(form) = form else { return Err("`form` must be a mapping.".into()) };
    let fields = match form.get("fields") {
        Some(Value::Array(fields)) if !fields.is_empty() => fields,
        _ => return Err("`fields` must list at least one field.".into()),
    };
    if fields.len() > MAX_FIELDS {
        return Err(format!("at most {MAX_FIELDS} fields."));
    }
    let mut parsed: Vec<FormField> = vec![];
    for (i, field) in fields.iter().enumerate() {
        let field = parse_field(field).map_err(|e| format!("field {}: {e}", i + 1))?;
        if parsed.iter().any(|f| f.id == field.id) {
            return Err(format!("field {}: id `{}` is used twice.", i + 1, field.id));
        }
        parsed.push(field);
    }
    Ok(SkillForm { title: text(form, "title", MAX_TEXT)?, description: text(form, "description", 300)?, submit: text(form, "submit", 30)?, fields: parsed })
}

/// An optional one-line string of at most `max` characters.
fn text(map: &Map<String, Value>, key: &str, max: usize) -> Result<Option<String>, String> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => one_line(s, key, max).map(Some),
        Some(_) => Err(format!("`{key}` must be text.")),
    }
}

fn one_line(s: &str, what: &str, max: usize) -> Result<String, String> {
    let s = s.trim();
    if s.is_empty() || s.contains('\n') || s.chars().count() > max {
        return Err(format!("`{what}` must be one line of 1 to {max} characters."));
    }
    Ok(s.to_string())
}

fn parse_field(field: &Value) -> Result<FormField, String> {
    let Value::Object(f) = field else { return Err("must be a mapping.".into()) };
    let id = match f.get("id") {
        Some(Value::String(id)) if !id.is_empty() && id.len() <= 32 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') => id.clone(),
        _ => return Err("`id` must be 1 to 32 letters, digits, `-` or `_`.".into()),
    };
    let label = match f.get("label") {
        Some(Value::String(l)) => one_line(l, "label", MAX_LABEL)?,
        _ => return Err("`label` is required.".into()),
    };
    let kind = match f.get("type") {
        None => "text",
        Some(Value::String(t)) => KINDS.into_iter().find(|k| k == t).ok_or_else(|| format!("unknown type `{t}`; use one of {}.", KINDS.join(", ")))?,
        Some(_) => return Err("`type` must be text.".into()),
    };
    let options = match f.get("options") {
        None => vec![],
        Some(Value::Array(items)) => items
            .iter()
            .map(|o| match o {
                Value::String(s) => one_line(s, "options", MAX_LABEL),
                Value::Number(n) => Ok(n.to_string()),
                _ => Err("`options` must be text.".into()),
            })
            .collect::<Result<Vec<_>, _>>()?,
        Some(_) => return Err("`options` must be a list.".into()),
    };
    match kind {
        "choice" if !(2..=4).contains(&options.len()) => return Err("a `choice` takes 2 to 4 options.".into()),
        "select" if !(1..=MAX_OPTIONS).contains(&options.len()) => return Err(format!("a `select` takes 1 to {MAX_OPTIONS} options.")),
        "text" | "text-long" | "toggle" if !options.is_empty() => return Err(format!("a `{kind}` takes no options.")),
        _ => {}
    }
    let default = match (kind, f.get("default")) {
        (_, None | Some(Value::Null)) => None,
        ("toggle", Some(Value::Bool(b))) => Some(Value::Bool(*b)),
        ("toggle", Some(_)) => return Err("a `toggle` default is true or false.".into()),
        ("choice" | "select", Some(v)) => {
            let v = match v {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => return Err("`default` must be one of the options.".into()),
            };
            if !options.contains(&v) {
                return Err("`default` must be one of the options.".into());
            }
            Some(Value::String(v))
        }
        (_, Some(Value::String(s))) => Some(Value::String(s.clone())),
        (_, Some(_)) => return Err("`default` must be text.".into()),
    };
    let required = match f.get("required") {
        None => false,
        Some(Value::Bool(b)) => *b,
        Some(_) => return Err("`required` is true or false.".into()),
    };
    Ok(FormField { id, label, kind, placeholder: text(f, "placeholder", MAX_TEXT)?, default, required, options })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn form(v: Value) -> Option<Result<SkillForm, String>> {
        parse_form(json!({ "form": v }).as_object().unwrap())
    }

    fn error(v: Value) -> String {
        form(v).unwrap().unwrap_err()
    }

    #[test]
    fn no_form_is_none() {
        assert!(parse_form(&Map::new()).is_none());
    }

    #[test]
    fn a_valid_form_keeps_its_fields_in_order() {
        let f = form(json!({
            "title": "Draft release notes", "submit": "Draft",
            "fields": [
                {"id": "version", "label": "Version", "placeholder": "3.62.0", "required": true},
                {"id": "tone", "label": "Tone", "type": "choice", "options": ["Plain", "Friendly"], "default": "Plain"},
                {"id": "for", "label": "For", "type": "select", "options": ["Users", "Developers"]},
                {"id": "notes", "label": "Notes", "type": "text-long"},
                {"id": "draft", "label": "Open as a draft", "type": "toggle", "default": true},
            ]
        }))
        .unwrap()
        .unwrap();
        assert_eq!(f.title.as_deref(), Some("Draft release notes"));
        assert_eq!(f.fields.iter().map(|f| f.kind).collect::<Vec<_>>(), ["text", "choice", "select", "text-long", "toggle"]);
        assert!(f.fields[0].required && !f.fields[1].required);
        assert_eq!(f.fields[1].default, Some(json!("Plain")));
        let wire = serde_json::to_value(&f).unwrap();
        assert_eq!(wire["fields"][0], json!({"id": "version", "label": "Version", "type": "text", "placeholder": "3.62.0", "required": true}));
    }

    #[test]
    fn each_broken_rule_is_named() {
        let field = |extra: Value| {
            let mut f = json!({"id": "a", "label": "A"});
            f.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            json!({ "fields": [f] })
        };
        assert!(error(json!("text")).contains("must be a mapping"));
        assert!(error(json!({"fields": []})).contains("at least one field"));
        let nine: Vec<Value> = (0..9).map(|i| json!({"id": format!("f{i}"), "label": "L"})).collect();
        assert!(error(json!({ "fields": nine })).contains("at most 8"));
        assert!(error(json!({"fields": [{"id": "a", "label": "A"}, {"id": "a", "label": "B"}]})).contains("used twice"));
        assert!(error(json!({"fields": [{"id": "has space", "label": "A"}]})).contains("`id`"));
        assert!(error(json!({"fields": [{"id": "a"}]})).contains("`label` is required"));
        assert!(error(field(json!({"label": "x".repeat(61)}))).contains("1 to 60"));
        assert!(error(field(json!({"type": "date"}))).contains("unknown type"));
        assert!(error(field(json!({"type": "choice", "options": ["one"]}))).contains("2 to 4"));
        assert!(error(field(json!({"type": "select"}))).contains("1 to 20"));
        assert!(error(field(json!({"options": ["x", "y"]}))).contains("takes no options"));
        assert!(error(field(json!({"type": "choice", "options": ["x", "y"], "default": "z"}))).contains("one of the options"));
        assert!(error(field(json!({"type": "toggle", "default": "yes"}))).contains("true or false"));
        assert!(error(field(json!({"required": "yes"}))).contains("`required`"));
        assert!(error(field(json!({"label": "two\nlines"}))).contains("one line"));
        assert!(error(json!({"title": 3, "fields": [{"id": "a", "label": "A"}]})).starts_with("Form ignored:"));
    }
}
