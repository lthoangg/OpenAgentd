use super::*;

/// A timer sleeps on the monotonic clock, which can run ahead of the
/// wall clock: woken a little before its slot, the next slot computed
/// from that time was the same slot again, so the task ran twice.
#[tokio::test(start_paused = true)]
async fn the_timer_does_not_wake_before_its_slot_on_the_wall_clock() {
    let base = Utc::now();
    let start = tokio::time::Instant::now();
    // The wall clock gains 99ms for every 100ms slept.
    let wall = move || base + chrono::Duration::milliseconds((start.elapsed().as_millis() as i64) * 99 / 100);
    let slot = base + chrono::Duration::seconds(10);
    wait_until(slot, wall).await;
    assert!(wall() >= slot, "woke {}ms before its slot", (slot - wall()).num_milliseconds());
}

#[test]
fn slugify_matches_v2() {
    assert_eq!(slugify("Check Build Status!"), "check-build-status");
    assert_eq!(slugify("Café déjà vu"), "cafe-deja-vu");
    assert_eq!(slugify("..__Hello__.."), "hello");
    let mut c = TaskCreate { name: "x".into(), workspace: "/tmp".into(), schedule_type: "every".into(), timezone: "UTC".into(), prompt: "p".into(), ..Default::default() };
    assert_eq!(c.validate().unwrap_err()[0].1, "Value error, every_seconds is required for schedule_type='every'");
}

/// A task created without a timezone runs on this machine's clock, so
/// "twice a day at 8 and 20" means the user's 8 and 20, not UTC's. A zone
/// the scheduler cannot read falls back to UTC.
#[test]
fn a_new_task_defaults_to_the_machines_timezone() {
    assert_eq!(timezone_or_utc(Some("Asia/Ho_Chi_Minh".into())), "Asia/Ho_Chi_Minh");
    assert_eq!(timezone_or_utc(Some("Not/AZone".into())), "UTC");
    assert_eq!(timezone_or_utc(None), "UTC");
}

/// A scheduler of its own (not the process-wide one), on a fresh database.
async fn own_scheduler() -> (Arc<TaskScheduler>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let pool = appv3_db::create_pool(dir.path().join("t.db")).await.unwrap();
    (Arc::new(TaskScheduler { pool, st: Mutex::new(State::default()), state_lock: tokio::sync::Mutex::new(()) }), dir)
}

/// An hourly task with no workspace: a fire fails before it dispatches,
/// so no agent or session is needed to drive the fire path.
async fn hourly_task(s: &TaskScheduler, slug: &str) -> ScheduledTask {
    let now = codec::now_db();
    let t = ScheduledTask {
        id: String::new(),
        name: slug.into(),
        schedule_type: "every".into(),
        at_datetime: None,
        every_seconds: Some(3600),
        cron_expression: None,
        timezone: "UTC".into(),
        prompt: "p".into(),
        session_id: None,
        enabled: true,
        status: "pending".into(),
        run_count: 0,
        last_run_at: None,
        last_error: None,
        next_fire_at: None,
        created_at: now.clone(),
        updated_at: now,
        workspace: String::new(),
        max_runs: None,
        slug: slug.into(),
    };
    db::insert_task(&s.pool, &t).await.unwrap()
}

/// Characterization: a fire that fails before dispatch still counts a
/// run and records the error, so the task shows it failed.
#[tokio::test]
async fn a_fire_that_fails_before_dispatch_counts_a_failed_run() {
    let (s, _dir) = own_scheduler().await;
    let t = hourly_task(&s, "no-workspace").await;

    s.clone().fire_task(t.clone(), Some(0)).await;

    let fresh = db::get_task(&s.pool, &t.id).await.unwrap().unwrap();
    assert_eq!((fresh.status.as_str(), fresh.run_count), ("failed", 1));
    assert_eq!(fresh.last_error.as_deref(), Some("Task has no workspace configured."));
    assert!(fresh.enabled && fresh.next_fire_at.is_some(), "a failed run keeps the schedule");
}

