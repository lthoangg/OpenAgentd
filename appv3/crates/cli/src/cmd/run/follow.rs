//! Reading a turn's stream events: the reply, what ended the run, the
//! usage, and the files the agent edited.

use crate::cli::RunOutput;
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;
use std::io::Write;

/// Why a run ended without finishing its turn.
#[derive(Debug, Clone, PartialEq)]
pub enum End {
    /// The run failed.
    Error(String),
    /// No model is set up.
    NotConfigured(String),
    /// The agent asked for something a run cannot give (a secret).
    NeedsInput(String),
    /// A usage limit or `--timeout`.
    Limit(String),
}

impl End {
    pub fn status(&self) -> &'static str {
        match self {
            End::Error(_) => "error",
            End::NotConfigured(_) | End::NeedsInput(_) => "needs_input",
            End::Limit(_) => "limit",
        }
    }

    pub fn message(&self) -> &str {
        match self {
            End::Error(m) | End::NotConfigured(m) | End::NeedsInput(m) | End::Limit(m) => m,
        }
    }

    /// The exit status: 1 error, 3 needs input, 4 limit.
    pub fn code(&self) -> u8 {
        match self {
            End::Error(_) => 1,
            End::NotConfigured(_) | End::NeedsInput(_) => 3,
            End::Limit(_) => 4,
        }
    }
}

/// What to do after an event.
#[derive(Debug, PartialEq)]
pub enum Step {
    Go,
    /// Stop the turn: the run cannot go on.
    Stop,
    /// The turn is over.
    Done,
}

#[derive(Default, Debug, PartialEq)]
pub struct Usage {
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub total_tokens: i64,
    pub cost: Option<f64>,
}

pub struct Follow {
    pub output: RunOutput,
    /// Names the lead agent's events carry.
    pub lead: Vec<String>,
    pub reply: String,
    pub usage: Usage,
    pub files: BTreeSet<String>,
    pub end: Option<End>,
    /// Any event arrived.
    pub saw_events: bool,
    pub saw_done: bool,
    /// A later turn began: its first reply text starts a new paragraph.
    pub new_turn: bool,
    /// The run checks its work before it ends (`--final-check`): it answers
    /// more than once, and its last answer is its result.
    pub final_check: bool,
    /// The notes the run gives its agent, which `--output events` lists
    /// (as `harness_note` lines) before the event they came ahead of.
    pub limits: Option<std::sync::Arc<appv3_agent::agent::limits::OneShotLimits>>,
    /// The text of the model call being read, and of the newest call that had any.
    call_text: String,
    last_answer: String,
}

/// One NDJSON line; `data` is embedded as JSON (a string if it is not).
pub fn json_line(event: &str, data: &str) -> String {
    let data = serde_json::from_str::<Value>(data).unwrap_or_else(|_| Value::String(data.into()));
    json!({"event": event, "data": data}).to_string()
}

/// The files a `patch` call's arguments add, change, delete or move to.
pub fn patched_paths(arguments: &str) -> Vec<String> {
    let Ok(Value::Object(args)) = serde_json::from_str::<Value>(arguments) else { return vec![] };
    let Some(text) = args.get("patch_text").and_then(Value::as_str) else { return vec![] };
    const HEADS: [&str; 4] = ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "];
    text.lines().filter_map(|l| HEADS.iter().find_map(|h| l.strip_prefix(h))).map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).collect()
}

impl Follow {
    pub fn new(output: RunOutput, lead: Vec<String>) -> Follow {
        Follow {
            output,
            lead,
            reply: String::new(),
            usage: Usage::default(),
            files: BTreeSet::new(),
            end: None,
            saw_events: false,
            saw_done: false,
            new_turn: false,
            final_check: false,
            limits: None,
            call_text: String::new(),
            last_answer: String::new(),
        }
    }

    fn is_lead(&self, agent: Option<&str>) -> bool {
        agent.is_some_and(|a| self.lead.iter().any(|l| l == a) || a == "openagentd" || a == "lead")
    }

    /// Prints the notes given to the agent since the last look, as `harness_note` lines.
    pub fn print_notes(&self, out: &mut impl Write) -> std::io::Result<()> {
        for note in self.limits.iter().flat_map(|l| l.take_notes()) {
            writeln!(out, "{}", json!({"event": "harness_note", "data": {"kind": note.kind, "text": note.text}}))?;
        }
        Ok(())
    }

