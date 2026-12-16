//! `agentd plugin update`: move marketplace plugins to their newest
//! reviewed pin.
//!
//! Only plugins with a marketplace record in `plugin-installs.json` update;
//! a folder, a link or a git URL the user gave is never touched. The new
//! pin is fetched, fingerprinted and loaded beside the installed copy before
//! anything moves. When it asks for nothing new ([`new_asks`]) it installs;
//! otherwise it needs `--yes` or a person's OK, and `--auto` (the server's
//! daily run) records it as pending instead. The installed copy is kept as
//! (`plugin_installs::backup_of`) and put back when the new one does not
//! load. `--auto` does not try again a pin that was put back; a newer one
//! is tried. `--rev` installs only the commit the user approved: when the
//! marketplace has moved on it records the new asks as pending instead and
//! exits 3. The whole run holds `plugin_installs::lock`.

use super::prompt::{ask, Consent};
use super::reload::{reload_server, Change};
use super::render::{blank, emit, exact, ind, inline, note, sp, verdict, Tone};
use super::source::{check_links, pth, stage_source, Source};
use super::summary::load_code;
use super::{installed, Ctx};
use crate::cli::PluginUpdateArgs;
use anyhow::{anyhow, bail, Context, Result};
use appv3_api::marketplace::plugins::PluginEntry;
use appv3_core::plugin_installs::{self, Install, Pending};
use appv3_plugin_install::tree::{tree_hash, Limits};
use appv3_plugins::{load, new_asks};
use std::path::Path;
use std::process::ExitCode;

const STAGING_PREFIX: &str = ".agentd-update-";

#[derive(Debug, PartialEq, Eq)]
enum Outcome {
    Current,
    Updated,
    /// Asks for more: left waiting for an OK.
    Waiting,
    Cancelled,
    Failed,
    /// `--rev` named a commit the marketplace no longer lists.
    Moved,
}

pub(super) fn update(args: &PluginUpdateArgs) -> Result<ExitCode> {
    let ctx = Ctx::new();
    let _lock = plugin_installs::lock(&ctx.config_dir).context("wait for other plugin changes to finish")?;
    let records = plugin_installs::load(&ctx.config_dir)?;
    let names: Vec<String> = match &args.name {
        Some(name) => match records.plugins.get(name) {
            Some(r) if r.marketplace => vec![name.clone()],
            _ => bail!("{} was not installed from the marketplace, so it is not updated here; remove it and add it again to change its version", exact(name)),
        },
        None => records.plugins.iter().filter(|(_, r)| r.marketplace).map(|(n, _)| n.clone()).collect(),
    };
    if names.is_empty() {
        println!("\n  No marketplace plugins are installed.\n");
        return Ok(ExitCode::SUCCESS);
    }
    if appv3_api::marketplace::base().is_none() {
        bail!("the marketplace is off (OPENAGENTD_MARKETPLACE=off), so there is nothing to update from");
    }
    let (entries, source) = crate::client::block_on(appv3_api::marketplace::plugins::load(true));
    if source == "none" {
        bail!("Couldn't reach the marketplace, and there is no saved copy of it");
    }
    let mut code = ExitCode::SUCCESS;
    for name in names {
        let record = records.plugins[&name].clone();
        let shown = exact(&name);
        let Some(entry) = entries.iter().find(|e| e.id == name) else {
            emit(&[vec![ind(2), sp(Tone::Dim, format!("{shown} is no longer listed in the marketplace; kept as it is."))]]);
            continue;
        };
        let outcome = update_one(&ctx, &name, &record, entry, args).unwrap_or_else(|e| {
            emit(&[verdict(Tone::Bad, "✗", &format!("{shown}: {}", inline(&format!("{e:#}"), 400)))]);
            Outcome::Failed
        });
        match outcome {
            Outcome::Failed | Outcome::Cancelled => code = ExitCode::FAILURE,
            Outcome::Moved => code = ExitCode::from(3),
            Outcome::Waiting if !args.auto && code == ExitCode::SUCCESS => code = ExitCode::from(2),
            _ => {}
        }
    }
    println!();
    Ok(code)
}

