//! The turn's tool calls as the replay re-announces them: each in the phase
//! it reached live, so an attach sees `tool_call`, then `tool_start` once it
//! started, then `tool_end` with its result once it ended.

use crate::events::{self, Envelope};
use serde_json::{json, Map, Value};
use std::time::{Duration, Instant};

/// What a `tool_end` says about a result that stayed on the server; the
/// replay says the same.
pub(super) const OMITTED_RESULT_KEYS: [&str; 3] = ["result_bytes", "script_run", "exit_code"];

#[derive(Debug, Clone, PartialEq)]
enum ToolPhase {
    /// The model named the call (`tool_call`); it has not started.
    Announced,
    /// `tool_start` came; no end yet.
    Running,
    /// `tool_end` came. `started: false` is a call cancelled before it
    /// started: it ended without a start live, and replays the same way.
    Ended { started: bool, result: Value, omitted: Vec<(&'static str, Value)> },
}

impl ToolPhase {
    fn started(&self) -> bool {
        matches!(self, Self::Running | Self::Ended { started: true, .. })
    }

    fn ended(&self) -> bool {
        matches!(self, Self::Ended { .. })
    }
}

#[derive(Debug, Clone)]
pub(super) struct ToolCallReplay {
    id: Option<String>,
    name: String,
    agent: String,
    arguments: Value,
    /// The announcement's own metadata, when it had any.
    metadata: Option<Value>,
    phase: ToolPhase,
    started_at: Option<Instant>,
    ended_at: Option<Instant>,
}

impl ToolCallReplay {
    /// A `tool_call` event.
    pub(super) fn announced(id: Option<&str>, name: &str, agent: &str, metadata: Option<Value>) -> Self {
        Self { id: id.map(String::from), name: name.into(), agent: agent.into(), arguments: Value::Null, metadata, phase: ToolPhase::Announced, started_at: None, ended_at: None }
    }

    pub(super) fn agent(&self) -> &str {
        &self.agent
    }

    pub(super) fn name(&self) -> &str {
        &self.name
    }

    pub(super) fn arguments(&self) -> &Value {
        &self.arguments
    }

    /// Started and not ended yet.
    pub(super) fn is_running(&self) -> bool {
        self.phase == ToolPhase::Running
    }

    pub(super) fn has_started(&self) -> bool {
        self.phase.started()
    }

    /// Announced by `agent` under one of `ids` and never started.
    pub(super) fn only_announced(&self, agent: &str, ids: &[Value]) -> bool {
        self.phase == ToolPhase::Announced && self.agent == agent && self.id.as_deref().is_some_and(|id| ids.iter().any(|i| i == id))
    }

    /// How long the call has run, or ran.
    pub(super) fn elapsed(&self) -> Option<Duration> {
        Some(self.ended_at.unwrap_or_else(Instant::now).saturating_duration_since(self.started_at?))
    }

    fn claim_agent(&mut self, agent: &str) {
        if !agent.is_empty() && self.agent.is_empty() {
            self.agent = agent.into();
        }
    }

    /// The frames an attach replays for this call.
    pub(super) fn frames(&self) -> Vec<Envelope> {
        let id = self.id.as_deref();
        let mut out = vec![events::tool_call(&self.agent, id, &self.name, self.metadata.clone())];
        if self.phase.started() {
            let mut e = events::tool_start(&self.agent, id, &self.name, None);
            e.data.insert("arguments".into(), self.arguments.clone());
            // Only the replay says so: the client may never have seen the start.
            if let Some(elapsed) = self.elapsed() {
                e.data.insert("elapsed_ms".into(), json!(elapsed.as_millis() as u64));
            }
            out.push(e);
        }
        if let ToolPhase::Ended { result, omitted, .. } = &self.phase {
            let metadata = omitted.iter().any(|(k, _)| *k == "result_bytes").then(|| {
                let mut m = json!({"result_omitted": true});
                for (key, value) in omitted {
                    m[*key] = value.clone();
                }
                m
            });
            let mut e = events::tool_end(&self.agent, id, &self.name, None, metadata);
            e.data.insert("result".into(), result.clone());
            out.push(e);
        }
        out
    }

    /// The test and diagnostic view, in the keys the replay blob always had.
    pub(super) fn debug_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("tool_call_id".into(), json!(self.id));
        m.insert("name".into(), json!(self.name));
        m.insert("arguments".into(), self.arguments.clone());
        m.insert("agent".into(), json!(self.agent));
        m.insert("started".into(), json!(self.phase.started()));
        m.insert("done".into(), json!(self.phase.ended()));
        if let Some(meta) = &self.metadata {
            m.insert("metadata".into(), meta.clone());
        }
        if let ToolPhase::Ended { result, omitted, .. } = &self.phase {
            m.insert("result".into(), result.clone());
            m.extend(omitted.iter().map(|(k, v)| (k.to_string(), v.clone())));
        }
        Value::Object(m)
    }
}

/// `_tool_state.match_tool_start`: the call with this id, else the newest
/// unstarted one of this name; a start nobody announced is added.
pub(super) fn match_tool_start(tcs: &mut Vec<ToolCallReplay>, id: Option<&str>, name: &str, arguments: Value, agent: &str) {
    let hit = tcs.iter_mut().rev().find(|tc| match id.filter(|i| !i.is_empty()) {
        Some(i) => tc.id.as_deref() == Some(i),
        None => tc.name == name && !tc.phase.started(),
    });
    if let Some(tc) = hit {
        tc.arguments = arguments;
        tc.started_at = Some(Instant::now());
        tc.phase = match std::mem::replace(&mut tc.phase, ToolPhase::Announced) {
            ToolPhase::Ended { result, omitted, .. } => ToolPhase::Ended { started: true, result, omitted },
            _ => ToolPhase::Running,
        };
        tc.claim_agent(agent);
        return;
    }
    tcs.push(ToolCallReplay {
        id: id.map(String::from),
        name: name.into(),
        agent: agent.into(),
        arguments,
        metadata: None,
        phase: ToolPhase::Running,
        started_at: Some(Instant::now()),
        ended_at: None,
    });
}

/// `_tool_state.match_tool_end`: the call with this id, else the newest
/// unended one of this name; an end nobody announced is added, as started.
/// `omitted`: the [`OMITTED_RESULT_KEYS`] of a result that stayed on the
/// server (merged over an earlier end's).
pub(super) fn match_tool_end(tcs: &mut Vec<ToolCallReplay>, id: Option<&str>, name: &str, result: Value, omitted: Vec<(&'static str, Value)>, agent: &str) {
    let by_id = id.filter(|s| !s.is_empty()).and_then(|i| tcs.iter().rposition(|tc| tc.id.as_deref() == Some(i)));
    let hit = by_id.or_else(|| tcs.iter().rposition(|tc| tc.name == name && !tc.phase.ended()));
    let Some(i) = hit else {
        let phase = ToolPhase::Ended { started: true, result, omitted };
        tcs.push(ToolCallReplay {
            id: id.map(String::from),
            name: name.into(),
            agent: agent.into(),
            arguments: Value::Null,
            metadata: None,
            phase,
            started_at: None,
            ended_at: None,
        });
        return;
    };
    let tc = &mut tcs[i];
    let (started, mut merged) = match std::mem::replace(&mut tc.phase, ToolPhase::Announced) {
        ToolPhase::Ended { started, omitted, .. } => (started, omitted),
        phase => (phase.started(), Vec::new()),
    };
    for (key, value) in omitted {
        match merged.iter_mut().find(|(k, _)| *k == key) {
            Some(slot) => slot.1 = value,
            None => merged.push((key, value)),
        }
    }
    tc.phase = ToolPhase::Ended { started, result, omitted: merged };
    tc.ended_at.get_or_insert_with(Instant::now);
    tc.claim_agent(agent);
}
