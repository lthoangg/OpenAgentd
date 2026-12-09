//! The multi-server state model behind the island: every followed server's
//! active sessions ([`Feeds`]), the unread rows merged across them, what the
//! event stream told us between refetches ([`FeedMemo`]) and how a finished
//! turn ended ([`Finish`]). Pure state: the network follower is in `stream.rs`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;

use super::stream::SseEvent;
use super::{id_key, session_title, IslandGoal, IslandSession, SessionRow, SessionState, UnreachableServer};
use crate::servers::ServerId;

/// Unread sessions the island lists; the rest show as "+N more".
pub(super) const MAX_UNREAD: usize = 6;
/// Unread sessions kept at all, newest first; older ones drop off. Far
/// more than the list shows, so reading the rows on show brings the next
/// ones up and "Mark all read" reaches every one of them.
pub(super) const MAX_KEPT_UNREAD: usize = 64;
/// How the memo records a turn that only compacted an idle session.
pub(super) const IDLE_COMPACTION_STATUS: &str = "idle_compaction";
/// How the memo records a turn only agents worked in (`quiet` on its
/// completion): another workspace's request, nothing for the user to read.
pub(super) const QUIET_STATUS: &str = "quiet";
/// How the memo records a turn whose session was read on a client of its
/// server (`session_seen`: a phone, another computer, a browser) after it
/// ended: nothing left to read. A later turn's outcome replaces it.
pub(super) const SEEN_STATUS: &str = "seen";
/// Notifications kept until their turn's completion arrives, at most.
const MAX_NOTIFIED: usize = 32;

/// Sessions that left the active list, as finished rows. A turn the user
/// stopped is their own doing, an idle compaction only summarised what was
/// already read, a turn only agents worked in (`quiet`) is theirs to read,
/// and one already read on another device (`seen`) is not news; none is
/// reported. Without an outcome (a missed event) the turn
/// counts as done, except in a session another workspace started: its turns
/// are usually that agent's, so a guess would be noise. A goal's last turn
/// carries what became of the goal (`goals`, from its notification).
pub fn newly_finished(
    previous: &[IslandSession],
    next: &[IslandSession],
    statuses: &HashMap<String, String>,
    goals: &HashMap<String, IslandGoal>,
) -> Vec<IslandSession> {
    previous
        .iter()
        .filter(|p| !next.iter().any(|n| n.id == p.id))
        .filter_map(|session| {
            let key = id_key(&session.id);
            let state = match statuses.get(&key).map(String::as_str) {
                Some("stopped" | IDLE_COMPACTION_STATUS | QUIET_STATUS | SEEN_STATUS) => return None,
                Some("error" | "failed") => SessionState::Failed,
                None if session.sent_from.is_some() => return None,
                _ => SessionState::Done,
            };
            let goal = goals.get(&key).cloned();
            Some(IslandSession { state, question: None, question_id: None, goal, finished_seq: Some(next_finish()), ..session.clone() })
        })
        .collect()
}

/// A new number for a finish ([`IslandSession::finished_seq`]).
fn next_finish() -> u64 {
    static FINISHES: AtomicU64 = AtomicU64::new(0);
    FINISHES.fetch_add(1, Ordering::Relaxed) + 1
}

/// Add `finished` to the unread list (newest first), except the session on
/// screen (`viewed`, an [`id_key`]), and drop sessions that run again.
/// True when the list changed.
/// Rows past [`MAX_KEPT_UNREAD`] fall off the end.
pub fn merge_unread(
    unread: &mut Vec<IslandSession>,
    finished: Vec<IslandSession>,
    next: &[IslandSession],
    viewed: Option<&str>,
) -> bool {
    let before = unread.clone();
    unread.retain(|u| !next.iter().any(|n| n.id == u.id));
    for session in finished.into_iter().rev() {
        if viewed == Some(id_key(&session.id).as_str()) {
            continue;
        }
        unread.retain(|u| u.id != session.id);
        unread.insert(0, session);
    }
    unread.truncate(MAX_KEPT_UNREAD);
    *unread != before
}

