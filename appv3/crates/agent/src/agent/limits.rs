//! What `agentd run` can ask of a one-shot run beyond its prompt, both off
//! by default: notes about the time left (`--time-limit`), and one check of
//! the work before the first text answer ends the run (`--final-check`).
//!
//! The options belong to the run: `agentd run` builds an [`OneShotLimits`]
//! and gives it to the lead's session, which passes it to each turn's
//! [`RunOptions`](super::RunOptions). Delegates never get one. Both notes
//! are hidden from the user, added before a model call, like the loop's
//! other notes.

use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::time::Instant;

/// The shares of the time limit that each get one note.
const MARKS: [f64; 3] = [0.5, 0.75, 0.9];

/// A note the run was given, for a harness that shows why the agent acted.
#[derive(Debug, Clone, PartialEq)]
pub struct HarnessNote {
    /// `time_left`, `final_check` or `thinking_only`.
    pub kind: &'static str,
    pub text: String,
}

struct State {
    /// How many of [`MARKS`] have had their note (or been passed over).
    marks_noted: usize,
    /// The note that the limit has passed has been given.
    over_noted: bool,
    final_check_pending: bool,
    /// The notes given and not yet taken.
    log: Vec<HarnessNote>,
}

/// The options of one run and how far its notes have come.
pub struct OneShotLimits {
    time_limit: Option<Duration>,
    started: Instant,
    state: Mutex<State>,
}

impl OneShotLimits {
    /// `None` when neither option is on. The time limit counts from now.
    pub fn new(time_limit: Option<Duration>, final_check: bool) -> Option<Arc<Self>> {
        (time_limit.is_some() || final_check).then(|| {
            Arc::new(Self { time_limit, started: Instant::now(), state: Mutex::new(State { marks_noted: 0, over_noted: false, final_check_pending: final_check, log: vec![] }) })
        })
    }

    /// The note for the latest mark passed that has none yet, if any.
    pub fn time_note(&self) -> Option<String> {
        let limit = self.time_limit?;
        let elapsed = self.started.elapsed();
        let passed = MARKS.iter().filter(|m| elapsed.as_secs_f64() >= limit.as_secs_f64() * **m).count();
        let mut state = self.state.lock().unwrap();
        if elapsed >= limit {
            if std::mem::replace(&mut state.over_noted, true) {
                return None;
            }
            let text = crate::prompts::s("time_over_note").replace("{total}", &minutes(limit));
            state.log.push(HarnessNote { kind: "time_left", text: text.clone() });
            return Some(text);
        }
        if passed <= state.marks_noted {
            return None;
        }
        state.marks_noted = passed;
        let pct = (elapsed.as_secs_f64() / limit.as_secs_f64() * 100.0).round() as u64;
        Some(crate::prompts::s("time_left_note").replace("{pct}", &pct.to_string()).replace("{left}", &minutes(limit.saturating_sub(elapsed))).replace("{total}", &minutes(limit)))
            .inspect(|text| state.log.push(HarnessNote { kind: "time_left", text: text.clone() }))
    }

    /// The final-check note, once per run: `Some` the first time it is asked for.
    pub fn final_check_note(&self) -> Option<String> {
        let mut state = self.state.lock().unwrap();
        let text = std::mem::take(&mut state.final_check_pending).then(|| crate::prompts::s("final_check_note").to_string())?;
        state.log.push(HarnessNote { kind: "final_check", text: text.clone() });
        Some(text)
    }

    /// Records a note the loop gave on its own, for the same log.
    pub fn log_note(&self, kind: &'static str, text: &str) {
        self.state.lock().unwrap().log.push(HarnessNote { kind, text: text.to_string() });
    }

    /// The notes given since the last call, oldest first.
    pub fn take_notes(&self) -> Vec<HarnessNote> {
        std::mem::take(&mut self.state.lock().unwrap().log)
    }
}

/// "9 minutes", "1 minute", "less than a minute".
fn minutes(d: Duration) -> String {
    match (d.as_secs_f64() / 60.0).round() as u64 {
        0 => "less than a minute".into(),
        1 => "1 minute".into(),
        n => format!("{n} minutes"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A long call after the 90% note still ends with the over-limit note:
    /// the last mark has one note of its own.
    #[tokio::test(start_paused = true)]
    async fn the_over_limit_note_follows_the_ninety_percent_note() {
        let limits = OneShotLimits::new(Some(Duration::from_secs(1200)), false).unwrap();
        assert_eq!(limits.time_note(), None);
        tokio::time::advance(Duration::from_secs(660)).await;
        assert!(limits.time_note().unwrap().contains("55%"));
        tokio::time::advance(Duration::from_secs(420)).await;
        assert!(limits.time_note().unwrap().contains("90%"));
        assert_eq!(limits.time_note(), None);
        tokio::time::advance(Duration::from_secs(300)).await;
        assert!(limits.time_note().unwrap().contains("over the time limit of 20 minutes"));
        assert_eq!(limits.time_note(), None, "said once");
    }
}
