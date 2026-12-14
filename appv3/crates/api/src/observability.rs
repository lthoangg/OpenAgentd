//! Aggregates the OTEL span JSONL files
//! (`{STATE_DIR}/otel/spans/YYYY-MM-DD-HH.jsonl`) into the observability
//! page payloads. Reading, parsing and caching the files is in `spans`, the
//! trace list and detail in `traces`; this module attributes each span to a
//! turn and computes the summary.
//!
//! A span's turn is the `agent_run` span with its `run_id`. A sub-agent's
//! run is written into the trace of the lead turn that started it, so a
//! trace can hold several turns; only spans recorded without a `run_id`
//! fall back to their trace's turn, and only when the trace has one.
//!
//! Results are memoised per 5 s bucket + file signatures `(path, size,
//! mtime_ns, inode)` exactly like v2's `lru_cache` wrappers, so repeated
//! calls inside one bucket return the same window.
//! v3 also keeps the latest window's parsed spans and turn index (see
//! `spans::SpanWindowCache`), so filter changes and the page's other requests
//! reuse one parse until a span file changes.
//!
//! v3 additions (not in v2): workspace / model filters, `by_workspace`,
//! filter `facets`, per-day cost, and `workspace` on trace rows. Filters
//! apply per turn — a span belongs to the workspace and model of its
//! turn — so every aggregate stays consistent.
//! A span's workspace is, in order: its turn's, its own
//! (`openagentd.workspace` on chat / tool / summarization spans), its
//! session's from spans in the window, one another span in its trace
//! carries, then its session's from the database (`KnownWorkspaces`). The fallbacks
//! cover traces without an `agent_run` span (a turn still running;
//! compaction and failed runs recorded before v3.21) and turns recorded
//! before spans carried a workspace.
//! Also v3: a `session` filter and the `by_session` breakdown, under the
//! same per-turn rule (spans outside a run use their own conversation id
//! and their own `provider:model`). The session filter is a set: the route
//! adds the selected session's sub-agent sessions.
//! Also v3: streaming speed from `chat` spans — time to first chunk
//! (`latency_ms.ttft_*`, `by_model[].ttft_p50_ms`) and output tokens per
//! second (`output_tps`, `by_model[].output_tps_p50`). Calls recorded
//! before spans carried them count as calls but not as samples.
//! Also v3: `by_session` rolls agent sessions up under their lead (the
//! session at the top of the chain that started them, `SessionLeads`):
//! leads are ranked and limited by `with_agents`, their own numbers plus
//! every agent's, and each lead's agents follow it with `lead_session_id`.
//! `totals.agent_cost_usd` is what agent sessions spent. The workspace
//! filter is a set: the route adds a repository's worktrees and subfolders.

use appv3_agent::hooks::otel::{OUTPUT_TPS_ATTR, TTFT_ATTR, WORKSPACE_ATTR};
use appv3_core::pyjson::truthy;
use appv3_core::pymath::py_round;
use chrono::{DateTime, Duration, TimeZone, Utc};
use indexmap::IndexMap;
use serde_json::{json, Map, Value};
use spans::{cache_context, cached, sig_key, span_windows, Signatures, SpanWindow};
use std::borrow::Borrow;
use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap};
use std::sync::LazyLock;

mod spans;
pub mod traces;

/// Conversation id the OTEL hook records for runs outside a session.
const NO_SESSION: &str = "no-session";
/// `by_session` keeps the top sessions by spend; the rest stay reachable
/// through the session filter.
const BY_SESSION_LIMIT: usize = 100;
/// Agent rows listed under each lead in `by_session`; `with_agents`
/// counts them all.
const AGENTS_PER_LEAD: usize = 20;

/// Optional narrowing for the summary and trace list.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Filters {
    /// Workspace roots, exactly as recorded on the `agent_run` span: the
    /// selected one plus, for a repository, its worktrees and subfolders.
    pub workspaces: Option<BTreeSet<String>>,
    /// `provider:model`, as in `by_model[].provider_model`.
    pub model: Option<String>,
    /// Session ids, as recorded in `gen_ai.conversation.id`: the selected
    /// session plus its sub-agent sessions.
    pub sessions: Option<BTreeSet<String>>,
}

impl Filters {
    fn is_empty(&self) -> bool {
        self.workspaces.is_none() && self.model.is_none() && self.sessions.is_none()
    }

    fn key_parts(&self) -> [String; 3] {
        let join = |set: &Option<BTreeSet<String>>| set.as_ref().map(|ids| ids.iter().cloned().collect::<Vec<_>>().join(",")).unwrap_or_default();
        [join(&self.workspaces), self.model.clone().unwrap_or_default(), join(&self.sessions)]
    }
}