/// Where the background connection to a followed server stands.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WatchState {
    /// Not connected yet.
    #[default]
    Connecting,
    /// Its event stream is open and its list is current.
    Connected,
    /// Unreachable or dropped; retrying.
    Reconnecting,
    /// The server refused the saved access key (401 / 403).
    KeyRejected,
}

/// One followed server's part of the island.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ServerFeed {
    /// What rows call it: "Builtin", or the name it was saved under.
    pub name: String,
    /// Its active sessions as shown: emptied while it can't be reached.
    pub sessions: Vec<IslandSession>,
    /// Its active sessions as last fetched, kept through an outage: a
    /// session that finished meanwhile is still reported once it is back.
    pub baseline: Vec<IslandSession>,
    pub watch: WatchState,
    /// A list was fetched from it at some point. A server that never answered
    /// (a laptop asleep since launch) is not announced as lost.
    pub ever_connected: bool,
    /// Failed connection attempts in a row.
    pub failures: u32,
}

/// A server that dropped off is announced after this many failed attempts in
/// a row: one retry usually covers a hiccup, and the island should not flash
/// "Can't reach" at every blip.
pub(super) const UNREACHABLE_AFTER_FAILURES: u32 = 2;

impl ServerFeed {
    /// The reason to tell the user this server can't be reached, if any.
    fn unreachable_reason(&self) -> Option<&'static str> {
        match self.watch {
            WatchState::KeyRejected => Some("key_rejected"),
            WatchState::Reconnecting if self.ever_connected && self.failures >= UNREACHABLE_AFTER_FAILURES => Some("unreachable"),
            _ => None,
        }
    }
}

/// Every followed server's active sessions, and the unread ones from all of
/// them. A session only ever finishes against its own server's last list.
#[derive(Debug, Default)]
pub struct Feeds {
    pub(super) servers: BTreeMap<ServerId, ServerFeed>,
    /// Finished sessions not opened yet, from any server, newest first: all
    /// of them, not only the [`MAX_UNREAD`] the island lists.
    pub(super) unread: Vec<IslandSession>,
}

impl Feeds {
    /// Start following `server`. True when it is new.
    pub fn join(&mut self, server: &ServerId, name: String) -> bool {
        if self.servers.contains_key(server) {
            return false;
        }
        self.servers.insert(server.clone(), ServerFeed { name, ..ServerFeed::default() });
        true
    }

    /// `server`'s connection attempt number `failures` (in a row) failed.
    /// True when that changed whether it is announced as unreachable.
    pub fn set_failures(&mut self, server: &ServerId, failures: u32) -> bool {
        let Some(feed) = self.servers.get_mut(server) else {
            return false;
        };
        let before = feed.unreachable_reason();
        feed.failures = failures;
        feed.unreachable_reason() != before
    }

    /// The followed servers that can't be reached, for the island's rows.
    pub fn unreachable(&self) -> Vec<UnreachableServer> {
        self.servers
            .iter()
            .filter_map(|(id, feed)| {
                feed.unreachable_reason().map(|reason| UnreachableServer { id: id.key().to_string(), name: feed.name.clone(), reason })
            })
            .collect()
    }

    /// `session_key`'s question was answered (here or elsewhere): its row
    /// stops waiting at once; the next fetch confirms it. True when it changed.
    pub fn resolve_question(&mut self, session_key: &str) -> bool {
        let mut changed = false;
        for session in self.servers.values_mut().flat_map(|feed| feed.sessions.iter_mut()) {
            if session.state == SessionState::NeedsInput && id_key(&session.id) == session_key {
                session.state = SessionState::Running;
                session.question = None;
                session.question_id = None;
                changed = true;
            }
        }
        changed
    }

    /// Record where `server`'s connection stands. True when that changed
    /// what is shown (the rows' server names depend on it).
    pub fn set_watch(&mut self, server: &ServerId, watch: WatchState) -> bool {
        self.servers.get_mut(server).is_some_and(|feed| std::mem::replace(&mut feed.watch, watch) != watch)
    }

    /// `server` was renamed. True when its name changed.
    pub fn rename(&mut self, server: &ServerId, name: &str) -> bool {
        self.servers.get_mut(server).is_some_and(|feed| feed.name != name && {
            feed.name = name.to_string();
            true
        })
    }

