use std::any::Any;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use keyring::credential::{Credential, CredentialApi, CredentialBuilderApi};
use serde::{Deserialize, Serialize};
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Manager, Runtime,
};

const PLUGIN_IDENTIFIER: &str = "app.openagentd.shell";

pub(crate) fn setup<R: Runtime>(
    app: &AppHandle<R>,
    api: PluginApi<R, ()>,
) -> Result<(), Box<dyn std::error::Error>> {
    let handle = api.register_android_plugin(PLUGIN_IDENTIFIER, "ShellPlugin")?;
    // Runs inside `Builder::run`, before the webview loads, so no access-key
    // command can reach keyring's default (mock) store first.
    keyring::set_default_credential_builder(Box::new(KeystoreCredentialBuilder {
        handle: handle.clone(),
    }));
    app.manage(AndroidShell(handle));
    Ok(())
}

/// Managed handle to the Kotlin `ShellPlugin`.
pub struct AndroidShell<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> Clone for AndroidShell<R> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

/// Whether this phone can hold the account keys (`CloudKeyStore.kt`).
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeysAvailability {
    /// `Build.VERSION.SDK_INT`.
    pub api: u32,
    /// A PIN, pattern or password is set (`KeyguardManager.isDeviceSecure`).
    pub secure_lock: bool,
    /// The Keystore keys are in secure hardware (TEE or StrongBox).
    pub hardware: bool,
}

/// One account key item read from the Keystore. `value` is wiped on drop.
#[derive(Deserialize)]
pub struct KeyRead {
    /// ok, not_found, cancelled, invalidated or error.
    pub status: String,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub message: Option<String>,
}

impl Drop for KeyRead {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        if let Some(v) = self.value.as_mut() {
            v.zeroize();
        }
    }
}

#[derive(Serialize)]
struct KeyItem<'a> {
    item: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'a str>,
}

#[derive(Serialize)]
struct PushContext<'a> {
    json: Option<&'a str>,
}

/// What `pushState` answers.
#[derive(Debug, Clone, Deserialize)]
pub struct PushState {
    /// This build has Firebase settings (`OPENAGENTD_GOOGLE_SERVICES_JSON`).
    pub configured: bool,
    /// Notifications are allowed for the app.
    pub enabled: bool,
    #[serde(default)]
    pub token: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Deserialize)]
struct KeysCleared {
    left: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SharePayload<'a> {
    path: &'a str,
}

/// What the sign-in window's commands answer.
#[derive(Deserialize)]
struct SignInWindow {
    #[serde(default)]
    available: bool,
    #[serde(default)]
    link: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SignInWindowPayload<'a> {
    url: &'a str,
    scheme: &'a str,
}

/// What `takeLaunchNotification` answers.
#[derive(Deserialize)]
pub struct LaunchTaps {
    /// The app's own notification whose tap started the app.
    #[serde(default)]
    pub id: Option<i64>,
    /// Account push taps since the last call, as a JSON array (`taps.rs`).
    #[serde(default)]
    pub taps: Option<String>,
}

impl<R: Runtime> AndroidShell<R> {
    /// Offer `path` (a file inside the app cache directory) to other apps
    /// through the system share chooser. Blocks until the chooser is shown;
    /// call it off the async runtime.
    pub fn share_file(&self, path: &str) -> Result<(), String> {
        self.0
            .run_mobile_plugin::<serde::de::IgnoredAny>("shareFile", SharePayload { path })
            .map(|_| ())
            .map_err(|e| format!("Share file: {e}"))
    }

    /// Send the app to the background, as Back does on a root activity.
    /// Blocks on the JNI call; call it off the async runtime.
    pub fn move_task_to_back(&self) -> Result<(), String> {
        self.0
            .run_mobile_plugin::<serde::de::IgnoredAny>("moveTaskToBack", ())
            .map(|_| ())
            .map_err(|e| format!("Move to background: {e}"))
    }

    /// Tell the activity what Back does next: `in_app` while the page has
    /// something of its own to go back to, `at_root` on its first screen
    /// (`ShellPlugin.setBackState`). Blocks on the JNI call; call it off the
    /// async runtime.
    pub fn set_back_state(&self, in_app: bool, at_root: bool) -> Result<(), String> {
        self.0
            .run_mobile_plugin::<serde::de::IgnoredAny>("setBackState", BackStatePayload { in_app, at_root })
            .map(|_| ())
            .map_err(|e| format!("Set back state: {e}"))
    }