fn update_one(ctx: &Ctx, name: &str, record: &Install, entry: &PluginEntry, args: &PluginUpdateArgs) -> Result<Outcome> {
    let shown = exact(name);
    if entry.rev == record.rev && entry.sha256 == record.sha256 {
        if record.pending.is_some() {
            plugin_installs::update(&ctx.config_dir, |all| all.plugins.get_mut(name).map(|r| r.pending = None))?;
        }
        emit(&[verdict(Tone::Good, "✓", &format!("{shown} is up to date"))]);
        return Ok(Outcome::Current);
    }
    if args.auto && record.rolled_back.as_deref() == Some(entry.rev.as_str()) {
        emit(&[vec![ind(2), sp(Tone::Dim, format!("{shown}'s newest version did not load and was put back; waiting for a newer one."))]]);
        return Ok(Outcome::Current);
    }
    let moved = args.rev.as_deref().is_some_and(|rev| rev != entry.rev);
    let items = installed(&ctx.dirs, &ctx.data_root);
    let found: Vec<_> = items.iter().filter(|i| i.matches(name)).collect();
    let [target] = found.as_slice() else {
        bail!("{} installed copies found; expected one", found.len());
    };
    if std::fs::symlink_metadata(&target.folder)?.file_type().is_symlink() {
        emit(&[vec![ind(2), sp(Tone::Dim, format!("{shown} is a link to a folder of yours; it is not updated."))]]);
        return Ok(Outcome::Current);
    }
    let parent = target.folder.parent().context("the plugin folder has no parent")?;
    let staging = tempfile::Builder::new().prefix(STAGING_PREFIX).tempdir_in(parent).context("create a staging folder")?;
    let stage = dunce::canonicalize(staging.path()).context("open the staging folder")?;
    let root = stage_source(&Source::Git(entry.source.clone()), entry.path.as_deref().map(Path::new), Some(&entry.rev), &stage)?;
    check_links(&root)?;
    let got = tree_hash(&root, &Limits::default()).map_err(|why| anyhow!("cannot fingerprint the new version: {why}"))?;
    if got != entry.sha256 {
        bail!("the new version's files do not match the marketplace's fingerprint; kept the installed one");
    }
    let new = load(&root, &ctx.data_root).map_err(|why| anyhow!("the new version was rejected: {}", inline(&why, 400)))?;
    if new.name != name {
        bail!("the marketplace entry now installs a plugin named {}; kept the installed one", exact(&new.name));
    }
    let scratch = tempfile::tempdir().context("create a scratch folder")?;
    if let Some(Err(why)) = load_code(&new, scratch.path()) {
        bail!("the new version's code does not load ({}); kept the installed one", inline(&why, 300));
    }
    let asks = match &target.bundle {
        Ok(old) => new_asks(old, &new, got != record.sha256),
        Err(_) => vec!["everything it asks for (the installed copy does not load, so nothing can be compared)".to_string()],
    };
    if moved {
        let pending = (!asks.is_empty()).then(|| Pending { rev: entry.rev.clone(), asks });
        plugin_installs::update(&ctx.config_dir, |all| all.plugins.get_mut(name).map(|r| r.pending = pending))?;
        emit(&[verdict(Tone::Warn, "⚠", &format!("{shown}: the marketplace has a newer version than the one you approved; nothing was installed. Check what it asks for again."))]);
        return Ok(Outcome::Moved);
    }
    if !asks.is_empty() {
        let mut out = vec![blank(), vec![ind(2), sp(Tone::Plain, "A new version of "), sp(Tone::Bold, shown.clone()), sp(Tone::Plain, " asks for more:")]];
        out.extend(asks.iter().map(|a| note(4, Tone::Warn, "+", &inline(a, 200))));
        emit(&out);
        let consent = if args.auto { Consent::NeedsFlag } else { ask(args.yes, &format!("Update {shown}?"))? };
        match consent {
            Consent::Yes => {}
            Consent::No => {
                println!("\n  Kept the installed version.");
                return Ok(Outcome::Cancelled);
            }
            Consent::NeedsFlag => {
                let pending = Pending { rev: entry.rev.clone(), asks };
                plugin_installs::update(&ctx.config_dir, |all| all.plugins.get_mut(name).map(|r| r.pending = Some(pending)))?;
                emit(&[vec![ind(2), sp(Tone::Dim, format!("Waiting for your OK: run agentd plugin update {shown} --yes, or update it in Settings → Plugins."))]]);
                return Ok(Outcome::Waiting);
            }
        }
    }

    swap(&target.folder, &root, &plugin_installs::backup_of(&target.folder))?;
    plugin_installs::update(&ctx.config_dir, |all| {
        if let Some(r) = all.plugins.get_mut(name) {
            r.previous_rev = Some(std::mem::replace(&mut r.rev, entry.rev.clone()));
            r.previous_sha256 = Some(std::mem::replace(&mut r.sha256, entry.sha256.clone()));
            r.rolled_back = None;
            r.updated_at = Some(plugin_installs::now());
            r.auto_updated = args.auto;
            r.pending = None;
        }
    })?;
    let (lines, loads) = reload_server(name, Change::Updated);
    if !loads {
        emit(&lines);
        plugin_installs::roll_back(&ctx.config_dir, name, &target.folder)?;
        reload_server(name, Change::Updated);
        bail!("the new version did not load; put the previous one back");
    }
    emit(&[verdict(Tone::Good, "✓", &format!("Updated {shown} to {}", &entry.rev[..12]))]);
    emit(&lines);
    Ok(Outcome::Updated)
}

/// Moves the installed folder to `backup` (replacing an older backup) and
/// the new one into its place; on failure the installed one is put back.
fn swap(folder: &Path, new: &Path, backup: &Path) -> Result<()> {
    if std::fs::symlink_metadata(backup).is_ok() {
        std::fs::remove_dir_all(backup).with_context(|| format!("remove the old backup {}", pth(backup)))?;
    }
    std::fs::rename(folder, backup).with_context(|| format!("move {} aside", pth(folder)))?;
    if let Err(e) = std::fs::rename(new, folder) {
        std::fs::rename(backup, folder).with_context(|| format!("put {} back", pth(folder)))?;
        return Err(e).with_context(|| format!("move the new version into {}", pth(folder)));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_swap_keeps_a_backup_and_a_failed_one_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let (folder, new, backup) = (dir.path().join("p"), dir.path().join("new"), dir.path().join(".agentd-backup-p"));
        for (d, f) in [(&folder, "old.txt"), (&new, "new.txt"), (&backup, "older.txt")] {
            std::fs::create_dir_all(d).unwrap();
            std::fs::write(d.join(f), "x").unwrap();
        }
        swap(&folder, &new, &backup).unwrap();
        assert!(folder.join("new.txt").exists() && backup.join("old.txt").exists() && !backup.join("older.txt").exists());
        assert!(swap(&folder, &dir.path().join("missing"), &backup).is_err());
        assert!(folder.join("new.txt").exists(), "a failed swap leaves the installed copy in place");
    }
}
