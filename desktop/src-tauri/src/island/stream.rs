//! The network follower: one task per followed server reads its global event
//! stream (`GET /api/events/stream`, parsed by [`SseParser`]) and refetches
//! `GET /api/agent/sessions?active=true`, reconnecting with a backoff. What
//! it learns goes into the shared [`Feeds`](super::feeds::Feeds).

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};
use serde::Deserialize;
use tauri::AppHandle;

use super::feeds::{FeedMemo, WatchState};
use super::{active_sessions, edit_feeds, id_key, send_status, shared, viewed_session, IslandSession, SessionPage, SessionRow, SessionState};
use crate::servers::ServerId;

/// Turn events often come in bursts (turn started, title update); one
/// refetch covers them.
const REFRESH_DEBOUNCE: Duration = Duration::from_millis(150);
/// While anything is active, refetch this often even without events, so a
/// missed event cannot leave the island stuck.
const SAFETY_REFRESH: Duration = Duration::from_secs(30);
/// The backend pings every 15 s; this long without a byte means the stream is dead.
const STREAM_IDLE_LIMIT: Duration = Duration::from_secs(45);
/// How often to check which servers the app windows are on. Cheap: no IO.
const SUPERVISE_EVERY: Duration = Duration::from_secs(2);
const RETRY_BASE: Duration = Duration::from_secs(2);
/// Kept short so the island catches up soon after a backend comes back.
const RETRY_MAX: Duration = Duration::from_secs(15);
/// A saved server may be off for days (a laptop asleep, a VPN address
/// away from the VPN): retry less often.
const RETRY_MAX_REMOTE: Duration = Duration::from_secs(30);
/// A server that rejected the access key stays rejected until the user
/// fixes it: check back rarely.
const RETRY_AUTH_REJECTED: Duration = Duration::from_secs(60);
const LIST_TIMEOUT: Duration = Duration::from_secs(10);

/// What a row calls the builtin sidecar: one name on every surface.
pub(super) const BUILTIN_NAME: &str = "This computer";

#[derive(Debug, PartialEq)]
pub struct SseEvent {
    pub event: String,
    pub data: String,
}

/// Incremental `text/event-stream` parser. Chunks may split lines, and
/// multi-byte characters, anywhere.
#[derive(Debug, Default)]
pub struct SseParser {
    buffer: Vec<u8>,
    event: String,
    data: Option<String>,
}

impl SseParser {
    pub fn push(&mut self, bytes: &[u8]) -> Vec<SseEvent> {
        self.buffer.extend_from_slice(bytes);
        let mut events = Vec::new();
        while let Some(end) = self.buffer.iter().position(|b| *b == b'\n') {
            let mut line: Vec<u8> = self.buffer.drain(..=end).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            let line = String::from_utf8_lossy(&line);
            if line.is_empty() {
                if let Some(data) = self.data.take() {
                    let event = std::mem::take(&mut self.event);
                    events.push(SseEvent { event: if event.is_empty() { "message".into() } else { event }, data });
                }
                self.event.clear();
                continue;
            }
            if line.starts_with(':') {
                continue;
            }
            let (field, value) = match line.split_once(':') {
                Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
                None => (line.as_ref(), ""),
            };
            match field {
                "event" => self.event = value.to_string(),
                "data" => match &mut self.data {
                    Some(data) => {
                        data.push('\n');
                        data.push_str(value);
                    }
                    None => self.data = Some(value.to_string()),
                },
                _ => {}
            }
        }
        events
    }
}

/// Wakes the feed: the servers to follow changed, a refresh or a retry was
/// asked for.
pub(super) fn feed_wake() -> &'static tokio::sync::Notify {
    static WAKE: OnceLock<tokio::sync::Notify> = OnceLock::new();
    WAKE.get_or_init(tokio::sync::Notify::new)
}

/// A client without a total timeout: the event stream stays open for hours.
fn stream_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .build()
        .unwrap_or_default()
}

/// The pet was switched on or off, or a server asked to be retried: wake
/// the feed now.
pub fn wake_feed() {
    feed_wake().notify_waiters();
}

