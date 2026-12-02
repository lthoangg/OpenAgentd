//! Skill frontmatter: the lenient read discovery uses, the strict read
//! saving uses, and the lint Settings shows between the two.

use serde_json::{Map, Value};
use std::path::Path;
use std::sync::OnceLock;

/// Lenient frontmatter parse.
fn lenient_frontmatter(block: &str) -> Map<String, Value> {
    static KEY_RE: OnceLock<regex::Regex> = OnceLock::new();
    let key_re = KEY_RE.get_or_init(|| regex::Regex::new(r"^[A-Za-z0-9_-]+$").unwrap());
    let mut meta: Map<String, Value> = Map::new();
    let mut last: Option<String> = None;
    let fold = |meta: &mut Map<String, Value>, k: &str, line: &str| {
        let prev = meta.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
        meta.insert(k.into(), Value::String(format!("{prev} {}", line.trim()).trim().to_string()));
    };
    for raw in block.lines() {
        let line = raw.trim_end();
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        if (raw.starts_with(' ') || raw.starts_with('\t')) && last.is_some() {
            fold(&mut meta, last.as_deref().unwrap(), line);
            continue;
        }
        match line.split_once(':') {
            Some((k, v)) if key_re.is_match(k.trim()) => {
                let k = k.trim().to_string();
                let v = v.trim().trim_matches(|c| c == '\'' || c == '"').to_string();
                meta.insert(k.clone(), Value::String(v));
                last = Some(k);
            }
            _ => {
                if let Some(k) = last.clone() {
                    fold(&mut meta, &k, line);
                }
            }
        }
    }
    meta
}

/// Result of strict parsing (write/validation API).
pub enum StrictFrontmatter {
    Mapping(Map<String, Value>, String),
    NotMapping(Value, String),
    YamlError(String),
}

fn split_frontmatter(text: &str) -> Option<(String, String)> {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    // v2's pattern minus its `(.*)$` body group: that group always matches,
    // so dropping it changes neither group 1 nor the match end, but a capture
    // search no longer runs the PikeVM over the whole body (it dominated
    // `/api/skills` and per-turn skill listing).
    let re = RE.get_or_init(|| regex::Regex::new(r"(?s)\A---\s*\n(.*?)\n---\s*\n").unwrap());
    // Python `\s*` after `---` may also swallow newlines; handle the common case.
    let c = re.captures(text)?;
    Some((c[1].to_string(), text[c.get(0)?.end()..].trim().to_string()))
}

/// `text` with a leading byte-order mark dropped and a closing `---` at the
/// very end given its newline: editors write both, and either one used to
/// hide the whole frontmatter.
fn normalize_skill_text(text: &str) -> std::borrow::Cow<'_, str> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let closes_at_end = text.starts_with("---") && !text.ends_with('\n') && text.trim_end().ends_with("\n---");
    if closes_at_end {
        std::borrow::Cow::Owned(format!("{}\n", text.trim_end()))
    } else {
        std::borrow::Cow::Borrowed(text)
    }
}

/// `block` with each top-level `key: value` whose plain value holds `: `
/// double-quoted, the slip YAML rejects most often in hand-written skills
/// (`description: Ship it safely: checks, push`). Only one-line plain values
/// change, and none that starts with a flow, block or quote indicator. A
/// ` #` inside stays text, as the author meant (YAML would end the value
/// there); `None` when nothing changed.
fn quote_colon_values(block: &str) -> Option<String> {
    static LINE: OnceLock<regex::Regex> = OnceLock::new();
    let line_re = LINE.get_or_init(|| regex::Regex::new(r"^([A-Za-z0-9_-]+):[ \t]+(\S.*?)[ \t]*$").unwrap());
    let lines: Vec<&str> = block.lines().collect();
    let mut changed = false;
    let out: Vec<String> = lines
        .iter()
        .enumerate()
        .map(|(i, line)| {
            let Some(c) = line_re.captures(line) else { return line.to_string() };
            let value = &c[2];
            let continued = lines.get(i + 1).is_some_and(|next| next.starts_with([' ', '\t']) && !next.trim().is_empty());
            let indicator = value.starts_with(['[', '{', '"', '\'', '|', '>', '&', '*', '!', '#', '%', '@', '`']);
            if !value.contains(": ") || indicator || continued {
                return line.to_string();
            }
            changed = true;
            format!("{}: \"{}\"", &c[1], value.replace('\\', "\\\\").replace('"', "\\\""))
        })
        .collect();
    changed.then(|| out.join("\n"))
}

