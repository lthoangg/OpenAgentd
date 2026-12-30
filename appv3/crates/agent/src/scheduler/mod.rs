//! Scheduled task engine; the agent's `schedule` tool is in [`tool`].

pub mod cron;
mod dispatch;
mod state;
pub mod tool;

use crate::broadcaster;
use crate::service::{dispatch_user_message, Dispatch, DispatchError};
use crate::session::SessionError;
use appv3_db::{self as db, codec, DbPool, ScheduledTask};
use chrono::{DateTime, Utc};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};

pub use cron::{next_fire, validate_cron};
use dispatch::Dispatches;
use state::{exhausted, transition, used_up, TaskEvent, TaskState};

// ── utils / schemas ──────────────────────────────────────────────────────────

/// `slugify` (byte-for-byte with the frontend).
pub fn slugify(text: &str) -> String {
    appv3_core::slug::slugify(text)
}

fn slug_ok(s: &str) -> bool {
    static RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"^[a-z0-9][a-z0-9._-]{0,99}$").unwrap());
    RE.is_match(s)
}

const SLUG_ERR: &str = "slug must consist of lowercase letters, numbers, hyphens, underscores, or dots, and start with a letter or number";

/// `ScheduledTaskCreate`.
#[derive(Debug, Clone, Default)]
pub struct TaskCreate {
    pub name: String,
    pub slug: Option<String>,
    pub workspace: String,
    pub schedule_type: String,
    pub at_datetime: Option<DateTime<Utc>>,
    pub every_seconds: Option<i64>,
    pub cron_expression: Option<String>,
    pub timezone: String,
    pub prompt: String,
    pub session_id: Option<String>,
    pub max_runs: Option<i64>,
    pub enabled: bool,
}

fn schedule_fields_check(st: &str, at: bool, every: bool, cron_expr: Option<&str>) -> Result<(), String> {
    match st {
        "at" => {
            if !at {
                return Err("at_datetime is required for schedule_type='at'".into());
            }
            if every || cron_expr.is_some() {
                return Err("Only at_datetime may be set for schedule_type='at'".into());
            }
        }
        "every" => {
            if !every {
                return Err("every_seconds is required for schedule_type='every'".into());
            }
            if at || cron_expr.is_some() {
                return Err("Only every_seconds may be set for schedule_type='every'".into());
            }
        }
        "cron" => {
            let Some(c) = cron_expr else {
                return Err("cron_expression is required for schedule_type='cron'".into());
            };
            if at || every {
                return Err("Only cron_expression may be set for schedule_type='cron'".into());
            }
            if !validate_cron(c) {
                return Err(format!("Invalid cron expression: '{c}'"));
            }
        }
        other => return Err(format!("schedule_type must be 'at', 'every', or 'cron'; got '{other}'")),
    }
    Ok(())
}

fn validate_interval(seconds: Option<i64>, errors: &mut Vec<(String, String)>) {
    if let Some(s) = seconds {
        if s <= 0 {
            errors.push(("every_seconds".into(), "Input should be greater than 0".into()));
        } else if next_fire("every", None, Some(s), None, "UTC", None, 0).is_none() {
            errors.push(("every_seconds".into(), "Interval exceeds the supported date range".into()));
        }
    }
}

impl TaskCreate {
    /// Field constraints + `_validate_schedule`. Returns `(loc, msg)` pairs.
    pub fn validate(&mut self) -> Result<(), Vec<(String, String)>> {
        let mut errs = vec![];
        if self.workspace.is_empty() {
            errs.push(("workspace".into(), "String should have at least 1 character".into()));
        }
        validate_interval(self.every_seconds, &mut errs);
        if matches!(self.max_runs, Some(s) if s <= 0) {
            errs.push(("max_runs".into(), "Input should be greater than 0".into()));
        }
        if !errs.is_empty() {
            return Err(errs);
        }
        let ve = |m: String| vec![(String::new(), format!("Value error, {m}"))];
        if self.name.trim().is_empty() {
            return Err(ve("name cannot be empty or whitespace only".into()));
        }
        if self.name.chars().count() > 100 {
            return Err(ve("name must be 100 characters or less".into()));
        }
        match self.slug.clone().filter(|s| !s.is_empty()) {
            Some(s) => {
                let s = s.trim().to_lowercase();
                if !slug_ok(&s) {
                    return Err(ve(SLUG_ERR.into()));
                }
                self.slug = Some(s);
            }
            None => self.slug = Some(slugify(&self.name)),
        }
        schedule_fields_check(&self.schedule_type, self.at_datetime.is_some(), self.every_seconds.is_some(), self.cron_expression.as_deref()).map_err(ve)
    }
}

/// Render validation errors like pydantic's `ValidationError.__str__` (without urls).
pub fn pydantic_error_text(model: &str, errs: &[(String, String)]) -> String {
    let mut s = format!("{} validation error{} for {model}", errs.len(), if errs.len() == 1 { "" } else { "s" });
    for (loc, msg) in errs {
        if !loc.is_empty() {
            s.push_str(&format!("\n{loc}"));
        }
        s.push_str(&format!("\n  {msg}"));
    }
    s
}

