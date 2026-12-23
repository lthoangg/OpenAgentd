//! Self-update from GitHub release archives (`agentd upgrade` when the
//! binary was not installed by Homebrew).
//!
//! The app is not published to PyPI: a uv/pipx/pip install would get the
//! old Python package instead. This downloads
//! `openagentd-<version>-<target>.<tar.gz|zip>` plus its `.sha256` (the
//! contract written by `.github/workflows/release.yml`), verifies it, and
//! swaps every executable in the archive into the running binary's
//! directory by rename. The archive name keeps the project name; inside are
//! `agentd` and the `openagentd` compatibility alias.
//!
//! In two parts, so a server is down only for the swap: [`prepare`] does all
//! that can fail or take long and changes nothing that is installed, then
//! [`Staged::install`] swaps. The old programs stay beside the new ones until
//! [`Installed::finish`], so a release that does not start can be undone.

use anyhow::{anyhow, bail, Context, Result};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub use appv3_core::release::{archive_name, is_newer, releases_base, target_triple};

/// `<hex>  <name>` (sha256sum format) → verified or an error.
pub fn verify_sha256(bytes: &[u8], sha_file: &str) -> Result<()> {
    let expected = sha_file.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
    let actual: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
    if expected.len() != 64 || expected != actual {
        bail!("checksum mismatch (expected {expected:?}, got {actual})");
    }
    Ok(())
}

/// Unpack the archive into `dest` and return the executables at its root.
pub fn extract(archive: &Path, dest: &Path) -> Result<Vec<PathBuf>> {
    std::fs::create_dir_all(dest)?;
    let name = archive.to_string_lossy();
    if name.ends_with(".tar.gz") {
        let file = std::fs::File::open(archive)?;
        tar::Archive::new(flate2::read::GzDecoder::new(file)).unpack(dest).context("unpack tar.gz")?;
    } else if name.ends_with(".zip") {
        // bsdtar ships with Windows 10+ and reads zip archives.
        let tar = std::env::var_os("SystemRoot").map(|r| PathBuf::from(r).join("System32").join("tar.exe")).filter(|p| p.is_file()).unwrap_or_else(|| PathBuf::from("tar"));
        let status = std::process::Command::new(tar).arg("-xf").arg(archive).arg("-C").arg(dest).status().context("run tar to unpack the zip")?;
        if !status.success() {
            bail!("tar could not unpack {name}");
        }
    } else {
        bail!("unknown archive type: {name}");
    }
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dest)? {
        let path = entry?.path();
        // Dotfiles are never binaries; macOS tar adds `._name` AppleDouble
        // entries for files with extended attributes.
        let hidden = path.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.'));
        if !hidden && path.is_file() && is_executable(&path) {
            out.push(path);
        }
    }
    out.sort();
    if !out.iter().any(|p| p.file_stem().is_some_and(|s| s == "agentd")) {
        bail!("the archive does not contain the agentd binary");
    }
    Ok(out)
}

#[cfg(unix)]
fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    p.metadata().is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
fn is_executable(p: &Path) -> bool {
    p.extension().is_some_and(|e| e.eq_ignore_ascii_case("exe"))
}

/// The programs a swap replaced, until [`finish`](Self::finish) deletes the
/// old copies (`<name>.old`).
#[derive(Debug)]
pub struct Installed {
    /// `(program, its old copy)`; no old copy for one that is new.
    programs: Vec<(PathBuf, Option<PathBuf>)>,
}

/// Where a program that was taken out again waits (see [`Installed::undo`]).
fn failed_path(dest: &Path) -> PathBuf {
    sibling(dest, ".failed")
}

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

impl Installed {
    /// Put every old program back. The new ones are kept aside for
    /// [`redo`](Self::redo).
    pub fn undo(&self) -> Result<()> {
        for (dest, old) in &self.programs {
            let _ = std::fs::remove_file(failed_path(dest));
            std::fs::rename(dest, failed_path(dest)).with_context(|| format!("move {} aside", dest.display()))?;
            if let Some(old) = old {
                std::fs::rename(old, dest).with_context(|| format!("put {} back", dest.display()))?;
            }
        }
        Ok(())
    }