    /// Whether the default browser has a sign-in window (Auth Tab). Blocks on
    /// the JNI call; call it off the async runtime.
    pub fn sign_in_window_available(&self) -> bool {
        self.0
            .run_mobile_plugin::<SignInWindow>("signInWindowAvailable", ())
            .is_ok_and(|w| w.available)
    }

    /// Show `url` in it, and return the `scheme` link the page went to, or
    /// `None` when the person closed it. Blocks until then; call it off the
    /// async runtime.
    pub fn open_sign_in_window(&self, url: &str, scheme: &str) -> Result<Option<String>, String> {
        self.0
            .run_mobile_plugin::<SignInWindow>("openSignInWindow", SignInWindowPayload { url, scheme })
            .map(|w| w.link)
            .map_err(|e| format!("{e}"))
    }

    /// The id of the app's notification whose tap started the app, once
    /// (the notification plugin reports that tap before the page listens),
    /// and the account push taps queued since the last call. Blocks on the
    /// JNI call; call it off the async runtime.
    pub fn take_launch_notification(&self) -> Result<LaunchTaps, String> {
        self.0
            .run_mobile_plugin::<LaunchTaps>("takeLaunchNotification", ())
            .map_err(|e| format!("Launch notification: {e}"))
    }

    /// Match the status bar and webview background to the web UI's theme
    /// preference (`"light"`, `"dark"`, or `"system"`) and remember it for
    /// the next launch. Blocks on the JNI call; call it off the async runtime.
    pub fn set_app_theme(&self, preference: &str) -> Result<(), String> {
        self.0
            .run_mobile_plugin::<serde::de::IgnoredAny>("setAppTheme", ThemePayload { preference })
            .map(|_| ())
            .map_err(|e| format!("Set app theme: {e}"))
    }

    /// Whether this phone can hold the account keys. Blocks on the JNI call.
    pub fn cloud_keys_availability(&self) -> Result<KeysAvailability, String> {
        self.0
            .run_mobile_plugin("cloudKeysAvailability", ())
            .map_err(|e| format!("Keystore: {e}"))
    }

    /// Store account key item `item` (0 identity, 1 box, 2 sign). Blocks on
    /// the JNI call; call it off the async runtime.
    pub fn cloud_key_set(&self, item: i32, value: &str) -> Result<(), String> {
        self.0
            .run_mobile_plugin::<serde::de::IgnoredAny>(
                "cloudKeySet",
                KeyItem { item, value: Some(value), reason: None },
            )
            .map(|_| ())
            .map_err(|e| format!("{e}"))
    }

    /// Read account key item `item`. Item 2 shows the system prompt with
    /// `reason` and waits for the person; call it off the async runtime and
    /// never on the main thread.
    pub fn cloud_key_get(&self, item: i32, reason: &str) -> Result<KeyRead, String> {
        self.0
            .run_mobile_plugin(
                "cloudKeyGet",
                KeyItem { item, value: None, reason: Some(reason) },
            )
            .map_err(|e| format!("{e}"))
    }

    /// Erase every account key item and both Keystore keys. `Ok(true)` if
    /// something was left behind.
    pub fn cloud_keys_clear(&self) -> Result<bool, String> {
        self.0
            .run_mobile_plugin::<KeysCleared>("cloudKeysClear", ())
            .map(|c| c.left)
            .map_err(|e| format!("{e}"))
    }

    /// Keep (or, given `None`, forget) what the push service needs to open
    /// letters: the account id, this phone's device id and its computers'
    /// box keys, as JSON. Not secret. Blocks on the JNI call.
    pub fn set_push_context(&self, json: Option<&str>) -> Result<(), String> {
        self.0
            .run_mobile_plugin::<serde::de::IgnoredAny>("setPushContext", PushContext { json })
            .map(|_| ())
            .map_err(|e| format!("{e}"))
    }

    /// Notification permission and this phone's FCM registration token.
    /// Waits for Firebase (network); call it off the async runtime.
    pub fn push_state(&self) -> Result<PushState, String> {
        self.0
            .run_mobile_plugin("pushState", ())
            .map_err(|e| format!("{e}"))
    }

