//! Raw row types. Every column is kept in its on-disk representation
//! (see [`crate::codec`]); convert at the API edge with [`crate::api`].

use crate::codec::{json_col, parse_uuid};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

/// Sparse allocation step for `session_messages.seq`.
pub const SEQ_STEP: i64 = 1024;

/// `extra` key of a `<workspace>` note (`agent::workspace_note`): the path
/// it names. Such a note records where the session works, not what was
/// said, so an undo leaves it (`queries::queued::revert_tail`) and
/// `chat_sessions.announced_workspace` stays true to the history.
pub const WORKSPACE_NOTE_KEY: &str = "workspace_note";

/// `extra` key of a `<project_instructions>` note (`agent::workspace_note`):
/// the workspace whose `AGENTS.md` it holds. Saved with a `<workspace>`
/// note and kept by an undo like one.
pub const PROJECT_INSTRUCTIONS_KEY: &str = "project_instructions";

/// `extra` key of a `<workspace_files>` note (`agent::workspace_files`):
/// the workspace whose files it lists. Saved with a
/// `<project_instructions>` note and kept like one.
pub const WORKSPACE_FILES_KEY: &str = "workspace_files";

/// `extra` key of a `<openagentd_memory>` note (`agent::memory_note`):
/// what the block holds (`appv3_memory::BlockStats`). Written once, kept by
/// an undo and by compaction like a `<workspace>` note.
pub const MEMORY_NOTE_KEY: &str = "memory_note";

/// `extra` key of a `<current_date>` note (`agent::date_note`): the UTC
/// date it states. Written once per date, kept by an undo and by
/// compaction like a `<workspace>` note.
pub const DATE_NOTE_KEY: &str = "current_date";

/// `extra` key of an `<attribution>` note: whether commit trailers are enabled.
pub const ATTRIBUTION_NOTE_KEY: &str = "attribution_note";

/// `extra` key of a `<global_instructions>` note (`agent::global_note`):
/// the global `AGENTS.md`, written once. Kept by an undo and by
/// compaction like a `<workspace>` note.
pub const GLOBAL_INSTRUCTIONS_KEY: &str = "global_instructions";

/// `extra` key of an `<available_skills>` note (`agent::skills_note`): the
/// full skill list as of the note, and whether its text is that list or
/// only the change since the note before. Kept by an undo; compaction keeps
/// a full list in its place.
pub const SKILLS_NOTE_KEY: &str = "skills_note";

/// `extra` key of an `<agents>` note (`agent::agents_note`): the agent
/// profiles an agent may start with `team`, as the full list as of the note
/// and whether its text is that list or only the change since the note
/// before. Kept like [`SKILLS_NOTE_KEY`].
pub const AGENTS_NOTE_KEY: &str = "agents_note";

/// The notes that record what a session was told rather than what was
/// said. Each is append-only: once sent it is never edited, moved or
/// deleted, and a change is told by a new note after it. An undo keeps
/// them (`queries::queued::revert_tail`); compaction, the one sanctioned
/// rewrite, keeps the newest of each (`agent::hooks::summarization`).
pub const KEPT_NOTE_KEYS: [&str; 9] = [
    WORKSPACE_NOTE_KEY,
    PROJECT_INSTRUCTIONS_KEY,
    WORKSPACE_FILES_KEY,
    GLOBAL_INSTRUCTIONS_KEY,
    MEMORY_NOTE_KEY,
    DATE_NOTE_KEY,
    SKILLS_NOTE_KEY,
    AGENTS_NOTE_KEY,
    ATTRIBUTION_NOTE_KEY,
];

