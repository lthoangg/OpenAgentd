//! Web preview for windows connected to a remote server.
//!
//! A server's preview listeners bind *its* loopback, so a window on another
//! computer cannot frame them. The relay (`openagentd_shell_core::
//! preview_relay`) listens on this computer's 127.0.0.1 and tunnels each
//! connection to the window's server with the access key, which never
//! reaches the previewed page. A window on a computer of the account
//! (`crate::account`) tunnels to that computer's loopback bridge with the
//! bridge's key: the bridge has a local address, but the preview listeners
//! are on the far computer. Bundled-backend windows frame the listener
//! directly and never call these commands. Relays are scoped per window and
//! close with it, or when it changes server.

use std::collections::HashMap;

use openagentd_shell_core::{relay_client, relay_upstream, RelayInfo, RelayRegistry};
use tauri::{AppHandle, Manager};

use crate::AppState;

#[derive(Default)]
pub struct PreviewRelays(RelayRegistry);

/// The external server of `window`; bundled windows need no relay.
fn window_server(external: &HashMap<String, String>, window: &str) -> Result<String, String> {
    external
        .get(window)
        .cloned()
        .ok_or_else(|| "This window uses OpenAgentd on this computer, so its previews need no relay.".to_string())
}

/// Stop the relays of `window` (closed, or switched to another server).
pub fn close_window(app: &AppHandle, window: &str) {
    if let Some(relays) = app.try_state::<PreviewRelays>() {
        relays.0.close_scope(window);
    }
}

#[tauri::command]
pub async fn preview_relay_open(
    app: AppHandle,
    window: tauri::WebviewWindow,
    preview_id: String,
    port: u16,
) -> Result<RelayInfo, String> {
    let base_url = {
        let state: tauri::State<'_, AppState> = app.state();
        let external = state.window_backend_base_urls.lock().unwrap();
        window_server(&external, window.label())?
    };
    let origin = base_url.clone();
    let bridge_key = crate::account::bridge_key(&origin);
    let (via, key) = tauri::async_runtime::spawn_blocking(move || {
        relay_upstream(bridge_key, || openagentd_shell_core::get_access_key(&origin))
    })
    .await
    .map_err(|_| "credential store unavailable".to_string())??
    .ok_or_else(|| "Previews from this window need the server's access key.".to_string())?;
    let relays: tauri::State<'_, PreviewRelays> = app.state();
    relays
        .0
        .open_via(via, window.label(), relay_client(), &base_url, &key, &preview_id, port)
        .await
}

#[tauri::command]
pub fn preview_relay_close(
    window: tauri::WebviewWindow,
    relays: tauri::State<'_, PreviewRelays>,
    preview_id: String,
) -> bool {
    relays.0.close(window.label(), &preview_id)
}

#[cfg(test)]
mod tests {
    use super::window_server;
    use std::collections::HashMap;

    #[test]
    fn relays_only_serve_external_windows() {
        let external = HashMap::from([("main".to_string(), "http://192.168.1.5:4082".to_string())]);
        assert_eq!(window_server(&external, "main").unwrap(), "http://192.168.1.5:4082");
        assert_eq!(
            window_server(&external, "main-2").unwrap_err(),
            "This window uses OpenAgentd on this computer, so its previews need no relay."
        );
    }
}