    /// Hand a downloaded APK (inside the app cache directory) to the system
    /// installer. The first time, Android asks the user to allow installs
    /// from OpenAgentd; this opens that setting and returns an error asking
    /// them to try again. Blocks on the JNI call; call it off the async
    /// runtime.
    pub fn install_apk(&self, path: &str) -> Result<(), String> {
        self.0
            .run_mobile_plugin::<serde::de::IgnoredAny>("installApk", SharePayload { path })
            .map(|_| ())
            .map_err(|e| format!("{e}"))
    }

    /// The status bar height in CSS px, which the page reserves above its
    /// header (`safe_area_top` in the shell). Blocks on the JNI call; call it
    /// off the async runtime.
    pub fn safe_area_top(&self) -> Result<SafeAreaTop, String> {
        self.0
            .run_mobile_plugin::<SafeAreaTop>("safeAreaTop", ())
            .map_err(|e| format!("{e}"))
    }
}

/// What `safeAreaTop` answers.
#[derive(Deserialize)]
pub struct SafeAreaTop {
    /// The status bar height in CSS px (dp).
    pub top: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ThemePayload<'a> {
    preference: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BackStatePayload {
    in_app: bool,
    at_root: bool,
}

pub trait AndroidShellExt<R: Runtime> {
    fn android_shell(&self) -> &AndroidShell<R>;
}

impl<R: Runtime, T: Manager<R>> AndroidShellExt<R> for T {
    fn android_shell(&self) -> &AndroidShell<R> {
        self.state::<AndroidShell<R>>().inner()
    }
}

// ── Keystore-backed keyring store ───────────────────────────────────────

struct KeystoreCredentialBuilder<R: Runtime> {
    handle: PluginHandle<R>,
}

impl<R: Runtime> CredentialBuilderApi for KeystoreCredentialBuilder<R> {
    fn build(
        &self,
        _target: Option<&str>,
        service: &str,
        user: &str,
    ) -> keyring::Result<Box<Credential>> {
        Ok(Box::new(KeystoreCredential {
            handle: self.handle.clone(),
            service: service.to_string(),
            user: user.to_string(),
        }))
    }

    fn as_any(&self) -> &dyn Any {
        self
    }

    fn persistence(&self) -> keyring::credential::CredentialPersistence {
        keyring::credential::CredentialPersistence::UntilDelete
    }
}

struct KeystoreCredential<R: Runtime> {
    handle: PluginHandle<R>,
    service: String,
    user: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SecretRef<'a> {
    service: &'a str,
    user: &'a str,
    /// Base64 of the secret bytes; only sent by `secretSet`.
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<String>,
}

#[derive(Deserialize)]
struct SecretValue {
    value: Option<String>,
}

#[derive(Deserialize)]
struct SecretDeleted {
    deleted: bool,
}

fn platform_failure(e: impl std::error::Error + Send + Sync + 'static) -> keyring::Error {
    keyring::Error::PlatformFailure(Box::new(e))
}

impl<R: Runtime> KeystoreCredential<R> {
    fn secret_ref(&self, value: Option<String>) -> SecretRef<'_> {
        SecretRef {
            service: &self.service,
            user: &self.user,
            value,
        }
    }
}

impl<R: Runtime> CredentialApi for KeystoreCredential<R> {
    fn set_secret(&self, secret: &[u8]) -> keyring::Result<()> {
        self.handle
            .run_mobile_plugin::<serde::de::IgnoredAny>(
                "secretSet",
                self.secret_ref(Some(STANDARD.encode(secret))),
            )
            .map(|_| ())
            .map_err(platform_failure)
    }

    fn get_secret(&self) -> keyring::Result<Vec<u8>> {
        let stored: SecretValue = self
            .handle
            .run_mobile_plugin("secretGet", self.secret_ref(None))
            .map_err(platform_failure)?;
        let encoded = stored.value.ok_or(keyring::Error::NoEntry)?;
        STANDARD
            .decode(encoded)
            .map_err(|e| keyring::Error::BadEncoding(e.to_string().into_bytes()))
    }

    fn delete_credential(&self) -> keyring::Result<()> {
        let result: SecretDeleted = self
            .handle
            .run_mobile_plugin("secretDelete", self.secret_ref(None))
            .map_err(platform_failure)?;
        if result.deleted {
            Ok(())
        } else {
            Err(keyring::Error::NoEntry)
        }
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}
