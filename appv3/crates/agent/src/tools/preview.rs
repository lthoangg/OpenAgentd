//! `preview` — open a page in the user's Preview tab, read its console, and
//! drive it (snapshot, click, fill, …).
//!
//! The tool starts (or reuses) the workspace's preview listener; the web UI
//! sees the call's `tool_end` and loads the page (in the Preview tab, or in
//! a hidden background frame while the app is open). Console output is
//! captured by the in-page inspector, and page commands are run by it, so
//! both work only while the page is loaded.
//!
//! The Preview tab is local only: a server on this computer or a workspace
//! file. An address on another machine is refused ([`not_local`]); reading
//! a public page is the `web` tool's job.
//! What a call may say is checked in `preview_args`.

use super::invalid_args;
use super::preview_args::{parse_args, Args, Target, DEFAULT_LIMIT, MAX_LIMIT, MAX_WAIT_MS};
use super::preview_view::{
    bare_path, navigated_path, page_view, returns_page_content, size_phrase, sized_target, step_text, with_view, AFTER_ACTION_WAIT, SHOWS_PAGE_AFTER, UNTRUSTED_NOTE,
};
use appv3_preview::agent::AgentError;
use appv3_preview::agent_page::device_size;
use appv3_preview::{global, parse_url_target, resolve_workspace_file, static_backend, url_path, Audience, Backend, Entry, TargetError};
use appv3_tools::{Tool, ToolContext, ToolError, ToolOutput, ToolResult};
use async_trait::async_trait;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

pub const PREVIEW_TOOL: &str = "preview";
const MAX_OUTPUT_CHARS: usize = 8000;
/// Snapshots and element details are larger than console output.
const MAX_PAGE_OUTPUT_CHARS: usize = 16000;
/// How long a page action waits for the page to connect when the preview
/// exists but no page has polled yet. The UI loads the page only after the
/// `open` call ends, so an action issued right after `open` (or in the same
/// batch) otherwise races the page's first poll.
const CONNECT_WAIT: Duration = Duration::from_secs(8);
/// Global event telling app windows which pages the agent wants loaded.
pub const AGENT_PAGES_EVENT: &str = "preview_agent_pages";

/// Workspaces with an `open` still running. A page action sent in the same
/// batch waits for it instead of finding no preview.
static OPENING: LazyLock<Mutex<HashMap<String, usize>>> = LazyLock::new(Default::default);

struct Opening(String);

impl Opening {
    fn start(ws: &str) -> Self {
        *OPENING.lock().unwrap_or_else(|e| e.into_inner()).entry(ws.to_string()).or_default() += 1;
        Self(ws.to_string())
    }

    fn running(ws: &str) -> bool {
        OPENING.lock().unwrap_or_else(|e| e.into_inner()).get(ws).is_some_and(|n| *n > 0)
    }
}

impl Drop for Opening {
    fn drop(&mut self) {
        let mut m = OPENING.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(n) = m.get_mut(&self.0) {
            *n = n.saturating_sub(1);
            if *n == 0 {
                m.remove(&self.0);
            }
        }
    }
}

pub struct PreviewTool;

/// Who holds the pages this call opens or uses: its session, in the form
/// session deletion uses (no session, as in tests: one shared holder).
pub(super) fn holder(ctx: &ToolContext) -> String {
    ctx.session_id.as_deref().map(appv3_db::codec::api_uuid).unwrap_or_default()
}

/// Tell app windows (and the desktop app) to re-read which pages to keep
/// loaded: one was opened, or no session holds it any more.
pub(super) fn announce(entry: &Entry) {
    crate::broadcaster::publish(AGENT_PAGES_EVENT, json!({"workspace": entry.workspace, "preview_id": entry.id}));
}

/// The server's sweep announces pages whose last hold lapsed.
fn follow_lapsed_pages() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| global().on_agent_page_dropped(announce));
}

fn workspace(ctx: &ToolContext) -> Result<String, ToolError> {
    let ws = ctx.workspace.clone().filter(|w| !w.is_empty()).ok_or_else(|| ToolError::exec("The preview tool needs a workspace."))?;
    crate::manager::validate_workspace(&ws, true).map_err(ToolError::exec)
}

fn fmt_time(ts: f64) -> String {
    chrono::DateTime::from_timestamp_millis(ts as i64).map(|d| d.format("%H:%M:%S").to_string()).unwrap_or_default()
}

/// Does `entry` serve `target`?
fn matches(entry: &Entry, target: &Target, ws: &str) -> Result<bool, ToolError> {
    Ok(match (target, &entry.backend) {
        (Target::Url(u), Backend::Upstream(t)) => parse_url_target(u).is_ok_and(|(want, _)| t.origin_aliases().contains(&want.origin())),
        (Target::Path(_), Backend::Static(root)) => root == &appv3_tools::paths::resolve(Path::new(ws)),
        _ => false,
    })
}

/// Why an address the preview tool does not open is refused: one on another
/// machine gets where to go instead.
fn not_local(e: TargetError) -> ToolError {
    match e {
        TargetError::NotLocal(host) => ToolError::exec(format!(
            "The preview tool only opens pages on this computer: a local server (localhost, 127.0.0.1, ::1) or a workspace HTML file (path), not {host}. To read a public page, use the web tool with its url."
        )),
        other => ToolError::exec(other.to_string()),
    }
}

pub(super) fn describe(entry: &Entry) -> String {
    match &entry.backend {
        Backend::Upstream(t) => t.origin(),
        Backend::Static(_) => "workspace files".to_string(),
    }
}