/// `ScheduledTaskUpdate`.
#[derive(Debug, Clone, Default)]
pub struct TaskUpdate {
    pub slug: Option<String>,
    pub workspace: Option<String>,
    pub schedule_type: Option<String>,
    pub at_datetime: Option<DateTime<Utc>>,
    pub every_seconds: Option<i64>,
    pub cron_expression: Option<String>,
    pub timezone: Option<String>,
    pub prompt: Option<String>,
    pub session_id: Option<String>,
    pub max_runs: Option<i64>,
    pub max_runs_set: bool,
    pub enabled: Option<bool>,
}

impl TaskUpdate {
    pub fn validate(&mut self) -> Result<(), Vec<(String, String)>> {
        let mut errs = vec![];
        if matches!(&self.workspace, Some(w) if w.is_empty()) {
            errs.push(("workspace".into(), "String should have at least 1 character".into()));
        }
        validate_interval(self.every_seconds, &mut errs);
        if matches!(self.max_runs, Some(s) if s <= 0) {
            errs.push(("max_runs".into(), "Input should be greater than 0".into()));
        }
        if !errs.is_empty() {
            return Err(errs);
        }
        let ve = |m: String| vec![(String::new(), format!("Value error, {m}"))];
        if let Some(s) = &self.slug {
            let s = s.trim().to_lowercase();
            if !slug_ok(&s) {
                return Err(ve(SLUG_ERR.into()));
            }
            self.slug = Some(s);
        }
        let Some(st) = self.schedule_type.clone() else {
            return Ok(());
        };
        schedule_fields_check(&st, self.at_datetime.is_some(), self.every_seconds.is_some(), self.cron_expression.as_deref()).map_err(ve)
    }
}

// ── scheduler ────────────────────────────────────────────────────────────────

#[derive(Debug, thiserror::Error)]
pub enum SchedulerError {
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    InvalidTarget(String),
    #[error("{0}")]
    Other(#[from] anyhow::Error),
}

/// Why a fire did not dispatch to a session it targets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SkipReason {
    /// The task's own session (not a fresh one) is running a turn.
    ActiveTurn,
    /// A task without a session: the session its previous run started is
    /// still running that run.
    PreviousRun,
    /// The session waits on the user's answer to a question.
    PendingQuestion,
}

/// How one fire ended, for the scheduler's accounting. `Dispatched` means the
/// session accepted the prompt, not that the agent has finished the work.
#[derive(Debug, Clone, PartialEq, Eq)]
enum FireOutcome {
    /// The task changed (edited, paused, removed) after this fire was
    /// scheduled: whatever ran is not this task's run, and nothing is
    /// accounted. The change itself set the stored status.
    Superseded,
    /// Not this slot: rescheduled to the next one without counting a run.
    Skipped(SkipReason),
    Dispatched,
    /// `dispatch_attempted`: the prompt was handed to the session.
    Failed {
        error: String,
        dispatch_attempted: bool,
    },
}

impl FireOutcome {
    /// A failure before dispatch belongs to the fire's version: once the task
    /// changed, it is superseded instead of counted.
    fn settle(self, still_current: bool) -> Self {
        match self {
            FireOutcome::Failed { dispatch_attempted: false, .. } if !still_current => FireOutcome::Superseded,
            o => o,
        }
    }

    /// The error a counted run records; `None` for an outcome that is not one.
    fn counted_run(&self) -> Option<Option<String>> {
        match self {
            FireOutcome::Superseded | FireOutcome::Skipped(_) => None,
            FireOutcome::Dispatched => Some(None),
            FireOutcome::Failed { error, .. } => Some(Some(error.clone())),
        }
    }
}

/// Count one run on the stored task, record its error, and set what comes
/// next: `failed` keeps the schedule while runs remain (the next slot fires
/// again) and stops the task on its last allowed run, so it never fires past
/// `max_runs` (Run now or Resume retries it); a `max_runs` reached or an `at`
/// task completes, and anything else waits for its next slot. A task paused
/// while it ran stays paused.
fn record_run(t: &mut ScheduledTask, error: Option<String>, now: DateTime<Utc>) {
    let was_on = TaskState::of(t).enabled();
    t.run_count += 1;
    let failed = error.is_some();
    t.last_error = error;
    let at_limit = used_up(t);
    if was_on {
        t.next_fire_at = match stored_slot(t, now) {
            _ if at_limit => None,
            // Run now leaves a slot that is still ahead where it is.
            Some(slot) if t.schedule_type != "at" => Some(codec::dt_db(&slot)),
            _ => nf(t, Some(now)),
        };
    }
    let ran = TaskEvent::Ran { failed, at_limit, one_shot: t.schedule_type == "at" };
    let _ = transition(t, ran);
}

fn dt(s: &Option<String>) -> Option<DateTime<Utc>> {
    s.as_deref().and_then(codec::parse_dt)
}

