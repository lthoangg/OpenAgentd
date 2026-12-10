//! `agentd plugin check`: validate a plugin folder without installing it.

use super::render::{blank, emit, ind, inline, note, plural, sp, verdict, Tone};
use super::summary::{code_lines, load_code, summary};
use super::Ctx;
use crate::cli::PluginCheckArgs;
use anyhow::{Context, Result};
use appv3_plugin_install::tree::{tree_hash, Limits};
use appv3_plugins::load;
use std::process::ExitCode;

pub(super) fn check(args: &PluginCheckArgs) -> Result<ExitCode> {
    let ctx = Ctx::new();
    let bundle = match load(&args.folder, &ctx.data_root) {
        Ok(b) => b,
        Err(why) => {
            emit(&[blank(), verdict(Tone::Bad, "✗", &format!("Rejected: {}", inline(&why, 500))), blank()]);
            return Ok(ExitCode::FAILURE);
        }
    };
    let mut out = summary(&bundle, None);
    let scratch = tempfile::tempdir().context("create a scratch folder")?;
    let mut warnings = bundle.warnings.len();
    let mut failed = false;
    if let Some(code) = load_code(&bundle, scratch.path()) {
        out.extend(code_lines(&code));
        match &code {
            Ok(report) => warnings += report.warnings.len(),
            Err(_) => failed = true,
        }
    }
    out.push(blank());
    // What a marketplace entry lists as `sha256` (and `add --sha256` checks)
    // for this folder as it is installed.
    match tree_hash(&args.folder, &Limits::default()) {
        Ok(hash) => out.push(vec![ind(2), sp(Tone::Dim, "sha256 (marketplace)  "), sp(Tone::Plain, hash)]),
        Err(why) => out.push(note(2, Tone::Warn, "⚠", &format!("No fingerprint: {why}"))),
    }
    out.push(blank());
    out.push(match (failed, warnings) {
        (true, _) => verdict(Tone::Bad, "✗", "The plugin's code failed to load"),
        (false, 0) => verdict(Tone::Good, "✓", "Valid"),
        (false, n) => verdict(Tone::Warn, "⚠", &format!("Valid, with {}", plural(n, "warning", "warnings"))),
    });
    out.push(blank());
    emit(&out);
    Ok(if failed { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}
