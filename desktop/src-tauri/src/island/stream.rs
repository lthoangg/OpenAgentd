//! The network follower: one task per followed server reads its global event
//! stream (`GET /api/events/stream`, parsed by [`SseParser`]) and refetches
//! `GET /api/agent/sessions?active=true`, reconnecting with a backoff. What
//! it learns goes into the shared [`Feeds`](super::feeds::Feeds).
//!
//! Wakes are per server and keep a permit (`notify_one`), so a wake that
//! lands while a loop is busy fetching is not lost, and asking one server
//! to refresh does not cut every unreachable server's backoff short.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use anyhow::{bail, Context, Result};
use serde::Deserialize;
use tauri::AppHandle;
use tokio::sync::Notify;

use super::clock::{failures_after, rejected_key, slept, StreamClock};
use super::feeds::{FeedMemo, WatchState};
use super::{active_sessions, edit_feeds, id_key, send_status, shared, viewed_session, IslandSession, SessionPage, SessionRow, SessionState};
use crate::servers::ServerId;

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

/// Wakes the supervisor ([`run_feed`]): which servers to follow may have changed.
fn supervisor_wake() -> &'static Notify {
    static WAKE: OnceLock<Notify> = OnceLock::new();
    WAKE.get_or_init(Notify::new)
}

fn server_wakes() -> &'static Mutex<HashMap<ServerId, Arc<Notify>>> {
    static WAKES: OnceLock<Mutex<HashMap<ServerId, Arc<Notify>>>> = OnceLock::new();
    WAKES.get_or_init(Default::default)
}

/// Wakes one server's stream loop, or ends its retry wait.
fn server_wake(server: &ServerId) -> Arc<Notify> {
    server_wakes().lock().unwrap().entry(server.clone()).or_default().clone()
}

fn wake_all_servers() {
    for wake in server_wakes().lock().unwrap().values() {
        wake.notify_one();
    }
}

/// Whether a live stream opened at `base` with `token` must reconnect for
/// what the saved servers say now (`now_at`; None: the server is gone).
fn endpoint_changed(now_at: Option<&(String, Option<String>)>, base: &str, token: Option<&str>) -> bool {
    now_at.map(|(b, t)| (b.trim_end_matches('/'), t.as_deref())) != Some((base, token))
}

/// Bumped when the saved servers change: a live stream re-reads its address
/// and key, and reconnects when they changed.
static ENDPOINTS_CHANGED: AtomicU64 = AtomicU64::new(0);
/// Bumped when the computer woke from sleep: a stream that looked alive may
/// be half open, so each reconnects.
static SYSTEM_WOKE: AtomicU64 = AtomicU64::new(0);