/// Can anything load a page now: the desktop app that started the server,
/// or an app window that keeps the agent's pages loaded (it lists them;
/// a phone does not)? Without one, waiting for a page is waiting for nothing.
fn something_loads_pages() -> bool {
    global().page_loader_present() || appv3_core::auth::is_desktop_session()
}

async fn open(ctx: &ToolContext, ws: &str, target: Target, device: Option<&'static str>, orientation: Option<&'static str>, connect_wait: Duration) -> ToolResult {
    let (backend, path, shown, wanted) = match target {
        Target::Url(u) => {
            let (t, path) = parse_url_target(&u).map_err(not_local)?;
            let shown = format!("{}{path}", t.origin());
            let wanted = json!({"kind": "url", "url": u});
            (Backend::Upstream(t), path, shown, wanted)
        }
        Target::Path(p) => {
            let rel = resolve_workspace_file(Path::new(ws), &p).map_err(ToolError::exec)?;
            let wanted = json!({"kind": "file", "path": rel});
            (static_backend(Path::new(ws)), url_path(&rel), rel, wanted)
        }
    };
    let wanted = sized_target(wanted, device, orientation);
    let info = global().ensure(ws, Audience::Agent, backend, None).await.map_err(ToolError::exec)?;
    let entry = global().get(&info.id);
    let was_loaded = entry.as_ref().is_some_and(|e| e.agent.connected());
    if let Some(e) = &entry {
        e.agent_opened(&holder(ctx), wanted);
        if !was_loaded {
            e.agent_reload();
        }
        // Any app window loads the page now, without waiting for this call to
        // end or for its session to be on screen.
        announce(e);
    }
    let errors = entry.map(|e| e.console_error_count()).unwrap_or(0);
    let text = format!(
        "Opening {shown}{} in the human's Preview tab (served at {}{path}). Console errors captured so far: {errors}. The console is recorded only while the page is loaded; call preview with action 'logs' after it loads.",
        size_phrase(device, orientation),
        info.origin
    );
    let Some(entry) = global().get(&info.id).filter(|_| something_loads_pages()) else { return Ok(ToolOutput::text(text)) };
    let width = device.map(|d| device_size(d, orientation).0);
    let mut view = page_view(&entry, Some(bare_path(&path)), Some(&path), width, connect_wait).await;
    if view.is_none() && was_loaded {
        // The page that was there froze, or left for another site.
        entry.agent_reload();
        announce(&entry);
        view = page_view(&entry, Some(bare_path(&path)), None, width, connect_wait).await;
    }
    Ok(ToolOutput::text(with_view(text, view, "The page has not loaded yet; take a snapshot to read it.")))
}

fn logs(ws: &str, target: Option<Target>, errors_only: bool, limit: usize, clear: bool) -> ToolResult {
    let entries = matching(ws, target.as_ref())?;
    if entries.is_empty() {
        return Ok(ToolOutput::text(
            "No page is open in the Preview tab for this workspace. call preview with action 'open' first; the console is recorded only while the human has the page open in the Preview tab.",
        ));
    }
    let path_filter = match &target {
        Some(Target::Path(p)) => Some(url_path(&resolve_workspace_file(Path::new(ws), p).map_err(ToolError::exec)?)),
        _ => None,
    };
    let mut out = String::new();
    for e in &entries {
        let all = e.console();
        let picked: Vec<_> =
            all.iter().rev().filter(|c| !errors_only || c.level == "error").filter(|c| path_filter.as_ref().is_none_or(|p| c.url.starts_with(p.as_str()))).take(limit).collect();
        out.push_str(&format!("Console for {} (newest first, {} of {} entries):\n", describe(e), picked.len(), all.len()));
        if picked.is_empty() {
            out.push_str("(no entries)\n");
        }
        for c in picked {
            out.push_str(&format!("[{}] {} {}  {}\n", c.level, fmt_time(c.ts), c.url, c.message));
            if out.chars().count() > MAX_OUTPUT_CHARS {
                out = out.chars().take(MAX_OUTPUT_CHARS).collect();
                out.push_str("\n… (truncated; pass a smaller limit or level='error')\n");
                break;
            }
        }
        if clear {
            e.clear_console();
        }
    }
    if clear {
        out.push_str("Console cleared.\n");
    }
    Ok(ToolOutput::text(out.trim_end().to_string()))
}

#[async_trait]
impl Tool for PreviewTool {
    fn name(&self) -> &str {
        PREVIEW_TOOL
    }