/// `datetime.isoformat()` for an aware UTC datetime.
fn py_iso(dt: DateTime<Utc>) -> String {
    if dt.timestamp_subsec_micros() == 0 {
        dt.format("%Y-%m-%dT%H:%M:%S+00:00").to_string()
    } else {
        dt.format("%Y-%m-%dT%H:%M:%S%.6f+00:00").to_string()
    }
}

fn py_repr(v: &Value) -> String {
    match v {
        Value::String(s) => {
            let q = if s.contains('\'') && !s.contains('"') { '"' } else { '\'' };
            let mut out = String::from(q);
            for c in s.chars() {
                match c {
                    '\\' => out.push_str("\\\\"),
                    '\n' => out.push_str("\\n"),
                    '\r' => out.push_str("\\r"),
                    '\t' => out.push_str("\\t"),
                    c if c == q => {
                        out.push('\\');
                        out.push(c);
                    }
                    c => out.push(c),
                }
            }
            out.push(q);
            out
        }
        other => py_str(other),
    }
}

/// Python `str(value)` for a JSON-decoded value.
fn py_str(v: &Value) -> String {
    match v {
        Value::Null => "None".into(),
        Value::Bool(true) => "True".into(),
        Value::Bool(false) => "False".into(),
        Value::Number(n) => match (n.as_i64(), n.as_u64()) {
            (Some(i), _) => i.to_string(),
            (_, Some(u)) => u.to_string(),
            _ => appv3_core::pyjson::float_repr(n.as_f64().unwrap_or(0.0)),
        },
        Value::String(s) => s.clone(),
        Value::Array(a) => format!("[{}]", a.iter().map(py_repr).collect::<Vec<_>>().join(", ")),
        Value::Object(o) => format!("{{{}}}", o.iter().map(|(k, v)| format!("{}: {}", py_repr(&json!(k)), py_repr(v))).collect::<Vec<_>>().join(", ")),
    }
}

/// Lenient `i64` coercion of an optional JSON value (0 when unusable).
fn safe_int(v: Option<&Value>) -> i64 {
    match v {
        None | Some(Value::Null) => 0,
        Some(Value::Bool(b)) => *b as i64,
        Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().filter(|f| f.is_finite()).map(|f| f.trunc() as i64)).unwrap_or(0),
        Some(Value::String(s)) => s.trim().replace('_', "").parse::<i64>().unwrap_or(0),
        _ => 0,
    }
}

/// Lenient `f64` coercion of an optional JSON value (0.0 when unusable).
fn safe_float(v: Option<&Value>) -> f64 {
    match v {
        None | Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => *b as i64 as f64,
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => {
            let t = s.trim().to_ascii_lowercase();
            match t.as_str() {
                "nan" | "+nan" | "-nan" => f64::NAN,
                "inf" | "+inf" | "infinity" | "+infinity" => f64::INFINITY,
                "-inf" | "-infinity" => f64::NEG_INFINITY,
                _ => t.replace('_', "").parse::<f64>().unwrap_or(0.0),
            }
        }
        _ => 0.0,
    }
}

/// Numeric view of a JSON number for comparisons / `x or 0`.
fn num(v: Option<&Value>) -> Option<f64> {
    match v {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::Bool(b)) => Some(*b as i64 as f64),
        _ => None,
    }
}

/// `x or 0` for an ns timestamp, as an integer when it is one.
fn ns_or_zero(v: Option<&Value>) -> Value {
    match v {
        Some(val) if truthy(val) => val.clone(),
        _ => json!(0),
    }
}

/// `int(ns // 1_000_000)`.
fn ns_to_ms(v: &Value) -> i64 {
    match v {
        Value::Number(n) => match n.as_i64() {
            Some(i) => i.div_euclid(1_000_000),
            None => match n.as_u64() {
                Some(u) => (u / 1_000_000) as i64,
                None => (n.as_f64().unwrap_or(0.0) / 1_000_000.0).floor() as i64,
            },
        },
        Value::Bool(b) => (*b as i64).div_euclid(1_000_000),
        _ => 0,
    }
}

fn percent(part: f64, total: f64) -> f64 {
    if total <= 0.0 {
        return 0.0;
    }
    py_round(part / total * 100.0, 1)
}

fn quantile(values: &[f64], q: f64) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let mut v = values.to_vec();
    v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
    let n = v.len();
    if n == 1 {
        return v[0];
    }
    let idx = (n - 1) as f64 * q;
    let i = idx as usize;
    let frac = idx - i as f64;
    if i + 1 < n {
        v[i] + frac * (v[i + 1] - v[i])
    } else {
        v[i]
    }
}

fn cmp_f64(a: f64, b: f64) -> Ordering {
    a.partial_cmp(&b).unwrap_or(Ordering::Equal)
}

fn attrs_of(s: &Map<String, Value>) -> &Map<String, Value> {
    static EMPTY: LazyLock<Map<String, Value>> = LazyLock::new(Map::new);
    match s.get("attributes") {
        Some(Value::Object(m)) => m,
        _ => &EMPTY,
    }
}