/// A task whose last allowed run fails stops there instead of firing past
/// `max_runs` at every later slot.
#[tokio::test]
async fn a_failed_last_allowed_run_stops_the_task() {
    let (s, _dir) = own_scheduler().await;
    let mut t = hourly_task(&s, "last-run-fails").await;
    t.max_runs = Some(1);
    let t = db::save_task(&s.pool, &t).await.unwrap();

    s.clone().fire_task(t.clone(), Some(0)).await;

    let fresh = db::get_task(&s.pool, &t.id).await.unwrap().unwrap();
    assert_eq!((fresh.status.as_str(), fresh.run_count), ("failed", 1));
    assert!(!fresh.enabled && fresh.next_fire_at.is_none(), "a task fired past max_runs after its last run failed");
}

/// An edit that lands after a fire passed its version check, but before
/// it marked the task running, supersedes that fire. The fire used to mark
/// the edited task running anyway and then return as stale, so the task
/// read "running" until its next fire.
#[tokio::test]
async fn an_edit_landing_while_a_fire_waits_leaves_the_task_pending() {
    let (s, _dir) = own_scheduler().await;
    let t = hourly_task(&s, "edited").await;
    let held = s.state_lock.lock().await;
    let fire = tokio::spawn(s.clone().fire_task(t.clone(), Some(0)));
    // The fire passed its version check and now waits for the lock.
    while !s.st.lock().unwrap().dispatch.state(&t.id).is_firing() {
        tokio::task::yield_now().await;
    }
    let mut edited = db::get_task(&s.pool, &t.id).await.unwrap().unwrap();
    edited.prompt = "edited".into();
    let enabled = edited.enabled;
    s.update_locked(edited, enabled).await.unwrap();
    drop(held);
    fire.await.unwrap();
    s.stop();

    let fresh = db::get_task(&s.pool, &t.id).await.unwrap().unwrap();
    assert_eq!((fresh.status.as_str(), fresh.run_count, fresh.last_error.as_deref()), ("pending", 0, None), "a superseded fire changed the task");
}

/// Two fires of one task at once (a timer slot and Run now) run it once: the
/// second begins nothing while the first is inside its firing section.
#[tokio::test]
async fn two_simultaneous_fires_of_one_task_run_it_once() {
    let (s, _dir) = own_scheduler().await;
    let t = hourly_task(&s, "double-fire").await;
    let held = s.state_lock.lock().await;
    let first = tokio::spawn(s.clone().fire_task(t.clone(), Some(0)));
    while !s.st.lock().unwrap().dispatch.state(&t.id).is_firing() {
        tokio::task::yield_now().await;
    }
    // The first waits on the lock inside its firing section; this one is refused.
    s.clone().fire_task(t.clone(), Some(0)).await;
    drop(held);
    first.await.unwrap();

    let fresh = db::get_task(&s.pool, &t.id).await.unwrap().unwrap();
    assert_eq!(fresh.run_count, 1, "the task fired twice");
    assert_eq!(s.st.lock().unwrap().dispatch.state(&t.id), dispatch::DispatchState::Idle, "the schedule must settle to idle");
}

/// A task created switched off starts paused, switched on starts pending: the
/// machine says which, not a literal in `create`.
#[test]
fn a_created_task_starts_in_the_state_its_switch_says() {
    assert_eq!(TaskState::created(true), TaskState::Pending);
    assert_eq!(TaskState::created(false), TaskState::Paused);
    for enabled in [true, false] {
        let t = ScheduledTask { enabled, status: TaskState::created(enabled).as_str().into(), ..Default::default() };
        assert_eq!(TaskState::of(&t).enabled(), enabled);
    }
}