/// `server`'s list should be fetched again soon.
pub(super) fn request_refresh(server: &ServerId) {
    shared().lock().unwrap().refresh_requested.insert(server.clone());
    feed_wake().notify_waiters();
}

fn take_refresh_request(server: &ServerId) -> bool {
    shared().lock().unwrap().refresh_requested.remove(server)
}

/// Wait up to `duration`, or less if the feed is woken ([`feed_wake`]).
async fn pause(duration: Duration) {
    let _ = tokio::time::timeout(duration, feed_wake().notified()).await;
}

/// Keep one feed per server an app window is on: start following a server
/// when a window connects to it or it is enabled, stop when its last window
/// leaves it and it is not enabled.
pub(super) async fn run_feed(app: AppHandle) {
    let mut tasks: HashMap<ServerId, tauri::async_runtime::JoinHandle<()>> = HashMap::new();
    loop {
        let (saved, names) = {
            let shared = shared().lock().unwrap();
            (shared.saved.clone(), shared.names.clone())
        };
        let wanted = crate::servers::app_followed_servers(&app, &crate::servers::enabled_servers(&saved)).await;
        // A feed whose task ended is started again below.
        let gone: Vec<ServerId> = tasks
            .iter()
            .filter(|(server, task)| !wanted.contains(server) || task.inner().is_finished())
            .map(|(server, _)| server.clone())
            .collect();
        for server in gone {
            if let Some(task) = tasks.remove(&server) {
                task.abort();
            }
            edit_feeds(&app, |feeds| feeds.forget(&server));
            log::info!("island: stopped following {}", server.key());
        }
        for server in wanted {
            let name = server.display_name(BUILTIN_NAME, &saved, &names);
            if tasks.contains_key(&server) {
                // Renamed in Settings since it was joined.
                edit_feeds(&app, |feeds| feeds.rename(&server, &name));
                continue;
            }
            edit_feeds(&app, |feeds| feeds.join(&server, name));
            tasks.insert(server.clone(), tauri::async_runtime::spawn(follow_server(app.clone(), server)));
        }
        pause(SUPERVISE_EVERY).await;
    }
}

/// Re-read the saved servers and the computers' names (kept in memory so
/// the supervisor does not read the files every tick). An unreadable server
/// list keeps what was there.
pub(super) fn refresh_saved(app: &AppHandle) {
    let names = crate::config::load_computer_names(app);
    let mut shared = shared().lock().unwrap();
    shared.names = names;
    if let Ok(config) = crate::config::load_app_backend_config(app) {
        shared.saved = config.servers;
    }
}

/// The saved servers changed (added, removed, renamed, switched on or
/// off): follow or drop feeds now rather than at the next 2 s check.
pub fn servers_changed(app: &AppHandle) {
    refresh_saved(app);
    feed_wake().notify_waiters();
}

/// The server answered 401 / 403: the access key is wrong or was revoked.
#[derive(Debug)]
pub(super) struct AuthRejected(pub(super) u16);

impl std::fmt::Display for AuthRejected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "the server rejected the access key (HTTP {})", self.0)
    }
}

impl std::error::Error for AuthRejected {}