fn str_or(v: Option<&Value>, default: &str) -> String {
    match v {
        Some(x) if truthy(x) => py_str(x),
        _ => default.to_string(),
    }
}

fn is_run_span(s: &Map<String, Value>) -> bool {
    str_or(s.get("name"), "").starts_with("agent_run")
}

fn trace_id_of(s: &Map<String, Value>) -> Option<String> {
    s.get("trace_id").filter(|v| truthy(v)).map(py_str)
}

fn run_id_attr(attrs: &Map<String, Value>) -> Option<&str> {
    attrs.get("run_id").and_then(Value::as_str).filter(|id| !id.is_empty())
}

/// The key a run span's turn is indexed by: its `run_id`, else (a run
/// recorded without one) its trace.
fn run_span_key(s: &Map<String, Value>) -> Option<String> {
    run_id_attr(attrs_of(s)).map(String::from).or_else(|| trace_id_of(s).map(|tid| format!("trace:{tid}")))
}

/// `provider:model` of a turn, with the same `unknown` fallbacks as `by_model`.
fn turn_model(attrs: &Map<String, Value>) -> String {
    format!("{}:{}", str_or(attrs.get("gen_ai.provider.name"), "unknown"), str_or(attrs.get("gen_ai.request.model"), "unknown"))
}

fn workspace_attr(attrs: &Map<String, Value>) -> Option<String> {
    attrs.get(WORKSPACE_ATTR).filter(|v| truthy(v)).map(py_str)
}

fn conversation_attr(attrs: &Map<String, Value>) -> Option<String> {
    attrs.get("gen_ai.conversation.id").filter(|v| truthy(v)).map(py_str)
}

/// UTC day (`YYYY-MM-DD`) of a span's end time.
fn end_day(s: &Map<String, Value>) -> Option<String> {
    let et = s.get("end_time").filter(|v| truthy(v)).and_then(|v| num(Some(v)))?;
    let secs = et / 1e9;
    let dt = Utc.timestamp_opt(secs.floor() as i64, ((secs - secs.floor()) * 1e9) as u32).single().unwrap_or_default();
    Some(dt.format("%Y-%m-%d").to_string())
}

struct TurnKey {
    model: String,
    workspace: Option<String>,
    session: Option<String>,
    agent: Option<String>,
}

/// Session id (stored hex form, see `appv3_db::codec::db_id`) → workspace,
/// from the database. Fills in spans that name a session but no
/// workspace (turns recorded before spans carried one).
pub type KnownWorkspaces = HashMap<String, String>;

/// Agent session id → its lead's id, both in the stored (hex) form: the
/// session at the top of the chain of sessions that started it. Sessions
/// a person started are not keys.
pub type SessionLeads = HashMap<String, String>;

/// [`SessionLeads`] from `(id, parent_session_id)` pairs. A chain that
/// loops ends at the last session before it repeats.
pub fn session_leads(parents: Vec<(String, String)>) -> SessionLeads {
    let parent: HashMap<String, String> = parents.into_iter().map(|(id, p)| (appv3_db::codec::db_id(&id), appv3_db::codec::db_id(&p))).collect();
    parent
        .keys()
        .map(|id| {
            let mut lead = id.clone();
            let mut seen = std::collections::HashSet::from([id.clone()]);
            while let Some(p) = parent.get(&lead) {
                if !seen.insert(p.clone()) {
                    break;
                }
                lead = p.clone();
            }
            (id.clone(), lead)
        })
        .filter(|(id, lead)| id != lead)
        .collect()
}

/// Turn identity per run, built from the `agent_run` spans in a window,
/// plus what any span in a trace says about its session and workspace, for
/// spans without a run span (a turn still running, compaction runs and
/// failed runs recorded before v3.21, title generation outside a run).
#[derive(Default)]
struct TurnIndex {
    /// By [`run_span_key`].
    by_run: HashMap<String, TurnKey>,
    /// The run keys of each trace's run spans.
    trace_runs: HashMap<String, Vec<String>>,
    /// The first session any span in the trace names.
    trace_session: HashMap<String, String>,
    /// The first workspace any span in the trace carries.
    trace_workspace: HashMap<String, String>,
    session_workspace: HashMap<String, String>,
}