    /// Each followed server's connection state.
    pub fn watch_states(&self) -> Vec<(ServerId, WatchState)> {
        self.servers.iter().map(|(server, feed)| (server.clone(), feed.watch)).collect()
    }

    /// Stop following `server`: its sessions and unread rows go without
    /// being reported as finished. True when it was followed.
    pub fn forget(&mut self, server: &ServerId) -> bool {
        self.unread.retain(|u| u.server_id.as_ref() != Some(server));
        self.servers.remove(server).is_some()
    }

    /// `server` has sessions in its active list.
    pub fn is_active(&self, server: &ServerId) -> bool {
        self.servers.get(server).is_some_and(|feed| !feed.sessions.is_empty())
    }

    /// Take `next` as `server`'s active list. Sessions that left it are
    /// finished (`statuses` and `goals`, see [`newly_finished`]) and become
    /// unread when `show_finished`, except the one on screen (`viewed`).
    /// Ignored for a server no longer followed. True when anything changed.
    pub fn update(
        &mut self,
        server: &ServerId,
        mut next: Vec<IslandSession>,
        statuses: &HashMap<String, String>,
        goals: &HashMap<String, IslandGoal>,
        viewed: Option<&str>,
        show_finished: bool,
    ) -> bool {
        let Some(feed) = self.servers.get_mut(server) else {
            return false;
        };
        for session in &mut next {
            session.server_id = Some(server.clone());
        }
        let finished = if show_finished { newly_finished(&feed.baseline, &next, statuses, goals) } else { Vec::new() };
        let sessions_changed = feed.sessions != next;
        // A fresh list means the server is reachable.
        let watch_changed = std::mem::replace(&mut feed.watch, WatchState::Connected) != WatchState::Connected;
        feed.ever_connected = true;
        feed.failures = 0;
        let unread_changed = merge_unread(&mut self.unread, finished, &next, viewed);
        feed.baseline = next.clone();
        feed.sessions = next;
        sessions_changed || unread_changed || watch_changed
    }

    /// Turns that finished on `server` without ever being in its list
    /// (`late`, e.g. one that failed within moments of starting): they are
    /// unread like any other, unless the list covers them already (the last
    /// list held them, so [`Feeds::update`] reports them, or `next` holds
    /// them because they run again). Call before `update` with the same
    /// `next`. True when the unread list changed.
    pub fn add_late(
        &mut self,
        server: &ServerId,
        late: Vec<IslandSession>,
        next: &[IslandSession],
        viewed: Option<&str>,
        show_finished: bool,
    ) -> bool {
        let Some(feed) = self.servers.get(server) else {
            return false;
        };
        if !show_finished || late.is_empty() {
            return false;
        }
        let listed = |s: &IslandSession| feed.baseline.iter().chain(next).any(|l| id_key(&l.id) == id_key(&s.id));
        let late: Vec<IslandSession> = late
            .into_iter()
            .filter(|s| !listed(s))
            .map(|s| IslandSession { server_id: Some(server.clone()), ..s })
            .collect();
        !late.is_empty() && merge_unread(&mut self.unread, late, next, viewed)
    }

    /// Empty `server`'s active list without reporting a finish: stale
    /// "running" rows are worse than none while it can't be reached. What
    /// finished before stays unread, and the last list is kept to tell, once
    /// it is back, what finished meanwhile. True when it changed.
    pub fn clear_sessions(&mut self, server: &ServerId) -> bool {
        self.servers.get_mut(server).is_some_and(|feed| !std::mem::take(&mut feed.sessions).is_empty())
    }

    /// The island's lists (see [`merged_lists`]), the unread one cut to
    /// [`MAX_UNREAD`], and how many unread rows that left out ("+N more").
    pub fn lists(&self) -> (Vec<IslandSession>, Vec<IslandSession>, usize) {
        let (sessions, mut unread) = merged_lists(&self.servers, &self.unread);
        let more = unread.len().saturating_sub(MAX_UNREAD);
        unread.truncate(MAX_UNREAD);
        (sessions, unread, more)
    }