/// Why a fire happened, for the run's header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FireKind {
    /// Its timer reached this slot.
    Slot(DateTime<Utc>),
    /// This slot passed while the app was not running; the start runs it once.
    Missed(DateTime<Utc>),
    /// Run now, from the tool or the app.
    RunNow,
}

/// A slot this much past its time reads as started late.
const LATE_AFTER_SECS: i64 = 60;

/// What a run's session receives: a header that tells the agent which task
/// and run this is and why it runs now, then the task's prompt. `t` is the
/// task as stored before this fire. The first line stays
/// `[Scheduled Task: <name>]`: the title hook skips messages that start so.
fn run_message(t: &ScheduledTask, kind: FireKind, now: DateTime<Utc>) -> String {
    let tz = cron::parse_tz(&t.timezone).unwrap_or(chrono_tz::UTC);
    let local = |d: DateTime<Utc>| format!("{} {}", d.with_timezone(&tz).format("%Y-%m-%d %H:%M"), t.timezone);
    let n = t.run_count + 1;
    let of_max = t.max_runs.map(|m| format!(" of {m}")).unwrap_or_default();
    let why = match kind {
        FireKind::Slot(slot) if (now - slot).num_seconds() > LATE_AFTER_SECS => format!("due {}, started late at {}", local(slot), local(now)),
        FireKind::Slot(slot) => format!("due {}", local(slot)),
        FireKind::Missed(slot) => format!("due {}, missed while the app was not running, started {}", local(slot), local(now)),
        FireKind::RunNow => format!("started by hand at {}", local(now)),
    };
    let mut lines = vec![format!("[Scheduled Task: {}]", t.name), format!("Run {n}{of_max} of task slug '{}', {why}.", t.slug)];
    let mut last = match dt(&t.last_run_at) {
        Some(d) if t.run_count > 0 || t.last_error.is_some() => format!("Last fired {}.", local(d)),
        _ => "This is its first run.".to_string(),
    };
    if let Some(e) = t.last_error.as_deref().filter(|e| !e.is_empty()) {
        last.push_str(&format!(" The last run failed: {e}"));
    }
    lines.push(last);
    if t.max_runs == Some(n) {
        lines.push("This is its last run: the task completes after it.".into());
    } else if t.schedule_type != "at" {
        lines.push(format!("To stop it, call schedule with action='pause' or 'delete' and slug='{}'.", t.slug));
    }
    format!("{}\n\n{}", lines.join("\n"), t.prompt)
}

/// Sleep until the wall clock `now` reaches `slot`. The sleep runs on the
/// monotonic clock, which drifts from the wall clock over hours, so it can
/// wake early: sleep again for what is left.
async fn wait_until(slot: DateTime<Utc>, now: impl Fn() -> DateTime<Utc>) {
    loop {
        let left = (slot - now()).num_microseconds().unwrap_or(i64::MAX);
        if left <= 0 {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_micros(left as u64).max(std::time::Duration::from_millis(1))).await;
    }
}

/// How soon a one-time task whose session was busy is tried again.
const RETRY_ONCE_SECS: i64 = 30;

/// The slot after one at `now` that did not run, or the first of a task put
/// back on its schedule. A one-time task has only its own time: once that
/// passed, it is tried again shortly.
fn slot_after(t: &ScheduledTask, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    if t.schedule_type == "at" {
        return dt(&t.at_datetime).map(|at| if at > now { at } else { now + chrono::Duration::seconds(RETRY_ONCE_SECS) });
    }
    dt(&nf(t, Some(now)))
}

/// The stored next run while it is still ahead: a restart must not move it.
fn stored_slot(t: &ScheduledTask, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    dt(&t.next_fire_at).filter(|slot| *slot > now)
}

fn nf(t: &ScheduledTask, after: Option<DateTime<Utc>>) -> Option<String> {
    next_fire(&t.schedule_type, t.cron_expression.as_deref(), t.every_seconds, dt(&t.at_datetime), &t.timezone, after, t.run_count).map(|d| codec::dt_db(&d))
}

/// The task's workspace as the rest of the app keys it (symlinks resolved,
/// so `/tmp/x` on macOS is stored as `/private/tmp/x`): its runs then list
/// under the workspace the sidebar shows.
fn validate_target(workspace: &str) -> Result<String, SchedulerError> {
    if workspace.is_empty() {
        return Err(SchedulerError::InvalidTarget("workspace is required".into()));
    }
    crate::manager::validate_workspace(workspace, true).map_err(SchedulerError::InvalidTarget)
}

async fn validate_session_compat(pool: &DbPool, session_id: Option<&str>, workspace: &str) -> Result<(), SchedulerError> {
    let Some(sid) = session_id.filter(|s| !s.is_empty() && *s != "auto") else {
        return Ok(());
    };
    if codec::parse_uuid(sid).is_none() || uuid::Uuid::parse_str(sid).is_err() {
        return Err(SchedulerError::InvalidTarget(format!("session_id must be a UUID or 'auto'; got {}", appv3_tools::py_repr_str(sid))));
    }
    if let Some(row) = db::get_session(pool, sid).await? {
        if row.workspace != workspace {
            return Err(SchedulerError::InvalidTarget(format!("Session {sid} is bound to workspace '{}', but task targets '{workspace}'.", row.workspace)));
        }
    }
    Ok(())
}