impl TurnIndex {
    fn build<S: Borrow<Map<String, Value>>>(spans: &[S]) -> Self {
        let mut index = Self::default();
        for s in spans.iter().map(Borrow::borrow) {
            let Some(tid) = trace_id_of(s) else { continue };
            let attrs = attrs_of(s);
            let workspace = workspace_attr(attrs);
            let session = conversation_attr(attrs);
            let named = session.as_ref().filter(|id| *id != NO_SESSION);
            if let Some(conv) = named {
                index.trace_session.entry(tid.clone()).or_insert_with(|| conv.clone());
            }
            if let Some(ws) = &workspace {
                index.trace_workspace.entry(tid.clone()).or_insert_with(|| ws.clone());
                if let Some(conv) = named {
                    index.session_workspace.insert(conv.clone(), ws.clone());
                }
            }
            if !is_run_span(s) {
                continue;
            }
            let Some(key) = run_span_key(s) else { continue };
            let agent = attrs.get("gen_ai.agent.name").filter(|v| truthy(v)).map(py_str);
            index.trace_runs.entry(tid).or_default().push(key.clone());
            index.by_run.insert(key, TurnKey { model: turn_model(attrs), workspace, session, agent });
        }
        index
    }

    /// The key of the turn `s` belongs to: a run span's own; the run its
    /// `run_id` names, when that run span is in the window; for a span
    /// recorded without a `run_id`, the only turn of its trace.
    fn turn_id(&self, s: &Map<String, Value>) -> Option<String> {
        self.turn_entry(s).map(|(key, _)| key.clone())
    }

    fn turn(&self, s: &Map<String, Value>) -> Option<&TurnKey> {
        self.turn_entry(s).map(|(_, turn)| turn)
    }

    fn turn_entry(&self, s: &Map<String, Value>) -> Option<(&String, &TurnKey)> {
        match run_id_attr(attrs_of(s)) {
            Some(rid) => self.by_run.get_key_value(rid),
            None if is_run_span(s) => self.by_run.get_key_value(&run_span_key(s)?),
            None => match self.trace_runs.get(&trace_id_of(s)?)?.as_slice() {
                [only] => self.by_run.get_key_value(only),
                _ => None,
            },
        }
    }
}

/// A window's [`TurnIndex`] plus the database's session workspaces: who
/// each span belongs to.
struct Resolver<'a> {
    index: &'a TurnIndex,
    known: &'a KnownWorkspaces,
}

impl Resolver<'_> {
    fn turn(&self, s: &Map<String, Value>) -> Option<&TurnKey> {
        self.index.turn(s)
    }

    /// The turn's workspace, else the span's own, else its session's in
    /// the window, else one another span in its trace carries, else its
    /// session's on record in the database.
    fn workspace_of(&self, s: &Map<String, Value>) -> Option<String> {
        if let Some(ws) = self.turn(s).and_then(|t| t.workspace.clone()).or_else(|| workspace_attr(attrs_of(s))) {
            return Some(ws);
        }
        let conv = self.session_of(s).filter(|id| id != NO_SESSION);
        if let Some(ws) = conv.as_ref().and_then(|c| self.index.session_workspace.get(c)) {
            return Some(ws.clone());
        }
        if let Some(ws) = trace_id_of(s).and_then(|tid| self.index.trace_workspace.get(&tid)) {
            return Some(ws.clone());
        }
        self.known.get(&appv3_db::codec::db_id(&conv?)).cloned()
    }

    /// The turn's session, else the span's own (title generation runs
    /// outside the turn's trace), else one another span in its trace
    /// names (a summarization LLM call recorded before it carried one).
    fn session_of(&self, s: &Map<String, Value>) -> Option<String> {
        match self.turn(s) {
            Some(t) => t.session.clone(),
            None => conversation_attr(attrs_of(s)).or_else(|| trace_id_of(s).and_then(|tid| self.index.trace_session.get(&tid).cloned())),
        }
    }

    /// The turn's model, else the span's own `provider:model` (title
    /// generation often runs on a different model, outside the turn), so a
    /// `by_model` row filters to the spans it counted.
    fn model_of(&self, s: &Map<String, Value>) -> String {
        match self.turn(s) {
            Some(t) => t.model.clone(),
            None => turn_model(attrs_of(s)),
        }
    }

    fn matches(&self, s: &Map<String, Value>, f: &Filters) -> bool {
        if let Some(model) = &f.model {
            if self.model_of(s) != *model {
                return false;
            }
        }
        if let Some(sessions) = &f.sessions {
            if !self.session_of(s).is_some_and(|id| sessions.contains(&id)) {
                return false;
            }
        }
        match &f.workspaces {
            Some(set) => self.workspace_of(s).is_some_and(|ws| set.contains(&ws)),
            None => true,
        }
    }
}

fn apply_filters<'a, S: Borrow<Map<String, Value>>>(spans: &'a [S], r: &Resolver, f: &Filters) -> Vec<&'a Map<String, Value>> {
    let spans = spans.iter().map(Borrow::borrow);
    if f.is_empty() {
        return spans.collect();
    }
    spans.filter(|s| r.matches(s, f)).collect()
}

