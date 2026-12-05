//! The session plan: a Markdown document the lead writes with the `plan`
//! tool and the user reviews (and may edit) in the Plan panel.
//!
//! In a project workspace the plan is `<workspace>/.agents/plans/<slug>-<id8>.md`,
//! ignored by git through the folder's own `.gitignore`; chat sessions keep it
//! at `<data_dir>/sessions/<sid>/plan.md`. The bookkeeping (which file, its
//! revision, the revision the agent last saw, the revision the user approved)
//! lives in `plan.state.json` beside the session's other artifacts, so the
//! workspace only ever holds Markdown.
//!
//! Edits are detected by content hash whoever makes them (the Plan panel, an
//! outside editor, git) and reported to the agent once: in the review result
//! when the user edits during a review, else in a note at the next turn
//! ([`announce_user_edits`]). Compaction restates the plan through
//! [`carry_note`], because the messages that wrote it do not survive it.

mod review;

use self::review::{ReviewEvent, ReviewMachine, ReviewState};
use appv3_core::machine::{self, Machine};
use appv3_core::secret_files::write_atomic;
use appv3_db::{self as db, DbPool, NewMessage, PendingQuestion};
use appv3_tools::{denied, todo, DeniedPaths};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};

/// The plan file of a chat session (and of sessions from before v3.1.0).
pub const PLAN_FILENAME: &str = "plan.md";
pub const PLAN_STATE_FILENAME: &str = "plan.state.json";
/// Where project workspaces keep plans, relative to the workspace root.
pub const WORKSPACE_PLANS_DIR: &str = ".agents/plans";
/// Written once when the plans folder is created, so plans stay out of git,
/// snapshots, and discard-all unless the user deletes it to commit them.
const PLANS_GITIGNORE: &str = "*\n";
pub const PLAN_MAX_CHARS: usize = 100_000;

/// `pending_questions.payload.kind` of a plan review.
pub const PLAN_REVIEW_KIND: &str = "plan_review";
pub const APPROVE_LABEL: &str = "Approve";
pub const REQUEST_CHANGES_LABEL: &str = "Request changes";
/// Longest review answer (feedback); `ask_user` answers keep their own cap.
pub const PLAN_REVIEW_MAX_ANSWER_CHARS: usize = 8000;

/// `extra` key marking the compaction note that restates the plan.
pub const SESSION_PLAN_KEY: &str = "session_plan";
/// `extra` key marking the note that shows the agent the user's edits.
pub const PLAN_EDIT_NOTE_KEY: &str = "plan_edit_note";

/// Appended to the summariser's request while a plan exists, so the summary
/// records progress against the plan instead of a second, lossy copy.
pub const PLAN_SUMMARY_RULE: &str = "A `<session_plan>` note keeps this session's plan file verbatim next to this summary. Do not restate its steps: refer to them by number or title when recording progress, and record any user-requested changes to the plan. Under Open Work From the User, list only items the plan does not cover.";

const CARRY_GUIDANCE: &str = "This is the session's latest plan, restated verbatim after context compaction; the summary records progress. The plan outranks the summary on scope and step order, and the task board records step status. In Code mode, continue from the first unfinished step; in Plan mode, revise it with the `plan` tool and resubmit it with `submit: true`. If the user has since redirected the work, follow the user; for different work, start a fresh plan with `action: \"new\"`. Change the plan with the `plan` tool only when the user changes its scope; track progress with `todo`.";

/// Every read-modify-write of a plan and its state holds this, so parallel
/// `plan` calls and the HTTP routes never lose an update. Held only for the
/// synchronous file work.
fn lock() -> MutexGuard<'static, ()> {
    static L: OnceLock<Mutex<()>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(())).lock().unwrap_or_else(|e| e.into_inner())
}

/// The data-dir plan file of the session whose artifacts dir is `dir`.
pub fn data_plan_path(dir: &Path) -> PathBuf {
    dir.join(PLAN_FILENAME)
}