    fn definition(&self) -> Value {
        let mut properties = json!({
            "action": {"type": "string", "enum": ["open", "close", "logs", "snapshot", "click", "fill", "press", "scroll", "navigate", "wait", "inspect"], "description": "See the tool description."},
            "url": {"type": "string", "default": null, "description": "A server on this computer (localhost, 127.0.0.1, ::1). For other actions, picks the open page (default: the last one used)."},
            "path": {"type": "string", "default": null, "description": "Workspace HTML file to open instead of a URL; for other actions, picks that file's page."},
            "device": {"type": "string", "enum": ["phone", "tablet", "desktop"], "default": null, "description": "[open] Screen size to lay the page out at."},
            "orientation": {"type": "string", "enum": ["portrait", "landscape"], "default": null, "description": "[open, with device] Default: the device's usual way up."},
            "level": {"type": "string", "enum": ["error", "all"], "default": "all", "description": "[logs] 'error' returns only errors."},
            "limit": {"type": "integer", "default": DEFAULT_LIMIT, "minimum": 1, "maximum": MAX_LIMIT, "description": "[logs] Most entries to return per page."},
            "clear": {"type": "boolean", "default": false, "description": "[logs] Clear the console after reading."}
        });
        if let Some(p) = properties.as_object_mut() {
            p.extend(page_action_props());
        }
        json!({
            "type": "function",
            "function": {
                "name": PREVIEW_TOOL,
                "description": "Use a page on this computer in the human's Preview tab, to check a web UI you built or changed. It opens only local addresses; to read a public page, use the web tool.\nOpen: url (a server on this computer: localhost, 127.0.0.1, ::1) or path (a workspace HTML file). Returns the loaded page's snapshot.\nRead: 'snapshot' outlines the page with refs (e1, e2, …) on controls; 'inspect' gives an element's selector, source file, styles, and HTML; 'logs' gives console output, newest first.\nAct: 'click', 'fill' (value), 'press' (key), 'scroll' take a ref or a CSS selector; 'navigate' takes to (a path, back, forward, reload); 'wait' waits for text or a selector (gone=true: to disappear). click, fill, press and navigate return the new snapshot; older refs go stale. For several actions in one step, call preview from script.\n'close' when done (no url or path: all your pages); unused pages close after 15 minutes. No screenshots. Ask before submitting a form that changes real data.",
                "parameters": {
                    "type": "object",
                    "properties": properties,
                    "required": ["action"]
                }
            }
        })
    }

    async fn run(&self, ctx: &ToolContext, args: Value) -> ToolResult {
        run_with(ctx, args, CONNECT_WAIT).await
    }
}

/// [`Tool::run`] with the page-connect wait as a parameter (tests shorten it).
pub(super) async fn run_with(ctx: &ToolContext, args: Value, connect_wait: Duration) -> ToolResult {
    let parsed = parse_args(&args).map_err(|e| invalid_args(PREVIEW_TOOL, &e))?;
    follow_lapsed_pages();
    let ws = workspace(ctx)?;
    match parsed {
        Args::Open { target, device, orientation } => {
            let _opening = Opening::start(&ws);
            open(ctx, &ws, target, device, orientation, connect_wait).await
        }
        Args::Logs { target, errors_only, limit, clear } => logs(&ws, target, errors_only, limit, clear),
        Args::Page { target, command, timeout } => page(ctx, &ws, target, command, timeout, connect_wait).await,
        Args::Close(target) => super::preview_close::close(ctx, &ws, target),
    }
}

/// A deleted session lets go of its pages; app windows close the copies
/// nobody else uses.
pub fn release_session(session_id: &str) {
    for e in global().release_session(&appv3_db::codec::api_uuid(session_id)) {
        announce(&e);
    }
}

/// Fields of a page action.
fn page_action_props() -> Map<String, Value> {
    let props = json!({
        "ref": {"type": "string", "default": null, "description": "[click, fill, press, scroll, inspect] Element ref from the latest snapshot, e.g. e3."},
        "selector": {"type": "string", "default": null, "description": "[click, fill, press, scroll, inspect, wait, snapshot] CSS selector instead of a ref. For snapshot, limits the outline to that element."},
        "value": {"type": "string", "default": null, "description": "[fill] Text for a field, an option's value or label for a select, or true/false for a checkbox."},
        "key": {"type": "string", "default": null, "description": "[press] Key name (Enter, Escape, Tab, ArrowDown) or a character; goes to ref/selector, else the focused element."},
        "to": {"type": "string", "default": null, "description": "[navigate] Path on the page's server such as /pricing, or back, forward, reload. [scroll] top or bottom."},
        "dy": {"type": "number", "default": null, "description": "[scroll] Pixels down (negative: up); default most of a screen."},
        "text": {"type": "string", "default": null, "description": "[wait] Text to wait for."},
        "gone": {"type": "boolean", "default": false, "description": "[wait] Wait for the text or selector to disappear instead."},
        "timeout_ms": {"type": "integer", "default": 5000, "minimum": 0, "maximum": MAX_WAIT_MS, "description": "[wait] How long to wait; with neither text nor selector, just waits."}
    });
    match props {
        Value::Object(m) => m,
        _ => Map::new(),
    }
}

/// The page an action goes to, of those matching `target` (all of the
/// workspace's without one): the one the agent opened or used last, whether
/// or not it has loaded yet. Waits up to `connect_wait` for it to connect.
async fn pick_page(ws: &str, holder: &str, target: Option<&Target>, connect_wait: Duration) -> Result<Arc<Entry>, ToolError> {
    let deadline = tokio::time::Instant::now() + connect_wait;
    let mut entries = matching(ws, target)?;
    while entries.is_empty() && Opening::running(ws) && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(25)).await;
        entries = matching(ws, target)?;
    }
    // Several pages may be loaded at once, and each polls all the time: the
    // agent means the one it opened, not whichever asked last.
    let Some(entry) = entries.into_iter().max_by_key(|e| e.agent_order()) else {
        return Err(ToolError::exec("No page is open for this workspace. call preview with action 'open' first."));
    };
    // A page the agent closed, or left unused until it lapsed, is loaded
    // nowhere now: ask for it again rather than wait for nothing.
    if entry.agent_page().is_none() {
        if let Some(t) = entry.agent_target() {
            entry.agent_opened(holder, t);
            announce(&entry);
        }
    }
    let left = deadline.saturating_duration_since(tokio::time::Instant::now());
    if !entry.agent.connected() && !entry.agent.wait_connected(left).await {
        return Err(ToolError::exec(not_connected(&entry, connect_wait).await));
    }
    entry.agent_used(holder);
    Ok(entry)
}