/// Filter options for the whole window, independent of the active filters,
/// most-used first. Workspaces are each turn's resolved workspace, so a
/// turn attributed through its session can be filtered to.
fn facets<S: Borrow<Map<String, Value>>>(spans: &[S], r: &Resolver) -> Value {
    let mut workspaces: IndexMap<String, i64> = IndexMap::new();
    let mut models: IndexMap<String, i64> = IndexMap::new();
    for s in spans.iter().map(Borrow::borrow).filter(|s| is_run_span(s)) {
        let attrs = attrs_of(s);
        if let Some(ws) = r.workspace_of(s) {
            *workspaces.entry(ws).or_default() += 1;
        }
        *models.entry(turn_model(attrs)).or_default() += 1;
    }
    let ranked = |m: IndexMap<String, i64>| {
        let mut v: Vec<(String, i64)> = m.into_iter().collect();
        v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        v.into_iter().map(|(k, _)| k).collect::<Vec<_>>()
    };
    json!({"workspaces": ranked(workspaces), "models": ranked(models)})
}

// ── summary ─────────────────────────────────────────────────────────────────

fn empty_summary(start: DateTime<Utc>, end: DateTime<Utc>) -> Value {
    let mut v = summary_json(start, end, Totals::default(), [0.0; 6], [0.0; 2], Breakdowns::default());
    v["facets"] = json!({"workspaces": [], "models": []});
    v
}

#[derive(Default)]
struct Totals {
    turns: i64,
    llm_calls: i64,
    tool_calls: i64,
    input: i64,
    output: i64,
    cached: i64,
    cache_write: i64,
    cost: f64,
    errors: i64,
    /// Spend of agent sessions (see [`SessionLeads`]).
    agent_cost: f64,
}

/// The ranked per-dimension tables of a summary.
#[derive(Default)]
struct Breakdowns {
    daily: Vec<Value>,
    by_model: Vec<Value>,
    by_step: Vec<Value>,
    by_tool: Vec<Value>,
    by_workspace: Vec<Value>,
    by_session: Vec<Value>,
}

/// `lat`: turn, LLM-call and time-to-first-chunk p50/p95 (ms); `tps`:
/// output tokens per second p50 and p5 (the slow tail).
fn summary_json(start: DateTime<Utc>, end: DateTime<Utc>, t: Totals, lat: [f64; 6], tps: [f64; 2], b: Breakdowns) -> Value {
    json!({
        "window_start": py_iso(start),
        "window_end": py_iso(end),
        "sample_ratio": appv3_core::otel::sample_ratio(),
        "totals": {
            "turns": t.turns,
            "llm_calls": t.llm_calls,
            "tool_calls": t.tool_calls,
            "input_tokens": t.input,
            "output_tokens": t.output,
            "cached_tokens": t.cached,
            "cache_write_tokens": t.cache_write,
            "cache_percent": percent(t.cached as f64, t.input as f64),
            "estimated_cost_usd": t.cost,
            "errors": t.errors,
            "agent_cost_usd": t.agent_cost,
        },
        "latency_ms": {"turn_p50": lat[0], "turn_p95": lat[1], "llm_p50": lat[2], "llm_p95": lat[3], "ttft_p50": lat[4], "ttft_p95": lat[5]},
        "output_tps": {"p50": tps[0], "p5": tps[1]},
        "daily_turns": b.daily,
        "by_model": b.by_model,
        "cache_by_step": b.by_step,
        "by_tool": b.by_tool,
        "by_workspace": b.by_workspace,
        "by_session": b.by_session,
    })
}

#[derive(Default)]
struct ModelAgg {
    calls: i64,
    in_tok: i64,
    out_tok: i64,
    cached_tok: i64,
    cache_write_tok: i64,
    cost: f64,
    durations: Vec<f64>,
    ttfts: Vec<f64>,
    tps: Vec<f64>,
}

#[derive(Default)]
struct ToolAgg {
    calls: i64,
    errors: i64,
    durations: Vec<f64>,
}

#[derive(Default)]
struct DayAgg {
    turns: i64,
    errors: i64,
    cost: f64,
}

#[derive(Default)]
struct WorkspaceAgg {
    turns: i64,
    errors: i64,
    input: i64,
    output: i64,
    cost: f64,
}

#[derive(Default)]
struct SessionAgg {
    turns: i64,
    errors: i64,
    input: i64,
    output: i64,
    cached: i64,
    cost: f64,
    last_active_ms: i64,
    /// From the session's latest turn.
    last_turn_ms: i64,
    workspace: Option<String>,
    model: Option<String>,
    agent: Option<String>,
}