/// The title of a run's own session: the task's name sits on the folded
/// row above it in the sidebar, so the run needs only its number.
fn run_title(run: i64) -> String {
    format!("Run {run}")
}

/// Mark `sid` as a session of task `name`, creating its row if the session
/// has none yet: the task's `session_id: "auto"` session, or a run's own
/// new session (`title` set, so the run reads "Run N" from its first turn).
async fn mark_scheduler_owned(pool: &DbPool, sid: &str, name: &str, agent: &crate::session::AgentSession, title: Option<String>) -> anyhow::Result<()> {
    let mark = Some(name.to_string());
    match db::get_session(pool, sid).await? {
        // Starting the run's agent may already have made an untitled row.
        Some(row) => {
            let untitled = row.title.as_deref().is_none_or(str::is_empty);
            let upd =
                db::SessionUpdate { scheduled_task_name: (row.scheduled_task_name != mark).then_some(mark), title: title.filter(|_| untitled).map(Some), ..Default::default() };
            db::update_session(pool, sid, upd).await?;
        }
        None => {
            let id = uuid::Uuid::parse_str(sid)?;
            db::create_session(
                pool,
                db::NewSession {
                    id: Some(id),
                    scheduled_task_name: mark,
                    title,
                    agent_name: Some(agent.name()),
                    model: agent.agent().model_id.clone(),
                    workspace: agent.workspace(),
                    ..Default::default()
                },
            )
            .await?;
        }
    }
    Ok(())
}

#[derive(Default)]
struct State {
    timers: HashMap<String, tokio::task::JoinHandle<()>>,
    dispatch: Dispatches,
    /// By task id, for a task without a session: the workspace and session
    /// of its last dispatched run. Kept in memory only: after a restart the
    /// first run cannot see a run the restart resumed.
    previous_runs: HashMap<String, (String, String)>,
}

pub struct TaskScheduler {
    pool: DbPool,
    st: Mutex<State>,
    state_lock: tokio::sync::Mutex<()>,
}

static SCHED: OnceLock<Arc<TaskScheduler>> = OnceLock::new();

pub fn init(pool: DbPool) -> Arc<TaskScheduler> {
    SCHED.get_or_init(|| Arc::new(TaskScheduler { pool, st: Mutex::new(State::default()), state_lock: tokio::sync::Mutex::new(()) })).clone()
}

pub fn scheduler() -> Arc<TaskScheduler> {
    SCHED.get().cloned().unwrap_or_else(|| init(crate::manager::pool()))
}

impl TaskScheduler {
    fn version(&self, id: &str) -> u64 {
        self.st.lock().unwrap().dispatch.version(id)
    }

    pub async fn start(self: &Arc<Self>) -> anyhow::Result<()> {
        self.repair_workspace_paths().await;
        let tasks: Vec<ScheduledTask> = db::list_tasks(&self.pool).await?.into_iter().filter(|t| t.enabled).collect();
        let now = Utc::now();
        for t in &tasks {
            let one_time = (t.schedule_type == "at" && t.run_count == 0).then(|| dt(&t.at_datetime)).flatten();
            if dt(&t.next_fire_at).or(one_time).is_some_and(|slot| slot <= now) {
                let v = self.version(&t.id);
                let me = self.clone();
                let tc = t.clone();
                self.spawn_fire(&t.id, async move { me.fire_overdue_and_restart(tc, v).await });
            } else {
                self.start_timer(t.clone());
            }
        }
        tracing::info!("scheduler_started tasks={}", tasks.len());
        Ok(())
    }

    /// Tasks saved before workspaces were stored resolved keep the path as
    /// typed (`/tmp/x`), and their runs were filed under it, where no
    /// workspace list finds them. Move both to the resolved path once.
    async fn repair_workspace_paths(&self) {
        let Ok(tasks) = db::list_tasks(&self.pool).await else { return };
        for mut t in tasks {
            let Ok(resolved) = crate::manager::validate_workspace(&t.workspace, true) else { continue };
            if resolved == t.workspace {
                continue;
            }
            let old = std::mem::replace(&mut t.workspace, resolved);
            let status = t.status.clone();
            match self.persist(&t, &status).await {
                Ok(_) => {
                    let moved = db::move_task_runs(&self.pool, &t.name, &old, &t.workspace).await.unwrap_or(0);
                    tracing::info!("scheduler_workspace_resolved task_slug={} runs_moved={moved}", t.slug);
                }
                Err(e) => tracing::warn!("scheduler_workspace_resolve_failed task_slug={} error={e}", t.slug),
            }
        }
    }