    /// Install the new programs again after [`undo`](Self::undo).
    pub fn redo(&self) -> Result<()> {
        for (dest, old) in &self.programs {
            if let Some(old) = old {
                std::fs::rename(dest, old).with_context(|| format!("move {} aside", dest.display()))?;
            }
            std::fs::rename(failed_path(dest), dest).with_context(|| format!("replace {}", dest.display()))?;
        }
        Ok(())
    }

    /// Delete the copies not in use. On Windows the old program is the one
    /// running this: it stays for [`cleanup_old`].
    pub fn finish(self) {
        for (dest, old) in &self.programs {
            let _ = std::fs::remove_file(failed_path(dest));
            if let Some(old) = old {
                let _ = std::fs::remove_file(old);
            }
        }
    }
}

/// Swap each file into `dir` by rename, all or none. The old programs are
/// renamed to `<name>.old`: a running `.exe` cannot be replaced on Windows
/// but can be renamed, and everywhere they are the way back.
pub fn install_into(dir: &Path, files: &[PathBuf]) -> Result<Installed> {
    swap(dir, files, &|from, to| std::fs::rename(from, to))
}

/// [`install_into`] with the rename it uses as a parameter.
fn swap(dir: &Path, files: &[PathBuf], rename: &dyn Fn(&Path, &Path) -> std::io::Result<()>) -> Result<Installed> {
    // Everything new is written beside its target first: a file that cannot
    // be, changes nothing.
    let mut staged: Vec<(PathBuf, PathBuf)> = vec![];
    let unstage = |staged: &[(PathBuf, PathBuf)]| staged.iter().for_each(|(tmp, _)| drop(std::fs::remove_file(tmp)));
    for src in files {
        let name = src.file_name().ok_or_else(|| anyhow!("bad file name"))?;
        let dest = dir.join(name);
        let tmp = dir.join(format!(".{}.new.{}", name.to_string_lossy(), std::process::id()));
        let written = std::fs::copy(src, &tmp).with_context(|| format!("write {} (is the directory writable? reinstall with the installer to change it)", tmp.display()));
        if let Err(e) = written {
            unstage(&staged);
            return Err(e);
        }
        staged.push((tmp.clone(), dest));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Err(e) = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755)) {
                unstage(&staged);
                return Err(e.into());
            }
        }
    }
    // Each target is moved aside, then replaced. Any failure puts back every
    // one already moved.
    let mut programs: Vec<(PathBuf, Option<PathBuf>)> = vec![];
    let mut placed: Vec<PathBuf> = vec![];
    for (tmp, dest) in &staged {
        let step = (|| -> Result<()> {
            let old = sibling(dest, ".old");
            if dest.exists() {
                let _ = std::fs::remove_file(&old);
                rename(dest, &old).with_context(|| format!("move {} aside", dest.display()))?;
                programs.push((dest.clone(), Some(old)));
            } else {
                programs.push((dest.clone(), None));
            }
            rename(tmp, dest).with_context(|| format!("replace {}", dest.display()))?;
            placed.push(dest.clone());
            Ok(())
        })();
        if let Err(e) = step {
            for dest in &placed {
                let _ = std::fs::remove_file(dest);
            }
            for (dest, old) in programs.iter().rev() {
                if let Some(old) = old {
                    let _ = std::fs::rename(old, dest);
                }
            }
            unstage(&staged);
            return Err(e);
        }
    }
    Ok(Installed { programs })
}

/// Remove `<exe>.old` copies left by a previous Windows update.
pub fn cleanup_old(dir: &Path) {
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.to_string_lossy().ends_with(".exe.old") {
                let _ = std::fs::remove_file(p);
            }
        }
    }
}

/// A release downloaded, verified and unpacked beside the installed one.
/// Dropping it deletes the unpacked files.
#[derive(Debug)]
pub struct Staged {
    pub to: String,
    install_dir: PathBuf,
    work: PathBuf,
    files: Vec<PathBuf>,
}

