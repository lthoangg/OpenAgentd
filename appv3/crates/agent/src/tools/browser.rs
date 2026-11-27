//! `browser` — open a page in the user's Browser tab, read its console, and
//! drive it (snapshot, click, fill, …).
//!
//! The tool was called `preview` before v3.62.0; older sessions still hold
//! calls by that name (`appv3_tools::TOOL_ALIASES`, `data/tools.json`).
//!
//! The tool starts (or reuses) the workspace's preview listener; the web UI
//! sees the call's `tool_end` and loads the page (in the Browser tab, or in
//! a hidden background frame while the app is open). Console output is
//! captured by the in-page inspector, and page commands are run by it, so
//! both work only while the page is loaded.
//!
//! A URL on another machine is a site: the desktop app shows it in a browser
//! view with a profile of its own, where the user may be signed in, so the
//! agent uses it only once the user allowed the site (`browser_site`).
//! What a call may say is checked in `browser_args`.

use super::browser_args::{parse_args, plan_mode_refusal, Args, Target, DEFAULT_LIMIT, MAX_LIMIT, MAX_WAIT_MS};
use super::browser_site::{self, site_of};
use super::browser_view::{bare_path, device_size, navigated_path, page_view, returns_page_content, step_text, untrusted_note, with_view, AFTER_ACTION_WAIT, SHOWS_PAGE_AFTER};
use super::invalid_args;
use appv3_preview::agent::AgentError;
use appv3_preview::Release;
use appv3_preview::{global, parse_url_target, resolve_workspace_file, static_backend, url_path, Backend, Entry};
use appv3_tools::{Tool, ToolContext, ToolError, ToolOutput, ToolResult};
use async_trait::async_trait;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

pub const BROWSER_TOOL: &str = "browser";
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

pub struct BrowserTool;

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
    let ws = ctx.workspace.clone().filter(|w| !w.is_empty()).ok_or_else(|| ToolError::exec("The browser needs a workspace."))?;
    crate::manager::validate_workspace(&ws, true).map_err(ToolError::exec)
}

fn fmt_time(ts: f64) -> String {
    chrono::DateTime::from_timestamp_millis(ts as i64).map(|d| d.format("%H:%M:%S").to_string()).unwrap_or_default()
}

/// Does `entry` serve `target`?
fn matches(entry: &Entry, target: &Target, ws: &str) -> Result<bool, ToolError> {
    Ok(match (target, &entry.backend) {
        (Target::Url(u), Backend::Upstream(t)) => {
            // A site's address is no local server's.
            parse_url_target(u).is_ok_and(|(want, _)| t.origin_aliases().contains(&want.origin()))
        }
        (Target::Path(_), Backend::Static(root)) => root == &appv3_tools::denied::resolve(Path::new(ws)),
        (Target::Url(u), Backend::Site(site)) => site_of(u).is_some_and(|(wanted, _)| &wanted == site),
        _ => false,
    })
}

fn describe(entry: &Entry) -> String {
    match &entry.backend {
        Backend::Upstream(t) => t.origin(),
        Backend::Static(_) => "workspace files".to_string(),
        Backend::Site(site) => entry.page_url().unwrap_or_else(|| site.origin.clone()),
    }
}

/// Can anything load a page now: the desktop app that started the server,
/// or an app window that keeps the agent's pages loaded (it lists them;
/// a phone does not)? Without one, waiting for a page is waiting for nothing.
fn something_loads_pages() -> bool {
    global().page_loader_present() || appv3_core::auth::is_desktop_session()
}