/// The agent's pages in the workspace, narrowed to `target` when given.
pub(super) fn matching(ws: &str, target: Option<&Target>) -> Result<Vec<Arc<Entry>>, ToolError> {
    let mut kept = vec![];
    for e in global().list(Some(ws)).into_iter().filter(|e| e.audience == Audience::Agent) {
        if target.map(|t| matches(&e, t, ws)).transpose()?.unwrap_or(true) {
            kept.push(e);
        }
    }
    Ok(kept)
}

/// Why no page answered: the server behind it is down, no app window loads it,
/// or the page does not load.
async fn not_connected(entry: &Entry, waited: Duration) -> String {
    if let Backend::Upstream(t) = &entry.backend {
        if !accepts(&t.authority()).await {
            return server_down(&t.origin());
        }
    }
    let followed = crate::broadcaster::broadcaster().subscriber_count() > 0;
    why_not_connected(entry, waited, appv3_core::auth::is_desktop_session(), followed)
}

/// Whether something listens at `authority` (`host:port`).
async fn accepts(authority: &str) -> bool {
    matches!(tokio::time::timeout(Duration::from_secs(1), tokio::net::TcpStream::connect(authority)).await, Ok(Ok(_)))
}

fn server_down(origin: &str) -> String {
    format!("Nothing answers at {origin}: the server is not running, or is still starting. Start it and wait until it listens, then retry; opening the page again does not help before that.")
}

/// [`not_connected`] for a server the desktop app started or not (`desktop`),
/// with an app window or the desktop app reading its events or not (`followed`).
fn why_not_connected(entry: &Entry, waited: Duration, desktop: bool, followed: bool) -> String {
    let secs = waited.as_secs_f32().ceil();
    match (desktop, followed) {
        (false, false) => {
            return "This server runs without the OpenAgentd desktop app, so no hidden window can load the page. Ask the human to open the Preview tab in an OpenAgentd window, or to run the desktop app on this computer, then retry.".to_string();
        }
        // The desktop app follows the server it started, windows open or not.
        (true, false) => {
            return "The OpenAgentd desktop app is not connected to this server yet, so nothing loads the page. Retry in a few seconds; if it keeps failing, ask the human to reopen the desktop app.".to_string();
        }
        _ => {}
    }
    let shown = describe(entry);
    let loader = if desktop {
        "The OpenAgentd desktop app loads it out of sight while the Preview tab is closed."
    } else {
        "This server runs without the OpenAgentd desktop app, so only an open OpenAgentd window or the Preview tab loads it."
    };
    format!("The page did not connect within {secs} s. {loader} Check that {shown} answers (preview action 'logs' shows its console), then retry; opening it again does not help while the page cannot load.")
}

fn cap(mut text: String, max: usize) -> String {
    if text.chars().count() > max {
        text = text.chars().take(max).collect();
        text.push_str("\n… (truncated)");
    }
    text
}

fn action_of(command: &Value) -> &str {
    command.get("action").and_then(Value::as_str).unwrap_or("")
}

async fn page(ctx: &ToolContext, ws: &str, target: Option<Target>, command: Value, timeout: Duration, connect_wait: Duration) -> ToolResult {
    let entry = pick_page(ws, &holder(ctx), target.as_ref(), connect_wait).await?;
    let action = action_of(&command).to_string();
    let result = match entry.agent.run(command, timeout).await {
        Ok(result) => result,
        // A ref from an older snapshot: the page as it is now saves a call.
        Err(AgentError::Page(why)) if why.contains("take a new snapshot") => {
            let view = page_view(&entry, None, None, None, AFTER_ACTION_WAIT).await;
            return Err(ToolError::exec(with_view(why, view, "")));
        }
        // The page that counted as connected (it polled moments ago) is
        // gone: say why nothing loads it, as when none had connected.
        Err(AgentError::NotConnected) => return Err(ToolError::exec(not_connected(&entry, timeout).await)),
        Err(e) => return Err(ToolError::exec(e.to_string())),
    };
    let text = step_text(&action, &result);
    if SHOWS_PAGE_AFTER.contains(&action.as_str()) {
        // After navigate, the page is on its way to the path it was sent to.
        let to = (action == "navigate").then(|| result.get("text").and_then(Value::as_str).and_then(navigated_path)).flatten();
        let view = page_view(&entry, to.as_deref(), None, None, AFTER_ACTION_WAIT).await;
        return Ok(ToolOutput::text(with_view(text, view, "")));
    }
    let text = if returns_page_content(&action) { format!("{UNTRUSTED_NOTE}\n{text}") } else { text };
    Ok(ToolOutput::text(cap(text, MAX_PAGE_OUTPUT_CHARS)))
}

#[cfg(test)]
pub(super) mod tests {
    use super::super::preview_view::UNTRUSTED_NOTE;
    use super::*;
    use appv3_preview::console::ConsoleEntry;

    pub(in crate::tools) fn ctx(ws: &Path) -> ToolContext {
        ToolContext {
            session_id: None,
            agent_name: "code".into(),
            tool_call_id: "c1".into(),
            paths: Arc::new(appv3_tools::WorkspacePaths::new(ws, None)),
            workspace: Some(ws.to_string_lossy().to_string()),
            output: None,
            metadata: Default::default(),
            messages: None,
        }
    }

    pub(in crate::tools) fn text(r: ToolResult) -> String {
        match r {
            Ok(ToolOutput::Text(t)) => t,
            other => panic!("{other:?}"),
        }
    }

    pub(in crate::tools) fn ctx_as(ws: &Path, session: &str) -> ToolContext {
        ToolContext { session_id: Some(session.into()), ..ctx(ws) }
    }