fn run_queries(spans: &[&Map<String, Value>], index: &Resolver, leads: &SessionLeads, start: DateTime<Utc>, end: DateTime<Utc>) -> Value {
    if spans.is_empty() {
        return empty_summary(start, end);
    }
    let mut t = Totals::default();
    let mut turn_d = vec![];
    let mut llm_d = vec![];
    let mut ttft_d = vec![];
    let mut tps_d = vec![];
    let mut daily: IndexMap<String, DayAgg> = IndexMap::new();
    let mut models: IndexMap<(String, String), ModelAgg> = IndexMap::new();
    let mut steps: IndexMap<(String, String, String), ModelAgg> = IndexMap::new();
    let mut tools: IndexMap<String, ToolAgg> = IndexMap::new();
    // `None` collects spans no workspace could be resolved for (turns
    // recorded before workspaces were, of sessions no longer on record).
    let mut workspaces: IndexMap<Option<String>, WorkspaceAgg> = IndexMap::new();
    let mut sessions: IndexMap<String, SessionAgg> = IndexMap::new();

    for &s in spans {
        let name = str_or(s.get("name"), "");
        let is_error = s.get("status").and_then(|v| v.as_str()) == Some("ERROR");
        let dur = safe_float(s.get("duration_ms"));
        let attrs = attrs_of(s);
        let is_run = name.starts_with("agent_run");
        let is_chat = name.starts_with("chat");
        let is_tool = name.starts_with("execute_tool");
        let end_ms = ns_to_ms(&ns_or_zero(s.get("end_time")));
        let mut session = index.session_of(s).filter(|id| id != NO_SESSION).map(|id| sessions.entry(id).or_default());
        if let Some(agg) = session.as_mut() {
            agg.last_active_ms = agg.last_active_ms.max(end_ms);
        }
        if is_error {
            t.errors += 1;
        }
        if is_run {
            t.turns += 1;
            turn_d.push(dur);
            if let Some(day) = end_day(s) {
                let e = daily.entry(day).or_default();
                e.turns += 1;
                if is_error {
                    e.errors += 1;
                }
            }
            let w = workspaces.entry(index.workspace_of(s)).or_default();
            w.turns += 1;
            if is_error {
                w.errors += 1;
            }
            if let Some(agg) = session.as_mut() {
                agg.turns += 1;
                if is_error {
                    agg.errors += 1;
                }
                if end_ms >= agg.last_turn_ms {
                    agg.last_turn_ms = end_ms;
                    let turn = index.turn(s);
                    agg.workspace = index.workspace_of(s);
                    agg.model = turn.map(|t| t.model.clone());
                    agg.agent = turn.and_then(|t| t.agent.clone());
                }
            }
        } else {
            if is_chat {
                t.llm_calls += 1;
                llm_d.push(dur);
            } else if is_tool {
                t.tool_calls += 1;
            }
            let ttft_ms = num(attrs.get(TTFT_ATTR)).map(|s| s * 1000.0);
            let tps = num(attrs.get(OUTPUT_TPS_ATTR));
            ttft_d.extend(ttft_ms);
            tps_d.extend(tps);
            let it = safe_int(attrs.get("gen_ai.usage.input_tokens"));
            let ot = safe_int(attrs.get("gen_ai.usage.output_tokens"));
            let ct = safe_int(attrs.get("gen_ai.usage.cache_read.input_tokens"));
            let cw = safe_int(attrs.get("gen_ai.usage.cache_creation.input_tokens"));
            let cost = safe_float(attrs.get("gen_ai.usage.estimated_cost_usd"));
            t.input += it;
            t.output += ot;
            t.cached += ct;
            t.cache_write += cw;
            t.cost += cost;
            if cost != 0.0 {
                if let Some(day) = end_day(s) {
                    daily.entry(day).or_default().cost += cost;
                }
            }
            if it != 0 || ot != 0 || cost != 0.0 {
                let w = workspaces.entry(index.workspace_of(s)).or_default();
                w.input += it;
                w.output += ot;
                w.cost += cost;
            }
            if let Some(agg) = session.as_mut() {
                agg.input += it;
                agg.output += ot;
                agg.cached += ct;
                agg.cost += cost;
            }
            let provider = str_or(attrs.get("gen_ai.provider.name"), "unknown");
            let model = str_or(attrs.get("gen_ai.request.model"), "unknown");
            if attrs.contains_key("gen_ai.usage.input_tokens") || attrs.contains_key("gen_ai.usage.output_tokens") {
                let m = models.entry((provider.clone(), model.clone())).or_default();
                m.calls += 1;
                m.in_tok += it;
                m.out_tok += ot;
                m.cached_tok += ct;
                m.cache_write_tok += cw;
                m.cost += cost;
                m.durations.push(dur);
                m.ttfts.extend(ttft_ms);
                m.tps.extend(tps);
            }
            if attrs.contains_key("gen_ai.usage.input_tokens") || attrs.contains_key("gen_ai.usage.cache_read.input_tokens") {
                let step = match attrs.get("gen_ai.operation.name").filter(|v| truthy(v)) {
                    Some(op) => py_str(op),
                    None if name.starts_with("summarization") => "summarization".into(),
                    None if name.starts_with("title_generation") => "title_generation".into(),
                    None if name.starts_with("chat") => "chat".into(),
                    None => name.clone(),
                };
                let e = steps.entry((step, provider, model)).or_default();
                e.calls += 1;
                e.in_tok += it;
                e.cached_tok += ct;
                e.cache_write_tok += cw;
                e.cost += cost;
            }
        }
        if is_tool {
            let e = tools.entry(str_or(attrs.get("gen_ai.tool.name"), "unknown")).or_default();
            e.calls += 1;
            if is_error {
                e.errors += 1;
            }
            e.durations.push(dur);
        }
    }

    let mut daily_v: Vec<(String, DayAgg)> = daily.into_iter().collect();
    daily_v.sort_by(|a, b| a.0.cmp(&b.0));
    let daily_turns = daily_v.into_iter().map(|(day, d)| json!({"day": day, "turns": d.turns, "errors": d.errors, "estimated_cost_usd": py_round(d.cost, 8)})).collect();

    let mut mv: Vec<_> = models.into_iter().collect();
    mv.sort_by(|a, b| cmp_f64(b.1.cost, a.1.cost).then(b.1.calls.cmp(&a.1.calls)));
    let by_model = mv
        .into_iter()
        .map(|((p, m), d)| {
            json!({
                "provider": p, "model": m, "provider_model": format!("{p}:{m}"),
                "calls": d.calls, "input_tokens": d.in_tok, "output_tokens": d.out_tok,
                "cached_tokens": d.cached_tok, "cache_write_tokens": d.cache_write_tok,
                "cache_percent": percent(d.cached_tok as f64, d.in_tok as f64),
                "estimated_cost_usd": py_round(d.cost, 8),
                "p95_ms": py_round(quantile(&d.durations, 0.95), 1),
                "ttft_p50_ms": py_round(quantile(&d.ttfts, 0.5), 1),
                "output_tps_p50": py_round(quantile(&d.tps, 0.5), 1),
            })
        })
        .collect();

    let mut sv: Vec<_> = steps.into_iter().collect();
    sv.sort_by(|a, b| cmp_f64(b.1.cost, a.1.cost).then(b.1.in_tok.cmp(&a.1.in_tok)));
    let by_step = sv
        .into_iter()
        .map(|((step, p, m), d)| {
            json!({
                "step": step, "provider": p, "model": m, "provider_model": format!("{p}:{m}"),
                "calls": d.calls, "input_tokens": d.in_tok, "cached_tokens": d.cached_tok,
                "cache_write_tokens": d.cache_write_tok, "miss_tokens": (d.in_tok - d.cached_tok).max(0),
                "cache_percent": percent(d.cached_tok as f64, d.in_tok as f64),
                "estimated_cost_usd": py_round(d.cost, 8),
            })
        })
        .collect();

    let mut tv: Vec<_> = tools.into_iter().collect();
    tv.sort_by_key(|t| std::cmp::Reverse(t.1.calls));
    let by_tool = tv.into_iter().map(|(tool, d)| json!({"tool": tool, "calls": d.calls, "errors": d.errors, "p95_ms": py_round(quantile(&d.durations, 0.95), 1)})).collect();

    let mut wv: Vec<_> = workspaces.into_iter().collect();
    wv.sort_by(|a, b| cmp_f64(b.1.cost, a.1.cost).then(b.1.turns.cmp(&a.1.turns)));
    let by_workspace = wv
        .into_iter()
        .map(|(ws, d)| {
            json!({
                "workspace": ws, "turns": d.turns, "errors": d.errors,
                "input_tokens": d.input, "output_tokens": d.output,
                "estimated_cost_usd": py_round(d.cost, 8),
            })
        })
        .collect();

    let (by_session, agent_cost) = session_rows(sessions, leads);
    t.agent_cost = py_round(agent_cost, 8);

    t.cost = py_round(t.cost, 8);
    let q = |v: &[f64], p: f64| py_round(quantile(v, p), 1);
    let lat = [q(&turn_d, 0.5), q(&turn_d, 0.95), q(&llm_d, 0.5), q(&llm_d, 0.95), q(&ttft_d, 0.5), q(&ttft_d, 0.95)];
    summary_json(start, end, t, lat, [q(&tps_d, 0.5), q(&tps_d, 0.05)], Breakdowns { daily: daily_turns, by_model, by_step, by_tool, by_workspace, by_session })
}