/// Why a stream ended on purpose: reconnect at once, keeping the rows and
/// the retry count.
#[derive(Debug)]
struct Reconnect(&'static str);

impl std::fmt::Display for Reconnect {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for Reconnect {}

/// A client without a total timeout: the event stream stays open for hours.
fn stream_client() -> reqwest::Client {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .build()
        .unwrap_or_default()
}

/// The pet or the island was switched on or off: check which servers to
/// follow now.
pub fn wake_feed() {
    supervisor_wake().notify_one();
}

/// The island's Retry on one server's row (`server`, a [`ServerId::key`]):
/// that server tries now, the others keep their backoff. None: all of them.
pub(super) fn retry_now(server: Option<&str>) {
    let Some(key) = server else {
        return wake_all_servers();
    };
    for (id, wake) in server_wakes().lock().unwrap().iter() {
        if id.key() == key {
            wake.notify_one();
        }
    }
}

/// `server`'s list should be fetched again soon.
pub(super) fn request_refresh(server: &ServerId) {
    shared().lock().unwrap().refresh_requested.insert(server.clone());
    server_wake(server).notify_one();
}

fn take_refresh_request(server: &ServerId) -> bool {
    shared().lock().unwrap().refresh_requested.remove(server)
}

/// Wait up to `duration`, or less if `wake` is notified.
async fn pause(wake: &Notify, duration: Duration) {
    let _ = tokio::time::timeout(duration, wake.notified()).await;
}

/// Keep one feed per server an app window is on: start following a server
/// when a window connects to it or it is enabled, stop when its last window
/// leaves it and it is not enabled. Also notices the computer waking from
/// sleep, which no stream can.
pub(super) async fn run_feed(app: AppHandle) {
    let mut tasks: HashMap<ServerId, tauri::async_runtime::JoinHandle<()>> = HashMap::new();
    let mut last_tick = (SystemTime::now(), Instant::now());
    loop {
        let now = (SystemTime::now(), Instant::now());
        let wall = now.0.duration_since(last_tick.0).unwrap_or_default();
        if slept(wall, now.1.duration_since(last_tick.1)) {
            log::info!("island: the computer woke after {}s; reconnecting", wall.as_secs());
            system_woke(&app);
        }
        last_tick = now;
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
            server_wakes().lock().unwrap().remove(&server);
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
        pause(supervisor_wake(), SUPERVISE_EVERY).await;
    }
}

/// The computer woke: every stream reconnects (one that looked alive may be
/// half open) and the island is placed again (a display may have gone).
fn system_woke(app: &AppHandle) {
    SYSTEM_WOKE.fetch_add(1, Ordering::SeqCst);
    wake_all_servers();
    super::schedule_apply(app);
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
/// off, a new key): follow or drop feeds now rather than at the next 2 s
/// check, and let each stream check its address and key.
pub fn servers_changed(app: &AppHandle) {
    refresh_saved(app);
    ENDPOINTS_CHANGED.fetch_add(1, Ordering::SeqCst);
    supervisor_wake().notify_one();
    wake_all_servers();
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
    let wake = server_wake(&server);
    let mut failures: u32 = 0;
    // Kept across reconnects: how a turn ended (stopped, quiet, a
    // compaction) still applies to a session the next list no longer has.
    let mut memo = FeedMemo::default();
    let retry_max = if server == ServerId::Bundled { RETRY_MAX } else { RETRY_MAX_REMOTE };
    loop {
        let seen = Seen::now();
        let Some((base, token)) = crate::servers::endpoint(&app, &server).await else {
            pause(&wake, RETRY_BASE).await;
            continue;
        };
        let mut up_since = None;
        let link = Link { client: &client, server: &server, base: &base, token: token.as_deref(), wake: &wake };
        if let Err(e) = follow(&app, link, seen, failures, &mut up_since, &mut memo).await {
            if let Some(reason) = e.downcast_ref::<Reconnect>() {
                log::info!("island: reconnecting to {}: {reason}", server.key());
                continue;
            }
            failures = failures_after(failures, up_since.map(|at: Instant| at.elapsed()));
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
            pause(&wake, delay).await;
        }
    }
}

/// The generations a stream was opened at: one that changed since asks it
/// to reconnect.
#[derive(Clone, Copy)]
struct Seen {
    endpoints: u64,
    woke: u64,
}

impl Seen {
    fn now() -> Self {
        Self { endpoints: ENDPOINTS_CHANGED.load(Ordering::SeqCst), woke: SYSTEM_WOKE.load(Ordering::SeqCst) }
    }
}

/// One server as a stream reaches it.
#[derive(Clone, Copy)]
struct Link<'a> {
    client: &'a reqwest::Client,
    server: &'a ServerId,
    base: &'a str,
    token: Option<&'a str>,
    wake: &'a Notify,
}

/// Follow `server`'s event stream at `base` until it fails or must
/// reconnect ([`Reconnect`]). Sets `up_since` once connected and listed.
/// `failures` (the retries so far) only words the log. `memo` is the
/// server's, kept from earlier connections.
async fn follow(
    app: &AppHandle,
    link: Link<'_>,
    mut seen: Seen,
    failures: u32,
    up_since: &mut Option<Instant>,
    memo: &mut FeedMemo,
) -> Result<()> {
    let Link { client, server, token, wake, .. } = link;
    let base = link.base.trim_end_matches('/');
    let url = format!("{base}/api/events/stream");
    let mut request = client.get(&url).header(reqwest::header::ACCEPT, "text/event-stream");
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let response = request.send().await.context("open event stream")?;
    if let Some(rejected) = rejected_key(response.status()) {
        return Err(rejected.into());
    }
    let mut response = response
        .error_for_status()
        .context("event stream returned an error status")?;
    // Seed after connecting, so nothing that happens in between is missed;
    // the three calls go out together. The Chat folder only changes with
    // settings: a reconnect keeps the one it has (reading it reconciles every
    // repository on the server).
    let known_root = memo.chat_root.take();
    let reading_root = async {
        match known_root {
            Some(root) => Some(root),
            None => chat_root(client, base, token).await,
        }
    };
    let (root, fingerprint) = tokio::join!(reading_root, crate::servers::server_fingerprint(client, base, token));
    memo.chat_root = root;
    memo.connected();
    // Which computer this is: one reached at two addresses is followed once.
    crate::servers::learn_identity(server, fingerprint);
    refresh(app, client, server, base, token, memo).await?;
    crate::agent_pages::feed_changed(server, None);
    log::info!("island: {} {base}", if failures > 0 { "reconnected to" } else { "following" });
    *up_since = Some(Instant::now());

    let mut parser = SseParser::default();
    let mut clock = StreamClock::new(Instant::now());
    loop {
        let active = shared().lock().unwrap().feeds.is_active(server);
        let wait = clock.next_wake(Instant::now(), active);
        tokio::select! {
            chunk = response.chunk() => match chunk.context("read event stream")? {
                Some(bytes) => {
                    let now = Instant::now();
                    clock.bytes(now);
                    for event in parser.push(&bytes) {
                        if event.event == "desktop_notification" {
                            crate::pet::on_feed_notification(app, server, &event.data);
                        }
                        if event.event == "session_seen" {
                            // Read on a phone, another computer or a browser:
                            // read here too (the notch, the pet, notifications, the windows).
                            let data: serde_json::Value = serde_json::from_str(&event.data).unwrap_or_default();
                            if let Some(id) = data["session_id"].as_str() {
                                crate::island::mark_session_read(app, id, None);
                            }
                        }
                        crate::agent_pages::feed_changed(server, Some(&event.event));
                        if memo.note(&event) {
                            clock.refresh_soon(now);
                        }
                    }
                }
                None => bail!("event stream closed"),
            },
            _ = tokio::time::sleep(wait) => {}
            _ = wake.notified() => {}
        }
        if SYSTEM_WOKE.load(Ordering::SeqCst) != seen.woke {
            return Err(Reconnect("the computer woke").into());
        }
        let endpoints = ENDPOINTS_CHANGED.load(Ordering::SeqCst);
        if endpoints != seen.endpoints {
            seen.endpoints = endpoints;
            let now_at = crate::servers::endpoint(app, server).await;
            if endpoint_changed(now_at.as_ref(), base, token) {
                // A new key (or none): Settings may have just fixed a rejected one.
                memo.chat_root = None;
                return Err(Reconnect("its address or access key changed").into());
            }
        }
        // An answer was sent: the list changes now, not at the next event.
        if take_refresh_request(server) {
            clock.refresh_soon(Instant::now());
        }
        let now = Instant::now();
        let active = shared().lock().unwrap().feeds.is_active(server);
        if clock.refresh_due(now, active) {
            match refresh(app, client, server, base, token, memo).await {
                Ok(()) => clock.list_ok(),
                // A rejected key is no blip: the stream ends and says so.
                Err(e) if e.downcast_ref::<AuthRejected>().is_some() => return Err(e),
                // A slow or failed list leaves the rows as they were and is
                // tried again on its own; the stream is still up.
                Err(e) => {
                    let delay = clock.list_failed(Instant::now());
                    log::debug!("island: listing {} failed, again in {}s: {e:#}", server.key(), delay.as_secs());
                }
            }
        }
        if clock.quiet(Instant::now()) {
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
    let response = request.send().await.context("list active sessions")?;
    if let Some(rejected) = rejected_key(response.status()) {
        return Err(rejected.into());
    }
    let page: SessionPage = response
        .error_for_status()
        .context("active sessions returned an error status")?
        .json()
        .await
        .context("parse active sessions")?;
    learn_questions(client, base, token, &page.data, memo).await;
    let active: HashSet<String> = page.data.iter().filter(|row| row.is_active()).map(|row| id_key(&row.id)).collect();
    // Rows the server judged already leave housekeeping out: one that
    // compacts while it waits on its work stays listed as running.
    let judged: HashSet<String> = page.data.iter().filter(|row| row.judged()).map(|row| id_key(&row.id)).collect();
    memo.prune_compacting(&active);
    let mut next = active_sessions(page.data, &memo.questions, memo.chat_root.as_deref());
    memo.hide_compacting(&mut next, &judged);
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

#[cfg(test)]
mod tests {
    use super::*;

    /// True when `wake` has a wake waiting for it (a permit), without blocking.
    async fn has_wake(wake: &Notify) -> bool {
        tokio::time::timeout(Duration::ZERO, wake.notified()).await.is_ok()
    }

    #[tokio::test]
    async fn waking_one_server_leaves_the_others_asleep_and_is_not_lost() {
        let (a, b) = (ServerId::External("https://wake-a.test".into()), ServerId::External("https://wake-b.test".into()));
        let (wake_a, wake_b) = (server_wake(&a), server_wake(&b));
        // Sent while nothing waits: kept until the loop next waits.
        server_wake(&a).notify_one();
        assert!(has_wake(&wake_a).await, "the woken server's loop sees it");
        assert!(!has_wake(&wake_b).await, "the other server keeps sleeping");
        assert!(!has_wake(&wake_a).await, "one wake, seen once");
    }

    #[tokio::test]
    async fn retry_on_one_servers_row_wakes_only_that_server() {
        let (a, b) = (ServerId::External("https://retry-a.test".into()), ServerId::External("https://retry-b.test".into()));
        let (wake_a, wake_b) = (server_wake(&a), server_wake(&b));
        retry_now(Some(a.key()));
        assert!(has_wake(&wake_a).await, "the server on the row tries now");
        assert!(!has_wake(&wake_b).await, "another unreachable server keeps its backoff");
    }

    #[test]
    fn a_changed_key_or_address_asks_the_stream_to_reconnect() {
        let at = |base: &str, token: Option<&str>| (base.to_string(), token.map(str::to_string));
        let base = "https://s.test";
        assert!(!endpoint_changed(Some(&at("https://s.test/", Some("k1"))), base, Some("k1")), "same place and key");
        assert!(endpoint_changed(Some(&at(base, Some("k2"))), base, Some("k1")), "a new key");
        assert!(endpoint_changed(Some(&at(base, Some("k1"))), base, None), "a key where there was none");
        assert!(endpoint_changed(Some(&at("https://t.test", Some("k1"))), base, Some("k1")), "a new address");
        assert!(endpoint_changed(None, base, Some("k1")), "the server was removed");
    }
}