fn task(schedule_type: &str, status: &str, enabled: bool, run_count: i64, max_runs: Option<i64>) -> ScheduledTask {
    ScheduledTask {
        id: "t".into(),
        name: "t".into(),
        schedule_type: schedule_type.into(),
        at_datetime: (schedule_type == "at").then(|| codec::dt_db(&(Utc::now() - chrono::Duration::minutes(1)))),
        every_seconds: (schedule_type == "every").then_some(60),
        cron_expression: None,
        timezone: "UTC".into(),
        prompt: "p".into(),
        session_id: None,
        enabled,
        status: status.into(),
        run_count,
        last_run_at: None,
        last_error: None,
        next_fire_at: None,
        created_at: String::new(),
        updated_at: String::new(),
        workspace: "/w".into(),
        max_runs,
        slug: "t".into(),
    }
}

/// Each counted run's next state, by schedule and outcome.
#[test]
fn a_counted_run_sets_the_tasks_next_state() {
    let now = Utc::now();
    let run = |mut t: ScheduledTask, error: Option<&str>| {
        record_run(&mut t, error.map(String::from), now);
        (t.status.clone(), t.enabled, t.run_count, t.next_fire_at.is_some(), t.last_error.clone())
    };
    assert_eq!(run(task("every", "running", true, 0, None), None), ("pending".into(), true, 1, true, None));
    assert_eq!(run(task("every", "running", true, 1, Some(2)), None), ("completed".into(), false, 2, false, None));
    // A failed run keeps its schedule while runs remain.
    assert_eq!(run(task("every", "running", true, 0, Some(2)), Some("boom")), ("failed".into(), true, 1, true, Some("boom".into())));
    // A failure on the last allowed run stops the task: it never fires past
    // `max_runs`. Run now or Resume retries it.
    assert_eq!(run(task("every", "running", true, 1, Some(2)), Some("boom")), ("failed".into(), false, 2, false, Some("boom".into())));
    assert_eq!(run(task("at", "running", true, 0, None), None).0, "completed");
    // Paused while it ran: counted, but the pause stands.
    assert_eq!(run(task("every", "paused", false, 0, None), None), ("paused".into(), false, 1, false, None));
}

#[test]
fn only_a_current_fire_that_ran_or_failed_counts() {
    let failed = |dispatch_attempted| FireOutcome::Failed { error: "e".into(), dispatch_attempted };
    assert_eq!(FireOutcome::Dispatched.settle(false).counted_run(), Some(None), "a dispatched prompt counts after any change");
    assert_eq!(failed(true).settle(false).counted_run(), Some(Some("e".into())));
    assert_eq!(failed(false).settle(true).counted_run(), Some(Some("e".into())));
    assert_eq!(failed(false).settle(false), FireOutcome::Superseded);
    assert_eq!(FireOutcome::Superseded.settle(true).counted_run(), None);
    assert_eq!(FireOutcome::Skipped(SkipReason::ActiveTurn).settle(true).counted_run(), None);
    assert_eq!(FireOutcome::Skipped(SkipReason::PendingQuestion).settle(true).counted_run(), None);
}

/// A task's `enabled` and `status` columns encode one `TaskState`, written
/// only by `state::transition` (`appv3/AGENTS.md` → State machines).
#[test]
fn only_the_task_machine_writes_enabled_or_status() {
    let src = include_str!("mod.rs");
    let writes: Vec<&str> = src
        .lines()
        .filter(|l| {
            let l = l.trim_start();
            !l.starts_with("//") && (l.contains(".status = ") || l.contains(".enabled = ") || l.contains("status: \""))
        })
        .collect();
    assert!(writes.is_empty(), "write through state::transition instead: {writes:#?}");
}

/// The dispatch state of a schedule is written only by `dispatch::Dispatches`.
#[test]
fn only_the_dispatch_machine_tracks_fires() {
    let src = include_str!("mod.rs");
    let old: Vec<&str> = src.lines().filter(|l| !l.trim_start().starts_with("//") && (l.contains(".firing") || l.contains(".pending") || l.contains(".versions"))).collect();
    assert!(old.is_empty(), "go through st.dispatch instead: {old:#?}");
}