fn session_row(id: &str, d: &SessionAgg) -> Value {
    json!({
        "session_id": id, "workspace": d.workspace, "model": d.model, "agent_name": d.agent,
        "turns": d.turns, "errors": d.errors,
        "input_tokens": d.input, "output_tokens": d.output, "cached_tokens": d.cached,
        "cache_percent": percent(d.cached as f64, d.input as f64),
        "estimated_cost_usd": py_round(d.cost, 8),
        "last_active_ms": d.last_active_ms,
    })
}

/// A lead session and the agent sessions under it, as `by_session` lists them.
struct SessionGroup {
    /// The lead's id as its spans recorded it, or the API form when it
    /// has no spans in the window.
    lead_id: String,
    lead: SessionAgg,
    agents: Vec<(String, SessionAgg)>,
    total: SessionAgg,
}

/// `by_session` rows: leads ranked by their total with agents, the top
/// [`BY_SESSION_LIMIT`], each followed by its [`AGENTS_PER_LEAD`] most
/// expensive agents. A lead with no turns in the window still heads its
/// agents, with zero numbers of its own. Also returns the agents' spend.
fn session_rows(sessions: IndexMap<String, SessionAgg>, leads: &SessionLeads) -> (Vec<Value>, f64) {
    let mut groups: IndexMap<String, SessionGroup> = IndexMap::new();
    let mut agent_cost = 0.0;
    let group = |groups: &mut IndexMap<String, SessionGroup>, key: String| -> usize {
        let entry = groups.entry(key.clone());
        let i = entry.index();
        entry.or_insert_with(|| SessionGroup { lead_id: appv3_db::codec::api_uuid(&key), lead: SessionAgg::default(), agents: vec![], total: SessionAgg::default() });
        i
    };
    for (id, agg) in sessions {
        let key = appv3_db::codec::db_id(&id);
        let i = group(&mut groups, leads.get(&key).cloned().unwrap_or_else(|| key.clone()));
        let g = &mut groups[i];
        let t = &mut g.total;
        t.turns += agg.turns;
        t.errors += agg.errors;
        t.input += agg.input;
        t.output += agg.output;
        t.cached += agg.cached;
        t.cost += agg.cost;
        t.last_active_ms = t.last_active_ms.max(agg.last_active_ms);
        if leads.contains_key(&key) {
            agent_cost += agg.cost;
            g.agents.push((id, agg));
        } else {
            g.lead_id = id;
            g.lead = agg;
        }
    }
    let mut ranked: Vec<SessionGroup> = groups.into_values().collect();
    let by_total = |a: &SessionAgg, b: &SessionAgg| cmp_f64(b.cost, a.cost).then(b.turns.cmp(&a.turns)).then(b.last_active_ms.cmp(&a.last_active_ms));
    ranked.sort_by(|a, b| by_total(&a.total, &b.total));
    let mut rows = vec![];
    for mut g in ranked.into_iter().take(BY_SESSION_LIMIT) {
        let mut lead = session_row(&g.lead_id, &g.lead);
        if g.lead.turns == 0 && g.lead.last_active_ms == 0 {
            lead["last_active_ms"] = json!(g.total.last_active_ms);
        }
        let t = &g.total;
        lead["lead_session_id"] = Value::Null;
        lead["with_agents"] = json!({
            "turns": t.turns, "errors": t.errors, "agent_count": g.agents.len(),
            "cache_percent": percent(t.cached as f64, t.input as f64),
            "estimated_cost_usd": py_round(t.cost, 8),
        });
        rows.push(lead);
        g.agents.sort_by(|a, b| by_total(&a.1, &b.1));
        for (id, agg) in g.agents.iter().take(AGENTS_PER_LEAD) {
            let mut row = session_row(id, agg);
            row["lead_session_id"] = json!(g.lead_id);
            rows.push(row);
        }
    }
    (rows, agent_cost)
}