/// What a frontmatter block reads as: standard YAML, or YAML after
/// [`quote_colon_values`] (`repaired`). `Err` when neither reads.
fn load_block(block: &str) -> Result<(appv3_core::pyyaml::Py, bool), appv3_core::pyyaml::LoadError> {
    match appv3_core::pyyaml::safe_load_py(block) {
        Err(e) if e.is_yaml_error() => match quote_colon_values(block).map(|b| appv3_core::pyyaml::safe_load_py(&b)) {
            Some(Ok(p)) => Ok((p, true)),
            _ => Err(e),
        },
        other => other.map(|p| (p, false)),
    }
}

/// `_parse_frontmatter(text)` in lenient (discovery) mode. `Err` carries the
/// non-YAML exceptions v2 lets escape (`ValueError` from a bad timestamp, …).
pub fn try_parse_frontmatter(text: &str) -> Result<(Map<String, Value>, String), appv3_core::pyyaml::LoadError> {
    parse_lenient(text, None)
}

/// [`try_parse_frontmatter`] for a file: a YAML error is logged with the
/// path, once per file version (discovery re-reads every skill each turn).
pub(super) fn try_parse_frontmatter_at(text: &str, path: &Path) -> Result<(Map<String, Value>, String), appv3_core::pyyaml::LoadError> {
    parse_lenient(text, Some(path))
}

fn parse_lenient(text: &str, path: Option<&Path>) -> Result<(Map<String, Value>, String), appv3_core::pyyaml::LoadError> {
    let text = &*normalize_skill_text(text);
    let Some((block, body)) = split_frontmatter(text) else {
        return Ok((Map::new(), text.trim().to_string()));
    };
    match load_block(&block) {
        Err(e) if e.is_yaml_error() => {
            match path {
                Some(p) => {
                    if let Some(w) = warn_once(p, text, &e.to_string()) {
                        tracing::warn!("{w}");
                    }
                }
                None => tracing::warn!("skill_frontmatter_yaml_invalid_recovered error={}", e),
            }
            Ok((lenient_frontmatter(&block), body))
        }
        Err(e) => Err(e),
        Ok((p, _)) if !p.truthy() => Ok((Map::new(), body)),
        Ok((p, _)) => match p.to_json() {
            Value::Object(m) => Ok((m, body)),
            other => {
                tracing::warn!("skill_frontmatter_not_mapping type={}", appv3_core::pyjson::py_type_name(&other));
                Ok((Map::new(), body))
            }
        },
    }
}

/// The warning for `path`'s invalid frontmatter, or `None` when this exact
/// content was already reported, from this path or another (each worktree
/// of a repo holds a copy of its skills).
fn warn_once(path: &Path, text: &str, error: &str) -> Option<String> {
    use std::hash::{Hash, Hasher};
    static SEEN: OnceLock<std::sync::Mutex<std::collections::HashSet<u64>>> = OnceLock::new();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    let fresh = SEEN.get_or_init(Default::default).lock().unwrap().insert(h.finish());
    fresh.then(|| {
        format!("skill_frontmatter_yaml_invalid_recovered path={} error={} hint=quote a value that contains ': ' (description: \"…\")", path.display(), error.replace('\n', " "))
    })
}

#[cfg(test)]
fn frontmatter_warning(path: &Path, text: &str) -> Option<String> {
    let (block, _) = split_frontmatter(&normalize_skill_text(text))?;
    match load_block(&block) {
        Err(e) if e.is_yaml_error() => warn_once(path, text, &e.to_string()),
        _ => None,
    }
}

/// [`try_parse_frontmatter`] with escaping exceptions treated as no metadata.
pub fn parse_frontmatter(text: &str) -> (Map<String, Value>, String) {
    match try_parse_frontmatter(text) {
        Ok(r) => r,
        Err(_) => (Map::new(), split_frontmatter(text).map(|(_, b)| b).unwrap_or_else(|| text.trim().to_string())),
    }
}