    async fn fire_overdue_and_restart(self: Arc<Self>, task: ScheduledTask, v: u64) {
        let slug = task.slug.clone();
        let missed = FireKind::Missed(dt(&task.at_datetime).or(dt(&task.next_fire_at)).unwrap_or_else(Utc::now));
        self.clone().fire_task(task, v, missed).await;
        if let Ok(Some(fresh)) = db::get_task_by_slug(&self.pool, &slug).await {
            if fresh.enabled {
                self.start_timer(fresh);
            }
        }
    }

    pub async fn has_enabled_tasks(&self) -> bool {
        db::has_enabled_tasks(&self.pool).await.unwrap_or(false)
    }

    pub fn stop(&self) {
        let mut st = self.st.lock().unwrap();
        for (_, h) in st.timers.drain() {
            h.abort();
        }
        tracing::info!("scheduler_stopped");
    }

    /// Save `t`, whose status the machine moved from `from` (the status it
    /// was read in). Refused when the stored status moved meanwhile.
    async fn persist(&self, t: &ScheduledTask, from: &str) -> anyhow::Result<ScheduledTask> {
        db::save_task(&self.pool, t, from).await?.ok_or_else(|| anyhow::anyhow!("The task changed while it was being saved; read it again."))
    }

    /// `add`.
    pub async fn add(self: &Arc<Self>, mut t: ScheduledTask) -> anyhow::Result<ScheduledTask> {
        let edit = TaskEvent::Edit { enabled: t.enabled, used_up: exhausted(&t) };
        let state = transition(&mut t, edit)?;
        t.next_fire_at = if state == TaskState::Completed { None } else { nf(&t, None) };
        let t = db::insert_task(&self.pool, &t).await?;
        if t.enabled {
            self.start_timer(t.clone());
        }
        Ok(t)
    }

    /// `create`.
    pub async fn create(self: &Arc<Self>, body: TaskCreate) -> Result<ScheduledTask, SchedulerError> {
        let workspace = validate_target(&body.workspace)?;
        validate_session_compat(&self.pool, body.session_id.as_deref(), &workspace).await?;
        let now = codec::now_db();
        let t = ScheduledTask {
            id: String::new(),
            name: body.name,
            schedule_type: body.schedule_type,
            at_datetime: body.at_datetime.map(|d| codec::dt_db(&d)),
            every_seconds: body.every_seconds,
            cron_expression: body.cron_expression,
            timezone: body.timezone,
            prompt: body.prompt,
            session_id: body.session_id,
            enabled: body.enabled,
            status: TaskState::created(body.enabled).as_str().into(),
            run_count: 0,
            last_run_at: None,
            last_error: None,
            next_fire_at: None,
            created_at: now.clone(),
            updated_at: now,
            workspace,
            max_runs: body.max_runs,
            slug: body.slug.unwrap_or_default(),
        };
        Ok(self.add(t).await?)
    }

    pub async fn apply_update(self: &Arc<Self>, slug: &str, body: TaskUpdate) -> Result<ScheduledTask, SchedulerError> {
        let _g = self.state_lock.lock().await;
        let Some(mut task) = self.get_task(slug).await? else {
            return Err(SchedulerError::NotFound(slug.to_string()));
        };
        let new_ws = match body.workspace.as_deref() {
            Some(ws) => validate_target(ws)?,
            None => task.workspace.clone(),
        };
        let new_sid = body.session_id.clone().or_else(|| task.session_id.clone());
        if body.workspace.is_some() {
            task.workspace = new_ws.clone();
        }
        if body.workspace.is_some() || body.session_id.is_some() {
            validate_session_compat(&self.pool, new_sid.as_deref(), &new_ws).await?;
        }
        if let Some(s) = body.slug.clone().filter(|s| *s != task.slug) {
            self.invalidate_fire(&task.id);
            self.cancel_timer(&task.slug);
            task.slug = s;
        }
        if let Some(st) = body.schedule_type {
            task.schedule_type = st;
            task.at_datetime = None;
            task.every_seconds = None;
            task.cron_expression = None;
        }
        if let Some(a) = body.at_datetime {
            task.at_datetime = Some(codec::dt_db(&a));
        }
        if let Some(e) = body.every_seconds {
            task.every_seconds = Some(e);
        }
        if let Some(c) = body.cron_expression {
            task.cron_expression = Some(c);
        }
        if let Some(tz) = body.timezone {
            task.timezone = tz;
        }
        if let Some(p) = body.prompt {
            task.prompt = p;
        }
        if let Some(s) = body.session_id {
            task.session_id = Some(s);
        }
        if body.max_runs_set {
            task.max_runs = body.max_runs;
        }
        let enabled = body.enabled.unwrap_or(task.enabled);
        Ok(self.update_locked(task, enabled).await?)
    }

    /// Save `task`'s edited fields; `task.enabled` is whether it should be on its schedule.
    pub async fn update(self: &Arc<Self>, task: ScheduledTask) -> anyhow::Result<ScheduledTask> {
        let _g = self.state_lock.lock().await;
        let enabled = task.enabled;
        self.update_locked(task, enabled).await
    }

