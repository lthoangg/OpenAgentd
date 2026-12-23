//! Quitting installs a downloaded update, on macOS.
//!
//! There the swap takes about a second and asks nothing, so an update needs no
//! restart of its own: the next start is the new version. It runs after the
//! server has stopped, on every way out the user has: Quit in the menu, the
//! Dock, or a script. Not when the computer logs out or shuts down, and not
//! when replacing the app would ask for an administrator's password. Windows
//! and Linux ask for permission on every install, which a quit must not.

#[cfg(target_os = "macos")]
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::time::Duration;

use tauri::AppHandle;
#[cfg(target_os = "macos")]
use tauri::Manager;

#[cfg(target_os = "macos")]
use crate::{update_phase::UpdateEvent, AppState};

/// Longest a quit waits for the swap, which takes about a second. Past it the
/// app exits; the swap itself is one rename, so the old app stays whole.
#[cfg(target_os = "macos")]
const QUIT_INSTALL_WITHIN: Duration = Duration::from_secs(30);

/// Whether quitting installs a downloaded update: on macOS, where the swap is
/// quiet. Windows and Linux ask for permission, which a quit must not.
#[cfg(not(target_os = "macos"))]
pub fn available() -> bool {
    false
}

#[cfg(target_os = "macos")]
pub fn available() -> bool {
    std::env::current_exe().ok().as_deref().and_then(app_bundle).is_some_and(|app| swappable(&app))
}

/// `…/OpenAgentd.app` of `…/OpenAgentd.app/Contents/MacOS/OpenAgentd`.
#[cfg(target_os = "macos")]
fn app_bundle(exe: &Path) -> Option<PathBuf> {
    exe.ancestors().nth(3).filter(|p| p.extension().is_some_and(|e| e == "app")).map(Path::to_path_buf)
}

/// This user can replace `app` without an administrator's password, which the
/// updater would ask for. Not from a disk image, nor for an app another user
/// installed.
#[cfg(target_os = "macos")]
fn swappable(app: &Path) -> bool {
    use nix::unistd::{access, AccessFlags};
    let writable = |p: &Path| access(p, AccessFlags::W_OK).is_ok();
    writable(app) && app.parent().is_some_and(writable)
}

/// The quit under way is the computer's (log out, restart, shut down), which
/// gives an app no promise of time. Main thread only, while the app handles it.
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
pub fn computer_is_shutting_down() -> bool {
    use objc2::rc::Retained;
    use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager};
    /// `kAEQuitReason`: set on the quit event only then.
    const QUIT_REASON: u32 = u32::from_be_bytes(*b"why?");
    let Some(event) = NSAppleEventManager::sharedAppleEventManager().currentAppleEvent() else { return false };
    // SAFETY: `attributeDescriptorForKeyword:` takes an `AEKeyword` (a `u32`)
    // and returns an autoreleased descriptor or nil.
    let reason: Option<Retained<NSAppleEventDescriptor>> = unsafe { objc2::msg_send![&*event, attributeDescriptorForKeyword: QUIT_REASON] };
    reason.is_some()
}

/// Install a downloaded update as the app quits, after the server stopped.
/// Whatever goes wrong, the quit goes on and the download stays.
pub async fn install(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let state: tauri::State<'_, AppState> = app.state();
        let Some(cached) = state.update.bundle() else { return };
        let Some(update) = crate::updater::offer().filter(|u| u.version == cached.version) else { return };
        if !available() || state.update.apply(UpdateEvent::InstallBegin).is_err() {
            return;
        }
        let version = update.version.clone();
        crate::update_outcome::installing(app, Some(&version));
        let install = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            let bytes = std::fs::read(&cached.bytes_path).map_err(|e| e.to_string())?;
            // Verifies the bytes against the published signature first.
            update.install(bytes).map_err(|e| e.to_string())
        });
        match tokio::time::timeout(QUIT_INSTALL_WITHIN, install).await {
            Ok(Ok(Ok(()))) => log::info!("updater installed on quit version={version}"),
            Ok(Ok(Err(e))) => log::error!("updater install on quit failed version={version}: {e}"),
            Ok(Err(e)) => log::error!("updater install on quit failed version={version}: {e}"),
            Err(_) => log::error!("updater install on quit timed out version={version}"),
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn a_quit_installs_only_over_an_app_this_user_can_replace() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("OpenAgentd.app");
        let exe = app.join("Contents/MacOS/OpenAgentd");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        assert_eq!(app_bundle(&exe).as_deref(), Some(app.as_path()));
        assert_eq!(app_bundle(std::path::Path::new("/repo/target/debug/OpenAgentd")), None, "cargo run is no bundle");
        assert!(swappable(&app));
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o555)).unwrap();
        assert!(!swappable(&app), "a read-only folder would ask for a password");
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
    }
}