    /// The sessions that waited on the user on a server that can't be
    /// reached now, as last seen ([`IslandStatus::held`]).
    pub fn held(&self) -> Vec<String> {
        let mut held: Vec<String> = self
            .servers
            .values()
            .filter(|feed| feed.watch != WatchState::Connected)
            .flat_map(|feed| &feed.baseline)
            .filter(|s| s.state == SessionState::NeedsInput)
            .map(|s| id_key(&s.id))
            .collect();
        held.sort();
        held.dedup();
        held
    }
}

/// The island's two lists across `servers`: waiting sessions first, each
/// session once (a server reached through two URLs reports it twice), and,
/// with more than one server in play (connected, or holding unread rows),
/// each row named after its server. An enabled server that is off does not
/// make the others' rows carry a name. A session another workspace's send
/// started is shown under its sender, as the sidebar nests it: while the
/// sender is listed (it works until the answer comes) the row is left out,
/// unless it waits on the user.
pub fn merged_lists(
    servers: &BTreeMap<ServerId, ServerFeed>,
    unread: &[IslandSession],
) -> (Vec<IslandSession>, Vec<IslandSession>) {
    let in_play: HashSet<&ServerId> = servers
        .iter()
        .filter(|(_, feed)| feed.watch == WatchState::Connected)
        .map(|(id, _)| id)
        .chain(unread.iter().filter_map(|u| u.server_id.as_ref()))
        .collect();
    let named = in_play.len() > 1;
    let label = |session: &IslandSession| IslandSession {
        server: session
            .server_id
            .as_ref()
            .and_then(|id| servers.get(id))
            .filter(|_| named)
            .map(|feed| feed.name.clone()),
        ..session.clone()
    };
    let mut seen = HashSet::new();
    let listed: HashSet<String> = servers.values().flat_map(|feed| &feed.sessions).map(|s| id_key(&s.id)).collect();
    let under_sender = |session: &IslandSession| {
        session.state != SessionState::NeedsInput
            && session.sent_from.as_deref().map(id_key).is_some_and(|sender| sender != id_key(&session.id) && listed.contains(&sender))
    };
    let mut sessions: Vec<IslandSession> = servers
        .values()
        .flat_map(|feed| &feed.sessions)
        .filter(|session| !under_sender(session))
        .filter(|session| seen.insert(id_key(&session.id)))
        .map(label)
        .collect();
    // Stable: keeps each server's order within each group.
    sessions.sort_by_key(|s| s.state != SessionState::NeedsInput);
    let unread = unread.iter().filter(|u| seen.insert(id_key(&u.id))).map(label).collect();
    (sessions, unread)
}

/// What a waiting session asks, as far as the shell knows: the text comes
/// from the notification until the server's own copy arrives (with the id).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Asked {
    pub text: Option<String>,
    pub id: Option<String>,
}

/// Waiting sessions whose question is fetched on one refresh, at most.
const MAX_QUESTION_FETCHES: usize = 8;

/// What the stream told us between refetches: each waiting session's
/// question, how each turn ended, and what became of a goal whose last turn
/// just ended.
#[derive(Debug, Default)]
pub struct FeedMemo {
    pub(super) questions: HashMap<String, Asked>,
    pub(super) statuses: HashMap<String, String>,
    pub(super) goals: HashMap<String, IslandGoal>,
    /// Sessions running an idle compaction, kept out of the list.
    pub(super) compacting: HashSet<String>,
    /// Finish notifications (`assistant_done`) waiting for their turn's
    /// completion, as the row they would make: the backend only sends one
    /// for a turn the user should read.
    notified: HashMap<String, IslandSession>,
    /// Turns that finished with a notification, for [`Feeds::add_late`].
    late: Vec<IslandSession>,
    /// Path of the backend's Chat workspace, fetched once per connection.
    pub(super) chat_root: Option<String>,
    /// Waiting sessions whose question was read from the server on this
    /// connection, since they last asked: it is not read again.
    read: HashSet<String>,
}