    /// Sessions from before the rename call the tool `browser`, with the
    /// same arguments: those calls run `preview`.
    #[test]
    fn a_call_by_the_former_name_runs_preview() {
        let mut set = appv3_tools::ToolSet::new();
        set.add(Arc::new(PreviewTool));
        assert_eq!(appv3_tools::resolve_tool_alias(&set, "browser", r#"{"action": "open", "url": "http://localhost:3000"}"#).as_deref(), Some(PREVIEW_TOOL));
        assert_eq!(appv3_tools::resolve_tool_alias(&set, "browser", r#"{"action": "snapshot"}"#).as_deref(), Some(PREVIEW_TOOL));
    }

    #[tokio::test]
    async fn a_server_nothing_listens_on_is_reported_as_down() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let authority = listener.local_addr().unwrap().to_string();
        assert!(accepts(&authority).await, "a listening server is not reported as down");
        drop(listener);
        assert!(!accepts(&authority).await);
        assert!(server_down("http://localhost:5191").starts_with("Nothing answers at http://localhost:5191: the server is not running"));
    }

    #[tokio::test]
    async fn a_page_nothing_loads_is_explained_by_who_could_load_it() {
        let dir = tempfile::tempdir().unwrap();
        let ws = workspace_of(dir.path());
        let info = global().ensure(&ws, Audience::Agent, static_backend(Path::new(&ws)), None).await.unwrap();
        let entry = global().get(&info.id).unwrap();
        let wait = Duration::from_secs(8);

        let standalone = why_not_connected(&entry, wait, false, false);
        assert_eq!(standalone, "This server runs without the OpenAgentd desktop app, so no hidden window can load the page. Ask the human to open the Preview tab in an OpenAgentd window, or to run the desktop app on this computer, then retry.");
        let standalone_followed = why_not_connected(&entry, wait, false, true);
        assert!(
            standalone_followed.starts_with(
                "The page did not connect within 8 s. This server runs without the OpenAgentd desktop app, so only an open OpenAgentd window or the Preview tab loads it."
            ),
            "{standalone_followed}"
        );
        let desktop = why_not_connected(&entry, wait, true, true);
        assert!(
            desktop.starts_with(
                "The page did not connect within 8 s. The OpenAgentd desktop app loads it out of sight while the Preview tab is closed. Check that workspace files answers"
            ),
            "{desktop}"
        );
        let desktop_starting = why_not_connected(&entry, wait, true, false);
        assert!(desktop_starting.starts_with("The OpenAgentd desktop app is not connected to this server yet"), "{desktop_starting}");
        global().close(&info.id);
    }

    pub(in crate::tools) fn workspace_of(dir: &Path) -> String {
        crate::manager::validate_workspace(&dir.to_string_lossy(), true).unwrap()
    }

    /// Whether the feed told app windows about `id` (other tests' pages are
    /// announced on the same feed).
    pub(in crate::tools) fn announced(feed: &mut tokio::sync::mpsc::UnboundedReceiver<Value>, id: &str) -> bool {
        std::iter::from_fn(|| feed.try_recv().ok()).any(|e| e["preview_id"] == json!(id))
    }

    #[tokio::test]
    async fn a_deleted_session_lets_go_of_its_pages() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.html"), "<html></html>").unwrap();
        let c = ctx_as(dir.path(), "deleted-session");
        text(PreviewTool.run(&c, json!({"action": "open", "path": "a.html"})).await);
        let entry = global().list(Some(&workspace_of(dir.path()))).pop().unwrap();
        let mut feed = crate::broadcaster::broadcaster().tap(AGENT_PAGES_EVENT);

        release_session("deleted-session");
        assert_eq!(entry.agent_page(), None);
        assert!(announced(&mut feed, &entry.id));
        global().close(&entry.id);
    }

    #[tokio::test]
    async fn a_lapsed_page_is_announced_to_the_windows() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.html"), "<html></html>").unwrap();
        text(PreviewTool.run(&ctx_as(dir.path(), "lapsed"), json!({"action": "open", "path": "a.html"})).await);
        let entry = global().list(Some(&workspace_of(dir.path()))).pop().unwrap();
        let mut feed = crate::broadcaster::broadcaster().tap(AGENT_PAGES_EVENT);
        // What the server's sweep does with a page whose last hold lapsed.
        global().announce_dropped(&entry);
        assert!(announced(&mut feed, &entry.id));
        global().close(&entry.id);
    }

    /// After `close` no hidden copy loads the page; a later action must ask
    /// for one again instead of waiting for a page nothing loads.
    #[tokio::test]
    async fn a_page_action_after_close_loads_the_page_again() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.html"), "<html></html>").unwrap();
        let c = ctx_as(dir.path(), "reopen");
        text(PreviewTool.run(&c, json!({"action": "open", "path": "a.html"})).await);
        let entry = global().list(Some(&workspace_of(dir.path()))).pop().unwrap();
        text(PreviewTool.run(&c, json!({"action": "close"})).await);
        // An app window loads the page only once it is told to.
        let mut feed = crate::broadcaster::broadcaster().tap(AGENT_PAGES_EVENT);
        let window = {
            let entry = entry.clone();
            tokio::spawn(async move {
                while feed.recv().await.is_some_and(|e| e["preview_id"] != json!(entry.id)) {}
                let (_stop, rx) = tokio::sync::watch::channel(false);
                let cmd = entry.agent.next(Duration::from_secs(5), rx).await.unwrap();
                entry.agent.resolve(serde_json::from_value(json!({"id": cmd.id, "ok": true, "result": {"text": "Page: /a.html"}})).unwrap());
            })
        };
        let out = text(run_with(&c, json!({"action": "snapshot"}), Duration::from_secs(5)).await);
        assert!(out.contains("Page: /a.html"), "{out}");
        assert!(entry.held_by("reopen"));
        window.await.unwrap();
        global().close(&entry.id);
    }