/// `_parse_frontmatter(text, strict=True)`.
pub fn parse_frontmatter_strict(text: &str) -> StrictFrontmatter {
    let text = &*normalize_skill_text(text);
    let Some((block, body)) = split_frontmatter(text) else {
        return StrictFrontmatter::Mapping(Map::new(), text.trim().to_string());
    };
    match appv3_core::pyyaml::safe_load_py(&block) {
        Err(e) => StrictFrontmatter::YamlError(e.to_string()),
        Ok(p) if !p.truthy() => StrictFrontmatter::Mapping(Map::new(), body),
        Ok(p) => match p.to_json() {
            Value::Object(m) => StrictFrontmatter::Mapping(m, body),
            other => StrictFrontmatter::NotMapping(other, body),
        },
    }
}

/// A skill file's frontmatter, body, and lint note (see [`check_frontmatter`]).
pub type CheckedFrontmatter = (Map<String, Value>, String, Option<String>);

/// What Settings reports for a skill file: its frontmatter and body, plus a
/// lint note when the file reads only after [`quote_colon_values`] (the agent
/// uses it either way). `Err` is the message for a file nothing reads.
/// Saving still goes through [`parse_frontmatter_strict`], so new and edited
/// skills stay standard YAML.
pub fn check_frontmatter(text: &str) -> Result<CheckedFrontmatter, String> {
    let error = match parse_frontmatter_strict(text) {
        StrictFrontmatter::Mapping(m, body) => return Ok((m, body, None)),
        StrictFrontmatter::NotMapping(..) => return Err("Frontmatter must be a YAML mapping.".into()),
        StrictFrontmatter::YamlError(e) => e,
    };
    let text = normalize_skill_text(text);
    let repaired = split_frontmatter(&text).and_then(|(block, body)| Some((load_block(&block).ok()?, body)));
    match repaired {
        Some(((p, true), body)) => match p.to_json() {
            Value::Object(m) => Ok((m, body, Some("Not standard YAML: quote values that contain ': ' (description: \"…\"). The agent reads it as is.".into()))),
            _ => Err("Frontmatter must be a YAML mapping.".into()),
        },
        _ => Err(format!("Invalid frontmatter: {error}")),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Edge cases for the `---` frontmatter splitters: backtracking inside
    /// whitespace runs, CRLF, missing closers, trailing text, empty blocks.
    pub(crate) const FRONTMATTER_CASES: &[&str] = &[
        "---\nname: a\n---\nbody\n",
        "---\nname: a\n---\n",
        "---\n\n---\nbody",
        "---\n---\nbody",
        "---  \n \n name: a\n---  \n\n  body  \n",
        "---\nname: a\n---\t\n\t\nbody\n---\nmore\n",
        "---\r\nname: a\r\n---\r\nbody\r\n",
        "--- \nx: 1\n--- trailing\n---\nbody",
        "no frontmatter\n",
        "  ---\nname: a\n---\nbody",
        "---\nname: a\n",
        "---\n",
        "",
        "---\na: |\n  ---\n  x\n---\n\n\nbody\n\n",
    ];

    #[test]
    fn split_frontmatter_matches_v2_regex() {
        let oracle = regex::Regex::new(r"(?s)\A---\s*\n(.*?)\n---\s*\n(.*)\z").unwrap();
        let big = format!("---\nname: a\ndescription: d\n---\n{}", "line of body text\n".repeat(20_000));
        for text in FRONTMATTER_CASES.iter().copied().chain([big.as_str()]) {
            let want = oracle.captures(text).map(|c| (c[1].to_string(), c[2].trim().to_string()));
            assert_eq!(split_frontmatter(text), want, "{text:?}");
        }
    }

    #[test]
    fn lenient_and_strict_frontmatter() {
        let t = "---\nname: x\ndescription: Renders clips. Typical jobs: teaser\n---\nbody\n";
        let (m, b) = parse_frontmatter(t);
        assert_eq!(m["description"], "Renders clips. Typical jobs: teaser");
        assert_eq!(b, "body");
        assert!(matches!(parse_frontmatter_strict(t), StrictFrontmatter::YamlError(_)));
        let (m, b) = parse_frontmatter("no fm\n");
        assert!(m.is_empty());
        assert_eq!(b, "no fm");
    }

    /// Discovery runs every turn; a broken skill file is reported once per
    /// version, with its path so the user can fix it.
    #[test]
    fn invalid_frontmatter_is_reported_once_per_file_version() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("SKILL.md");
        let broken = "---\nname: x\ndescription: Check prod in one pass: health, stats\ntags: [a: b\n---\nbody\n";
        assert_eq!(frontmatter_warning(&path, broken).as_deref().map(|w| w.contains(&path.display().to_string())), Some(true));
        assert_eq!(frontmatter_warning(&path, broken), None, "the same version is reported once");
        let copy = d.path().join("worktree").join("SKILL.md");
        assert_eq!(frontmatter_warning(&copy, broken), None, "a worktree's copy of the same file is not reported again");
        let edited = broken.replace("stats", "usage stats");
        assert!(frontmatter_warning(&path, &edited).is_some(), "an edit that is still broken is reported again");
        assert_eq!(frontmatter_warning(&path, "---\nname: x\ndescription: fine\n---\nbody\n"), None);
    }

    /// The most common hand-written slip: an unquoted value holding `: `
    /// (gatherplay's `deploy` skill). It reads exactly as if quoted, other
    /// keys keep their YAML types, and nothing is reported.
    #[test]
    fn an_unquoted_colon_in_a_value_reads_exactly_and_quietly() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("SKILL.md");
        // gatherplay's `deploy` description, verbatim.
        let description = "Ship the current main to gatherplay.games safely: local checks, commit, push, wait for CI and CD, check that nobody is mid-game, upgrade the host, verify, then bring the Discord community along (new game tags, #games, server icon, announcements). Use when the user says \"deploy\", \"deploy lại\", \"commit và deploy\", \"đẩy lên prod\", \"ship it\", \"release to prod\", or asks to put a change live.";
        let text = format!("---\nname: deploy\ndescription: {description}\nallowed-tools: [shell, read]\ndisable-model-invocation: false\n---\n# deploy\n");
        let text = text.as_str();
        let (meta, body) = parse_lenient(text, Some(&path)).unwrap();
        assert_eq!(meta["description"], description);
        assert_eq!(meta["allowed-tools"], serde_json::json!(["shell", "read"]));
        assert_eq!(meta["disable-model-invocation"], Value::Bool(false));
        assert_eq!(body, "# deploy");
        assert_eq!(frontmatter_warning(&path, text), None, "a repaired file is not reported");
        assert!(matches!(parse_frontmatter_strict(text), StrictFrontmatter::YamlError(_)), "saving still requires standard YAML");
    }

    /// A byte-order mark, or a closing `---` with no newline after it, used to
    /// hide the whole frontmatter (no name, no description).
    #[test]
    fn a_bom_or_a_closing_fence_at_the_end_keeps_the_frontmatter() {
        let (meta, body) = parse_frontmatter("\u{feff}---\nname: a\ndescription: d\n---\nbody\n");
        assert_eq!((meta["name"].as_str(), body.as_str()), (Some("a"), "body"));
        let (meta, body) = parse_frontmatter("---\nname: a\ndescription: d\n---");
        assert_eq!((meta["description"].as_str(), body.as_str()), (Some("d"), ""));
        assert!(matches!(parse_frontmatter_strict("\u{feff}---\nname: a\n---\nbody"), StrictFrontmatter::Mapping(m, _) if m["name"] == "a"));
    }

    /// Settings lists a repairable skill as valid, with a lint note; a skill
    /// that no repair reads is still an error.
    #[test]
    fn checked_frontmatter_lints_a_repairable_skill_and_rejects_a_broken_one() {
        let ok = check_frontmatter("---\nname: x\ndescription: One pass: health, stats\n---\nbody\n").unwrap();
        assert_eq!(ok.0["description"], "One pass: health, stats");
        assert!(ok.2.as_deref().is_some_and(|w| w.contains("quote")), "{:?}", ok.2);
        let clean = check_frontmatter("---\nname: x\ndescription: fine\n---\nbody\n").unwrap();
        assert_eq!(clean.2, None);
        assert!(check_frontmatter("---\nname: x\ntags: [a: b\n---\nbody\n").is_err());
    }
}