/// `session_messages.kind` values.
pub mod kind {
    pub const CHAT: &str = "chat";
    pub const NOTE: &str = "note";
    pub const QUEUED: &str = "queued";
    /// A queued message that waits for the running turn to end.
    pub const QUEUED_HELD: &str = "queued_held";
    /// A queued message the running turn reads before its next step that
    /// never starts a turn: one left at the turn's end becomes chat for the
    /// next turn to read.
    pub const QUEUED_PASSIVE: &str = "queued_passive";
    pub const SUMMARY: &str = "summary";
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct ChatSession {
    pub id: String,
    pub parent_session_id: Option<String>,
    pub agent_name: Option<String>,
    pub title: Option<String>,
    pub scheduled_task_name: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub workspace: String,
    pub revert: Option<String>,
    pub model: Option<String>,
    pub thinking_level: Option<String>,
    pub history_revision: i64,
    pub history_structure_revision: i64,
    /// When the user pinned the session in the sidebar; `None` = unpinned.
    pub pinned_at: Option<String>,
    /// Newest non-summary message, or creation for an empty session: what
    /// "Recent activity" sorts by and the sidebar's age shows. `None` only for
    /// a row written outside [`crate::create_session`].
    pub last_message_at: Option<String>,
    /// The user renamed the session, so automatic retitling leaves it alone.
    pub title_locked: bool,
    /// The stored credential (key or account) the session is pinned to;
    /// `None` is Auto (the provider's pool picks and rotates).
    pub credential_id: Option<String>,
    /// The session in another workspace whose `workspace` send started this
    /// one; `None` for every other session.
    pub sent_from_session_id: Option<String>,
    /// The workspace the agent was last told it works in (a `<workspace>`
    /// note); `None` until the first. Written only by
    /// `agent::workspace_note::transition`.
    pub announced_workspace: Option<String>,
    /// The error the session's last turn stopped on; `None` while that turn
    /// runs or when it ended well. Written only by [`crate::set_session_last_error`].
    pub last_error: Option<String>,
    /// The copy of the agent profile the session started with, as JSON
    /// (`agent::profiles::ProfileCopy`); `None` until the session's first
    /// turn for a row from before profiles, which reads as the default.
    #[sqlx(default)]
    #[serde(default)]
    pub agent_profile: Option<String>,
}

/// The name of the default agent profile, which a session without a stored
/// copy runs.
pub const DEFAULT_AGENT_PROFILE: &str = "openagentd";

impl ChatSession {
    /// The profile the session runs, by name.
    pub fn agent_profile_name(&self) -> String {
        self.agent_profile
            .as_deref()
            .and_then(|j| serde_json::from_str::<Value>(j).ok())
            .and_then(|v| v.get("name").and_then(Value::as_str).map(String::from))
            .unwrap_or_else(|| DEFAULT_AGENT_PROFILE.to_string())
    }
    pub fn uuid(&self) -> Uuid {
        parse_uuid(&self.id).unwrap_or_default()
    }
    pub fn revert_json(&self) -> Option<Value> {
        json_col(self.revert.as_deref()).filter(|v| v.is_object())
    }
    /// `revert.message_id` as a UUID, if a boundary is staged.
    pub fn revert_message_id(&self) -> Option<Uuid> {
        self.revert_json()?.get("message_id")?.as_str().and_then(parse_uuid)
    }
    /// `revert.snapshot` — the redo anchor.
    pub fn redo_anchor(&self) -> Option<String> {
        self.revert_json()?.get("snapshot")?.as_str().filter(|s| !s.is_empty()).map(str::to_string)
    }
    /// `revert.keep_files` — no undo in the staged chain touched files.
    pub fn keeps_files(&self) -> bool {
        self.revert_json().and_then(|r| r.get("keep_files")?.as_bool()).unwrap_or(false)
    }
}

/// What a prompt's row records about the workspace snapshot its turn starts
/// from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SnapshotMark {
    /// `extra.snapshot`: its tree hash.
    Taken(String),
    /// `extra.snapshot_skipped`: why there is none, so undo can say that the
    /// turn's file changes cannot be taken back.
    Skipped(&'static str),
}

impl SnapshotMark {
    /// The workspace had more new files than one snapshot stages.
    pub const TOO_MANY_NEW_FILES: &'static str = "too_many_new_files";
    /// The snapshot could not be taken.
    pub const FAILED: &'static str = "failed";

    pub fn taken(self) -> Option<String> {
        match self {
            SnapshotMark::Taken(hash) => Some(hash),
            SnapshotMark::Skipped(_) => None,
        }
    }

