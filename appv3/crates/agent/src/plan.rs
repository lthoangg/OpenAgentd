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
//! outside editor, git) and reported to the agent once, in a note at its
//! next turn ([`announce_user_edits`]). Compaction restates the plan through
//! [`carry_note`], because the messages that wrote it do not survive it.
//!
//! Review holds the turn: `plan` with `submit: true` marks the revision in
//! review and opens a [`PLAN_APPROVAL_KIND`] question the turn waits on, so
//! no report or scheduled run moves the session until the user approves,
//! comments, writes something else, or stops it ([`decision`]). Every change
//! of the review state is announced as `session_plan` on the global stream,
//! and a plan in review makes its session read as `needs_input`
//! ([`sessions_in_review`]).

pub mod decision;
mod review;
pub mod revisions;

pub use self::review::ReviewState;
use self::review::{ReviewEvent, ReviewMachine};
use self::revisions::{Author, RevisionMeta};
use appv3_core::machine::{self, Machine};
use appv3_core::secret_files::write_atomic;
use appv3_db::{self as db, DbPool, NewMessage};
use appv3_tools::paths;
use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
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

/// `pending_questions.payload.kind` of a plan review from when a review was
/// a held question; such a row left open is closed at startup
/// (`crate::question::close_legacy_plan_reviews`).
pub const PLAN_REVIEW_KIND: &str = "plan_review";
/// `pending_questions.payload.kind` of the question a submitted plan holds
/// its turn on. It carries no `questions`, so clients draw no card for it:
/// the plan's own review state shows Approve.
pub const PLAN_APPROVAL_KIND: &str = "plan_approval";

/// `extra` key marking the compaction note that restates the plan.
pub const SESSION_PLAN_KEY: &str = "session_plan";
/// `extra` key marking the note that shows the agent the user's edits.
pub const PLAN_EDIT_NOTE_KEY: &str = "plan_edit_note";

/// Appended to the summariser's request while a plan exists, so the summary
/// records progress against the plan instead of a second, lossy copy.
pub const PLAN_SUMMARY_RULE: &str = "A `<session_plan>` note keeps this session's plan file verbatim next to this summary. Do not restate its steps: refer to them by number or title when recording progress, and record any user-requested changes to the plan. Under Open Work From the User, list only items the plan does not cover.";

const CARRY_GUIDANCE: &str = "This is the session's latest plan, restated verbatim after context compaction; the summary records progress. The plan outranks the summary on scope and step order. If the user has since redirected the work, follow the user; for different work, start a fresh plan with `action: \"new\"`. Change the plan with the `plan` tool only when the user changes its scope.";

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
    /// The revisions kept for diffs ([`revisions`]), oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    revisions: Vec<RevisionMeta>,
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
    /// Where the plan stands with its reviewer.
    pub review: ReviewState,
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
    Workspace { root: &'a Path, session_id: &'a str },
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
    write_atomic(&state_path(dir), &serde_json::to_string_pretty(st).unwrap_or_default())?;
    track_review(dir, st.review.in_review().is_some());
    Ok(())
}

/// The API id of the session whose artifacts dir is `dir`, when `dir` is
/// one (a test's temporary folder is not).
fn session_of(dir: &Path) -> Option<String> {
    let root = paths::session_artifacts_dir(None);
    (dir.parent()? == root).then(|| dir.file_name()).flatten().map(|n| db::codec::api_uuid(&db::codec::db_id(&n.to_string_lossy())))
}

/// Sessions whose plan waits for the user's decision, as API ids: read
/// from the state files once, then kept by every state write.
fn in_review_set() -> MutexGuard<'static, HashSet<String>> {
    static SET: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(scan_in_review())).lock().unwrap_or_else(|e| e.into_inner())
}

fn scan_in_review() -> HashSet<String> {
    let Ok(entries) = std::fs::read_dir(paths::session_artifacts_dir(None)) else { return HashSet::new() };
    entries.flatten().map(|e| e.path()).filter(|dir| read_state(dir).is_some_and(|st| st.review.in_review().is_some())).filter_map(|dir| session_of(&dir)).collect()
}

fn track_review(dir: &Path, in_review: bool) {
    let Some(sid) = session_of(dir) else { return };
    let mut set = in_review_set();
    if in_review {
        set.insert(sid);
    } else {
        set.remove(&sid);
    }
}