    async fn update_locked(self: &Arc<Self>, mut task: ScheduledTask, enabled: bool) -> anyhow::Result<ScheduledTask> {
        self.invalidate_fire(&task.id);
        self.cancel_timer(&task.slug);
        // The runs are used up by count only: a stored "completed" stays completed.
        let from = task.status.clone();
        let edit = TaskEvent::Edit { enabled, used_up: used_up(&task) };
        let state = transition(&mut task, edit)?;
        task.next_fire_at = if state == TaskState::Completed { None } else { nf(&task, None) };
        let t = self.persist(&task, &from).await?;
        if t.enabled {
            self.start_timer(t.clone());
        }
        Ok(t)
    }

    pub async fn remove(&self, slug: &str) -> anyhow::Result<()> {
        let _g = self.state_lock.lock().await;
        if let Some(t) = self.get_task(slug).await? {
            self.invalidate_fire(&t.id);
            self.cancel_timer(slug);
            self.st.lock().unwrap().previous_runs.remove(&t.id);
            db::delete_task(&self.pool, &t.id).await?;
        } else {
            self.cancel_timer(slug);
        }
        Ok(())
    }

    pub async fn pause(&self, slug: &str) -> anyhow::Result<ScheduledTask> {
        let _g = self.state_lock.lock().await;
        let mut t = self.get_task(slug).await?.ok_or_else(|| anyhow::anyhow!("No row was found when one was required"))?;
        self.invalidate_fire(&t.id);
        self.cancel_timer(slug);
        let from = t.status.clone();
        transition(&mut t, TaskEvent::Pause)?;
        self.persist(&t, &from).await
    }

    pub async fn resume(self: &Arc<Self>, slug: &str) -> anyhow::Result<ScheduledTask> {
        let _g = self.state_lock.lock().await;
        let mut t = self.get_task(slug).await?.ok_or_else(|| anyhow::anyhow!("No row was found when one was required"))?;
        self.invalidate_fire(&t.id);
        let from = t.status.clone();
        let resume = TaskEvent::Resume { used_up: used_up(&t) };
        let state = transition(&mut t, resume)?;
        t.next_fire_at = if state == TaskState::Completed { None } else { nf(&t, None) };
        let t = self.persist(&t, &from).await?;
        if t.enabled {
            self.start_timer(t.clone());
        }
        Ok(t)
    }

    pub async fn trigger(self: &Arc<Self>, slug: &str) -> anyhow::Result<()> {
        let _g = self.state_lock.lock().await;
        let mut t = self.get_task(slug).await?.ok_or_else(|| anyhow::anyhow!("No row was found when one was required"))?;
        let from = t.status.clone();
        if exhausted(&t) {
            transition(&mut t, TaskEvent::Resume { used_up: true })?;
            t.next_fire_at = None;
            self.persist(&t, &from).await?;
            return Ok(());
        }
        if !TaskState::of(&t).enabled() {
            // A retry of its last allowed run, or of a one-time task: it takes
            // the failed run's place, or it would be past the limit.
            if TaskState::of(&t) == (TaskState::Failed { retrying: false }) {
                t.run_count = (t.run_count - 1).max(0);
            }
            transition(&mut t, TaskEvent::RunNow)?;
            t.next_fire_at = slot_after(&t, Utc::now()).map(|slot| codec::dt_db(&slot));
            t = self.persist(&t, &from).await?;
            self.start_timer(t.clone());
        }
        let v = self.version(&t.id);
        let me = self.clone();
        let id = t.id.clone();
        self.spawn_fire(&id, async move { me.fire_task(t, v, FireKind::RunNow).await });
        Ok(())
    }

    pub async fn list_tasks(&self) -> anyhow::Result<Vec<ScheduledTask>> {
        db::list_tasks(&self.pool).await
    }

    pub async fn get_task(&self, slug: &str) -> anyhow::Result<Option<ScheduledTask>> {
        db::get_task_by_slug(&self.pool, slug).await
    }

    fn spawn_fire<F>(self: &Arc<Self>, id: &str, fut: F) -> tokio::task::JoinHandle<()>
    where
        F: std::future::Future<Output = ()> + Send + 'static,
    {
        self.st.lock().unwrap().dispatch.queue(id);
        let me = self.clone();
        let id = id.to_string();
        tokio::spawn(async move {
            fut.await;
            me.st.lock().unwrap().dispatch.dequeue(&id);
        })
    }

    fn invalidate_fire(&self, id: &str) {
        self.st.lock().unwrap().dispatch.invalidate(id);
    }

    fn start_timer(self: &Arc<Self>, task: ScheduledTask) {
        self.cancel_timer(&task.slug);
        let me = self.clone();
        let slug = task.slug.clone();
        let mut st = self.st.lock().unwrap();
        let h = tokio::spawn(async move { me.timer_loop(task).await });
        st.timers.insert(slug, h);
    }

    fn cancel_timer(&self, slug: &str) {
        if let Some(h) = self.st.lock().unwrap().timers.remove(slug) {
            h.abort();
        }
    }