impl FeedMemo {
    /// The waiting sessions whose question the server is asked for now: the
    /// ones not read yet, [`MAX_QUESTION_FETCHES`] at most.
    pub(super) fn questions_to_read<'a>(&self, rows: &'a [SessionRow]) -> Vec<&'a SessionRow> {
        rows.iter()
            .filter(|row| row.parent_session_id.is_none() && row.needs_input && !self.read.contains(&id_key(&row.id)))
            .take(MAX_QUESTION_FETCHES)
            .collect()
    }

    /// A new connection: what was read on the last one may have changed
    /// while nothing was listening.
    pub(super) fn connected(&mut self) {
        self.read.clear();
    }

    /// Record what the event says; true when the active list may have changed.
    pub fn note(&mut self, event: &SseEvent) -> bool {
        let data = || serde_json::from_str::<serde_json::Value>(&event.data).unwrap_or_default();
        match event.event.as_str() {
            "session_turn_started" => {
                let data = data();
                if let Some(id) = data["session_id"].as_str() {
                    let key = id_key(id);
                    self.goals.remove(&key);
                    self.notified.remove(&key);
                    // An idle compaction is never news, even when the list
                    // saw the session before this event did.
                    if data["idle_compaction"].as_bool() == Some(true) {
                        self.statuses.insert(key.clone(), IDLE_COMPACTION_STATUS.to_string());
                        self.compacting.insert(key);
                    } else {
                        self.statuses.remove(&key);
                        self.compacting.remove(&key);
                    }
                }
                true
            }
            "title_update" => true,
            // Read on a client of the server: whatever finished before is
            // not unread. Clearing the rows already shown is the caller's
            // (`mark_session_read`); nothing on the list changes.
            "session_seen" => {
                if let Some(id) = data()["session_id"].as_str() {
                    let key = id_key(id);
                    self.notified.remove(&key);
                    self.late.retain(|l| id_key(&l.id) != key);
                    self.statuses.insert(key, SEEN_STATUS.to_string());
                }
                false
            }
            // Goal progress and status show on the session's row.
            "session_goal" => true,
            "session_turn_completed" => {
                let data = data();
                // Subagent turns: the active list only holds top-level
                // sessions, so there is no outcome to keep. Refetch anyway:
                // the last one ending can finish a lead waiting on it.
                if data["parent_session_id"].is_string() {
                    return true;
                }
                if let (Some(id), Some(status)) = (data["session_id"].as_str(), data["status"].as_str()) {
                    let key = id_key(id);
                    self.compacting.remove(&key);
                    let status = if data["idle_compaction"].as_bool() == Some(true) {
                        IDLE_COMPACTION_STATUS
                    } else if data["quiet"].as_bool() == Some(true) {
                        QUIET_STATUS
                    } else {
                        status
                    };
                    if let Some(mut row) = self.notified.remove(&key) {
                        if !matches!(status, "stopped" | IDLE_COMPACTION_STATUS | QUIET_STATUS) {
                            if matches!(status, "error" | "failed") {
                                row.state = SessionState::Failed;
                            }
                            row.goal = self.goals.get(&key).cloned();
                            row.finished_seq = Some(next_finish());
                            self.late.retain(|l| id_key(&l.id) != key);
                            self.late.push(row);
                        }
                    }
                    self.statuses.insert(key, status.to_string());
                }
                true
            }
            "desktop_notification" => {
                let data = data();
                // A goal's last turn: its row says what became of the goal.
                // The turn's own completion event follows and refetches.
                if data["kind"].as_str() == Some("assistant_done") {
                    if let Some(id) = data["session_id"].as_str() {
                        if let Some(goal) = data["goal"].as_str().and_then(IslandGoal::outcome) {
                            self.goals.insert(id_key(id), goal);
                        }
                        if self.notified.len() >= MAX_NOTIFIED {
                            self.notified.clear();
                        }
                        self.notified.insert(id_key(id), notified_row(id, &data));
                    }
                    return false;
                }
                if data["kind"].as_str() != Some("input_needed") {
                    return false;
                }
                if let (Some(id), Some(body)) = (data["session_id"].as_str(), data["body"].as_str()) {
                    let body = body.trim();
                    if !body.is_empty() {
                        self.questions.entry(id_key(id)).or_default().text = Some(body.to_string());
                    }
                }
                // A new question: the id read before is the last one's, so
                // it is dropped (an answer in place would go to a question
                // that is gone) and read again.
                if let Some(id) = data["session_id"].as_str() {
                    let key = id_key(id);
                    if let Some(asked) = self.questions.get_mut(&key) {
                        asked.id = None;
                    }
                    self.read.remove(&key);
                }
                true
            }
            _ => false,
        }
    }

    /// Take the server's copy of what `session_id` waits on (`None`: nothing
    /// is open any more, so the id from before is stale).
    pub(super) fn learn(&mut self, session_id: &str, question: Option<&crate::answers::OpenQuestion>) {
        let key = id_key(session_id);
        let asked = self.questions.entry(key.clone()).or_default();
        match question {
            Some(question) => {
                if let Some(text) = question.text() {
                    asked.text = Some(text.to_string());
                }
                asked.id = Some(question.id.clone());
                self.read.insert(key);
            }
            None => {
                asked.id = None;
                self.read.remove(&key);
            }
        }
    }

    /// Drop what no longer applies once `sessions` is current.
    pub(super) fn settle(&mut self, sessions: &[IslandSession]) {
        let waits = |key: &String| sessions.iter().any(|s| s.state == SessionState::NeedsInput && id_key(&s.id) == *key);
        self.questions.retain(|key, _| waits(key));
        self.read.retain(waits);
        self.statuses.retain(|key, _| sessions.iter().any(|s| id_key(&s.id) == *key));
        self.goals.retain(|key, _| sessions.iter().any(|s| id_key(&s.id) == *key));
    }

    /// Drop sessions that are only compacting: a background summary is not
    /// work to watch. Not the ones the server judged (`judged`, [`id_key`]s):
    /// a row it lists compacting is at work besides.
    pub(super) fn hide_compacting(&self, sessions: &mut Vec<IslandSession>, judged: &HashSet<String>) {
        sessions.retain(|s| {
            let key = id_key(&s.id);
            judged.contains(&key) || !self.compacting.contains(&key)
        });
    }

    /// Forget compactions of sessions no longer active (`active`: the
    /// list's [`id_key`]s, before [`Self::hide_compacting`]): such a
    /// compaction is over, though its end was missed (the memo outlives a
    /// reconnect).
    pub(super) fn prune_compacting(&mut self, active: &HashSet<String>) {
        self.compacting.retain(|key| active.contains(key));
    }

    /// The late finishes noted since the last list.
    pub(super) fn take_late(&mut self) -> Vec<IslandSession> {
        std::mem::take(&mut self.late)
    }
}

