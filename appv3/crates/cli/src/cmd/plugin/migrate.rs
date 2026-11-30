//! `agentd plugin migrate`: turn a single-file plugin into a plugin folder.
//!
//! The old file's code is kept unchanged as `dev.openagentd/legacy.ts`; a
//! small `plugin.ts` maps its exports (`provider`, the `plugin()` hook
//! factory) onto a folder plugin's default export. A folder plugin runs in a
//! sandbox where a single file had full access, so the permissions it is
//! likely to need are read off the code (hosts in URLs, `env.get`,
//! `subprocess.run`, `listen`) for the user to check.

use super::render::{blank, emit, exact, item, note, verdict, Tone};
use super::source::pth;
use super::Ctx;
use crate::cli::PluginMigrateArgs;
use anyhow::{bail, Context, Result};
use appv3_plugins::{PLUGIN_API, PLUGIN_SCHEMA};
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

/// The folder plugin's entry: the old file's exports as a default export.
/// A top-level `await` runs the old hook factory once, as the server did.
fn entry(legacy: &str) -> String {
    format!(
        r#"// Written by `agentd plugin migrate`. The plugin's code is unchanged in ./{legacy}.
import * as legacy from "./{legacy}";

const mod: any = legacy;
const factory = typeof mod.plugin === "function" ? mod.plugin : typeof mod.default === "function" ? mod.default : undefined;
const hooks = factory ? await factory() : undefined;

export default {{
  ...(hooks ? {{ hooks }} : {{}}),
  ...(mod.provider ? {{ provider: mod.provider }} : {{}}),
}};
"#
    )
}

/// A manifest name from a file stem: lower case, `_` and other characters
/// as `-`, no doubled or edge dashes.
fn manifest_name(stem: &str) -> String {
    let mut out = String::new();
    for c in stem.chars() {
        let c = c.to_ascii_lowercase();
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    out.trim_end_matches('-').chars().take(64).collect::<String>().trim_end_matches('-').to_string()
}

/// The string literals that follow `call(` in `code`, e.g. `env.get("X")`.
fn first_arguments(code: &str, call: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for (i, _) in code.match_indices(call) {
        let rest = code[i + call.len()..].trim_start();
        let Some(quote) = rest.chars().next().filter(|c| matches!(c, '"' | '\'' | '`')) else { continue };
        if let Some(end) = rest[1..].find(quote) {
            let value = &rest[1..1 + end];
            if !value.is_empty() && value.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')) {
                out.insert(value.to_string());
            }
        }
    }
    out
}

/// The hosts of the `http(s)://` URLs written in `code`.
fn hosts(code: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for scheme in ["https://", "http://"] {
        for (i, _) in code.match_indices(scheme) {
            let host: String = code[i + scheme.len()..].chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-')).collect();
            let host = host.trim_end_matches('.').to_ascii_lowercase();
            if host.contains('.') && !host.starts_with('.') || host == "localhost" {
                out.insert(host);
            }
        }
    }
    out
}

/// The permissions the code appears to use.
fn guess_permissions(code: &str) -> Map<String, Value> {
    let mut p = Map::new();
    let mut put = |key: &str, set: BTreeSet<String>| {
        if !set.is_empty() {
            p.insert(key.to_string(), json!(set.into_iter().collect::<Vec<_>>()));
        }
    };
    put("net", hosts(code));
    put("env", first_arguments(code, "env.get("));
    put("subprocess", first_arguments(code, "subprocess.run(").into_iter().chain(first_arguments(code, "subprocess.which(")).collect());
    if code.contains("listen(") {
        p.insert("listen".to_string(), json!(true));
    }
    p
}

/// The single-file plugin `wanted` names: a path to a file, or a file name
/// or stem in one of the plugins folders.
fn find(ctx: &Ctx, wanted: &str) -> Result<PathBuf> {
    let direct = Path::new(wanted);
    if direct.is_file() {
        return Ok(direct.to_path_buf());
    }
    let files = appv3_jsplugin::plugin_files(&ctx.dirs);
    let matches = |f: &&PathBuf| f.file_name().is_some_and(|n| n.to_string_lossy() == wanted) || f.file_stem().is_some_and(|s| s.to_string_lossy() == wanted);
    match files.iter().find(matches) {
        Some(f) => Ok(f.clone()),
        None => bail!("no single-file plugin named {}", exact(wanted)),
    }
}