async fn open(ctx: &ToolContext, ws: &str, target: Target, device: Option<&'static str>, connect_wait: Duration) -> ToolResult {
    if let Target::Url(u) = &target {
        if let Some((site, url)) = site_of(u) {
            let backend = Backend::Site(site.clone());
            let mut text = match browser_site::open(ctx, ws, site, url.clone()).await? {
                ToolOutput::Text(t) => t,
                other => return Ok(other),
            };
            if device.is_some() {
                text.push_str(" The device size applies to local pages and workspace files only; a site shows at the Browser tab's size.");
            }
            // This site's page (not `matching`: a local server's address is not the site's).
            let entry = agents_latest(&global().list(Some(ws)).into_iter().filter(|e| e.backend == backend).collect::<Vec<_>>());
            // Only the desktop app shows a site: a browser window cannot.
            if let Some(entry) = entry.filter(|e| appv3_core::auth::is_desktop_session() || e.agent.connected()) {
                let site = browser_site::allowed_host(ctx, &entry).await.ok().flatten();
                let path = url.split_once("://").map(|(_, rest)| bare_path(rest.find('/').map(|i| &rest[i..]).unwrap_or("/")));
                let view = page_view(&entry, site.as_deref(), path, None, None, connect_wait).await;
                return Ok(ToolOutput::text(with_view(text, &entry, view, "")));
            }
            return Ok(ToolOutput::text(text));
        }
    }
    let (backend, path, shown, mut wanted) = match target {
        Target::Url(u) => {
            let (t, path) = parse_url_target(&u).map_err(ToolError::exec)?;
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
    if let Some(d) = device {
        wanted["device"] = json!(d);
    }
    let info = global().ensure(ws, backend, None).await.map_err(ToolError::exec)?;
    let entry = global().get(&info.id);
    if let Some(e) = &entry {
        e.agent_opened(&holder(ctx), wanted);
    }
    // Any app window loads the page now, without waiting for this call to
    // end or for its session to be on screen.
    crate::broadcaster::publish(AGENT_PAGES_EVENT, json!({"workspace": ws, "preview_id": info.id}));
    let errors = entry.map(|e| e.console_error_count()).unwrap_or(0);
    let size = device.map(|d| {
        let (w, h) = device_size(d);
        format!(" at {d} size ({w}×{h})")
    });
    let text = format!(
        "Opening {shown}{} in the user's Browser tab (served at {}{path}). Console errors captured so far: {errors}. The console is recorded only while the page is loaded; call browser with action 'logs' after it loads.",
        size.unwrap_or_default(),
        info.origin
    );
    let Some(entry) = global().get(&info.id).filter(|_| something_loads_pages()) else { return Ok(ToolOutput::text(text)) };
    let view = page_view(&entry, None, Some(bare_path(&path)), Some(&path), device.map(|d| device_size(d).0), connect_wait).await;
    Ok(ToolOutput::text(with_view(text, &entry, view, "The page has not loaded yet; take a snapshot to read it.")))
}

async fn logs(ctx: &ToolContext, ws: &str, target: Option<Target>, errors_only: bool, limit: usize, clear: bool) -> ToolResult {
    let mut entries: Vec<Arc<Entry>> = global().list(Some(ws));
    if let Some(t) = &target {
        let mut kept = vec![];
        for e in entries {
            if matches(&e, t, ws)? {
                kept.push(e);
            }
        }
        entries = kept;
    }
    if entries.is_empty() {
        return Ok(ToolOutput::text(
            "No page is open in the browser for this workspace. Call browser with action 'open' first; the console is recorded only while the user has the page open in the Browser tab.",
        ));
    }
    let path_filter = match &target {
        Some(Target::Path(p)) => Some(url_path(&resolve_workspace_file(Path::new(ws), p).map_err(ToolError::exec)?)),
        _ => None,
    };
    // A site's console is part of a page the user must have allowed.
    for e in &entries {
        if let Err(stop) = browser_site::allowed_host(ctx, e).await {
            return stop;
        }
    }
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
impl Tool for BrowserTool {
    fn name(&self) -> &str {
        BROWSER_TOOL
    }

    fn definition(&self) -> Value {
        let mut properties = json!({
            "action": {"type": "string", "enum": ["open", "close", "logs", "snapshot", "click", "fill", "press", "scroll", "navigate", "wait", "inspect", "handoff"], "description": "See the tool description."},
            "url": {"type": "string", "default": null, "description": "Local dev server URL (localhost, 127.0.0.1, ::1) or a public http(s) URL. For other actions, picks the open page; defaults to the one you used last."},
            "path": {"type": "string", "default": null, "description": "Workspace-relative HTML file to open instead of a URL (or, for page actions, logs and close, to pick that file's page)."},
            "device": {"type": "string", "enum": ["phone", "tablet", "desktop"], "default": null, "description": "[open] Screen size for a local page or file."},
            "level": {"type": "string", "enum": ["error", "all"], "default": "all", "description": "[logs] 'error' returns only errors."},
            "limit": {"type": "integer", "default": DEFAULT_LIMIT, "minimum": 1, "maximum": MAX_LIMIT, "description": "[logs] Most entries to return per page."},
            "clear": {"type": "boolean", "default": false, "description": "[logs] Clear the console after reading, so the next call shows only new entries."}
        });
        if let Some(p) = properties.as_object_mut() {
            p.extend(page_action_props());
        }
        json!({
            "type": "function",
            "function": {
                "name": BROWSER_TOOL,
                "description": "Use a page in the user's Browser tab. Use it to check a web UI you built or changed, or to do something on a website for the user; to only read a public page's text, use web_fetch.\nOpen: url (a local dev server you started, or a public page) or path (a workspace HTML file). Returns the loaded page's snapshot. A public page opens in the desktop app's own browser profile, where the user may be signed in; the user is asked once per site, so open one only when the task needs it.\nRead: 'snapshot' outlines the page with refs (e1, e2, …) on controls; 'inspect' gives an element's selector, source file, styles, and HTML; 'logs' gives console output, newest first.\nAct: 'click', 'fill' (value), 'press' (key), 'scroll' take a ref or a CSS selector; 'navigate' takes to (a path, back, forward, reload); 'wait' waits for text or a selector (gone=true: to disappear). click, fill, press and navigate return the new snapshot; older refs go stale. For several actions in one step, call browser from script.\nHandoff: only for a step you truly cannot do: the user's password or other secret, 2FA, CAPTCHA, payment, or a choice only they can make. text says what to do and why you can't; ref or selector marks the field. The turn pauses until they are done. Do every other step yourself.\n'close' when done (no url or path: all your pages); unused pages close after 15 minutes. No screenshots. Ask before submitting a form that changes real data.",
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
    let parsed = parse_args(&args).map_err(|e| invalid_args(BROWSER_TOOL, &e))?;
    follow_lapsed_pages();
    let plan_mode = ctx.metadata.lock().unwrap().get("interaction_mode").and_then(Value::as_str) == Some("plan");
    if let Some(refusal) = plan_mode.then(|| plan_mode_refusal(&parsed)).flatten() {
        return Err(ToolError::Execution(refusal));
    }
    let ws = workspace(ctx)?;
    match parsed {
        Args::Open { target, device } => {
            let _opening = Opening::start(&ws);
            open(ctx, &ws, target, device, connect_wait).await
        }
        Args::Logs { target, errors_only, limit, clear } => logs(ctx, &ws, target, errors_only, limit, clear).await,
        Args::Page { target, command, timeout } => page(ctx, &ws, target, command, timeout, connect_wait).await,
        Args::Close(target) => close(ctx, &ws, target),
        Args::Handoff { target, command, message } => handoff(ctx, &ws, target, command, message, connect_wait).await,
    }
}

/// Ask the user to do a step on the page that only they can do. The page
/// shows what is asked (and the field, when given), and the turn pauses on
/// a card until they answer it (`crate::browser_handoff`).
async fn handoff(ctx: &ToolContext, ws: &str, target: Option<Target>, command: Value, message: String, connect_wait: Duration) -> ToolResult {
    if ctx.metadata.lock().unwrap().get(crate::agent::UNATTENDED_META).and_then(Value::as_bool).unwrap_or(false) {
        return Err(ToolError::exec("Nobody is here to hand the page to: this turn runs unattended. Do what you can yourself, and say in your reply what is left for the user."));
    }
    if !browser_site::may_ask(ctx) {
        return Err(ToolError::exec("A handoff pauses the turn: call browser with action 'handoff' as a call of its own (not from a script)."));
    }
    let entry = pick_page(ws, &holder(ctx), target.as_ref(), connect_wait).await?;
    let site = match browser_site::allowed_host(ctx, &entry).await {
        Ok(site) => site,
        Err(stop) => return stop,
    };
    entry.agent.run(browser_site::for_site(command, site.as_deref()), Duration::from_secs(10)).await.map_err(|e| ToolError::exec(e.to_string()))?;
    crate::browser_handoff::ask(ctx, BROWSER_TOOL, &entry, site.as_deref(), &message).await
}

/// Let go of the page at `target`, or of every page this session holds.
fn close(ctx: &ToolContext, ws: &str, target: Option<Target>) -> ToolResult {
    let me = holder(ctx);
    let held: Vec<Arc<Entry>> = matching(ws, target.as_ref())?.into_iter().filter(|e| e.held_by(&me)).collect();
    if held.is_empty() {
        return Ok(ToolOutput::text(match &target {
            Some(Target::Url(t) | Target::Path(t)) => format!("This session has no page open at {t}."),
            None => "This session has no page open.".to_string(),
        }));
    }
    let (mut closed, mut kept) = (vec![], vec![]);
    for e in held {
        let name = e.agent_page().as_ref().map(target_name).unwrap_or_else(|| describe(&e));
        match e.agent_release(&me) {
            Release::Dropped => {
                announce(&e);
                closed.push(name);
            }
            Release::Kept => kept.push(name),
            Release::NotHeld => {}
        }
    }
    let mut out = vec![];
    match closed.as_slice() {
        [] => {}
        [one] => out.push(format!("Closed {one}: it no longer runs out of sight. If the user has it open in the Browser tab, it stays there.")),
        many => out.push(format!("Closed {} pages: {}. They no longer run out of sight; one the user has open in the Browser tab stays there.", many.len(), many.join(", "))),
    }
    match kept.as_slice() {
        [] => {}
        [one] => out.push(format!("Closed {one} for this session. Another session still uses it, so it stays loaded.")),
        many => out.push(format!("Closed {} for this session. Another session still uses them, so they stay loaded.", many.join(", "))),
    }
    Ok(ToolOutput::text(out.join(" ")))
}

/// How a page the agent opened is named back to it: the address or file it gave.
fn target_name(target: &Value) -> String {
    target.get("url").or_else(|| target.get("path")).and_then(Value::as_str).unwrap_or_default().to_string()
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
        "ref": {"type": "string", "default": null, "description": "[click, fill, press, scroll, inspect, handoff] Element ref from the latest snapshot, e.g. e3."},
        "selector": {"type": "string", "default": null, "description": "[click, fill, press, scroll, inspect, wait, snapshot, handoff] CSS selector instead of a ref. For snapshot, limits the outline to that element."},
        "value": {"type": "string", "default": null, "description": "[fill] Text for a field, an option's value or label for a select, or true/false for a checkbox."},
        "key": {"type": "string", "default": null, "description": "[press] Key name, e.g. Enter, Escape, Tab, ArrowDown, or a character. Goes to ref/selector, else the focused element."},
        "to": {"type": "string", "default": null, "description": "[navigate] Path on the page's site such as /pricing, or back, forward, reload. [scroll] top or bottom."},
        "dy": {"type": "number", "default": null, "description": "[scroll] Pixels to scroll down (negative scrolls up); defaults to most of a screen."},
        "text": {"type": "string", "default": null, "description": "[wait] Text to wait for. [handoff] What the user should do."},
        "gone": {"type": "boolean", "default": false, "description": "[wait] Wait for the text or selector to disappear instead."},
        "timeout_ms": {"type": "integer", "default": 5000, "minimum": 0, "maximum": MAX_WAIT_MS, "description": "[wait] How long to wait; with neither text nor selector, simply waits this long."}
    });
    match props {
        Value::Object(m) => m,
        _ => Map::new(),
    }
}

/// Of `entries`, the page the agent opened or used last, whether or not it
/// has loaded yet.
pub(super) fn agents_latest(entries: &[Arc<Entry>]) -> Option<Arc<Entry>> {
    entries.iter().filter(|e| e.agent_order() > 0).max_by_key(|e| e.agent_order()).cloned()
}

/// The preview a page action goes to, of those matching `target` (all of
/// the workspace's without one): the one the agent opened or used last,
/// else the one whose page polled most recently. Waits up to `connect_wait`
/// for its page to connect.
async fn pick_page(ws: &str, holder: &str, target: Option<&Target>, connect_wait: Duration) -> Result<Arc<Entry>, ToolError> {
    let deadline = tokio::time::Instant::now() + connect_wait;
    let mut entries = matching(ws, target)?;
    while entries.is_empty() && Opening::running(ws) && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(25)).await;
        entries = matching(ws, target)?;
    }
    if entries.is_empty() {
        return Err(ToolError::exec("No page is open in the browser for this workspace. Call browser with action 'open' first."));
    }
    // A page the agent closed, or left unused until it lapsed, is loaded
    // nowhere now: ask for it again rather than wait for nothing.
    if agents_latest(&entries).is_none() && !entries.iter().any(|e| e.agent.connected()) {
        if let Some((e, t)) = entries.iter().find_map(|e| e.agent_target().map(|t| (e, t))) {
            e.agent_opened(holder, t);
            announce(e);
        }
    }
    // Several pages may be loaded at once, and each polls all the time: the
    // agent means the one it opened, not whichever asked last.
    if let Some(entry) = agents_latest(&entries) {
        if !entry.agent.connected() {
            entry.agent.wait_connected(deadline.saturating_duration_since(tokio::time::Instant::now())).await;
        }
        if !entry.agent.connected() {
            return Err(ToolError::exec(not_connected(&[entry], connect_wait)));
        }
        entry.agent_used(holder);
        return Ok(entry);
    }
    let best = |entries: &[Arc<Entry>]| entries.iter().filter(|e| e.agent.connected()).max_by_key(|e| e.agent.last_seen()).cloned();
    if best(&entries).is_none() {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        futures::future::select_all(entries.iter().map(|e| Box::pin(e.agent.wait_connected(left)))).await;
    }
    let entry = best(&entries).ok_or_else(|| ToolError::exec(not_connected(&entries, connect_wait)))?;
    entry.agent_used(holder);
    Ok(entry)
}

/// The workspace's previews, narrowed to `target` when given.
fn matching(ws: &str, target: Option<&Target>) -> Result<Vec<Arc<Entry>>, ToolError> {
    let mut kept = vec![];
    for e in global().list(Some(ws)) {
        if target.map(|t| matches(&e, t, ws)).transpose()?.unwrap_or(true) {
            kept.push(e);
        }
    }
    Ok(kept)
}

/// Why no page answered: no app window to load it, or a page that does not load.
fn not_connected(entries: &[Arc<Entry>], waited: Duration) -> String {
    let followed = crate::broadcaster::broadcaster().subscriber_count() > 0;
    why_not_connected(entries, waited, appv3_core::auth::is_desktop_session(), followed)
}

/// [`not_connected`] for a server the desktop app started or not (`desktop`),
/// with an app window or the desktop app reading its events or not (`followed`).
fn why_not_connected(entries: &[Arc<Entry>], waited: Duration, desktop: bool, followed: bool) -> String {
    let secs = waited.as_secs_f32().ceil();
    match (desktop, followed) {
        (false, false) => {
            return "This server runs without the OpenAgentd desktop app, so no hidden window can load the page. Ask the user to open the Browser tab in an OpenAgentd window, or to run the desktop app on this computer, then retry.".to_string();
        }
        // The desktop app follows the server it started, windows open or not.
        (true, false) => {
            return "The OpenAgentd desktop app is not connected to this server yet, so nothing loads the page. Retry in a few seconds; if it keeps failing, ask the user to reopen the desktop app.".to_string();
        }
        _ => {}
    }
    let shown = entries.first().map(|e| describe(e)).unwrap_or_default();
    if entries.iter().all(|e| e.is_site()) {
        return format!("The page did not connect within {secs} s. A page of the public web loads in the OpenAgentd desktop app on a Mac; a phone or a browser cannot show {shown}. Ask the user to open the desktop app, then retry.");
    }
    let loader = if desktop {
        "The OpenAgentd desktop app loads it out of sight while the Browser tab is closed."
    } else {
        "This server runs without the OpenAgentd desktop app, so only an open OpenAgentd window or the Browser tab loads it."
    };
    format!("The page did not connect within {secs} s. {loader} Check that {shown} answers (browser action 'logs' shows its console), then retry; opening it again does not help while the page cannot load.")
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
    let site = match browser_site::allowed_host(ctx, &entry).await {
        Ok(site) => site,
        Err(stop) => return stop,
    };
    let action = action_of(&command).to_string();
    let result = match entry.agent.run(browser_site::for_site(command, site.as_deref()), timeout).await {
        Ok(result) => result,
        // A ref from an older snapshot: the page as it is now saves a call.
        Err(AgentError::Page(why)) if why.contains("take a new snapshot") => {
            let view = page_view(&entry, site.as_deref(), None, None, None, AFTER_ACTION_WAIT).await;
            return Err(ToolError::exec(with_view(why, &entry, view, "")));
        }
        Err(e) => return Err(ToolError::exec(e.to_string())),
    };
    let text = step_text(&action, &result);
    if SHOWS_PAGE_AFTER.contains(&action.as_str()) {
        // After navigate, the page is on its way to the path it was sent to.
        let to = (action == "navigate").then(|| result.get("text").and_then(Value::as_str).and_then(navigated_path)).flatten();
        let view = page_view(&entry, site.as_deref(), to.as_deref(), None, None, AFTER_ACTION_WAIT).await;
        return Ok(ToolOutput::text(with_view(text, &entry, view, "")));
    }
    let text = if returns_page_content(&action) { format!("{}\n{text}", untrusted_note(&entry)) } else { text };
    Ok(ToolOutput::text(cap(text, MAX_PAGE_OUTPUT_CHARS)))
}

#[cfg(test)]
pub(super) mod tests {
    use super::super::browser_view::UNTRUSTED_NOTE;
    use super::*;
    use appv3_preview::console::ConsoleEntry;

    pub(in crate::tools) fn ctx(ws: &Path) -> ToolContext {
        ToolContext {
            session_id: None,
            agent_name: "code".into(),
            tool_call_id: "c1".into(),
            denied: Arc::new(appv3_tools::DeniedPaths::with(ws, None, Some(vec![]), Some(vec![]))),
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

    fn ctx_as(ws: &Path, session: &str) -> ToolContext {
        ToolContext { session_id: Some(session.into()), ..ctx(ws) }
    }

    #[tokio::test]
    async fn a_page_nothing_loads_is_explained_by_who_could_load_it() {
        let dir = tempfile::tempdir().unwrap();
        let ws = workspace_of(dir.path());
        let info = global().ensure(&ws, static_backend(Path::new(&ws)), None).await.unwrap();
        let entries = vec![global().get(&info.id).unwrap()];
        let wait = Duration::from_secs(8);

        let standalone = why_not_connected(&entries, wait, false, false);
        assert_eq!(standalone, "This server runs without the OpenAgentd desktop app, so no hidden window can load the page. Ask the user to open the Browser tab in an OpenAgentd window, or to run the desktop app on this computer, then retry.");
        let standalone_followed = why_not_connected(&entries, wait, false, true);
        assert!(
            standalone_followed.starts_with(
                "The page did not connect within 8 s. This server runs without the OpenAgentd desktop app, so only an open OpenAgentd window or the Browser tab loads it."
            ),
            "{standalone_followed}"
        );
        let desktop = why_not_connected(&entries, wait, true, true);
        assert!(
            desktop.starts_with(
                "The page did not connect within 8 s. The OpenAgentd desktop app loads it out of sight while the Browser tab is closed. Check that workspace files answers"
            ),
            "{desktop}"
        );
        let desktop_starting = why_not_connected(&entries, wait, true, false);
        assert!(desktop_starting.starts_with("The OpenAgentd desktop app is not connected to this server yet"), "{desktop_starting}");
        global().close(&info.id);
    }

    pub(in crate::tools) fn workspace_of(dir: &Path) -> String {
        crate::manager::validate_workspace(&dir.to_string_lossy(), true).unwrap()
    }

    /// Whether the feed told app windows about `id` (other tests' pages are
    /// announced on the same feed).
    fn announced(feed: &mut tokio::sync::mpsc::UnboundedReceiver<Value>, id: &str) -> bool {
        std::iter::from_fn(|| feed.try_recv().ok()).any(|e| e["preview_id"] == json!(id))
    }

    #[tokio::test]
    async fn close_lets_go_of_the_page_and_tells_the_windows() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.html"), "<html></html>").unwrap();
        let c = ctx_as(dir.path(), "close-one");
        text(BrowserTool.run(&c, json!({"action": "open", "path": "a.html"})).await);
        let entry = global().list(Some(&workspace_of(dir.path()))).pop().unwrap();
        let mut feed = crate::broadcaster::broadcaster().tap(AGENT_PAGES_EVENT);

        let out = text(BrowserTool.run(&c, json!({"action": "close", "path": "a.html"})).await);
        assert_eq!(out, "Closed a.html: it no longer runs out of sight. If the user has it open in the Browser tab, it stays there.");
        assert_eq!(entry.agent_page(), None);
        assert!(announced(&mut feed, &entry.id), "app windows drop their copy");

        let again = text(BrowserTool.run(&c, json!({"action": "close", "path": "a.html"})).await);
        assert_eq!(again, "This session has no page open at a.html.");
        global().close(&entry.id);
    }

    #[tokio::test]
    async fn close_without_a_page_lets_go_of_every_page_of_the_session() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.html"), "<html></html>").unwrap();
        let c = ctx_as(dir.path(), "close-all");
        assert_eq!(text(BrowserTool.run(&c, json!({"action": "close"})).await), "This session has no page open.");
        text(BrowserTool.run(&c, json!({"action": "open", "path": "a.html"})).await);
        text(BrowserTool.run(&c, json!({"action": "open", "url": "http://localhost:59174/app"})).await);
        let entries = global().list(Some(&workspace_of(dir.path())));
        assert_eq!(entries.len(), 2);

        let out = text(BrowserTool.run(&c, json!({"action": "close"})).await);
        assert!(out.starts_with("Closed 2 pages: ") && out.contains("a.html") && out.contains("http://localhost:59174/app"), "{out}");
        assert!(entries.iter().all(|e| e.agent_page().is_none()));
        for e in entries {
            global().close(&e.id);
        }
    }

    #[tokio::test]
    async fn close_keeps_a_page_another_session_uses() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.html"), "<html></html>").unwrap();
        let (mine, theirs) = (ctx_as(dir.path(), "close-mine"), ctx_as(dir.path(), "close-theirs"));
        text(BrowserTool.run(&mine, json!({"action": "open", "path": "a.html"})).await);
        text(BrowserTool.run(&theirs, json!({"action": "open", "path": "a.html"})).await);
        let entry = global().list(Some(&workspace_of(dir.path()))).pop().unwrap();

        let out = text(BrowserTool.run(&mine, json!({"action": "close", "path": "a.html"})).await);
        assert_eq!(out, "Closed a.html for this session. Another session still uses it, so it stays loaded.");
        assert!(entry.agent_page().is_some());
        assert!(entry.held_by("close-theirs") && !entry.held_by("close-mine"));
        global().close(&entry.id);
    }

    #[tokio::test]
    async fn a_deleted_session_lets_go_of_its_pages() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.html"), "<html></html>").unwrap();
        let c = ctx_as(dir.path(), "deleted-session");
        text(BrowserTool.run(&c, json!({"action": "open", "path": "a.html"})).await);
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
        text(BrowserTool.run(&ctx_as(dir.path(), "lapsed"), json!({"action": "open", "path": "a.html"})).await);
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
        text(BrowserTool.run(&c, json!({"action": "open", "path": "a.html"})).await);
        let entry = global().list(Some(&workspace_of(dir.path()))).pop().unwrap();
        text(BrowserTool.run(&c, json!({"action": "close"})).await);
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
        let t = BrowserTool;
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
        let t = BrowserTool;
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
        let t = BrowserTool;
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

    /// Logs: an agent's pages failed whenever its session was not on screen,
    /// since only that view asked a window to load them.
    #[tokio::test]
    async fn open_tells_every_app_window_which_page_to_keep_loaded() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("kept.html"), "<html></html>").unwrap();
        let c = ctx(dir.path());
        let mut announced = crate::broadcaster::broadcaster().tap(AGENT_PAGES_EVENT);
        text(BrowserTool.run(&c, json!({"action": "open", "path": "./kept.html"})).await);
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
        text(BrowserTool.run(&c, json!({"action": "open", "path": "batch.html"})).await);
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
        text(BrowserTool.run(&c, json!({"action": "open", "path": "first.html"})).await);
        let first = global().list(Some(&ws)).pop().unwrap();
        let first_page = serve(first.clone(), "first");
        while !first.agent.connected() {
            tokio::task::yield_now().await;
        }
        text(BrowserTool.run(&c, json!({"action": "open", "url": "http://localhost:59173"})).await);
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
        assert!(text(BrowserTool.run(&c, json!({"action": "snapshot", "path": "first.html"})).await).contains("Page: first"));
        assert!(text(BrowserTool.run(&c, json!({"action": "snapshot"})).await).contains("Page: first"));
        first_page.abort();
        second_page.abort();
        global().close(&first.id);
        global().close(&second.id);
    }

    #[tokio::test]
    async fn opens_files_and_reads_their_console() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("landing.html"), "<html></html>").unwrap();
        let c = ctx(dir.path());
        let t = BrowserTool;
        assert!(text(t.run(&c, json!({"action": "logs"})).await).starts_with("No page is open"));
        let opened = text(t.run(&c, json!({"action": "open", "path": "landing.html"})).await);
        assert!(opened.contains("Opening landing.html in the user's Browser tab"), "{opened}");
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

    #[tokio::test]
    async fn a_handoff_needs_someone_to_answer_and_a_call_of_its_own() {
        let _clients = crate::broadcaster::TEST_CLIENTS_LOCK.lock().await;
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("login.html"), "<html></html>").unwrap();
        let c = ctx(dir.path());
        text(BrowserTool.run(&c, json!({"action": "open", "path": "login.html"})).await);
        let entry = global().list(Some(&workspace_of(dir.path()))).pop().unwrap();
        let (page, seen) = fake_page(entry.clone(), |_| Ok(json!({"text": "Showing the user what to do."})));
        while !entry.agent.connected() {
            tokio::task::yield_now().await;
        }
        let ask = json!({"action": "handoff", "text": "Type your password", "ref": "e2"});
        let err = BrowserTool.run(&c, ask.clone()).await.unwrap_err().to_string();
        assert!(err.contains("as a call of its own"), "{err}");
        c.metadata.lock().unwrap().insert(crate::site_access::SITE_ASK_META.into(), json!(["c1"]));
        // The page shows what is asked; with no session here, no card can open.
        let err = BrowserTool.run(&c, ask.clone()).await.unwrap_err().to_string();
        assert!(err.contains("no session"), "{err}");
        assert_eq!(seen.lock().unwrap().last(), Some(&json!({"action": "handoff", "text": "Type your password", "ref": "e2"})));
        c.metadata.lock().unwrap().insert(crate::agent::UNATTENDED_META.into(), json!(true));
        let err = BrowserTool.run(&c, ask).await.unwrap_err().to_string();
        assert!(err.contains("runs unattended"), "{err}");
        page.abort();
        global().close(&entry.id);
    }

    /// Logs: opening an allowed site failed with "Only local servers can be
    /// previewed" once a local server's page was open in the workspace.
    #[tokio::test]
    async fn a_sites_address_matches_no_local_server() {
        let dir = tempfile::tempdir().unwrap();
        let c = ctx(dir.path());
        text(BrowserTool.run(&c, json!({"action": "open", "url": "http://localhost:59175/app"})).await);
        let ws = workspace_of(dir.path());
        assert!(matching(&ws, Some(&Target::Url("https://shop.test/cart".into()))).unwrap().is_empty());
        assert_eq!(matching(&ws, Some(&Target::Url("http://localhost:59175/other".into()))).unwrap().len(), 1);
        for e in global().list(Some(&ws)) {
            global().close(&e.id);
        }
    }
}