    #[tokio::test]
    async fn runs_page_actions_in_the_open_preview() {
        // Needs no app window attached to the global feed.
        let _clients = crate::broadcaster::TEST_CLIENTS_LOCK.lock().await;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("page.html"), "<html></html>").unwrap();
        let c = ctx(dir.path());
        let t = PreviewTool;
        let err = t.run(&c, json!({"action": "snapshot"})).await.unwrap_err().to_string();
        assert!(err.contains("No page is open"), "{err}");
        text(t.run(&c, json!({"action": "open", "path": "page.html"})).await);
        let err = run_with(&c, json!({"action": "snapshot"}), Duration::from_millis(50)).await.unwrap_err().to_string();
        assert!(err.starts_with("This server runs without the OpenAgentd desktop app"), "{err}");

        let ws = crate::manager::validate_workspace(&dir.path().to_string_lossy(), true).unwrap();
        let entry = global().list(Some(&ws)).pop().unwrap();
        let page = {
            let entry = entry.clone();
            tokio::spawn(async move {
                let (_stop, rx) = tokio::sync::watch::channel(false);
                for _ in 0..2 {
                    let cmd = entry.agent.next(Duration::from_secs(5), rx.clone()).await.unwrap();
                    let result = match cmd.command["action"].as_str() {
                        Some("snapshot") => json!({"text": "Page: /page.html\n[e1] button \"Go\""}),
                        _ => {
                            json!({"element": {"tag": "button", "path": "/page.html", "selector": "body > button", "text": "Go", "source": {"file": "src/App.tsx", "line": 7, "component": "App"}, "rect": {"x": 1.2, "y": 2.0, "width": 40.4, "height": 20.0}, "styles": {"color": "red"}, "outerHTML": "<button>Go</button>"}})
                        }
                    };
                    entry.agent.resolve(serde_json::from_value(json!({"id": cmd.id, "ok": true, "result": result})).unwrap());
                }
            })
        };
        while !entry.agent.connected() {
            tokio::task::yield_now().await;
        }
        let snap = text(t.run(&c, json!({"action": "snapshot"})).await);
        assert!(snap.starts_with(UNTRUSTED_NOTE) && snap.contains("[e1] button \"Go\""), "{snap}");
        let el = text(t.run(&c, json!({"action": "inspect", "ref": "e1"})).await);
        for want in [
            "Element <button> at /page.html",
            "selector: body > button",
            "source: src/App.tsx:7, component App",
            "box: 40×20 at (1, 2)",
            "styles: color: red",
            "html:\n<button>Go</button>",
        ] {
            assert!(el.contains(want), "{want} in {el}");
        }
        page.await.unwrap();
        global().close(&entry.id);
    }

    #[tokio::test]
    async fn waits_for_a_page_that_connects_just_after_the_action() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("late.html"), "<html></html>").unwrap();
        let c = ctx(dir.path());
        let t = PreviewTool;
        text(t.run(&c, json!({"action": "open", "path": "late.html"})).await);
        let ws = crate::manager::validate_workspace(&dir.path().to_string_lossy(), true).unwrap();
        let entry = global().list(Some(&ws)).pop().unwrap();
        assert!(!entry.agent.connected());
        // The page's first poll arrives after the action was issued.
        let page = {
            let entry = entry.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(150)).await;
                let (_stop, rx) = tokio::sync::watch::channel(false);
                let cmd = entry.agent.next(Duration::from_secs(5), rx).await.unwrap();
                assert_eq!(cmd.command["action"], "snapshot");
                entry.agent.resolve(serde_json::from_value(json!({"id": cmd.id, "ok": true, "result": {"text": "Page: /late.html"}})).unwrap());
            })
        };
        let out = text(run_with(&c, json!({"action": "snapshot"}), Duration::from_secs(5)).await);
        assert!(out.contains("Page: /late.html"), "{out}");
        page.await.unwrap();
        global().close(&entry.id);
    }

    #[tokio::test]
    async fn fails_with_guidance_when_no_page_connects_in_time() {
        let _clients = crate::broadcaster::TEST_CLIENTS_LOCK.lock().await;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("none.html"), "<html></html>").unwrap();
        let c = ctx(dir.path());
        let t = PreviewTool;
        text(t.run(&c, json!({"action": "open", "path": "none.html"})).await);
        // An app window is open (it reads the global feed), yet the page never polls.
        let _window = crate::broadcaster::broadcaster().attach();
        let start = std::time::Instant::now();
        let err = run_with(&c, json!({"action": "click", "ref": "e1"}), Duration::from_millis(100)).await.unwrap_err().to_string();
        assert!(err.starts_with("The page did not connect within 1 s.") && err.contains("workspace files answers") && err.contains("opening it again does not help"), "{err}");
        assert!(start.elapsed() >= Duration::from_millis(90));
        let ws = crate::manager::validate_workspace(&dir.path().to_string_lossy(), true).unwrap();
        global().close(&global().list(Some(&ws)).pop().unwrap().id);
    }

    /// A page that polled a moment ago counts as connected, yet its window
    /// has closed: the agent is told why nothing loads it, not to retry or
    /// open it again (drive's `preview` phone run, after another journey
    /// used the workspace's file listener).
    #[tokio::test(start_paused = true)]
    async fn a_page_that_just_went_away_is_reported_as_not_connected() {
        let _clients = crate::broadcaster::TEST_CLIENTS_LOCK.lock().await;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("gone.html"), "<html></html>").unwrap();
        let c = ctx(dir.path());
        text(PreviewTool.run(&c, json!({"action": "open", "path": "gone.html"})).await);
        let ws = crate::manager::validate_workspace(&dir.path().to_string_lossy(), true).unwrap();
        let entry = global().list(Some(&ws)).pop().unwrap();
        let _window = crate::broadcaster::broadcaster().attach();
        // One last poll, then the window closes.
        let (_stop, rx) = tokio::sync::watch::channel(false);
        assert!(entry.agent.next(Duration::ZERO, rx).await.is_none());
        assert!(entry.agent.connected());
        let err = run_with(&c, json!({"action": "click", "selector": "button"}), Duration::from_secs(1)).await.unwrap_err().to_string();
        assert!(err.starts_with("The page did not connect within") && err.contains("opening it again does not help"), "{err}");
        global().close(&entry.id);
    }

    /// The human has the same file open and loaded: the agent's actions wait
    /// for the agent's own page, and its console is not the human's.
    #[tokio::test]
    async fn an_action_never_reaches_the_page_the_human_has_open() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.html"), "<html></html>").unwrap();
        let c = ctx(dir.path());
        let ws = workspace_of(dir.path());
        let theirs = global().ensure(&ws, Audience::Human, static_backend(Path::new(&ws)), None).await.unwrap();
        let theirs = global().get(&theirs.id).unwrap();
        theirs.push_console(vec![ConsoleEntry { level: "error".into(), message: "human only".into(), url: "/a.html".into(), ts: 0.0 }]);
        let (human_page, human_saw) = fake_page(theirs.clone(), |_| Ok(json!({"text": "the human's page"})));
        while !theirs.agent.connected() {
            tokio::task::yield_now().await;
        }
        let none = PreviewTool.run(&c, json!({"action": "snapshot"})).await.unwrap_err().to_string();
        assert!(none.contains("No page is open"), "{none}");

        text(PreviewTool.run(&c, json!({"action": "open", "path": "a.html"})).await);
        let mine = matching(&ws, None).unwrap().pop().unwrap();
        assert_ne!(mine.id, theirs.id);
        let (agent_page, _) = fake_page(mine.clone(), |_| Ok(json!({"text": "the agent's page"})));
        let out = text(PreviewTool.run(&c, json!({"action": "snapshot"})).await);
        assert!(out.contains("the agent's page"), "{out}");
        assert!(!text(PreviewTool.run(&c, json!({"action": "logs"})).await).contains("human only"));
        assert!(human_saw.lock().unwrap().is_empty());
        human_page.abort();
        agent_page.abort();
        global().close(&mine.id);
        global().close(&theirs.id);
    }

    /// Logs: an agent's pages failed whenever its session was not on screen,
    /// since only that view asked a window to load them.
    #[tokio::test]
    async fn open_tells_every_app_window_which_page_to_keep_loaded() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("kept.html"), "<html></html>").unwrap();
        let c = ctx(dir.path());
        let mut announced = crate::broadcaster::broadcaster().tap(AGENT_PAGES_EVENT);
        text(PreviewTool.run(&c, json!({"action": "open", "path": "./kept.html"})).await);
        let ws = crate::manager::validate_workspace(&dir.path().to_string_lossy(), true).unwrap();
        let entry = global().list(Some(&ws)).pop().unwrap();
        assert_eq!(entry.agent_page(), Some(json!({"kind": "file", "path": "kept.html"})));
        // Previews other tests open at the same time are announced too.
        let event = std::iter::from_fn(|| announced.try_recv().ok()).find(|e| e["preview_id"] == json!(entry.id)).expect("announced on the global feed");
        assert_eq!(event["workspace"], json!(ws));
        global().close(&entry.id);
    }

    /// Logs: `open` and `snapshot` sent in one batch; the snapshot ran first
    /// and found no preview.
    #[tokio::test]
    async fn a_page_action_sent_with_open_waits_for_it() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("batch.html"), "<html></html>").unwrap();
        let c = ctx(dir.path());
        let ws = crate::manager::validate_workspace(&dir.path().to_string_lossy(), true).unwrap();
        let opening = Opening::start(&ws);
        let snapshot = tokio::spawn({
            let c = ctx(dir.path());
            async move { run_with(&c, json!({"action": "snapshot"}), Duration::from_secs(5)).await }
        });
        tokio::time::sleep(Duration::from_millis(100)).await;
        text(PreviewTool.run(&c, json!({"action": "open", "path": "batch.html"})).await);
        drop(opening);
        let entry = global().list(Some(&ws)).pop().unwrap();
        let (_stop, rx) = tokio::sync::watch::channel(false);
        let cmd = entry.agent.next(Duration::from_secs(5), rx).await.unwrap();
        entry.agent.resolve(serde_json::from_value(json!({"id": cmd.id, "ok": true, "result": {"text": "Page: /batch.html"}})).unwrap());
        assert!(text(snapshot.await.unwrap()).contains("Page: /batch.html"));
        global().close(&entry.id);
    }

    /// Logs: with several pages loaded, a snapshot after `open` went to (and
    /// asked the user about) another site: whichever page had polled last.
    #[tokio::test]
    async fn a_page_action_goes_to_the_page_the_agent_opened_last() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("first.html"), "<html></html>").unwrap();
        let c = ctx(dir.path());
        let ws = crate::manager::validate_workspace(&dir.path().to_string_lossy(), true).unwrap();
        // A page answers every snapshot with its own name.
        let serve = |entry: Arc<Entry>, name: &'static str| {
            tokio::spawn(async move {
                let (_stop, rx) = tokio::sync::watch::channel(false);
                while let Some(cmd) = entry.agent.next(Duration::from_secs(5), rx.clone()).await {
                    entry.agent.resolve(serde_json::from_value(json!({"id": cmd.id, "ok": true, "result": {"text": format!("Page: {name}")}})).unwrap());
                }
            })
        };
        text(PreviewTool.run(&c, json!({"action": "open", "path": "first.html"})).await);
        let first = global().list(Some(&ws)).pop().unwrap();
        let first_page = serve(first.clone(), "first");
        while !first.agent.connected() {
            tokio::task::yield_now().await;
        }
        text(PreviewTool.run(&c, json!({"action": "open", "url": "http://localhost:59173"})).await);
        let second = global().list(Some(&ws)).into_iter().find(|e| e.id != first.id).unwrap();
        // The page just opened is the one meant, though it has not loaded yet
        // and another page is polling.
        let snapshot = tokio::spawn({
            let c = ctx(dir.path());
            async move { run_with(&c, json!({"action": "snapshot"}), Duration::from_secs(5)).await }
        });
        tokio::time::sleep(Duration::from_millis(100)).await;
        let second_page = serve(second.clone(), "second");
        assert!(text(snapshot.await.unwrap()).contains("Page: second"));
        // A call that names a page goes there, and that page is then the latest.
        assert!(text(PreviewTool.run(&c, json!({"action": "snapshot", "path": "first.html"})).await).contains("Page: first"));
        assert!(text(PreviewTool.run(&c, json!({"action": "snapshot"})).await).contains("Page: first"));
        first_page.abort();
        second_page.abort();
        global().close(&first.id);
        global().close(&second.id);
    }

    /// The Preview tab is local only: a public page is refused with where to
    /// go instead, and a server on this computer opens.
    #[tokio::test]
    async fn opens_only_pages_on_this_computer() {
        let dir = tempfile::tempdir().unwrap();
        let c = ctx(dir.path());
        let ws = workspace_of(dir.path());
        for public in ["https://example.com", "example.com/docs", "http://192.168.1.20:3000/"] {
            let err = PreviewTool.run(&c, json!({"action": "open", "url": public})).await.unwrap_err().to_string();
            assert!(err.contains("only opens pages on this computer") && err.contains("web tool"), "{public}: {err}");
        }
        assert!(global().list(Some(&ws)).is_empty(), "a refused address opens nothing");
        let opened = text(PreviewTool.run(&c, json!({"action": "open", "url": "http://127.0.0.1:5173"})).await);
        assert!(opened.starts_with("Opening http://127.0.0.1:5173/ in the human's Preview tab"), "{opened}");
        for e in global().list(Some(&ws)) {
            global().close(&e.id);
        }
    }

    #[tokio::test]
    async fn opens_files_and_reads_their_console() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("landing.html"), "<html></html>").unwrap();
        let c = ctx(dir.path());
        let t = PreviewTool;
        assert!(text(t.run(&c, json!({"action": "logs"})).await).starts_with("No page is open"));
        let opened = text(t.run(&c, json!({"action": "open", "path": "landing.html"})).await);
        assert!(opened.contains("Opening landing.html in the human's Preview tab"), "{opened}");
        assert!(t.run(&c, json!({"action": "open", "url": "http://example.com"})).await.is_err());
        assert!(t.run(&c, json!({"action": "open", "path": "../x.html"})).await.is_err());

        let ws = crate::manager::validate_workspace(&dir.path().to_string_lossy(), true).unwrap();
        let entry = global().list(Some(&ws)).pop().unwrap();
        entry.push_console(vec![
            ConsoleEntry { level: "log".into(), message: "hello".into(), url: "/landing.html".into(), ts: 0.0 },
            ConsoleEntry { level: "error".into(), message: "boom".into(), url: "/landing.html".into(), ts: 0.0 },
        ]);
        let all = text(t.run(&c, json!({"action": "logs"})).await);
        assert!(all.contains("2 of 2 entries") && all.find("boom") < all.find("hello"), "{all}");
        let errors = text(t.run(&c, json!({"action": "logs", "level": "error", "path": "landing.html", "clear": true})).await);
        assert!(errors.contains("[error]") && !errors.contains("hello") && errors.contains("Console cleared."), "{errors}");
        assert!(text(t.run(&c, json!({"action": "logs"})).await).contains("(no entries)"));
        global().close(&entry.id);
    }

    /// A stand-in for the page's inspector: answers every command with
    /// `answer(command)` and records the commands it got.
    pub(in crate::tools) fn fake_page(
        entry: Arc<Entry>,
        answer: impl Fn(&Value) -> Result<Value, String> + Send + 'static,
    ) -> (tokio::task::JoinHandle<()>, Arc<Mutex<Vec<Value>>>) {
        let seen = Arc::new(Mutex::new(vec![]));
        let log = seen.clone();
        let task = tokio::spawn(async move {
            let (_stop, rx) = tokio::sync::watch::channel(false);
            while let Some(cmd) = entry.agent.next(Duration::from_secs(10), rx.clone()).await {
                log.lock().unwrap().push(cmd.command.clone());
                let reply = match answer(&cmd.command) {
                    Ok(result) => json!({"id": cmd.id, "ok": true, "result": result}),
                    Err(e) => json!({"id": cmd.id, "ok": false, "error": e}),
                };
                entry.agent.resolve(serde_json::from_value(reply).unwrap());
            }
        });
        (task, seen)
    }
}