impl Staged {
    pub fn install(&self) -> Result<Installed> {
        install_into(&self.install_dir, &self.files)
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.work);
    }
}

#[derive(Debug)]
pub enum Prepared {
    UpToDate,
    Ready(Staged),
}

/// The newest release in the feed at `base`.
pub async fn latest_version(client: &reqwest::Client, base: &str) -> Result<String> {
    let resp = client.get(format!("{base}/latest")).send().await.context("resolve the latest release")?.error_for_status()?;
    let path = resp.url().path().to_string();
    appv3_core::release::version_from_tag_url(&path).ok_or_else(|| anyhow!("unexpected latest release URL: {path:?}"))
}

/// The newest release, looked up for a message: `None` when the feed did not
/// answer within `timeout`.
pub fn latest_version_within(timeout: std::time::Duration) -> Option<String> {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().ok()?;
    let latest = rt.block_on(async {
        let client = reqwest::Client::builder().user_agent(format!("openagentd/{}", appv3_core::VERSION)).timeout(timeout).build().ok()?;
        latest_version(&client, &appv3_core::release::releases_base()).await.ok()
    });
    // A name lookup still running would hold the runtime's drop past `timeout`.
    rt.shutdown_background();
    latest
}

async fn fetch(client: &reqwest::Client, url: &str) -> Result<Vec<u8>> {
    let resp = client.get(url).send().await.with_context(|| format!("download {url}"))?.error_for_status().with_context(|| format!("download {url}"))?;
    Ok(resp.bytes().await?.to_vec())
}

/// Get the newest release in `base` ready for `install_dir` when it is newer
/// than `current`: downloaded, checked against its checksum, unpacked, and
/// run once. Installs nothing. `found` is told the version before the download.
pub async fn prepare(base: &str, current: &str, install_dir: &Path, found: impl FnOnce(&str)) -> Result<Prepared> {
    let target = target_triple();
    if target == "unsupported" {
        bail!("no prebuilt agentd release for this platform");
    }
    let client = appv3_providers::http::client_builder().user_agent(format!("openagentd/{current}")).build()?;
    let latest = latest_version(&client, base).await?;
    if !is_newer(&latest, current) {
        return Ok(Prepared::UpToDate);
    }
    found(&latest);
    let name = archive_name(&latest, target);
    let url = format!("{base}/download/v{latest}/{name}");
    let bytes = fetch(&client, &url).await?;
    let sha = fetch(&client, &format!("{url}.sha256")).await?;
    verify_sha256(&bytes, &String::from_utf8_lossy(&sha)).with_context(|| format!("verify {name}"))?;

    let mut staged = Staged { to: latest, install_dir: install_dir.to_path_buf(), work: tempdir_in(install_dir)?, files: vec![] };
    let archive = staged.work.join(&name);
    std::fs::write(&archive, &bytes)?;
    staged.files = extract(&archive, &staged.work.join("stage"))?;
    for file in staged.files.iter().filter(|f| f.file_stem().is_some_and(|s| s == "agentd")) {
        runs_here(file)?;
    }
    Ok(Prepared::Ready(staged))
}