    /// Reads one event, printing what this output prints.
    pub fn on(&mut self, out: &mut impl Write, event: &str, data: &str) -> std::io::Result<Step> {
        self.saw_events = true;
        if self.output == RunOutput::Events {
            self.print_notes(out)?;
            writeln!(out, "{}", json_line(event, data))?;
            out.flush()?;
        }
        let data: Map<String, Value> = match serde_json::from_str::<Value>(data) {
            Ok(Value::Object(m)) => m,
            _ => Default::default(),
        };
        let s = |k: &str| data.get(k).and_then(Value::as_str).filter(|v| !v.is_empty()).map(String::from);
        match event {
            "message" if self.is_lead(data.get("agent").and_then(Value::as_str)) => {
                if let Some(mut t) = s("text") {
                    // A later turn, or a later answer of a run that checks its work.
                    let later_answer = self.final_check && self.call_text.is_empty() && !self.last_answer.is_empty();
                    self.call_text += &t;
                    if (std::mem::take(&mut self.new_turn) || later_answer) && !self.reply.is_empty() {
                        t.insert_str(0, "\n\n");
                    }
                    if self.output == RunOutput::Text {
                        write!(out, "{t}")?;
                        out.flush()?;
                    }
                    self.reply += &t;
                }
            }
            // The publisher's sum of a turn's calls repeats what each call's
            // event already counted (the web client skips it the same way).
            "usage" if data.get("metadata").and_then(|m| m.get("turn_total")).and_then(Value::as_bool) == Some(true) => {}
            "usage" => {
                // One usage event ends each model call. A delegate's calls
                // are not the lead's: its usage does not end the lead's text.
                let agent = data.get("metadata").and_then(|m| m.get("agent")).and_then(Value::as_str);
                if (agent.is_none() || self.is_lead(agent)) && !self.call_text.is_empty() {
                    self.last_answer = std::mem::take(&mut self.call_text);
                }
                let n = |k: &str| data.get(k).and_then(Value::as_i64).unwrap_or(0);
                self.usage.prompt_tokens += n("prompt_tokens");
                self.usage.completion_tokens += n("completion_tokens");
                self.usage.total_tokens += n("total_tokens");
                if let Some(c) = data.get("estimated_cost_usd").and_then(Value::as_f64) {
                    self.usage.cost = Some(self.usage.cost.unwrap_or(0.0) + c);
                }
            }
            "tool_start" if s("name").as_deref() == Some("patch") => {
                self.files.extend(s("arguments").map(|a| patched_paths(&a)).unwrap_or_default());
            }
            "error" => {
                let message = s("title").or_else(|| s("code")).unwrap_or_else(|| "the agent run failed".into());
                let not_configured = s("code").is_some_and(|c| c.contains("not_configured"));
                self.end = Some(if not_configured { End::NotConfigured(message) } else { End::Error(message) });
            }
            "agent_not_configured" => {
                self.end = Some(End::NotConfigured(s("message").unwrap_or_else(|| "the agent is not configured".into())));
            }
            "provider_status" => {
                if let Some(e) = super::quota_wait_error(&data) {
                    self.end = Some(End::Limit(e));
                    return Ok(Step::Stop);
                }
            }
            // Unattended turns refuse questions; this is what is left (a
            // request for a secret or a browser handoff, for one).
            "question_asked" => {
                self.end = Some(End::NeedsInput("the agent asked for input, which a non-interactive run cannot give".into()));
                return Ok(Step::Stop);
            }
            "done" => {
                self.saw_done = true;
                return Ok(Step::Done);
            }
            _ => {}
        }
        Ok(Step::Go)
    }

    /// The session's next turn begins (a background command's report
    /// started it): what follows is a new turn's events.
    pub fn next_turn(&mut self) {
        self.saw_done = false;
        self.new_turn = true;
    }

    /// Replies of turns that ran without the run seeing their events, read
    /// from the history: added as a new paragraph, and printed by text output.
    pub fn add_unseen(&mut self, out: &mut impl Write, text: &str) -> std::io::Result<()> {
        if text.is_empty() {
            return Ok(());
        }
        let text = if self.reply.is_empty() { text.to_string() } else { format!("\n\n{text}") };
        if self.output == RunOutput::Text {
            write!(out, "{text}")?;
            out.flush()?;
        }
        self.reply += &text;
        self.last_answer = text.trim_start().to_string();
        self.call_text.clear();
        Ok(())
    }

