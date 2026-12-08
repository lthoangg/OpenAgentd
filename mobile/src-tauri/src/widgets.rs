//! Home-screen widget snapshot (iOS WidgetKit, Android AppWidget).
//!
//! The web UI sends what the widgets show; this module checks its shape and
//! hands it to the platform store the widgets read: the App Group container
//! on iOS (through the Swift bridge in `mobile/ios-widget/`; the WidgetKit
//! extension is added to the Xcode project by `scripts/patch-ios-widget.sh`),
//! SharedPreferences on Android (through the `android-plugin/`, drawn by
//! `Widgets.kt`). Only the typed fields below are written back out, so
//! nothing else (a server address, an access key) can ride along into
//! storage another process reads; a field this shell does not know (from a
//! newer page) is dropped rather than failing the update.
//! The server the sessions are on is named only by an opaque token the web
//! UI maps back (`web/src/lib/server-refs.ts`); widgets add it to their
//! session links as `?srv=`.

use serde::{Deserialize, Serialize};

/// Rows the medium inbox widget shows.
pub const INBOX_LIMIT: usize = 3;
/// Longest text a widget renders; anything longer is cut, not refused.
const MAX_TEXT_CHARS: usize = 200;
/// Longest folder path kept for a "New session" link; a longer one is left
/// out, since a cut path would name another folder.
const MAX_PATH_CHARS: usize = 1024;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WidgetSessionState {
    NeedsInput,
    Running,
    Idle,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetSession {
    pub id: String,
    pub title: String,
    pub workspace: Option<String>,
    pub state: WidgetSessionState,
    pub last_message_at: Option<String>,
    /// The folder's path on its server, for the last session only: Quick
    /// start's "New session" starts there (`openagentd://new?workspace=`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetTask {
    pub id: String,
    pub name: String,
    pub next_fire_at: String,
    /// No widget shows it. Pages before v3.55.0 send it, so it is accepted
    /// and left out of what is stored.
    #[serde(default, skip_serializing)]
    pub last_run_at: Option<String>,
    pub last_run_ok: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetSnapshot {
    pub updated_at: String,
    pub last_session: Option<WidgetSession>,
    pub inbox: Vec<WidgetSession>,
    pub next_task: Option<WidgetTask>,
    /// The server token: 8 to 32 lowercase letters and digits, else dropped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
}

fn server_token_ok(token: &str) -> bool {
    (8..=32).contains(&token.len())
        && token
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

fn clip(text: &mut String) {
    if let Some((cut, _)) = text.char_indices().nth(MAX_TEXT_CHARS) {
        text.truncate(cut);
    }
}

fn clip_opt(text: &mut Option<String>) {
    if let Some(text) = text {
        clip(text);
    }
}

fn clip_session(session: &mut WidgetSession) {
    clip(&mut session.id);
    clip(&mut session.title);
    clip_opt(&mut session.workspace);
    session.last_message_at = session.last_message_at.take().filter(|at| timestamp_ok(at));
    session.path = session.path.take().filter(|path| path.chars().count() <= MAX_PATH_CHARS);
}

/// `YYYY-MM-DD[T ]HH:MM:SS[.fraction][Z|±HH[:]MM]`: what the page
/// (`toISOString`) and the server write, and what both widgets parse.
fn timestamp_ok(text: &str) -> bool {
    let b = text.as_bytes();
    let digits = |range: std::ops::Range<usize>| b.get(range).is_some_and(|d| d.iter().all(u8::is_ascii_digit));
    let head = b.len() >= 19
        && digits(0..4)
        && b[4] == b'-'
        && digits(5..7)
        && b[7] == b'-'
        && digits(8..10)
        && matches!(b[10], b'T' | b' ')
        && digits(11..13)
        && b[13] == b':'
        && digits(14..16)
        && b[16] == b':'
        && digits(17..19);
    if !head {
        return false;
    }
    let mut rest = &b[19..];
    if let Some(fraction) = rest.strip_prefix(b".") {
        let count = fraction.iter().take_while(|d| d.is_ascii_digit()).count();
        if count == 0 {
            return false;
        }
        rest = &fraction[count..];
    }
    match rest {
        [] | [b'Z'] => true,
        [b'+' | b'-', zone @ ..] => {
            let zone: Vec<u8> = zone.iter().copied().filter(|&c| c != b':').collect();
            zone.len() == 4 && zone.iter().all(u8::is_ascii_digit)
        }
        _ => false,
    }
}

impl WidgetSnapshot {
    /// Bound what reaches widget storage: at most [`INBOX_LIMIT`] rows and
    /// [`MAX_TEXT_CHARS`] per field; a time that does not parse is dropped
    /// (a task without one with it).
    pub fn normalized(mut self) -> Self {
        self.inbox.truncate(INBOX_LIMIT);
        clip(&mut self.updated_at);
        self.last_session.iter_mut().for_each(clip_session);
        self.inbox.iter_mut().for_each(clip_session);
        if let Some(task) = &mut self.next_task {
            clip(&mut task.id);
            clip(&mut task.name);
        }
        self.next_task = self.next_task.filter(|task| timestamp_ok(&task.next_fire_at));
        self.server = self.server.filter(|t| server_token_ok(t));
        self
    }

    /// Whether the snapshot carries a time the widgets can read.
    pub fn updated_at_ok(&self) -> bool {
        timestamp_ok(&self.updated_at)
    }

    /// What the page sends when the server the widgets show is gone (removed,
    /// or its account signed out): nothing, on no server. The stored snapshot
    /// is deleted, so the widgets ask to open the app rather than reading as
    /// a server with nothing to do.
    pub fn clears(&self) -> bool {
        self.server.is_none() && self.last_session.is_none() && self.inbox.is_empty() && self.next_task.is_none()
    }

    pub fn to_json(&self) -> Result<String, String> {
        serde_json::to_string(self).map_err(|e| format!("Encode widget snapshot: {e}"))
    }
}

#[cfg(target_os = "ios")]
mod ios {
    use std::ffi::{c_char, CString};

    extern "C" {
        /// `mobile/ios-widget/App/WidgetBridge.swift`, compiled into the app
        /// target by `scripts/patch-ios-widget.sh`.
        fn openagentd_widget_write(json: *const c_char) -> bool;
    }

    pub fn write(json: &str) -> Result<(), String> {
        let json =
            CString::new(json).map_err(|_| "Widget snapshot contains a NUL byte".to_string())?;
        // SAFETY: the bridge only reads the NUL-terminated string for the
        // duration of the call.
        if unsafe { openagentd_widget_write(json.as_ptr()) } {
            Ok(())
        } else {
            Err("Widget storage is unavailable (no App Group)".to_string())
        }
    }
}

/// Store `snapshot` where this platform's widgets read it and ask them to
/// redraw; an empty one on no server deletes what is stored (an empty string
/// to the platform store). A no-op on platforms without widgets. Blocks on
/// the platform call (JNI on Android); call it off the async workers.
pub fn publish<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    snapshot: WidgetSnapshot,
) -> Result<(), String> {
    let snapshot = snapshot.normalized();
    if snapshot.clears() {
        return store(app, "");
    }
    if !snapshot.updated_at_ok() {
        return Err("Widget snapshot has no readable time".to_string());
    }
    store(app, &snapshot.to_json()?)
}

#[cfg(target_os = "ios")]
fn store<R: tauri::Runtime>(_app: &tauri::AppHandle<R>, json: &str) -> Result<(), String> {
    ios::write(json)
}

#[cfg(target_os = "android")]
fn store<R: tauri::Runtime>(app: &tauri::AppHandle<R>, json: &str) -> Result<(), String> {
    use tauri_plugin_openagentd_android::AndroidShellExt;
    app.android_shell().update_widgets(json)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn store<R: tauri::Runtime>(_app: &tauri::AppHandle<R>, _json: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(id: &str) -> serde_json::Value {
        json!({
            "id": id,
            "title": format!("Session {id}"),
            "workspace": "repo",
            "state": "needs_input",
            "lastMessageAt": "2026-10-25T12:00:00Z",
        })
    }

    fn snapshot(inbox: Vec<serde_json::Value>) -> serde_json::Value {
        json!({
            "updatedAt": "2026-10-25T12:00:00Z",
            "lastSession": row("a"),
            "inbox": inbox,
            "nextTask": {
                "id": "t1",
                "name": "Nightly",
                "nextFireAt": "2026-10-26T00:00:00Z",
                "lastRunOk": null,
            },
        })
    }

    #[test]
    fn accepts_the_snapshot_the_web_ui_sends() {
        let parsed: WidgetSnapshot = serde_json::from_value(snapshot(vec![row("a")])).unwrap();
        assert_eq!(parsed.inbox[0].state, WidgetSessionState::NeedsInput);
        assert_eq!(parsed.next_task.unwrap().name, "Nightly");
    }

    #[test]
    fn stores_no_last_run_time_and_still_accepts_a_page_that_sends_one() {
        let mut value = snapshot(vec![]);
        value["nextTask"]["lastRunAt"] = json!("2026-10-25T11:30:00Z");
        value["nextTask"]["lastRunOk"] = json!(false);
        let stored = serde_json::from_value::<WidgetSnapshot>(value).unwrap().normalized().to_json().unwrap();
        assert!(!stored.contains("lastRunAt"), "{stored}");
        assert!(stored.contains(r#""lastRunOk":false"#), "{stored}");

        let mut value = snapshot(vec![]);
        value["nextTask"].as_object_mut().unwrap().remove("lastRunAt");
        assert!(serde_json::from_value::<WidgetSnapshot>(value).is_ok(), "a page that sends none");
    }

    /// Widget storage is readable by another process (the widget extension);
    /// nothing but the widget fields may reach it. A field this shell does
    /// not know (a newer page) is dropped, not a reason to refuse the rest.
    #[test]
    fn stores_only_the_fields_the_widgets_use() {
        let mut value = snapshot(vec![row("a")]);
        value["accessKey"] = json!("secret");
        value["lastSession"]["serverUrl"] = json!("http://10.0.0.2:4082");
        value["inbox"][0]["futureField"] = json!(1);
        let stored = serde_json::from_value::<WidgetSnapshot>(value).unwrap().normalized().to_json().unwrap();
        for gone in ["accessKey", "secret", "serverUrl", "10.0.0.2", "futureField"] {
            assert!(!stored.contains(gone), "{gone} in {stored}");
        }
    }

    #[test]
    fn keeps_the_last_sessions_folder_path_for_its_new_session_link() {
        let mut value = snapshot(vec![]);
        value["lastSession"]["path"] = json!("/Users/me/repo");
        let stored = serde_json::from_value::<WidgetSnapshot>(value).unwrap().normalized();
        assert_eq!(stored.last_session.unwrap().path.as_deref(), Some("/Users/me/repo"));
    }

    /// A cut path names another folder: one too long is left out instead.
    #[test]
    fn leaves_out_a_folder_path_too_long_to_store_whole() {
        let mut value = snapshot(vec![]);
        value["lastSession"]["path"] = json!(format!("/{}", "a".repeat(MAX_PATH_CHARS)));
        let stored = serde_json::from_value::<WidgetSnapshot>(value).unwrap().normalized();
        assert_eq!(stored.last_session.unwrap().path, None);
    }

    /// One bad time used to blank every iOS widget (the whole file failed to
    /// decode): a row keeps its place without its age, a task without a time
    /// is no next task, and a snapshot without a time is refused.
    #[test]
    fn drops_times_that_do_not_parse_instead_of_storing_them() {
        let mut value = snapshot(vec![row("a")]);
        value["inbox"][0]["lastMessageAt"] = json!("yesterday");
        value["nextTask"]["nextFireAt"] = json!("soon");
        let stored = serde_json::from_value::<WidgetSnapshot>(value).unwrap().normalized();
        assert_eq!(stored.inbox[0].last_message_at, None);
        assert_eq!(stored.next_task, None);
        assert!(stored.updated_at_ok());

        let mut value = snapshot(vec![]);
        value["updatedAt"] = json!("not a time");
        assert!(!serde_json::from_value::<WidgetSnapshot>(value).unwrap().normalized().updated_at_ok());
    }

    #[test]
    fn reads_the_timestamp_shapes_the_page_and_the_server_write() {
        for ok in [
            "2026-10-25T12:00:00Z",
            "2026-10-25T12:00:00.123Z",
            "2026-10-25T12:00:00.123456+07:00",
            "2026-10-25 12:00:00",
            "2026-10-25T12:00:00-0530",
        ] {
            assert!(timestamp_ok(ok), "{ok}");
        }
        for bad in ["", "2026-10-25", "2026-10-25T12:00", "2026-10-25T12:00:00Q", "2026-1x-25T12:00:00Z", "2026-10-25T12:00:00."] {
            assert!(!timestamp_ok(bad), "{bad}");
        }
    }

    /// What a removed server or a sign-out sends: no rows, no task and no
    /// server. The widgets then say to open the app, not "Nothing needs you".
    #[test]
    fn an_empty_snapshot_without_a_server_clears_the_widgets() {
        let empty = json!({"updatedAt": "2026-10-25T12:00:00Z", "lastSession": null, "inbox": [], "nextTask": null});
        let parsed: WidgetSnapshot = serde_json::from_value(empty.clone()).unwrap();
        assert!(parsed.clears());

        let mut on_a_server = empty;
        on_a_server["server"] = json!("k3x9a0b2c7d1");
        assert!(!serde_json::from_value::<WidgetSnapshot>(on_a_server).unwrap().clears(), "a server with no sessions yet");
        assert!(!serde_json::from_value::<WidgetSnapshot>(snapshot(vec![])).unwrap().clears());
    }

    #[test]
    fn refuses_an_unknown_session_state() {
        let mut value = snapshot(vec![row("a")]);
        value["inbox"][0]["state"] = json!("exploding");
        assert!(serde_json::from_value::<WidgetSnapshot>(value).is_err());
    }

    #[test]
    fn keeps_at_most_three_inbox_rows_and_cuts_long_text() {
        let mut long = row("d");
        long["title"] = json!("é".repeat(500));
        let parsed: WidgetSnapshot =
            serde_json::from_value(snapshot(vec![long, row("b"), row("c"), row("e")])).unwrap();
        let normalized = parsed.normalized();

        assert_eq!(normalized.inbox.len(), INBOX_LIMIT);
        assert_eq!(normalized.inbox[0].title.chars().count(), MAX_TEXT_CHARS);
        assert_eq!(normalized.inbox[2].id, "c");
    }

    #[test]
    fn round_trips_in_the_shape_the_widgets_read() {
        let parsed: WidgetSnapshot = serde_json::from_value(snapshot(vec![row("a")])).unwrap();
        let written: serde_json::Value =
            serde_json::from_str(&parsed.normalized().to_json().unwrap()).unwrap();
        assert_eq!(written, snapshot(vec![row("a")]));
    }

    #[test]
    fn keeps_a_server_token_but_never_an_address() {
        let mut value = snapshot(vec![row("a")]);
        value["server"] = json!("k3x9a0b2c7d1");
        let parsed: WidgetSnapshot = serde_json::from_value(value.clone()).unwrap();
        let written: serde_json::Value =
            serde_json::from_str(&parsed.normalized().to_json().unwrap()).unwrap();
        assert_eq!(written, value);

        for refused in ["http://10.0.0.2:4082", "short", "UPPERCASE123", "../../etc", &"a".repeat(33)] {
            let mut value = snapshot(vec![]);
            value["server"] = json!(refused);
            let parsed: WidgetSnapshot = serde_json::from_value(value).unwrap();
            assert_eq!(parsed.normalized().server, None, "{refused}");
        }
    }
}