/// How a finished turn ended, as its `desktop_notification` says. The one
/// place the notch and the pet learn it from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Finish {
    Done,
    Failed,
    /// The goal it worked on cannot go on.
    GoalBlocked,
}

impl Finish {
    /// From the notification's `outcome`. A server before v3.55.0 sends
    /// none: its title's first words say it ("Failed · web").
    pub(crate) fn of(outcome: Option<&str>, title: &str) -> Self {
        match outcome {
            Some("failed") => Self::Failed,
            Some("goal_blocked") => Self::GoalBlocked,
            // `done`, the other goal outcomes, and any a newer server adds.
            Some(_) => Self::Done,
            None if title.starts_with("Failed") => Self::Failed,
            None if title.starts_with("Goal blocked") => Self::GoalBlocked,
            None => Self::Done,
        }
    }

    /// The same, read from the notification's JSON.
    pub(crate) fn of_notification(data: &serde_json::Value) -> Self {
        Self::of(data["outcome"].as_str(), data["title"].as_str().unwrap_or_default())
    }
}

/// The finished row a finish notification describes: its body is the
/// session's title (or "Session 1a2b3c4d" without one), its title "Done ·
/// workspace" (or "Failed · …", "Goal achieved · …"). A blocked goal is not
/// a failed row: its `goal` (from the notification's `goal`) marks it.
pub(super) fn notified_row(session_id: &str, data: &serde_json::Value) -> IslandSession {
    let title = data["title"].as_str().unwrap_or_default();
    let workspace = title.split_once(" · ").map(|(_, w)| w.trim().to_string()).filter(|w| !w.is_empty());
    let state = if Finish::of_notification(data) == Finish::Failed { SessionState::Failed } else { SessionState::Done };
    IslandSession {
        id: session_id.to_string(),
        title: session_title(data["body"].as_str()),
        workspace,
        state,
        question: None,
        question_id: None,
        server: None,
        server_id: None,
        goal: None,
        sent_from: None,
        finished_seq: None,
    }
}