    /// Write the mark into a row's `extra`.
    pub fn stamp(&self, extra: &mut serde_json::Map<String, Value>) {
        let (key, value) = match self {
            SnapshotMark::Taken(hash) => ("snapshot", hash.as_str()),
            SnapshotMark::Skipped(why) => ("snapshot_skipped", *why),
        };
        extra.insert(key.into(), Value::String(value.into()));
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct SessionMessage {
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub content: Option<String>,
    pub reasoning_content: Option<String>,
    pub tool_calls: Option<String>,
    pub tool_call_id: Option<String>,
    pub name: Option<String>,
    pub extra: Option<String>,
    pub created_at: String,
    pub seq: i64,
    pub kind: String,
    pub pinned: bool,
}

impl SessionMessage {
    pub fn uuid(&self) -> Uuid {
        parse_uuid(&self.id).unwrap_or_default()
    }
    pub fn extra_json(&self) -> Option<Value> {
        json_col(self.extra.as_deref())
    }
    pub fn tool_calls_json(&self) -> Option<Value> {
        json_col(self.tool_calls.as_deref()).filter(|v| v.is_array())
    }
    /// `extra.snapshot` — the workspace snapshot taken before this user turn.
    pub fn snapshot(&self) -> Option<String> {
        self.extra_json()?.get("snapshot")?.as_str().filter(|s| !s.is_empty()).map(str::to_string)
    }
    /// `extra.snapshot_skipped` — why this user turn has no snapshot, when one
    /// was due ([`SnapshotMark::Skipped`]).
    pub fn snapshot_skipped(&self) -> Option<String> {
        self.extra_json()?.get("snapshot_skipped")?.as_str().map(str::to_string)
    }
    /// `extra.from_agent` is absent or `"user"`, and no other workspace's
    /// agent sent it (`extra.sent_from`) — authored by the human.
    pub fn is_from_user(&self) -> bool {
        let extra = self.extra_json();
        if extra.as_ref().and_then(|e| e.get("sent_from")).is_some_and(|v| !v.is_null()) {
            return false;
        }
        match extra.as_ref().and_then(|e| e.get("from_agent")) {
            None | Some(Value::Null) => true,
            Some(Value::String(s)) => s == "user",
            _ => false,
        }
    }
}

/// The columns tool-call pairing needs from an LLM-window row. Skips
/// `content`/`extra`, which hold whole tool outputs on long sessions.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ToolPairRow {
    pub session_id: String,
    pub role: String,
    pub tool_calls: Option<String>,
    pub tool_call_id: Option<String>,
    pub created_at: String,
    pub seq: i64,
}

impl ToolPairRow {
    pub fn tool_calls_json(&self) -> Option<Value> {
        json_col(self.tool_calls.as_deref()).filter(|v| v.is_array())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct CodingWorkspace {
    pub id: String,
    pub path: String,
    pub kind: String,
    pub source_path: Option<String>,
    pub name: Option<String>,
    pub managed: bool,
    pub hidden: bool,
    pub deleted_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, sqlx::FromRow)]
pub struct PendingQuestion {
    pub id: String,
    pub session_id: String,
    pub tool_call_id: String,
    pub payload: String,
    pub status: String,
    pub answers: Option<String>,
    pub created_at: String,
    pub answered_at: Option<String>,
}

impl PendingQuestion {
    pub fn questions(&self) -> Vec<Value> {
        json_col(Some(&self.payload)).and_then(|p| p.get("questions").cloned()).and_then(|q| q.as_array().cloned()).unwrap_or_default()
    }
    pub fn answers_json(&self) -> Option<Value> {
        json_col(self.answers.as_deref())
    }
    /// The suspension's kind (`payload.kind`); `None` for an `ask_human` question.
    pub fn kind(&self) -> Option<String> {
        json_col(Some(&self.payload)).and_then(|p| p.get("kind").and_then(|k| k.as_str()).map(String::from))
    }
    /// The plan revision a plan review was opened for (`payload.plan_revision`).
    pub fn plan_revision(&self) -> Option<u64> {
        json_col(Some(&self.payload)).and_then(|p| p.get("plan_revision").and_then(|r| r.as_u64()))
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, sqlx::FromRow)]
pub struct ScheduledTask {
    pub id: String,
    pub name: String,
    pub schedule_type: String,
    pub at_datetime: Option<String>,
    pub every_seconds: Option<i64>,
    pub cron_expression: Option<String>,
    pub timezone: String,
    pub prompt: String,
    pub session_id: Option<String>,
    pub enabled: bool,
    pub status: String,
    pub run_count: i64,
    pub last_run_at: Option<String>,
    pub last_error: Option<String>,
    pub next_fire_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub workspace: String,
    pub max_runs: Option<i64>,
    pub slug: String,
}