fn state_path(dir: &Path) -> PathBuf {
    dir.join(PLAN_STATE_FILENAME)
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct PlanState {
    /// The plan file; `None` means the data-dir `plan.md`.
    #[serde(default)]
    path: Option<PathBuf>,
    /// The resolved workspace root a workspace plan must stay inside.
    #[serde(default)]
    root: Option<PathBuf>,
    revision: u64,
    /// Hash of the trimmed content at `revision`.
    sha256: String,
    /// The revision the agent was last shown.
    agent_revision: u64,
    /// Where the plan stands with its reviewer.
    #[serde(default)]
    review: ReviewState,
}

/// The plan as it is now.
#[derive(Debug, Clone, PartialEq)]
pub struct PlanDoc {
    pub content: String,
    pub path: PathBuf,
    root: Option<PathBuf>,
    pub updated_at: DateTime<Utc>,
    pub revision: u64,
    pub agent_revision: u64,
    pub approved_revision: Option<u64>,
}

impl PlanDoc {
    /// The plan changed since the agent last saw it (the user edited it).
    pub fn unseen_edits(&self) -> bool {
        self.revision > self.agent_revision
    }
    /// The path relative to the workspace root (`/`-separated), for a workspace plan.
    pub fn workspace_path(&self) -> Option<String> {
        let rel = self.path.strip_prefix(self.root.as_ref()?).ok()?;
        Some(rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/"))
    }
    /// How tool results and notes name the file: workspace-relative when it
    /// is in the workspace, else absolute.
    pub fn display_path(&self) -> String {
        self.workspace_path().unwrap_or_else(|| self.path.display().to_string())
    }
    /// The workspace-relative folder for the plan's attachments (mockups,
    /// diagrams): the plan's path without `.md`. Only workspace plans have one.
    pub fn attachments_dir(&self) -> Option<String> {
        let rel = self.workspace_path()?;
        Some(rel.strip_suffix(".md").unwrap_or(&rel).to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PlanError {
    #[error("There is no plan yet. Use action \"write\".")]
    NoPlan,
    #[error("The plan cannot be empty.")]
    Empty,
    #[error("The plan exceeds {PLAN_MAX_CHARS} characters.")]
    TooLong,
    #[error("edits -> {0}: old text must not be empty.")]
    EditEmpty(usize),
    #[error("edits -> {0}: old text not found in the plan.")]
    EditNotFound(usize),
    #[error("edits -> {0}: old text matches {1} places; include more surrounding text.")]
    EditAmbiguous(usize, usize),
    #[error("The user edited the plan since you last saw it (revision {revision}). Read {path} and apply your change with action \"edit\", or call write again to replace their version.")]
    UnseenEdits { revision: u64, path: String },
    #[error("The user approved this plan (revision {revision}, {path}). To revise it, use action \"edit\" or call write again. For different work, use action \"new\": it keeps this plan in its file and starts a fresh one.")]
    ApprovedPlan { revision: u64, path: String },
    #[error("The plan folder resolves outside the workspace.")]
    Escapes,
    #[error("The plan folder is inside a denied path: {0}")]
    Denied(String),
    #[error("The plan changed since you opened it.")]
    Conflict,
    #[error("{0}")]
    Io(String),
}

impl From<std::io::Error> for PlanError {
    fn from(e: std::io::Error) -> Self {
        PlanError::Io(e.to_string())
    }
}

/// One exact-text replacement of a `plan` edit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanEdit {
    pub old: String,
    pub new: String,
}

/// What a `plan` call asks for.
pub enum PlanChange<'a> {
    Write(&'a str),
    Edit(&'a [PlanEdit]),
    /// Close the current plan (its file is kept) and start a fresh one.
    New(&'a str),
}

/// Where a first plan is created.
pub enum PlanTarget<'a> {
    /// A project workspace: `<root>/.agents/plans/`.
    Workspace { root: &'a Path, session_id: &'a str, denied: Option<&'a DeniedPaths> },
    /// The session's data dir (chat workspaces).
    DataDir,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SaveOutcome {
    pub doc: PlanDoc,
    pub changed: bool,
    /// The saved revision includes user edits the agent had not seen.
    pub included_user_edits: bool,
    /// Where the plan this change closed was kept (`New` over an existing plan).
    pub closed: Option<String>,
}

fn sha(text: &str) -> String {
    Sha256::digest(text.trim().as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

fn read_state(dir: &Path) -> Option<PlanState> {
    let raw: Value = serde_json::from_str(&std::fs::read_to_string(state_path(dir)).ok()?).ok()?;
    let mut st: PlanState = serde_json::from_value(raw.clone()).ok()?;
    // A file from before the review state kept the approval in two keys.
    if raw.get("review").is_none() {
        st.review = ReviewState::from_legacy(raw.get("approved_revision").and_then(Value::as_u64), raw.get("write_warned").and_then(Value::as_u64));
    }
    Some(st)
}

fn write_state(dir: &Path, st: &PlanState) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    write_atomic(&state_path(dir), &serde_json::to_string_pretty(st).unwrap_or_default())
}

/// The state and file path of the session's plan, if it has one. A data-dir
/// `plan.md` without state (sessions from before v3.1.0) reads as revision 1.
fn current(dir: &Path) -> Option<(PlanState, PathBuf)> {
    if let Some(st) = read_state(dir) {
        let path = st.path.clone().unwrap_or_else(|| data_plan_path(dir));
        return Some((st, path));
    }
    let path = data_plan_path(dir);
    let text = std::fs::read_to_string(&path).ok()?;
    Some((PlanState { revision: 1, sha256: sha(&text), agent_revision: 1, ..Default::default() }, path))
}

/// Read the plan and fold in any change made outside the plan tools.
fn sync_locked(dir: &Path) -> Option<(PlanDoc, PlanState)> {
    let (mut st, path) = current(dir)?;
    let text = std::fs::read_to_string(&path).ok()?;
    let content = text.trim();
    if content.is_empty() {
        return None;
    }
    let hash = sha(content);
    if st.sha256 != hash {
        st.revision += 1;
        st.sha256 = hash;
        if let Err(e) = write_state(dir, &st) {
            tracing::warn!("plan_state_write_failed dir={} error={}", dir.display(), e);
        }
    }
    let updated_at = std::fs::metadata(&path).and_then(|m| m.modified()).map(DateTime::<Utc>::from).unwrap_or_else(|_| Utc::now());
    let doc = PlanDoc {
        content: content.to_string(),
        path,
        root: st.root.clone(),
        updated_at,
        revision: st.revision,
        agent_revision: st.agent_revision,
        approved_revision: st.review.approved_revision(),
    };
    Some((doc, st))
}

/// The session's plan, with outside edits folded into its revision.
pub fn sync(dir: &Path) -> Option<PlanDoc> {
    let _g = lock();
    sync_locked(dir).map(|(doc, _)| doc)
}

/// `body` after applying `edits` in order; each old text must match once.
pub fn apply_edits(current: &str, edits: &[PlanEdit]) -> Result<String, PlanError> {
    let mut text = current.to_string();
    for (i, e) in edits.iter().enumerate() {
        if e.old.is_empty() {
            return Err(PlanError::EditEmpty(i));
        }
        match text.matches(e.old.as_str()).count() {
            0 => return Err(PlanError::EditNotFound(i)),
            1 => text = text.replacen(e.old.as_str(), &e.new, 1),
            n => return Err(PlanError::EditAmbiguous(i, n)),
        }
    }
    Ok(text)
}

fn checked_body(body: &str) -> Result<String, PlanError> {
    let body = body.trim();
    if body.is_empty() {
        return Err(PlanError::Empty);
    }
    if body.chars().count() > PLAN_MAX_CHARS {
        return Err(PlanError::TooLong);
    }
    Ok(body.to_string())
}

/// The file-name stem for a plan: its first `# ` heading, as a slug.
fn slug(body: &str) -> String {
    let heading = body.lines().find_map(|l| l.trim().strip_prefix("# ")).unwrap_or("");
    let mut out = String::new();
    for c in heading.chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let mut out: String = out.trim_matches('-').chars().take(48).collect();
    out = out.trim_end_matches('-').to_string();
    if out.is_empty() {
        "plan".into()
    } else {
        out
    }
}

/// The last 8 hex digits of the session id. The first digits of a v7 id are
/// a timestamp, which sessions created in the same minute share.
fn id8(session_id: &str) -> String {
    let hex: String = session_id.chars().filter(char::is_ascii_hexdigit).collect();
    hex[hex.len().saturating_sub(8)..].to_ascii_lowercase()
}

/// Refuse a plan location that a symlink carries out of the workspace, or
/// that the denied-paths policy covers.
fn check_inside(path: &Path, root: &Path, denied: Option<&DeniedPaths>) -> Result<PathBuf, PlanError> {
    let resolved = denied::resolve(path);
    if !resolved.starts_with(root) {
        return Err(PlanError::Escapes);
    }
    if denied.is_some_and(|d| d.is_denied_path(&resolved)) {
        return Err(PlanError::Denied(resolved.display().to_string()));
    }
    Ok(resolved)
}

/// A new, unused plan file in the workspace's plans folder.
fn new_workspace_file(root: &Path, session_id: &str, denied: Option<&DeniedPaths>, body: &str) -> Result<(PathBuf, PathBuf), PlanError> {
    let root = denied::resolve(root);
    let dir = root.join(WORKSPACE_PLANS_DIR);
    // Checked before creating anything, so a symlinked `.agents` cannot
    // make us create folders elsewhere, and again once the folder exists.
    check_inside(&dir, &root, denied)?;
    let created = !dir.exists();
    std::fs::create_dir_all(&dir)?;
    let dir = check_inside(&dir, &root, denied)?;
    if created {
        std::fs::write(dir.join(".gitignore"), PLANS_GITIGNORE)?;
    }
    let stem = format!("{}-{}", slug(body), id8(session_id));
    for n in 1..=100 {
        let name = if n == 1 { format!("{stem}.md") } else { format!("{stem}-{n}.md") };
        let candidate = dir.join(name);
        if std::fs::symlink_metadata(&candidate).is_err() {
            return Ok((candidate, root));
        }
    }
    Err(PlanError::Io("No free plan file name.".into()))
}

/// Stop tracking `doc` so a new plan can start. A workspace file stays where
/// it is; a data-dir `plan.md` is kept as the next free `plan-closed-<n>.md`.
/// Finished tasks belonged to the old plan and leave the board, or compaction
/// would take the new plan for a finished one. Returns where the plan is kept.
fn close_locked(dir: &Path, doc: &PlanDoc) -> Result<String, PlanError> {
    let kept = if doc.root.is_none() && doc.path == data_plan_path(dir) {
        let to = (1u32..).map(|n| dir.join(format!("plan-closed-{n}.md"))).find(|p| std::fs::symlink_metadata(p).is_err()).unwrap_or_else(|| dir.join("plan-closed.md"));
        std::fs::rename(&doc.path, &to)?;
        to.display().to_string()
    } else {
        doc.display_path()
    };
    match std::fs::remove_file(state_path(dir)) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    let todos = todo::todos_path(dir);
    let store = todo::load_store(&todos);
    let finished = store["items"].as_array().is_some_and(|items| items.iter().any(|i| matches!(i["status"].as_str(), Some("completed" | "cancelled"))));
    if finished {
        if let Err(e) = todo::apply(&todos, &[json!({"action": "clear", "status": "finished"})]) {
            tracing::warn!("plan_close_todos_failed dir={} error={}", dir.display(), e);
        }
    }
    tracing::info!("plan_closed dir={} revision={} kept={}", dir.display(), doc.revision, kept);
    Ok(kept)
}

/// Save a change the agent made with the `plan` tool.
///
/// A full write over user edits the agent has not seen is refused once (the
/// refusal counts as showing them); an edit applies on top of them. A full
/// write over the approved revision is refused once too, so different work
/// starts a new plan (`New`) instead of overwriting the approved one.
pub fn save_agent(dir: &Path, target: PlanTarget, change: PlanChange) -> Result<SaveOutcome, PlanError> {
    let _g = lock();
    let mut existing = sync_locked(dir);
    let mut closed = None;
    if let PlanChange::New(text) = change {
        checked_body(text)?;
        if let Some((doc, _)) = existing.take() {
            closed = Some(close_locked(dir, &doc)?);
        }
    }
    let unseen = existing.as_ref().is_some_and(|(d, _)| d.unseen_edits());
    let body = match change {
        PlanChange::Write(text) => {
            if let Some((doc, mut st)) = existing.clone().filter(|_| unseen) {
                st.agent_revision = st.revision;
                write_state(dir, &st)?;
                return Err(PlanError::UnseenEdits { revision: doc.revision, path: doc.display_path() });
            }
            let body = checked_body(text)?;
            let approved = |(d, s): &(PlanDoc, PlanState)| s.review.unwarned_approval() == Some(d.revision) && d.content != body;
            if let Some((doc, mut st)) = existing.clone().filter(approved) {
                let _ = machine::apply::<ReviewMachine>(&mut st.review, &ReviewEvent::WarnWrite);
                write_state(dir, &st)?;
                return Err(PlanError::ApprovedPlan { revision: doc.revision, path: doc.display_path() });
            }
            body
        }
        PlanChange::New(text) => checked_body(text)?,
        PlanChange::Edit(edits) => {
            let Some((doc, _)) = &existing else { return Err(PlanError::NoPlan) };
            checked_body(&apply_edits(&doc.content, edits)?)?
        }
    };
    let (mut st, old_path) = match &existing {
        Some((doc, st)) => (st.clone(), Some(doc.path.clone())),
        None => (PlanState::default(), None),
    };
    let changed = existing.as_ref().map(|(d, _)| d.content != body).unwrap_or(true);
    let denied = match &target {
        PlanTarget::Workspace { denied, .. } => *denied,
        PlanTarget::DataDir => None,
    };
    // A workspace plan stays where it is; anything else (new, or a data-dir
    // plan from before v3.1.0) moves into the workspace on its next write.
    let (path, root) = match (&st.path, &st.root, target) {
        (Some(p), Some(root), _) => (check_inside(p, root, denied)?, Some(root.clone())),
        (_, _, PlanTarget::Workspace { root, session_id, denied }) => {
            let (p, r) = new_workspace_file(root, session_id, denied, &body)?;
            (p, Some(r))
        }
        (_, _, PlanTarget::DataDir) => (data_plan_path(dir), None),
    };
    let moved = old_path.as_ref().is_some_and(|p| *p != path);
    if changed || moved {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        write_atomic(&path, &format!("{body}\n"))?;
        st.revision += 1;
    }
    if moved {
        let _ = std::fs::remove_file(data_plan_path(dir));
    }
    st.path = if root.is_some() { Some(path.clone()) } else { None };
    st.root = root;
    st.sha256 = sha(&body);
    st.agent_revision = st.revision;
    write_state(dir, &st)?;
    let updated_at = std::fs::metadata(&path).and_then(|m| m.modified()).map(DateTime::<Utc>::from).unwrap_or_else(|_| Utc::now());
    let doc = PlanDoc {
        content: body,
        path,
        root: st.root.clone(),
        updated_at,
        revision: st.revision,
        agent_revision: st.agent_revision,
        approved_revision: st.review.approved_revision(),
    };
    Ok(SaveOutcome { doc, changed: changed || moved, included_user_edits: unseen, closed })
}

/// Save the user's edit from the Plan panel. `base_revision` is the revision
/// they opened; anything newer is a conflict. The agent is told on its next
/// turn or in the review result.
pub fn save_user(dir: &Path, body: &str, base_revision: u64) -> Result<PlanDoc, PlanError> {
    let body = checked_body(body)?;
    let _g = lock();
    let Some((doc, mut st)) = sync_locked(dir) else { return Err(PlanError::NoPlan) };
    if doc.revision != base_revision {
        return Err(PlanError::Conflict);
    }
    if body == doc.content {
        return Ok(doc);
    }
    if let Some(root) = &st.root {
        check_inside(&doc.path, root, Some(&DeniedPaths::new(root, None)))?;
    }
    write_atomic(&doc.path, &format!("{body}\n"))?;
    st.revision += 1;
    st.sha256 = sha(&body);
    write_state(dir, &st)?;
    Ok(sync_locked(dir).map(|(d, _)| d).unwrap_or(doc))
}

fn update_state(dir: &Path, f: impl FnOnce(&mut PlanState)) {
    let _g = lock();
    let Some((mut st, _)) = current(dir) else { return };
    f(&mut st);
    if let Err(e) = write_state(dir, &st) {
        tracing::warn!("plan_state_write_failed dir={} error={}", dir.display(), e);
    }
}

/// Record that the agent has been shown `revision`.
pub fn mark_seen(dir: &Path, revision: u64) {
    update_state(dir, |st| st.agent_revision = st.agent_revision.max(revision));
}

/// Move the plan's review state by `event`; a move the table does not allow
/// leaves it as it was (the answer or dismissal that caused it still
/// stands, only its bookkeeping is skipped).
fn review_event(dir: &Path, event: ReviewEvent) {
    update_state(dir, |st| {
        if let Some(next) = ReviewMachine::step(&st.review, &event) {
            st.review = next;
        }
    });
}

/// Record that the user approved `revision`.
pub fn mark_approved(dir: &Path, revision: u64) {
    review_event(dir, ReviewEvent::Approve { revision });
}

/// Record that the plan's `revision` was submitted for review as `question`.
pub fn open_review(dir: &Path, revision: u64, question: &str) {
    review_event(dir, ReviewEvent::Submit { revision, question: question.to_string() });
}

/// The review's question closed with no decision (dismissed or superseded):
/// the plan is a draft again, whatever it was approved at before.
pub fn withdraw_review(dir: &Path, question: &str) {
    review_event(dir, ReviewEvent::Withdraw { question: question.to_string() });
}

/// Record that the user asked for changes to `revision`.
pub fn mark_changes_requested(dir: &Path, revision: u64) {
    review_event(dir, ReviewEvent::RequestChanges { revision });
}

/// Stop using the plan in this session. A workspace plan file is the user's
/// and stays; the state and any data-dir plan are removed. Returns whether
/// there was a plan.
pub fn detach(dir: &Path) -> std::io::Result<bool> {
    let _g = lock();
    let mut had = false;
    for p in [state_path(dir), data_plan_path(dir)] {
        match std::fs::remove_file(p) {
            Ok(()) => had = true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    Ok(had)
}

/// The note compaction places before the summary, or `None` with no plan.
///
/// Once every tracked task is finished the plan is only pointed at, so a
/// completed plan does not cost its full size at every later compaction.
pub fn carry_note(dir: &Path) -> Option<String> {
    let doc = sync(dir)?;
    let path = doc.display_path();
    let stamp = doc.updated_at.to_rfc3339_opts(SecondsFormat::Secs, true);
    let store = todo::load_store(&todo::todos_path(dir));
    let items = store["items"].as_array().cloned().unwrap_or_default();
    let finished = !items.is_empty() && items.iter().all(|i| matches!(i["status"].as_str(), Some("completed" | "cancelled")));
    if finished {
        return Some(format!(
            "<session_plan path=\"{path}\" updated_at=\"{stamp}\" status=\"tasks_finished\">\nAll tracked tasks for this session's plan are finished, so the plan is not restated. Read the file at `path` if you need it again.\n</session_plan>"
        ));
    }
    let mut note = format!("<session_plan path=\"{path}\" updated_at=\"{stamp}\">\n{}\n</session_plan>", doc.content);
    if !items.is_empty() {
        note.push_str(&format!("\n<task_board>\n{}\n</task_board>", todo::format_items(&items)));
    }
    note.push_str("\n\n");
    note.push_str(CARRY_GUIDANCE);
    Some(note)
}

/// The board restated after compaction in a session without a plan (the plan
/// note carries it otherwise); `None` unless a task is still open.
pub fn board_note(dir: &Path) -> Option<String> {
    let items = todo::load_store(&todo::todos_path(dir))["items"].as_array().cloned().unwrap_or_default();
    items.iter().any(|i| matches!(i["status"].as_str(), Some("pending" | "in_progress"))).then(|| {
        format!(
            "<task_board>\n{}\n</task_board>\nThis session's task board, restated after context compaction. Continue from the task in progress and keep the board current with `todo`; if the user has since redirected the work, follow the user.",
            todo::format_items(&items)
        )
    })
}

/// The user's decision in a plan review.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReviewDecision {
    Approve,
    /// Changes, with the user's feedback if they wrote any.
    Changes(Option<String>),
}

/// Read a review answer: exactly one group holding one non-blank string.
pub fn review_decision(answers: &[Vec<String>]) -> Result<ReviewDecision, String> {
    let invalid = || format!("A plan review takes one answer: \"{APPROVE_LABEL}\", \"{REQUEST_CHANGES_LABEL}\", or your feedback.");
    let [group] = answers else { return Err(invalid()) };
    let [answer] = group.as_slice() else { return Err(invalid()) };
    let answer = answer.trim();
    Ok(match answer {
        "" => return Err(invalid()),
        APPROVE_LABEL => ReviewDecision::Approve,
        REQUEST_CHANGES_LABEL => ReviewDecision::Changes(None),
        text => ReviewDecision::Changes(Some(text.to_string())),
    })
}

/// What an approval did to the task board; each carries the board as
/// [`todo::format_items`] writes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApprovalBoard {
    /// The board held no open task, so it now holds the plan's steps.
    Seeded(String),
    /// Open tasks from before this revision were kept.
    Kept(String),
    /// The plan has no numbered Approach steps; the board is untouched.
    None,
}

/// Longest task title taken from a plan step.
const STEP_TITLE_MAX_CHARS: usize = 80;

/// The top-level numbered items under the plan's `Approach` heading (any
/// level, subsections included), each cut to a task title: its leading bold
/// text, else the text before its `*Checkpoint*` and first sentence.
pub fn approach_steps(content: &str) -> Vec<String> {
    let heading_level = |l: &str| {
        let n = l.chars().take_while(|c| *c == '#').count();
        (n > 0 && l[n..].starts_with(' ')).then_some(n)
    };
    let lines: Vec<&str> = content.lines().collect();
    let Some(at) = lines.iter().position(|l| heading_level(l).is_some_and(|n| l[n..].trim().trim_end_matches(':').trim().eq_ignore_ascii_case("approach"))) else {
        return vec![];
    };
    let level = heading_level(lines[at]).unwrap_or(1);
    lines[at + 1..]
        .iter()
        .take_while(|l| heading_level(l).is_none_or(|n| n > level))
        .filter(|l| l.len() - l.trim_start().len() < 2)
        .filter_map(|l| {
            let t = l.trim_start();
            let digits = t.chars().take_while(char::is_ascii_digit).count();
            let rest = t[digits..].strip_prefix(". ").or_else(|| t[digits..].strip_prefix(") "))?;
            (digits > 0).then(|| step_title(rest.trim())).filter(|s| !s.is_empty())
        })
        .collect()
}

fn step_title(item: &str) -> String {
    let tidy = |s: &str| s.trim().trim_end_matches(['.', ':']).trim().to_string();
    let title = match item.strip_prefix("**").and_then(|r| r.split_once("**")) {
        Some((bold, _)) if !tidy(bold).is_empty() => tidy(bold),
        _ => {
            let text = item.find("*Checkpoint").map(|i| &item[..i]).filter(|s| !s.trim().is_empty()).unwrap_or(item);
            tidy(text.split_once(". ").map_or(text, |(first, _)| first))
        }
    };
    if title.chars().count() > STEP_TITLE_MAX_CHARS {
        format!("{}…", crate::util::head_chars(&title, STEP_TITLE_MAX_CHARS - 1).trim_end())
    } else {
        title
    }
}

/// What a board that is about to change held before: the file's bytes, or
/// `None` when there was no file. [`restore_board`] puts it back.
pub type BoardBackup = Option<Vec<u8>>;

/// Set the board up for an approved plan whose text is `content`: finished
/// tasks leave, then an empty board gets one task per Approach step (the
/// first in progress), and open tasks stay. A plan without steps leaves the
/// board as it is. The backup is `Some` when the board was changed.
pub fn board_on_approval(dir: &Path, content: &str) -> (ApprovalBoard, Option<BoardBackup>) {
    let steps = approach_steps(content);
    if steps.is_empty() {
        return (ApprovalBoard::None, None);
    }
    let path = todo::todos_path(dir);
    let backup: BoardBackup = std::fs::read(&path).ok();
    let open = |items: &[Value]| items.iter().any(|i| matches!(i["status"].as_str(), Some("pending" | "in_progress")));
    let items = todo::load_store(&path)["items"].as_array().cloned().unwrap_or_default();
    let mut actions = vec![json!({"action": "clear", "status": "finished"})];
    let seed = !open(&items);
    if seed {
        actions.extend(steps.iter().enumerate().map(|(i, s)| json!({"action": "create", "content": s, "status": if i == 0 { "in_progress" } else { "pending" }})));
    }
    if let Err(e) = todo::apply(&path, &actions) {
        tracing::warn!("plan_approval_board_failed dir={} error={}", dir.display(), e);
        return (ApprovalBoard::None, None);
    }
    let items = todo::load_store(&path)["items"].as_array().cloned().unwrap_or_default();
    let board = todo::format_items(&items);
    (if seed { ApprovalBoard::Seeded(board) } else { ApprovalBoard::Kept(board) }, Some(backup))
}

/// Undo [`board_on_approval`] after the approval itself failed.
pub fn restore_board(dir: &Path, backup: BoardBackup) {
    let path = todo::todos_path(dir);
    let restored = match backup {
        Some(bytes) => std::fs::write(&path, bytes),
        None => std::fs::remove_file(&path).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) }),
    };
    if let Err(e) = restored {
        tracing::warn!("plan_approval_board_restore_failed dir={} error={}", dir.display(), e);
    }
}

/// The submitting `plan` call's result a review answer writes. `doc` is the plan
/// now; when the user edited it, the text carries their version. `keep_going`:
/// the approval also started a goal that runs the plan. `board`: what the
/// approval did to the task board.
pub fn review_result_text(decision: &ReviewDecision, doc: Option<&PlanDoc>, submitted_revision: u64, in_plan_mode: bool, keep_going: bool, board: &ApprovalBoard) -> String {
    let n = doc.map(|d| d.revision).unwrap_or(submitted_revision);
    let path = doc.map(PlanDoc::display_path).unwrap_or_else(|| "the session plan".into());
    let mut text = String::new();
    if let Some(d) = doc.filter(|d| d.unseen_edits()) {
        text.push_str(&format!("The user edited the plan during review; this is revision {n}, saved at {path}:\n\n<plan>\n{}\n</plan>\n\n", d.content));
    }
    text.push_str(&match decision {
        ReviewDecision::Approve => {
            let switched = if in_plan_mode { " The session is now in Code mode with full tool access." } else { "" };
            let goal = if keep_going { KEEP_GOING_NOTE } else { "" };
            let tasks = match board {
                ApprovalBoard::Seeded(b) => format!(
                    " The task board already holds one task per step of the plan's Approach, the first in progress:\n<task_board>\n{b}\n</task_board>\nDo not create these tasks again: update their status with `todo` as each step is verified, in the same response as your next tool call."
                ),
                ApprovalBoard::Kept(b) => format!(
                    " The task board still has open tasks from before this revision:\n<task_board>\n{b}\n</task_board>\nUpdate, add or delete tasks with `todo` so the board matches this revision's steps, and keep it current."
                ),
                ApprovalBoard::None => " Start by creating one `todo` task per milestone, named after it, and keep the board current.".into(),
            };
            format!("The user approved plan revision {n}.{switched} Implement the plan in `{path}` from its first step.{tasks}{goal}")
        }
        ReviewDecision::Changes(Some(feedback)) => {
            let still = if in_plan_mode { "You are still in Plan mode. " } else { "" };
            format!(
                "The user requested changes to plan revision {n}:\n\n{feedback}\n\n{still}Address every point, update the plan with the `plan` tool, then submit it again with `submit: true`."
            )
        }
        ReviewDecision::Changes(None) => {
            format!("The user requested changes to plan revision {n} without saying what to change. Ask them with `ask_user`, then update the plan and submit it again with `submit: true`.")
        }
    });
    text
}

/// Appended to an approval that started a goal.
const KEEP_GOING_NOTE: &str = " The user chose to keep going until done: a session goal now runs this plan (see `<session_goal>`), so turns continue on their own. When output in this conversation proves the plan's Done when, call `update_goal` with status \"complete\".";

/// The plan's finish line: the `**Done when:**` paragraph, or the body of a
/// `Done when` heading, trimmed and capped at the goal objective's length.
/// `None` when the plan has none (it then cannot start a goal).
pub fn done_when(content: &str) -> Option<String> {
    let lines: Vec<&str> = content.lines().collect();
    let is_label = |l: &str| {
        let t = l.trim_start().to_ascii_lowercase();
        t.starts_with("**done when:**") || t.starts_with("**done when**:")
    };
    let heading_level = |l: &str| {
        let t = l.trim_start();
        let n = t.chars().take_while(|c| *c == '#').count();
        (n > 0 && t[n..].starts_with(' ')).then_some(n)
    };
    let is_done_heading = |l: &str| heading_level(l).is_some_and(|n| l.trim_start()[n..].trim().trim_end_matches(':').trim().eq_ignore_ascii_case("done when"));
    let mut body: Vec<&str> = Vec::new();
    if let Some(i) = lines.iter().position(|l| is_done_heading(l)) {
        let level = heading_level(lines[i]).unwrap_or(1);
        body.extend(lines[i + 1..].iter().take_while(|l| heading_level(l).is_none_or(|n| n > level)));
    } else if let Some(i) = lines.iter().position(|l| is_label(l)) {
        let first = lines[i].trim_start();
        let rest = first.find(":**").or_else(|| first.find("**:")).map_or("", |at| &first[at + 3..]);
        body.push(rest);
        // The paragraph and any list under it, up to a blank line, heading or next label.
        body.extend(lines[i + 1..].iter().take_while(|l| !l.trim().is_empty() && heading_level(l).is_none() && !l.trim_start().starts_with("**")));
    }
    let text = body.join("\n").trim().to_string();
    if text.is_empty() {
        return None;
    }
    let max = crate::goal::MAX_OBJECTIVE_CHARS;
    Some(if text.chars().count() > max { format!("{}…", crate::util::head_chars(&text, max - 1).trim_end()) } else { text })
}

pub struct ReviewOutcome {
    pub approved: bool,
    /// Approval switched the session to Code mode (it was not already).
    pub mode_changed: bool,
}

/// Close an open plan review with the user's decision. On approval the
/// session switches to Code mode and the plan is marked approved. `None`
/// when the review was already closed (lost race); do not resume then.
/// `keep_going`: the caller starts a goal for the approved plan
/// ([`crate::session::AgentSession::start_goal_from_plan`]) before resuming.
pub async fn resolve_review(
    pool: &DbPool,
    session_id: &str,
    question: &PendingQuestion,
    decision: &ReviewDecision,
    answers: &Value,
    keep_going: bool,
) -> anyhow::Result<Option<ReviewOutcome>> {
    let dir = denied::session_artifacts_dir(Some(session_id));
    let doc = sync(&dir);
    let session = db::get_session(pool, session_id).await?.ok_or_else(|| anyhow::anyhow!("Session not found."))?;
    let in_plan = session.interaction_mode == "plan";
    let keep_going = keep_going && *decision == ReviewDecision::Approve;
    // Held from the check to the close, and the mode switches before the
    // review closes: a switch that fails leaves the review open to answer
    // again, instead of an approved review on a session still in Plan mode.
    let hold = db::hold_question(&question.id).await;
    if !db::get_question(pool, &question.id).await?.is_some_and(|q| q.status == "pending") {
        return Ok(None);
    }
    let approved = *decision == ReviewDecision::Approve;
    // The board is set up before the close so the result can name its tasks,
    // and put back if the approval does not go through.
    let (board, backup) = match doc.as_ref().filter(|_| approved) {
        Some(d) => board_on_approval(&dir, &d.content),
        None => (ApprovalBoard::None, None),
    };
    let text = review_result_text(decision, doc.as_ref(), question.plan_revision().unwrap_or(0), in_plan, keep_going, &board);
    let undo_board = |backup: Option<BoardBackup>| {
        if let Some(b) = backup {
            restore_board(&dir, b);
        }
    };
    let mode_changed = if approved {
        match crate::interaction_mode::set_mode(pool, session_id, "code").await {
            Ok((_, changed)) => changed,
            Err(e) => {
                undo_board(backup);
                return Err(e);
            }
        }
    } else {
        false
    };
    // The decision is recorded before the question closes, and taken back if
    // the close fails: the question is held, so nothing else resolves it
    // between, and a failure leaves the review open as it was.
    if let Some(d) = &doc {
        mark_seen(&dir, d.revision);
        if approved {
            mark_approved(&dir, d.revision);
        } else if matches!(decision, ReviewDecision::Changes(_)) {
            mark_changes_requested(&dir, d.revision);
        }
    }
    let closed = crate::question::answer(pool, &hold, answers, Some(&text)).await;
    if !matches!(closed, Ok(Some(_))) {
        if let Some(d) = &doc {
            open_review(&dir, d.revision, &question.id);
        }
        undo_board(backup);
        return closed.map(|_| None);
    }
    if let ApprovalBoard::Seeded(b) = &board {
        tracing::info!("plan_approval_board_seeded session_id={} tasks={}", session_id, b.lines().count());
    }
    Ok(Some(ReviewOutcome { approved, mode_changed }))
}

/// The note that shows the agent the user's edits to the plan.
fn edit_note(doc: &PlanDoc) -> String {
    format!(
        "<plan_updated path=\"{}\" revision=\"{}\">\n{}\n</plan_updated>\nThe user edited the session plan since you last saw it. Follow this version.",
        doc.display_path(),
        doc.revision,
        doc.content
    )
}

/// Before a lead turn: if the plan changed since the agent last saw it, add
/// a hidden note with the new version. Returns whether one was added.
pub async fn announce_user_edits(pool: &DbPool, session_id: &str, dir: &Path) -> anyhow::Result<bool> {
    let Some(doc) = sync(dir).filter(PlanDoc::unseen_edits) else { return Ok(false) };
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert(PLAN_EDIT_NOTE_KEY.into(), json!(true));
    db::save_message(pool, session_id, NewMessage { kind: Some("note".into()), extra: Some(extra), ..NewMessage::user(edit_note(&doc)) }).await?;
    db::bump_history_revision(pool, session_id, true).await?;
    mark_seen(dir, doc.revision);
    tracing::info!("plan_user_edits_announced session_id={} revision={}", session_id, doc.revision);
    Ok(true)
}

#[cfg(test)]
mod tests;