/// Follow one server's event stream, reconnecting with a backoff, until
/// [`run_feed`] stops it.
async fn follow_server(app: AppHandle, server: ServerId) {
    let client = stream_client();
    let mut failures: u32 = 0;
    // Kept across reconnects: how a turn ended (stopped, quiet, a
    // compaction) still applies to a session the next list no longer has.
    let mut memo = FeedMemo::default();
    let retry_max = if server == ServerId::Bundled { RETRY_MAX } else { RETRY_MAX_REMOTE };
    loop {
        let Some((base, token)) = crate::servers::endpoint(&app, &server).await else {
            pause(RETRY_BASE).await;
            continue;
        };
        if let Err(e) = follow(&app, &client, &server, &base, token.as_deref(), &mut failures, &mut memo).await {
            failures = failures.saturating_add(1);
            crate::agent_pages::feed_changed(&server, None);
            let rejected = e.downcast_ref::<AuthRejected>().is_some();
            let watch = if rejected { WatchState::KeyRejected } else { WatchState::Reconnecting };
            edit_feeds(&app, |feeds| {
                let emptied = feeds.clear_sessions(&server);
                let watch_changed = feeds.set_watch(&server, watch);
                // A server that keeps failing is announced as unreachable.
                let announced = feeds.set_failures(&server, failures);
                watch_changed || announced || emptied
            });
            let delay = if rejected {
                RETRY_AUTH_REJECTED
            } else {
                crate::usage::backoff_delay(RETRY_BASE, failures, retry_max)
            };
            // Once per outage: a server that is off can stay off for hours.
            if failures == 1 {
                log::info!("island: event stream from {} unavailable, retrying: {e:#}", server.key());
            } else {
                log::debug!("island: event stream from {} unavailable, retrying in {}s: {e:#}", server.key(), delay.as_secs());
            }
            pause(delay).await;
        }
    }
}

/// Follow `server`'s event stream at `base` until it fails. Resets
/// `failures` once connected. `memo` is the server's, kept from earlier
/// connections.
async fn follow(
    app: &AppHandle,
    client: &reqwest::Client,
    server: &ServerId,
    base: &str,
    token: Option<&str>,
    failures: &mut u32,
    memo: &mut FeedMemo,
) -> Result<()> {
    let base = base.trim_end_matches('/');
    let url = format!("{base}/api/events/stream");
    let mut request = client.get(&url).header(reqwest::header::ACCEPT, "text/event-stream");
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let response = request.send().await.context("open event stream")?;
    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err(AuthRejected(status.as_u16()).into());
    }
    let mut response = response
        .error_for_status()
        .context("event stream returned an error status")?;
    // Seed after connecting, so nothing that happens in between is missed.
    memo.chat_root = chat_root(client, base, token).await;
    memo.connected();
    // Which computer this is: one reached at two addresses is followed once.
    crate::servers::learn_identity(server, crate::servers::server_fingerprint(client, base, token).await);
    refresh(app, client, server, base, token, memo).await?;
    crate::agent_pages::feed_changed(server, None);
    log::info!("island: {} {base}", if *failures > 0 { "reconnected to" } else { "following" });
    *failures = 0;

    let mut parser = SseParser::default();
    let mut refresh_at: Option<Instant> = None;
    let mut last_bytes = Instant::now();
    let mut last_refresh = Instant::now();
    loop {
        let now = Instant::now();
        let wait = refresh_at
            .map(|at| at.saturating_duration_since(now))
            .unwrap_or(Duration::from_secs(1))
            .min(Duration::from_secs(1));
        tokio::select! {
            chunk = response.chunk() => match chunk.context("read event stream")? {
                Some(bytes) => {
                    last_bytes = Instant::now();
                    for event in parser.push(&bytes) {
                        if event.event == "desktop_notification" {
                            crate::pet::on_feed_notification(app, server, &event.data);
                        }
                        crate::agent_pages::feed_changed(server, Some(&event.event));
                        if memo.note(&event) {
                            refresh_at.get_or_insert(last_bytes + REFRESH_DEBOUNCE);
                        }
                    }
                }
                None => bail!("event stream closed"),
            },
            _ = tokio::time::sleep(wait) => {}
            _ = feed_wake().notified() => {}
        }
        // An answer was sent: the list changes now, not at the next event.
        if take_refresh_request(server) {
            refresh_at.get_or_insert(Instant::now() + REFRESH_DEBOUNCE);
        }
        let now = Instant::now();
        let active = shared().lock().unwrap().feeds.is_active(server);
        let due = refresh_at.is_some_and(|at| now >= at)
            || (active && now.duration_since(last_refresh) >= SAFETY_REFRESH);
        if due {
            refresh_at = None;
            last_refresh = now;
            refresh(app, client, server, base, token, memo).await?;
        }
        if now.duration_since(last_bytes) >= STREAM_IDLE_LIMIT {
            bail!("event stream went quiet");
        }
    }
}