/// The new program starts on this machine (its C library is new enough, the
/// system lets it run), as the installers check too.
fn runs_here(program: &Path) -> Result<()> {
    let out = appv3_core::proctree::hide_window_std(&mut std::process::Command::new(program))
        .arg("--version")
        .stdin(std::process::Stdio::null())
        .output()
        .context("the new agentd does not run on this machine")?;
    if !out.status.success() {
        bail!("the new agentd does not run on this machine: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(())
}

/// A scratch dir beside the binary, so the final rename stays on one
/// filesystem; falls back to the system temp dir.
fn tempdir_in(dir: &Path) -> Result<PathBuf> {
    let name = format!(".openagentd-update-{}", std::process::id());
    for base in [dir.to_path_buf(), std::env::temp_dir()] {
        let p = base.join(&name);
        if std::fs::create_dir_all(&p).is_ok() {
            return Ok(p);
        }
    }
    bail!("could not create a temporary directory")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sha_hex(bytes: &[u8]) -> String {
        Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn checksum_must_match() {
        let good = format!("{}  a.tar.gz\n", sha_hex(b"data"));
        assert!(verify_sha256(b"data", &good).is_ok());
        assert!(verify_sha256(b"tampered", &good).is_err());
        assert!(verify_sha256(b"data", "").is_err());
    }

    #[cfg(unix)]
    fn put(dir: &Path, name: &str, body: &str) -> PathBuf {
        let p = dir.join(name);
        std::fs::write(&p, body).unwrap();
        p
    }

    /// Replacing two programs either replaces both or leaves both as they were,
    /// with no program missing, whichever step fails.
    #[cfg(unix)]
    #[test]
    fn an_update_that_fails_part_way_leaves_every_program_as_it_was() {
        {
            for fail_on in 1..=4 {
                let d = tempfile::tempdir().unwrap();
                let (install, new) = (d.path().join("bin"), d.path().join("new"));
                std::fs::create_dir_all(&install).unwrap();
                std::fs::create_dir_all(&new).unwrap();
                put(&install, "agentd", "old agentd");
                put(&install, "openagentd", "old openagentd");
                let files = vec![put(&new, "agentd", "new agentd"), put(&new, "openagentd", "new openagentd")];
                // Two renames per program: aside, then in. Fail the nth.
                let calls = std::cell::Cell::new(0);
                let rename = |from: &Path, to: &Path| {
                    calls.set(calls.get() + 1);
                    if calls.get() == fail_on {
                        return Err(std::io::Error::other("injected"));
                    }
                    std::fs::rename(from, to)
                };
                assert!(swap(&install, &files, &rename).is_err(), "step {fail_on}");
                assert_eq!(std::fs::read_to_string(install.join("agentd")).unwrap(), "old agentd", "step {fail_on}");
                assert_eq!(std::fs::read_to_string(install.join("openagentd")).unwrap(), "old openagentd", "step {fail_on}");
                let leftovers: Vec<String> = std::fs::read_dir(&install)
                    .unwrap()
                    .flatten()
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .filter(|n| n.contains(".new.") || n.ends_with(".old"))
                    .collect();
                assert!(leftovers.is_empty(), "{leftovers:?}");
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_complete_update_can_be_undone_and_redone_until_it_is_finished() {
        let d = tempfile::tempdir().unwrap();
        let (install, new) = (d.path().join("bin"), d.path().join("new"));
        std::fs::create_dir_all(&install).unwrap();
        std::fs::create_dir_all(&new).unwrap();
        put(&install, "agentd", "old");
        let files = vec![put(&new, "agentd", "new"), put(&new, "extra", "extra")];
        let read = |n: &str| std::fs::read_to_string(install.join(n)).ok();

        let installed = install_into(&install, &files).unwrap();
        assert_eq!((read("agentd").as_deref(), read("extra").as_deref()), (Some("new"), Some("extra")));
        installed.undo().unwrap();
        assert_eq!((read("agentd").as_deref(), read("extra")), (Some("old"), None));
        installed.redo().unwrap();
        assert_eq!((read("agentd").as_deref(), read("extra").as_deref()), (Some("new"), Some("extra")));
        installed.undo().unwrap();
        installed.finish();
        let left: Vec<_> = std::fs::read_dir(&install).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(left, ["agentd"], "no copies left behind");
        assert_eq!(read("agentd").as_deref(), Some("old"));
    }

    /// A `.tar.gz` holding executables named `names` (each a shell script
    /// printing `body`) plus a non-executable LICENSE.
    #[cfg(unix)]
    fn fake_archive(names: &[&str], body: &str) -> Vec<u8> {
        let mut builder = tar::Builder::new(flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast()));
        let executables = names.iter().map(|n| (*n, 0o755, format!("#!/bin/sh\necho {body}\n")));
        // Plus an AppleDouble entry, as macOS tar writes for files with xattrs.
        let extras = [("LICENSE", 0o644, "license".to_string()), ("._agentd", 0o755, "appledouble".to_string())];
        for (name, mode, data) in executables.chain(extras) {
            let mut h = tar::Header::new_gnu();
            h.set_size(data.len() as u64);
            h.set_mode(mode);
            h.set_cksum();
            builder.append_data(&mut h, name, data.as_bytes()).unwrap();
        }
        builder.into_inner().unwrap().finish().unwrap()
    }

    /// Serve `/latest` → `/tag/v<latest>` and the archive + `.sha256` under
    /// `/download/v<latest>/`, like GitHub.
    #[cfg(unix)]
    async fn fake_releases(latest: &'static str, archive: Vec<u8>, sha: String) -> String {
        // Plain HTTP: the client need not read the system's roots (seconds on macOS).
        appv3_providers::http::skip_system_roots_for_tests();
        use axum::{extract::Path as P, response::Redirect, routing::get, Router};
        let name = archive_name(latest, target_triple());
        let app = Router::new()
            .route("/latest", get(move || async move { Redirect::temporary(&format!("/tag/v{latest}")) }))
            .route("/tag/{tag}", get(|| async { "release page" }))
            .route(
                "/download/{tag}/{file}",
                get(move |P((_tag, file)): P<(String, String)>| {
                    let (archive, sha, name) = (archive.clone(), sha.clone(), name.clone());
                    async move {
                        if file == name {
                            Ok(archive)
                        } else if file == format!("{name}.sha256") {
                            Ok(sha.into_bytes())
                        } else {
                            Err(axum::http::StatusCode::NOT_FOUND)
                        }
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{addr}")
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn update_replaces_every_binary_from_a_verified_archive() {
        let archive = fake_archive(&["agentd", "openagentd"], "new");
        let sha = format!("{}  x\n", sha_hex(&archive));
        let base = fake_releases("3.1.0", archive, sha).await;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("agentd"), "old").unwrap();

        let Prepared::Ready(staged) = prepare(&base, "3.0.0", dir.path(), |_| {}).await.unwrap() else { panic!("3.1.0 is newer") };
        assert_eq!(staged.to, "3.1.0");
        assert_eq!(std::fs::read_to_string(dir.path().join("agentd")).unwrap(), "old", "preparing installs nothing");
        staged.install().unwrap().finish();
        drop(staged);
        assert!(std::fs::read_to_string(dir.path().join("agentd")).unwrap().contains("echo new"));
        assert!(dir.path().join("openagentd").is_file(), "the compatibility alias is installed too");
        assert!(!dir.path().join("LICENSE").exists(), "only executables are installed");
        assert!(!dir.path().join("._agentd").exists(), "AppleDouble entries are skipped");
        let leftovers: Vec<_> = std::fs::read_dir(dir.path()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with('.')).collect();
        assert!(leftovers.is_empty(), "no scratch files left behind");

        assert!(matches!(prepare(&base, "3.1.0", dir.path(), |_| {}).await.unwrap(), Prepared::UpToDate));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn update_refuses_a_tampered_archive() {
        let archive = fake_archive(&["agentd"], "evil");
        let base = fake_releases("3.1.0", archive, format!("{}  x\n", sha_hex(b"something else"))).await;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("agentd"), "old").unwrap();

        let err = prepare(&base, "3.0.0", dir.path(), |_| {}).await.expect_err("must fail");
        assert!(format!("{err:#}").contains("checksum mismatch"), "{err:#}");
        assert_eq!(std::fs::read_to_string(dir.path().join("agentd")).unwrap(), "old");
    }

    #[cfg(unix)]
    #[test]
    fn extract_requires_agentd() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("a.tar.gz");
        std::fs::write(&archive, fake_archive(&["openagentd"], "old name only")).unwrap();
        let err = extract(&archive, &dir.path().join("x")).expect_err("must fail");
        assert!(err.to_string().contains("agentd binary"), "{err:#}");
    }
}
