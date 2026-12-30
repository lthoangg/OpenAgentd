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

    s.clone().fire_task(t.clone(), 0, FireKind::RunNow).await;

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
    let t = db::save_task(&s.pool, &t, &t.status).await.unwrap().unwrap();

    s.clone().fire_task(t.clone(), 0, FireKind::RunNow).await;

    let fresh = db::get_task(&s.pool, &t.id).await.unwrap().unwrap();
    assert_eq!((fresh.status.as_str(), fresh.run_count), ("failed", 1));
    assert!(!fresh.enabled && fresh.next_fire_at.is_none(), "a task fired past max_runs after its last run failed");
}

#[tokio::test]
async fn replacing_a_timer_before_its_detached_slot_starts_supersedes_the_slot() {
    let (s, _dir) = own_scheduler().await;
    let t = hourly_task(&s, "old-slot").await;
    let scheduler = s.clone();
    let task = t.clone();
    let (send, receive) = tokio::sync::oneshot::channel();
    let timer = tokio::spawn(async move {
        let slot = scheduler.spawn_slot(task.clone(), Utc::now());
        // The current-thread runtime cannot poll the detached fire until we yield.
        scheduler.invalidate_fire(&task.id);
        scheduler.cancel_timer(&task.slug);
        send.send(slot).unwrap();
    });
    s.st.lock().unwrap().timers.insert(t.slug.clone(), timer);
    receive.await.unwrap().await.unwrap();
    let fresh = db::get_task(&s.pool, &t.id).await.unwrap().unwrap();
    assert_eq!(fresh.run_count, 0);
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
    let fire = tokio::spawn(s.clone().fire_task(t.clone(), 0, FireKind::RunNow));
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

/// The task row's status moves only from the status it was read in. An
/// update built from a copy read before a fire marked the task running
/// wrote the whole row back, and with it a "pending" the machine never
/// moved to: the run then ended on a task that no longer said it ran.
#[tokio::test]
async fn a_stale_copy_cannot_write_back_over_a_status_that_moved() {
    let (s, _dir) = own_scheduler().await;
    let t = hourly_task(&s, "stale-copy").await;
    let mut stale = db::get_task(&s.pool, &t.id).await.unwrap().unwrap();
    let mut running = stale.clone();
    transition(&mut running, TaskEvent::Fire).unwrap();
    s.persist(&running, &stale.status).await.unwrap();
    stale.prompt = "edited".into();
    assert!(s.update(stale).await.is_err(), "the stale copy must be refused");
    s.stop();
    let fresh = db::get_task(&s.pool, &t.id).await.unwrap().unwrap();
    assert_eq!((fresh.status.as_str(), fresh.prompt.as_str()), ("running", t.prompt.as_str()));
}

/// Two fires of one task at once (a timer slot and Run now) run it once: the
/// second begins nothing while the first is inside its firing section.
#[tokio::test]
async fn two_simultaneous_fires_of_one_task_run_it_once() {
    let (s, _dir) = own_scheduler().await;
    let t = hourly_task(&s, "double-fire").await;
    let held = s.state_lock.lock().await;
    let first = tokio::spawn(s.clone().fire_task(t.clone(), 0, FireKind::RunNow));
    while !s.st.lock().unwrap().dispatch.state(&t.id).is_firing() {
        tokio::task::yield_now().await;
    }
    // The first waits on the lock inside its firing section; this one is refused.
    s.clone().fire_task(t.clone(), 0, FireKind::RunNow).await;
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
fn failed_one_time_task_waits_for_manual_retry() {
    let mut t = task("at", "running", true, 0, None);
    record_run(&mut t, Some("failed".into()), Utc::now());
    assert_eq!(TaskState::of(&t), TaskState::Failed { retrying: false });
    assert!(t.next_fire_at.is_none() && !exhausted(&t));
    assert_eq!(transition(&mut t, TaskEvent::RunNow).unwrap(), TaskState::Pending);
}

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

/// A run's message tells the agent which task and run it is, why it runs
/// now, how the last run went and how to stop it, in the task's timezone.
#[test]
fn a_runs_message_names_its_task_run_and_why_it_runs_now() {
    let utc = |s: &str| DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&Utc);
    let mut t = task("every", "pending", true, 2, Some(5));
    (t.name, t.slug, t.timezone, t.prompt) = ("nightly".into(), "nightly-a1".into(), "Europe/Paris".into(), "Check the build.".into());
    t.last_run_at = Some(codec::dt_db(&utc("2026-12-08T08:00:00Z")));
    t.last_error = Some("No agent configured.".into());
    let slot = utc("2026-12-09T08:00:00Z");

    let on_time = run_message(&t, FireKind::Slot(slot), slot + chrono::Duration::seconds(2));
    assert_eq!(
        on_time,
        "[Scheduled Task: nightly]\n\
         Run 3 of 5 of task slug 'nightly-a1', due 2026-12-09 09:00 Europe/Paris.\n\
         Last fired 2026-12-08 09:00 Europe/Paris. The last run failed: No agent configured.\n\
         To stop it, call schedule with action='pause' or 'delete' and slug='nightly-a1'.\n\
         \n\
         Check the build."
    );
    let late = run_message(&t, FireKind::Slot(slot), slot + chrono::Duration::minutes(5));
    assert!(late.contains("due 2026-12-09 09:00 Europe/Paris, started late at 2026-12-09 09:05 Europe/Paris."), "{late}");
    let missed = run_message(&t, FireKind::Missed(slot), slot + chrono::Duration::hours(2));
    assert!(missed.contains("due 2026-12-09 09:00 Europe/Paris, missed while the app was not running, started 2026-12-09 11:00 Europe/Paris."), "{missed}");
    let by_hand = run_message(&t, FireKind::RunNow, slot);
    assert!(by_hand.contains("Run 3 of 5 of task slug 'nightly-a1', started by hand at 2026-12-09 09:00 Europe/Paris."), "{by_hand}");

    // The last allowed run says so instead of how to stop.
    t.run_count = 4;
    let last = run_message(&t, FireKind::Slot(slot), slot);
    assert!(last.contains("Run 5 of 5") && last.contains("This is its last run: the task completes after it."), "{last}");
    assert!(!last.contains("To stop it"), "{last}");

    // A first run of a one-time task: no count, nothing to stop.
    let mut once = task("at", "pending", true, 0, None);
    once.slug = "remind".into();
    let first = run_message(&once, FireKind::Slot(slot), slot);
    assert!(first.contains("Run 1 of task slug 'remind', due 2026-12-09 08:00 UTC.\nThis is its first run.\n\np"), "{first}");
}

/// The pattern names the whole slug: a valid start does not excuse what follows.
#[test]
fn a_slug_must_be_made_of_its_allowed_characters_throughout() {
    for good in ["backup", "nightly-2.0_a", "a", &"a".repeat(100)] {
        assert!(slug_ok(good), "{good}");
    }
    for bad in ["", "-x", "backup now", "a/b", "ok!", "tab\tx", "Upper", "x\n", &"a".repeat(101)] {
        assert!(!slug_ok(bad), "{bad:?}");
    }
}

/// A task an older build saved with the path as typed (a symlink) moves to
/// the resolved path at start, and so do its runs; other sessions stay.
#[cfg(unix)]
#[tokio::test]
async fn start_moves_a_symlinked_task_and_its_runs_to_the_resolved_path() {
    let (s, dir) = own_scheduler().await;
    let real = dir.path().join("real");
    std::fs::create_dir_all(&real).unwrap();
    let link = dir.path().join("link");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    let typed = link.display().to_string();
    let resolved = crate::manager::validate_workspace(&real.display().to_string(), true).unwrap();
    let mut t = hourly_task(&s, "nightly").await;
    t.workspace = typed.clone();
    t.enabled = false;
    t.status = "paused".into();
    let from = db::get_task(&s.pool, &t.id).await.unwrap().unwrap().status;
    db::save_task(&s.pool, &t, &from).await.unwrap().unwrap();
    let run = db::create_session(&s.pool, db::NewSession { scheduled_task_name: Some("nightly".into()), workspace: typed.clone(), ..Default::default() }).await.unwrap();
    let other = db::create_session(&s.pool, db::NewSession { workspace: typed.clone(), ..Default::default() }).await.unwrap();

    s.start().await.unwrap();

    assert_eq!(db::get_task(&s.pool, &t.id).await.unwrap().unwrap().workspace, resolved);
    assert_eq!(db::get_session(&s.pool, &run.id).await.unwrap().unwrap().workspace, resolved);
    assert_eq!(db::get_session(&s.pool, &other.id).await.unwrap().unwrap().workspace, typed);
}

/// Wait until the stored task is as `done` wants it.
async fn until(s: &TaskScheduler, slug: &str, done: impl Fn(&ScheduledTask) -> bool) -> ScheduledTask {
    for _ in 0..500 {
        let t = s.get_task(slug).await.unwrap().unwrap();
        if done(&t) {
            return t;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("{:?}", s.get_task(slug).await.unwrap());
}

fn in_ms(ms: i64) -> Option<String> {
    Some(codec::dt_db(&(Utc::now() + chrono::Duration::milliseconds(ms))))
}

/// A daily task due shortly when the app stopped is still due shortly after
/// it starts again: the interval used to be counted from the start.
#[tokio::test]
async fn a_restart_keeps_an_interval_tasks_next_run() {
    let (s, _dir) = own_scheduler().await;
    let mut t = hourly_task(&s, "daily").await;
    t.next_fire_at = in_ms(300);
    db::save_task(&s.pool, &t, &t.status).await.unwrap().unwrap();
    s.start().await.unwrap();
    until(&s, "daily", |t| t.run_count == 1).await;
}

#[tokio::test]
async fn run_now_leaves_the_next_slot_where_it_was() {
    let (s, _dir) = own_scheduler().await;
    let mut t = hourly_task(&s, "by-hand").await;
    t.next_fire_at = in_ms(600_000);
    let t = db::save_task(&s.pool, &t, &t.status).await.unwrap().unwrap();
    s.trigger("by-hand").await.unwrap();
    let after = until(&s, "by-hand", |t| t.run_count == 1).await;
    assert_eq!(after.next_fire_at, t.next_fire_at);
}

/// Run again on a task whose last allowed run failed: the retry takes that
/// run's place. It used to be accepted and then refused as past `max_runs`.
#[tokio::test]
async fn run_again_retries_a_task_that_failed_its_last_allowed_run() {
    let (s, _dir) = own_scheduler().await;
    let mut t = hourly_task(&s, "again").await;
    t.max_runs = Some(1);
    let t = db::save_task(&s.pool, &t, &t.status).await.unwrap().unwrap();
    s.clone().fire_task(t, 0, FireKind::RunNow).await;
    let failed = until(&s, "again", |t| t.status == "failed").await;

    s.trigger("again").await.unwrap();
    let again = until(&s, "again", |t| t.status == "failed" && t.last_run_at != failed.last_run_at).await;
    assert_eq!((again.run_count, again.enabled), (1, false), "one more run, and not past max_runs after it");
}

/// A one-time task whose session was busy is tried again shortly, and keeps
/// that across a restart.
#[tokio::test]
async fn a_skipped_one_time_task_is_tried_again() {
    let (s, _dir) = own_scheduler().await;
    let mut t = hourly_task(&s, "once").await;
    (t.schedule_type, t.every_seconds, t.at_datetime) = ("at".into(), None, in_ms(-1000));
    let t = db::save_task(&s.pool, &t, &t.status).await.unwrap().unwrap();
    s.reschedule_without_firing(&t, 0).await;
    let mut t = s.get_task("once").await.unwrap().unwrap();
    let wait = (dt(&t.next_fire_at).unwrap() - Utc::now()).num_seconds();
    assert!(t.enabled && t.run_count == 0 && (20..=30).contains(&wait), "{t:?}");

    t.next_fire_at = in_ms(300);
    db::save_task(&s.pool, &t, &t.status).await.unwrap().unwrap();
    s.start().await.unwrap();
    assert_eq!(s.get_task("once").await.unwrap().unwrap().run_count, 0, "not before its next try");
    until(&s, "once", |t| t.run_count == 1).await;
}