/// `summarize(days)`, narrowed by `filters`. `facets` always covers the
/// whole window so the filter options do not collapse to the selection.
/// `known` fills in workspaces the spans do not record; it only adds
/// attribution, so it stays out of the cache key (the 5 s bucket bounds
/// any staleness). `leads` only groups sessions, and stays out likewise.
pub fn summarize(days: i64, filters: &Filters, known: &KnownWorkspaces, leads: &SessionLeads) -> Value {
    let days = days.clamp(1, 90);
    let (now, bucket, dir, sigs) = cache_context(days);
    let ratio = appv3_core::otel::sample_ratio();
    let [ws_key, model_key, session_key] = filters.key_parts();
    let key = sig_key("summary", &[days.to_string(), appv3_core::pyjson::float_repr(ratio), ws_key, model_key, session_key], bucket, &dir, &sigs);
    cached(key, || {
        let start = now - Duration::days(days);
        if sigs.is_empty() {
            return Some(empty_summary(start, now));
        }
        let w = span_windows().get(&dir, &sigs, start, now);
        let r = Resolver { index: &w.index, known };
        let mut v = run_queries(&apply_filters(&w.spans, &r, filters), &r, leads, start, now);
        v["facets"] = facets(&w.spans, &r);
        Some(v)
    })
    .unwrap_or(Value::Null)
}

#[cfg(test)]
mod tests;