/// Sessions whose plan was submitted and waits for the user's decision.
pub fn sessions_in_review() -> HashSet<String> {
    in_review_set().clone()
}

/// The plan's review state as the API and `session_plan` send it.
pub fn review_json(review: &ReviewState) -> Value {
    json!({"state": review.kind(), "revision": review.revision()})
}

/// Tell every client the plan of the session at `dir` moved (`session_plan`
/// on the global stream), and the session's activity with it.
fn announce_review(dir: &Path, revision: u64, review: &ReviewState) {
    let Some(sid) = session_of(dir) else { return };
    crate::broadcaster::publish("session_plan", json!({"session_id": sid, "revision": revision, "review": review_json(review)}));
    let (Some(pool), Ok(rt)) = (crate::manager::try_pool(), tokio::runtime::Handle::try_current()) else { return };
    rt.spawn(async move {
        let activity = crate::session_activity::current(&pool, &sid).await;
        crate::broadcaster::publish("session_activity", json!({"session_id": sid, "activity": activity.as_str()}));
    });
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
        revisions::record(&mut st.revisions, &revisions::folder(dir, &path), st.revision, content, Author::Outside);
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
        review: st.review.clone(),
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

/// The plan's title: its first `# ` heading.
pub fn title(body: &str) -> Option<String> {
    body.lines().find_map(|l| l.trim().strip_prefix("# ")).map(str::trim).filter(|t| !t.is_empty()).map(String::from)
}

/// The file-name stem for a plan: its title, as a slug.
fn slug(body: &str) -> String {
    let heading = title(body).unwrap_or_default();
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

/// Refuse a plan location that a symlink carries out of the workspace.
fn check_inside(path: &Path, root: &Path) -> Result<PathBuf, PlanError> {
    let resolved = paths::resolve(path);
    if !resolved.starts_with(root) {
        return Err(PlanError::Escapes);
    }
    Ok(resolved)
}

/// A new, unused plan file in the workspace's plans folder.
fn new_workspace_file(root: &Path, session_id: &str, body: &str) -> Result<(PathBuf, PathBuf), PlanError> {
    let root = paths::resolve(root);
    let dir = root.join(WORKSPACE_PLANS_DIR);
    // Checked before creating anything, so a symlinked `.agents` cannot
    // make us create folders elsewhere, and again once the folder exists.
    check_inside(&dir, &root)?;
    let created = !dir.exists();
    std::fs::create_dir_all(&dir)?;
    let dir = check_inside(&dir, &root)?;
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
/// Returns where the plan is kept.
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
    revisions::forget(&revisions::folder(dir, &doc.path));
    track_review(dir, false);
    tracing::info!("plan_closed dir={} revision={} kept={}", dir.display(), doc.revision, kept);
    Ok(kept)
}

/// Save a change the agent made with the `plan` tool.
///
/// A full write over user edits the agent has not seen is refused once (the
/// refusal counts as showing them); an edit applies on top of them. A full
/// write over the approved revision is refused once too, so different work
/// starts a new plan (`New`) instead of overwriting the approved one. A
/// change to a submitted plan takes it out of review until it is submitted
/// again.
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
    // A workspace plan stays where it is; anything else (new, or a data-dir
    // plan from before v3.1.0) moves into the workspace on its next write.
    let (path, root) = match (&st.path, &st.root, target) {
        (Some(p), Some(root), _) => (check_inside(p, root)?, Some(root.clone())),
        (_, _, PlanTarget::Workspace { root, session_id }) => {
            let (p, r) = new_workspace_file(root, session_id, &body)?;
            (p, Some(r))
        }
        (_, _, PlanTarget::DataDir) => (data_plan_path(dir), None),
    };
    let moved = old_path.as_ref().is_some_and(|p| *p != path);
    let revised = match ReviewMachine::step(&st.review, &ReviewEvent::Revise).filter(|_| changed) {
        Some(next) => {
            st.review = next;
            true
        }
        None => false,
    };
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
    if changed || moved {
        revisions::record(&mut st.revisions, &revisions::folder(dir, &path), st.revision, &body, Author::Agent);
    }
    write_state(dir, &st)?;
    if revised || closed.is_some() {
        announce_review(dir, st.revision, &st.review);
    }
    let updated_at = std::fs::metadata(&path).and_then(|m| m.modified()).map(DateTime::<Utc>::from).unwrap_or_else(|_| Utc::now());
    let doc = PlanDoc {
        content: body,
        path,
        root: st.root.clone(),
        updated_at,
        revision: st.revision,
        agent_revision: st.agent_revision,
        approved_revision: st.review.approved_revision(),
        review: st.review.clone(),
    };
    Ok(SaveOutcome { doc, changed: changed || moved, included_user_edits: unseen, closed })
}

/// Save the user's edit from the Plan panel. `base_revision` is the revision
/// they opened; anything newer is a conflict. The agent is told on its next
/// turn. A plan in review stays in review: the user may approve their own
/// edit.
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
        check_inside(&doc.path, root)?;
    }
    write_atomic(&doc.path, &format!("{body}\n"))?;
    st.revision += 1;
    st.sha256 = sha(&body);
    revisions::record(&mut st.revisions, &revisions::folder(dir, &doc.path), st.revision, &body, Author::User);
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
/// leaves it as it was (the decision that caused it still stands, only its
/// bookkeeping is skipped). Announced when it moved.
fn review_event(dir: &Path, event: ReviewEvent) {
    let moved = {
        let _g = lock();
        let Some((mut st, _)) = current(dir) else { return };
        let Some(next) = ReviewMachine::step(&st.review, &event).filter(|next| *next != st.review) else { return };
        match &event {
            ReviewEvent::Submit { revision } => revisions::mark(&mut st.revisions, *revision, false),
            ReviewEvent::Approve { revision } => revisions::mark(&mut st.revisions, *revision, true),
            _ => {}
        }
        st.review = next;
        if let Err(e) = write_state(dir, &st) {
            tracing::warn!("plan_state_write_failed dir={} error={}", dir.display(), e);
            return;
        }
        st
    };
    announce_review(dir, moved.revision, &moved.review);
}