    fn spawn_slot(self: &Arc<Self>, task: ScheduledTask, slot: DateTime<Utc>) -> tokio::task::JoinHandle<()> {
        let me = self.clone();
        let id = task.id.clone();
        let version = self.version(&id);
        self.spawn_fire(&id, async move { me.fire_task(task, version, FireKind::Slot(slot)).await })
    }

    async fn timer_loop(self: Arc<Self>, mut task: ScheduledTask) {
        let mut next = stored_slot(&task, Utc::now()).or_else(|| dt(&nf(&task, None)));
        while let Some(nxt) = next {
            wait_until(nxt, Utc::now).await;
            // Register the detached slot before an edit can invalidate its version.
            let fire = {
                let _g = self.state_lock.lock().await;
                if !self.st.lock().unwrap().timers.get(&task.slug).is_some_and(|h| h.id() == tokio::task::id()) {
                    return;
                }
                self.spawn_slot(task.clone(), dt(&task.at_datetime).unwrap_or(nxt))
            };
            let _ = fire.await;
            let fresh = match db::get_task_by_slug(&self.pool, &task.slug).await {
                Ok(Some(f)) => f,
                _ => break,
            };
            task = fresh;
            if !TaskState::of(&task).enabled() || exhausted(&task) {
                break;
            }
            let now = Utc::now();
            next = stored_slot(&task, now).or_else(|| slot_after(&task, now));
        }
        let mut st = self.st.lock().unwrap();
        if st.timers.get(&task.slug).is_some_and(|h| h.id() == tokio::task::id()) {
            st.timers.remove(&task.slug);
        }
    }

    async fn fire_task(self: Arc<Self>, task: ScheduledTask, v: u64, kind: FireKind) {
        // Superseded, or another fire of this task is running: nothing to do.
        let Some(v) = self.st.lock().unwrap().dispatch.begin(&task.id, v) else {
            return;
        };
        self.fire_locked(&task, v, kind).await;
        self.st.lock().unwrap().dispatch.end(&task.id);
    }

    /// A task without a session: is the session its last run started still
    /// running it (a turn, or waiting on a background command it started)?
    /// A run that ended is forgotten.
    fn previous_run_still_going(&self, id: &str) -> bool {
        let Some((ws, sid)) = self.st.lock().unwrap().previous_runs.get(id).cloned() else {
            return false;
        };
        let going = crate::manager::find_live_session(&ws, Some(&sid)).is_some_and(|a| a.is_active());
        if !going {
            self.st.lock().unwrap().previous_runs.remove(id);
        }
        going
    }

    async fn reschedule_without_firing(&self, task: &ScheduledTask, v: u64) {
        let _g = self.state_lock.lock().await;
        if let Ok(Some(mut t)) = db::get_task(&self.pool, &task.id).await {
            if TaskState::of(&t).enabled() && self.version(&task.id) == v {
                let from = t.status.clone();
                let _ = transition(&mut t, TaskEvent::Skip);
                t.next_fire_at = slot_after(&t, Utc::now()).map(|slot| codec::dt_db(&slot));
                let _ = self.persist(&t, &from).await;
            }
        }
    }

