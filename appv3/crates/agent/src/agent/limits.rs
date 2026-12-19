//! What `agentd run` can ask of a one-shot run beyond its prompt, both off
//! by default: notes about the time left (`--time-limit`), and one check of
//! the work before the first text answer ends the run (`--final-check`).
//!
//! The options belong to the process: `agentd run` sets them once, before
//! its turn, and only the run's lead agent reads them (the loop marks it
//! with [`LEAD_META`]). Both notes are hidden from the user, added before a
//! model call, like the loop's other notes.

use std::sync::Mutex;
use std::time::Duration;
use tokio::time::Instant;

/// Run metadata key: this run is the lead of a one-shot run, so the notes apply.
pub const LEAD_META: &str = "one_shot_lead";

/// The shares of the time limit that each get one note.
const MARKS: [f64; 3] = [0.5, 0.75, 0.9];

struct Limits {
    time_limit: Option<Duration>,
    started: Instant,
    /// How many of [`MARKS`] have had their note (or been passed over).
    marks_noted: usize,
    final_check_pending: bool,
}

static LIMITS: Mutex<Option<Limits>> = Mutex::new(None);

/// Turn the notes on for this process; the time limit counts from now.
pub fn configure(time_limit: Option<Duration>, final_check: bool) {
    *LIMITS.lock().unwrap() = (time_limit.is_some() || final_check).then(|| Limits { time_limit, started: Instant::now(), marks_noted: 0, final_check_pending: final_check });
}

/// "9 minutes", "1 minute", "less than a minute".
fn minutes(d: Duration) -> String {
    match (d.as_secs_f64() / 60.0).round() as u64 {
        0 => "less than a minute".into(),
        1 => "1 minute".into(),
        n => format!("{n} minutes"),
    }
}

/// The note for the latest mark passed that has none yet, if any.
pub(super) fn time_note() -> Option<String> {
    let mut guard = LIMITS.lock().unwrap();
    let l = guard.as_mut()?;
    let limit = l.time_limit?;
    let elapsed = l.started.elapsed();
    let passed = MARKS.iter().filter(|m| elapsed.as_secs_f64() >= limit.as_secs_f64() * **m).count();
    if passed <= l.marks_noted {
        return None;
    }
    l.marks_noted = passed;
    let pct = (elapsed.as_secs_f64() / limit.as_secs_f64() * 100.0).round() as u64;
    Some(crate::prompts::s("time_left_note").replace("{pct}", &pct.to_string()).replace("{left}", &minutes(limit.saturating_sub(elapsed))).replace("{total}", &minutes(limit)))
}

/// The final-check note, once per run: `Some` the first time it is asked for.
pub(super) fn final_check_note() -> Option<String> {
    let mut guard = LIMITS.lock().unwrap();
    let l = guard.as_mut()?;
    if !std::mem::take(&mut l.final_check_pending) {
        return None;
    }
    Some(crate::prompts::s("final_check_note").to_string())
}