pub(super) fn migrate(args: &PluginMigrateArgs) -> Result<ExitCode> {
    let ctx = Ctx::new();
    let file = find(&ctx, &args.file)?;
    let ext = file.extension().and_then(|e| e.to_str()).unwrap_or("");
    if !matches!(ext, "ts" | "js") {
        bail!("{} is not a .ts or .js plugin file", pth(&file));
    }
    let stem = file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let name = manifest_name(&stem);
    if name.is_empty() {
        bail!("cannot make a plugin name from {}", exact(&stem));
    }
    let parent = file.parent().unwrap_or(Path::new("."));
    let folder = parent.join(&name);
    if folder.exists() {
        bail!("{} already exists; move it away or rename {} first", pth(&folder), pth(&file));
    }
    let code = std::fs::read_to_string(&file).with_context(|| format!("read {}", pth(&file)))?;
    let permissions = guess_permissions(&code);
    let manifest = json!({
        "$schema": PLUGIN_SCHEMA,
        "name": name,
        "version": "0.1.0",
        "description": format!("Migrated from the single-file plugin {}.", file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()),
        "extensions": { "dev.openagentd": { "api": PLUGIN_API, "permissions": permissions } },
    });
    let legacy = format!("legacy.{ext}");

    // Written beside the target and renamed into place, so a failure leaves no half-made plugin behind.
    let staging = parent.join(format!(".agentd-migrate-{name}"));
    let _ = std::fs::remove_dir_all(&staging);
    let written = (|| -> std::io::Result<()> {
        std::fs::create_dir_all(staging.join("dev.openagentd"))?;
        std::fs::write(staging.join("plugin.json"), format!("{}\n", serde_json::to_string_pretty(&manifest).unwrap_or_default()))?;
        std::fs::write(staging.join("dev.openagentd").join(&legacy), &code)?;
        std::fs::write(staging.join("dev.openagentd/plugin.ts"), entry(&legacy))?;
        std::fs::rename(&staging, &folder)
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(e).with_context(|| format!("write {}", pth(&folder)));
    }
    let old = parent.join(format!("{}.migrated", file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
    std::fs::rename(&file, &old).with_context(|| format!("rename {}", pth(&file)))?;

    let mut out = vec![blank(), verdict(Tone::Good, "✓", &format!("Migrated {} to {}", pth(&file), pth(&folder))), blank()];
    out.push(item(Tone::Plain, format!("The old file is kept as {}; it no longer loads.", pth(&old))));
    out.push(item(Tone::Plain, format!("Check the permissions in {}: a folder plugin runs in a sandbox.", pth(&folder.join("plugin.json")))));
    if permissions.is_empty() {
        out.push(note(4, Tone::Dim, "·", "none were found in the code"));
    }
    for (key, value) in &permissions {
        let shown = match value {
            Value::Array(items) => items.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "),
            other => other.to_string(),
        };
        out.push(note(4, Tone::Dim, "·", &format!("{key}: {shown}")));
    }
    out.push(item(Tone::Plain, format!("Then run: agentd plugin check {}", pth(&folder))));
    out.push(blank());
    emit(&out);
    Ok(ExitCode::SUCCESS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_follow_the_manifest_rules() {
        assert_eq!(manifest_name("acme_hooks"), "acme-hooks");
        assert_eq!(manifest_name("My__Plugin_"), "my-plugin");
        assert_eq!(manifest_name("__"), "");
    }

    #[test]
    fn permissions_are_read_off_the_code() {
        let code = r#"fetch(`https://API.example.com/v1/${x}`); fetch("http://localhost:8080/");
            env.get('TOKEN'); env.get(name); subprocess.run("git", ["status"]); await listen({});
            const doc = "see https://docs.example.org.";"#;
        let p = Value::Object(guess_permissions(code));
        assert_eq!(p["net"], json!(["api.example.com", "docs.example.org", "localhost"]));
        assert_eq!(p["env"], json!(["TOKEN"]));
        assert_eq!(p["subprocess"], json!(["git"]));
        assert_eq!(p["listen"], json!(true));
    }
}