async fn refresh(
    app: &AppHandle,
    client: &reqwest::Client,
    server: &ServerId,
    base: &str,
    token: Option<&str>,
    memo: &mut FeedMemo,
) -> Result<()> {
    let url = format!("{base}/api/agent/sessions?active=true&limit=100");
    let mut request = client.get(&url).timeout(LIST_TIMEOUT);
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let page: SessionPage = request
        .send()
        .await
        .context("list active sessions")?
        .error_for_status()
        .context("active sessions returned an error status")?
        .json()
        .await
        .context("parse active sessions")?;
    learn_questions(client, base, token, &page.data, memo).await;
    let active: HashSet<String> =
        page.data.iter().filter(|row| row.running || row.background_work || row.needs_input).map(|row| id_key(&row.id)).collect();
    memo.prune_compacting(&active);
    let mut next = active_sessions(page.data, &memo.questions, memo.chat_root.as_deref());
    memo.hide_compacting(&mut next);
    publish(app, server, next, memo);
    Ok(())
}

/// Ask the server what each waiting session asks (its text, id and the
/// buttons that can answer it), a few at a time, once per question
/// ([`FeedMemo::questions_to_read`]). Best effort: a session whose question
/// can't be read keeps the notification's text, and is asked again on the
/// next refresh.
async fn learn_questions(client: &reqwest::Client, base: &str, token: Option<&str>, rows: &[SessionRow], memo: &mut FeedMemo) {
    let mut fetches = tokio::task::JoinSet::new();
    for row in memo.questions_to_read(rows) {
        let (client, base, token, id) = (client.clone(), base.to_string(), token.map(str::to_string), row.id.clone());
        fetches.spawn(async move {
            let question = crate::answers::fetch_question_at(&client, &base, token.as_deref(), &id).await;
            (id, question)
        });
    }
    while let Some(done) = fetches.join_next().await {
        match done {
            Ok((id, Ok(question))) => memo.learn(&id, question.as_ref()),
            Ok((id, Err(error))) => log::debug!("island: could not read the question of {id}: {error:#}"),
            Err(error) => log::debug!("island: question fetch ended early: {error}"),
        }
    }
}

/// The Chat workspace path from `GET /api/agent/workspace/tree`. Best effort:
/// without it, Chat sessions fall back to their folder name.
async fn chat_root(client: &reqwest::Client, base: &str, token: Option<&str>) -> Option<String> {
    #[derive(Deserialize)]
    struct Tree {
        chat: Option<Chat>,
    }
    #[derive(Deserialize)]
    struct Chat {
        path: String,
    }
    let mut request = client.get(format!("{base}/api/agent/workspace/tree")).timeout(LIST_TIMEOUT);
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let tree: Tree = match async { request.send().await?.error_for_status()?.json().await }.await {
        Ok(tree) => tree,
        Err(err) => {
            log::warn!("island: could not read the Chat workspace: {err}");
            return None;
        }
    };
    tree.chat.map(|c| c.path)
}

/// Take `next` as `server`'s active list and send the island the result.
fn publish(app: &AppHandle, server: &ServerId, next: Vec<IslandSession>, memo: &mut FeedMemo) {
    let viewed = viewed_session(app);
    let status = {
        let mut s = shared().lock().unwrap();
        let show_finished = s.settings.show_finished;
        // Turns that finished before any list saw them, then the list.
        let late = s.feeds.add_late(server, memo.take_late(), &next, viewed.as_deref(), show_finished);
        // The outcomes of sessions that just left the list are read here,
        // before `settle` drops them.
        let changed = s.feeds.update(server, next.clone(), &memo.statuses, &memo.goals, viewed.as_deref(), show_finished);
        (late || changed).then(|| s.rebuild()).flatten()
    };
    memo.settle(&next);
    let Some(status) = status else {
        return;
    };
    let waiting = status.sessions.iter().filter(|s| s.state == SessionState::NeedsInput).count();
    log::info!(
        "island: active={} needs_input={} unread={} (from {})",
        status.sessions.len(),
        waiting,
        status.unread.len(),
        server.key()
    );
    send_status(app, &status);
}