    async fn fire_locked(&self, task: &ScheduledTask, v: u64, kind: FireKind) {
        let now = Utc::now();
        // The task as stored before this fire, for the run's header.
        let before = {
            let _g = self.state_lock.lock().await;
            // Every change to a task bumps its version under this lock, so
            // this is the last point where a change can supersede the fire
            // before it marks the task running.
            if self.version(&task.id) != v {
                return;
            }
            match db::get_task(&self.pool, &task.id).await {
                Ok(Some(mut t)) if TaskState::of(&t).enabled() && !exhausted(&t) => {
                    let before = t.clone();
                    let _ = transition(&mut t, TaskEvent::Fire);
                    t.last_run_at = Some(codec::dt_db(&now));
                    let _ = self.persist(&t, &before.status).await;
                    before
                }
                _ => return,
            }
        };
        // A task without a session starts a new one each run, with its own
        // AgentSession: sharing the workspace's sessionless one let a second
        // run rebind it while the first was still running. It waits for the
        // run before it: runs side by side all did the same work.
        let fresh = task.session_id.is_none();
        let resolved_sid: Option<String> = Some(task_session(task).unwrap_or_else(|| uuid::Uuid::now_v7().to_string()));
        let mut dispatch_attempted = false;
        let res: Result<FireOutcome, String> = async {
            if task.workspace.is_empty() {
                return Err("Task has no workspace configured.".to_string());
            }
            if fresh && self.previous_run_still_going(&task.id) {
                self.reschedule_without_firing(task, v).await;
                tracing::info!("scheduler_skip_previous_run task_slug={} name={}", task.slug, task.name);
                return Ok(FireOutcome::Skipped(SkipReason::PreviousRun));
            }
            let agent = crate::manager::get_or_start_agent_session(&task.workspace, resolved_sid.as_deref()).await.map_err(|e| e.to_string())?;
            let Some(agent) = agent else { return Err("No agent configured.".to_string()) };
            if self.version(&task.id) != v {
                return Ok(FireOutcome::Superseded);
            }
            // Held from the busy check through the dispatch, as the chat
            // route holds it while it sends: a message being sent finishes
            // first (and this run skips), and one sent after waits and
            // queues behind this run, so the session never runs two turns.
            let _sending = agent.user_message_lock.lock().await;
            if !fresh && agent.is_busy() {
                self.reschedule_without_firing(task, v).await;
                tracing::info!("scheduler_skip_active_session task_slug={} name={} session_id={:?}", task.slug, task.name, resolved_sid);
                return Ok(FireOutcome::Skipped(SkipReason::ActiveTurn));
            }
            // Only a session the scheduler owns is marked as the task's, from
            // its first turn: a run's own new session, or the task's "auto"
            // one. A task running in the user's own session leaves it
            // unmarked. (The mark records ownership and folds the runs under
            // the task in session lists; tools never depend on it, since
            // `origin: "scheduler"` makes the turn unattended.)
            let owned = fresh || task.session_id.as_deref() == Some("auto");
            if let (true, Some(sid)) = (owned, resolved_sid.as_deref()) {
                let title = fresh.then(|| run_title(before.run_count + 1));
                mark_scheduler_owned(&self.pool, sid, &task.name, &agent, title).await.map_err(|e| e.to_string())?;
            }
            dispatch_attempted = true;
            match dispatch_user_message(
                &agent,
                Dispatch { content: run_message(&before, kind, now), session_id: resolved_sid.clone(), workspace: Some(task.workspace.clone()), origin: "scheduler".into(), ..Default::default() },
            )
            .await
            {
                Ok((sid, _, _)) => {
                    if fresh {
                        self.st.lock().unwrap().previous_runs.insert(task.id.clone(), (agent.workspace(), sid.clone()));
                    }
                    broadcaster::publish(
                        "session_turn_started",
                        json!({"session_id": sid, "source": "scheduled_task", "task_slug": task.slug, "task_name": task.name, "workspace": task.workspace, "started_at": codec::py_isoformat(&Utc::now())}),
                    );
                    Ok(FireOutcome::Dispatched)
                }
                Err(DispatchError::Session(SessionError::QuestionPending(_))) => {
                    self.reschedule_without_firing(task, v).await;
                    tracing::info!("scheduler_skip_pending_question task_slug={} name={} session_id={:?}", task.slug, task.name, resolved_sid);
                    Ok(FireOutcome::Skipped(SkipReason::PendingQuestion))
                }
                Err(e) => Err(e.to_string()),
            }
        }
        .await;
        let outcome = match res {
            Ok(o) => o,
            Err(error) => {
                tracing::error!("scheduler_fire_error task_slug={} name={} error={}", task.slug, task.name, error);
                FireOutcome::Failed { error, dispatch_attempted }
            }
        };
        let outcome = outcome.settle(self.version(&task.id) == v);
        let Some(error) = outcome.counted_run() else {
            tracing::debug!("scheduler_fire_not_counted task_slug={} outcome={:?}", task.slug, outcome);
            return;
        };
        let _g = self.state_lock.lock().await;
        let Ok(Some(mut t)) = db::get_task(&self.pool, &task.id).await else {
            return;
        };
        let from = t.status.clone();
        record_run(&mut t, error.clone(), Utc::now());
        let _ = self.persist(&t, &from).await;
        tracing::info!("scheduler_fired task_slug={} name={} run_count={} error={:?}", task.slug, task.name, task.run_count + 1, error);
    }
}

/// Remove the tasks that run in one of `sessions` (ids in the API form),
/// which are being deleted. A task that makes its own sessions stays.
pub async fn remove_for_deleted_sessions(pool: &DbPool, sessions: &HashSet<String>) -> anyhow::Result<()> {
    for t in db::list_tasks(pool).await? {
        if t.session_id.as_deref().is_some_and(|sid| sessions.contains(&codec::api_uuid(sid))) {
            scheduler().remove(&t.slug).await?;
            tracing::info!("scheduler_task_deleted_with_session task_slug={} session_id={:?}", t.slug, t.session_id);
        }
    }
    Ok(())
}

/// The IANA timezone this machine runs in, or UTC. A task the agent creates
/// without a timezone runs on it, so "at 8" means the user's 8.
pub fn local_timezone() -> String {
    timezone_or_utc(iana_time_zone::get_timezone().ok())
}

/// `detected` when the scheduler can read it, else UTC.
fn timezone_or_utc(detected: Option<String>) -> String {
    detected.filter(|tz| cron::parse_tz(tz).is_some()).unwrap_or_else(|| "UTC".to_string())
}

/// The session a task's runs land in: `None` for a fresh one each run.
fn task_session(task: &ScheduledTask) -> Option<String> {
    let auto = || uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_URL, format!("scheduler:{}", task.name).as_bytes()).to_string();
    task.session_id.as_deref().map(|s| if s == "auto" { auto() } else { s.to_string() })
}

#[cfg(test)]
mod tests;