    /// The run's result: its reply, or with a final check its last answer.
    pub fn answer(&self) -> &str {
        if !self.final_check {
            return &self.reply;
        }
        [&self.call_text, &self.last_answer].into_iter().find(|t| !t.is_empty()).unwrap_or(&self.reply)
    }

    /// The `--output result` object.
    pub fn result(&self, session_id: &str) -> Value {
        let (status, error) = match &self.end {
            None => ("ok", Value::Null),
            Some(e) => (e.status(), json!(e.message())),
        };
        json!({
            "session_id": session_id,
            "status": status,
            "reply": self.answer(),
            "error": error,
            "usage": {
                "prompt_tokens": self.usage.prompt_tokens,
                "completion_tokens": self.usage.completion_tokens,
                "total_tokens": self.usage.total_tokens,
                "estimated_cost_usd": self.usage.cost,
            },
            "files_changed": self.files,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn follow(output: RunOutput) -> Follow {
        Follow::new(output, vec!["code".into()])
    }

    #[test]
    fn text_output_prints_only_the_lead_agents_reply() {
        let mut f = follow(RunOutput::Text);
        let mut out = Vec::new();
        f.on(&mut out, "message", r#"{"agent":"code","text":"Hel"}"#).unwrap();
        f.on(&mut out, "message", r#"{"agent":"helper","text":"side"}"#).unwrap();
        f.on(&mut out, "message", r#"{"agent":"code","text":"lo"}"#).unwrap();
        assert_eq!(String::from_utf8(out).unwrap(), "Hello");
        assert_eq!(f.reply, "Hello");
    }

    #[test]
    fn a_turns_own_total_is_not_counted_again() {
        let mut f = follow(RunOutput::Result);
        let mut out = Vec::new();
        for usage in [
            r#"{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}"#,
            r#"{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}"#,
            r#"{"prompt_tokens":20,"completion_tokens":10,"total_tokens":30,"metadata":{"turn_total":true,"agent":"code"}}"#,
        ] {
            f.on(&mut out, "usage", usage).unwrap();
        }
        let r = f.result("s1");
        assert_eq!((r["usage"]["prompt_tokens"].as_i64(), r["usage"]["completion_tokens"].as_i64(), r["usage"]["total_tokens"].as_i64()), (Some(20), Some(10), Some(30)));
    }

    #[test]
    fn the_result_sums_usage_and_names_the_patched_files() {
        let mut f = follow(RunOutput::Result);
        let mut out = Vec::new();
        let patch = json!({"patch_text": "*** Begin Patch\n*** Update File: src/a.rs\n@@\n-x\n+y\n*** Add File: b.md\n+hi\n*** End Patch"}).to_string();
        f.on(&mut out, "tool_start", &json!({"name": "patch", "arguments": patch}).to_string()).unwrap();
        f.on(&mut out, "usage", r#"{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"estimated_cost_usd":0.5}"#).unwrap();
        f.on(&mut out, "usage", r#"{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2,"estimated_cost_usd":null}"#).unwrap();
        f.on(&mut out, "message", r#"{"agent":"code","text":"Done."}"#).unwrap();
        assert_eq!(f.on(&mut out, "done", "{}").unwrap(), Step::Done);
        assert!(out.is_empty(), "result output prints nothing until the end");
        let r = f.result("s1");
        assert_eq!(r["status"], "ok");
        assert_eq!(r["reply"], "Done.");
        assert_eq!(r["usage"]["total_tokens"], 17);
        assert_eq!(r["usage"]["estimated_cost_usd"], 0.5);
        assert_eq!(r["files_changed"], json!(["b.md", "src/a.rs"]));
    }

    #[test]
    fn a_request_for_input_stops_the_run_with_exit_code_3() {
        let mut f = follow(RunOutput::Text);
        assert_eq!(f.on(&mut Vec::new(), "question_asked", r#"{"kind":"secret"}"#).unwrap(), Step::Stop);
        assert_eq!(f.end.as_ref().map(End::code), Some(3));
        assert_eq!(f.result("s")["status"], "needs_input");
    }

    #[test]
    fn events_output_prints_every_event_as_a_json_line() {
        let mut f = follow(RunOutput::Events);
        let mut out = Vec::new();
        f.on(&mut out, "message", r#"{"type":"message","agent":"code","text":"hi"}"#).unwrap();
        assert_eq!(String::from_utf8(out).unwrap(), "{\"event\":\"message\",\"data\":{\"type\":\"message\",\"agent\":\"code\",\"text\":\"hi\"}}\n");
    }

    #[test]
    fn each_later_turn_starts_a_new_paragraph() {
        let mut f = follow(RunOutput::Text);
        let mut out = Vec::new();
        f.on(&mut out, "message", r#"{"agent":"code","text":"Started."}"#).unwrap();
        f.next_turn();
        f.on(&mut out, "message", r#"{"agent":"code","text":"Built."}"#).unwrap();
        f.add_unseen(&mut out, "Checked.").unwrap();
        f.add_unseen(&mut out, "").unwrap();
        assert_eq!(f.reply, "Started.\n\nBuilt.\n\nChecked.");
        assert_eq!(String::from_utf8(out).unwrap(), f.reply);
    }

    #[test]
    fn a_run_that_checks_its_work_has_its_last_answer_as_the_result() {
        let mut f = follow(RunOutput::Text);
        f.final_check = true;
        let mut out = Vec::new();
        for ev in [("message", r#"{"agent":"code","text":"Done."}"#), ("usage", "{}"), ("message", r#"{"agent":"code","text":"Checked, done."}"#), ("usage", "{}")] {
            f.on(&mut out, ev.0, ev.1).unwrap();
        }
        assert_eq!(String::from_utf8(out).unwrap(), "Done.\n\nChecked, done.", "the output shows both, apart");
        assert_eq!(f.answer(), "Checked, done.");
        assert_eq!(f.result("s")["reply"], "Checked, done.");
    }

    /// A delegate's usage event, between two pieces of the lead's reply,
    /// does not end the lead's call: the result is the whole answer.
    #[test]
    fn a_delegates_usage_does_not_cut_the_leads_answer() {
        let mut f = follow(RunOutput::Result);
        f.final_check = true;
        let mut out = Vec::new();
        for ev in [
            ("message", r#"{"agent":"code","text":"Done"}"#),
            ("usage", r#"{"prompt_tokens":3,"total_tokens":3,"metadata":{"agent":"helper"}}"#),
            ("message", r#"{"agent":"code","text":", all of it."}"#),
            ("usage", r#"{"prompt_tokens":4,"total_tokens":4,"metadata":{"agent":"code"}}"#),
        ] {
            f.on(&mut out, ev.0, ev.1).unwrap();
        }
        assert_eq!(f.answer(), "Done, all of it.");
        assert_eq!(f.usage.total_tokens, 7, "the totals count every agent");
    }

    #[test]
    fn without_a_final_check_every_reply_is_the_result() {
        let mut f = follow(RunOutput::Result);
        let mut out = Vec::new();
        for ev in [("message", r#"{"agent":"code","text":"Done."}"#), ("usage", "{}"), ("message", r#"{"agent":"code","text":" More."}"#), ("usage", "{}")] {
            f.on(&mut out, ev.0, ev.1).unwrap();
        }
        assert_eq!(f.result("s")["reply"], "Done. More.");
    }

    /// A note given before a call whose events never arrive is still listed.
    #[test]
    fn notes_still_pending_when_the_stream_ends_are_listed() {
        let mut f = follow(RunOutput::Events);
        f.limits = appv3_agent::agent::limits::OneShotLimits::new(None, true);
        assert!(f.limits.as_ref().unwrap().final_check_note().is_some());
        let mut out = Vec::new();
        f.print_notes(&mut out).unwrap();
        let line: Value = serde_json::from_str(String::from_utf8(out).unwrap().trim()).unwrap();
        assert_eq!((line["event"].as_str(), line["data"]["kind"].as_str()), (Some("harness_note"), Some("final_check")));
    }

    #[test]
    fn events_output_lists_the_notes_the_agent_was_given_before_the_next_event() {
        let mut f = follow(RunOutput::Events);
        f.limits = appv3_agent::agent::limits::OneShotLimits::new(None, true);
        let mut out = Vec::new();
        f.on(&mut out, "message", r#"{"agent":"code","text":"Done."}"#).unwrap();
        assert!(f.limits.as_ref().unwrap().final_check_note().is_some());
        f.on(&mut out, "message", r#"{"agent":"code","text":"Checked."}"#).unwrap();
        let lines: Vec<Value> = String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        let events: Vec<_> = lines.iter().map(|l| l["event"].as_str().unwrap()).collect();
        assert_eq!(events, ["message", "harness_note", "message"]);
        assert_eq!(lines[1]["data"]["kind"], "final_check");
        assert!(lines[1]["data"]["text"].as_str().unwrap().contains("final_check"));
    }
}