/// Record that the user approved `revision`.
pub fn mark_approved(dir: &Path, revision: u64) {
    review_event(dir, ReviewEvent::Approve { revision });
}

/// Record that the plan's `revision` was submitted for review.
pub fn submit(dir: &Path, revision: u64) {
    review_event(dir, ReviewEvent::Submit { revision });
}

/// Record that the user asked for changes to `revision`.
pub fn mark_changes_requested(dir: &Path, revision: u64) {
    review_event(dir, ReviewEvent::RequestChanges { revision });
}

/// Record that the review closed with no decision (a message that is not
/// one, or Stop). A plan already sent back with comments stays so.
pub fn withdraw(dir: &Path) {
    review_event(dir, ReviewEvent::Withdraw);
}

/// Stop using the plan in this session. A workspace plan file is the user's
/// and stays; the state and any data-dir plan are removed. Returns whether
/// there was a plan.
pub fn detach(dir: &Path) -> std::io::Result<bool> {
    let _g = lock();
    if let Some((_, path)) = current(dir) {
        revisions::forget(&revisions::folder(dir, &path));
    }
    let mut had = false;
    for p in [state_path(dir), data_plan_path(dir)] {
        match std::fs::remove_file(p) {
            Ok(()) => had = true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
    }
    if had && in_review_set().contains(&session_of(dir).unwrap_or_default()) {
        track_review(dir, false);
        announce_review(dir, 0, &ReviewState::Drafting);
    }
    Ok(had)
}

/// The revisions kept for the session's plan, oldest first, with the
/// current revision; `None` with no plan.
pub fn revision_list(dir: &Path) -> Option<(u64, Vec<RevisionMeta>)> {
    let _g = lock();
    sync_locked(dir).map(|(doc, st)| (doc.revision, st.revisions))
}

/// The text of `revision` of the session's plan: kept, or the plan now.
pub fn revision_text(dir: &Path, revision: u64) -> Option<String> {
    let _g = lock();
    let (doc, _) = sync_locked(dir)?;
    if revision == doc.revision {
        return Some(doc.content);
    }
    revisions::read(&revisions::folder(dir, &doc.path), revision)
}

/// The note compaction places before the summary, or `None` with no plan.
pub fn carry_note(dir: &Path) -> Option<String> {
    let doc = sync(dir)?;
    let path = doc.display_path();
    let stamp = doc.updated_at.to_rfc3339_opts(SecondsFormat::Secs, true);
    Some(format!("<session_plan path=\"{path}\" updated_at=\"{stamp}\">\n{}\n</session_plan>\n\n{CARRY_GUIDANCE}", doc.content))
}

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
