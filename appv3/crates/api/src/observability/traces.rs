//! The trace list and one trace's detail: each `agent_run` span is a row
//! with its own run's calls summed, and a trace's spans are re-read whole
//! from disk for the detail view.

use super::*;

/// `list_traces_with_count` → `(items, total)`; `errors_only` keeps failed turns.
pub fn list_traces_with_count(days: i64, limit: i64, offset: i64, filters: &Filters, errors_only: bool, known: &KnownWorkspaces) -> (Vec<Value>, i64) {
    let days = days.clamp(1, 90);
    let limit = limit.clamp(1, 200);
    let offset = offset.max(0);
    let (now, bucket, dir, sigs) = cache_context(days);
    let [ws_key, model_key, session_key] = filters.key_parts();
    let key = sig_key("traces", &[days.to_string(), limit.to_string(), offset.to_string(), ws_key, model_key, session_key, errors_only.to_string()], bucket, &dir, &sigs);
    let v = cached(key, || {
        let start = now - Duration::days(days);
        if sigs.is_empty() {
            return Some(json!([[], 0]));
        }
        let w = span_windows().get(&dir, &sigs, start, now);
        let r = Resolver { index: &w.index, known };
        let (items, total) = list_traces(&apply_filters(&w.spans, &r, filters), &r, limit, offset, errors_only);
        Some(json!([items, total]))
    })
    .unwrap_or(json!([[], 0]));
    (v[0].as_array().cloned().unwrap_or_default(), v[1].as_i64().unwrap_or(0))
}

#[derive(Default)]
struct TraceAgg {
    llm_calls: i64,
    tool_calls: i64,
    input: i64,
    output: i64,
    cached: i64,
    cost: f64,
}

fn opt_str(v: Option<&Value>) -> Value {
    match v {
        None | Some(Value::Null) => Value::Null,
        Some(x) => json!(py_str(x)),
    }
}

pub(super) fn list_traces(spans: &[&Map<String, Value>], index: &Resolver, limit: i64, offset: i64, errors_only: bool) -> (Vec<Value>, i64) {
    // Per turn, not per trace: a sub-agent's turn shares its lead's trace.
    let mut counts: IndexMap<String, TraceAgg> = IndexMap::new();
    let mut runs: Vec<&Map<String, Value>> = vec![];
    for &s in spans {
        let name = str_or(s.get("name"), "");
        if name.starts_with("agent_run") {
            if !errors_only || s.get("status").and_then(|v| v.as_str()) == Some("ERROR") {
                runs.push(s);
            }
            continue;
        }
        let Some(turn) = index.index.turn_id(s) else { continue };
        let attrs = attrs_of(s);
        let c = counts.entry(turn).or_default();
        if name.starts_with("chat") {
            c.llm_calls += 1;
        } else if name.starts_with("execute_tool") {
            c.tool_calls += 1;
        }
        c.input += safe_int(attrs.get("gen_ai.usage.input_tokens"));
        c.output += safe_int(attrs.get("gen_ai.usage.output_tokens"));
        c.cached += safe_int(attrs.get("gen_ai.usage.cache_read.input_tokens"));
        c.cost += safe_float(attrs.get("gen_ai.usage.estimated_cost_usd"));
    }
    let end_key = |s: &Map<String, Value>| num(Some(&ns_or_zero(s.get("end_time")))).unwrap_or(0.0);
    runs.sort_by(|a, b| cmp_f64(end_key(b), end_key(a)));
    let total = runs.len() as i64;
    let empty = TraceAgg::default();
    let items = runs
        .into_iter()
        .skip(offset as usize)
        .take(limit as usize)
        .map(|s| {
            let tid = py_str(s.get("trace_id").unwrap_or(&Value::Null));
            let attrs = attrs_of(s);
            let c = index.index.turn_id(s).and_then(|turn| counts.get(&turn)).unwrap_or(&empty);
            let provider = opt_str(attrs.get("gen_ai.provider.name"));
            let model = opt_str(attrs.get("gen_ai.request.model"));
            let pm = match (provider.as_str(), model.as_str()) {
                (Some(p), Some(m)) => json!(format!("{p}:{m}")),
                _ => Value::Null,
            };
            json!({
                "trace_id": tid,
                "span_id": py_str(s.get("span_id").unwrap_or(&Value::Null)),
                "run_id": opt_str(attrs.get("run_id")),
                "session_id": opt_str(attrs.get("gen_ai.conversation.id")),
                "agent_name": opt_str(attrs.get("gen_ai.agent.name")),
                "workspace": index.workspace_of(s),
                "provider": provider,
                "model": model,
                "provider_model": pm,
                "start_ms": ns_to_ms(&ns_or_zero(s.get("start_time"))),
                "end_ms": ns_to_ms(&ns_or_zero(s.get("end_time"))),
                "duration_ms": py_round(safe_float(s.get("duration_ms")), 1),
                "input_tokens": c.input,
                "output_tokens": c.output,
                "cached_tokens": c.cached,
                "estimated_cost_usd": py_round(c.cost, 8),
                "tool_calls": c.tool_calls,
                "llm_calls": c.llm_calls,
                "error": s.get("status").and_then(|v| v.as_str()) == Some("ERROR"),
            })
        })
        .collect();
    (items, total)
}

/// `get_trace(trace_id, days)`.
pub fn get_trace(trace_id: &str, days: i64) -> Option<Value> {
    let days = days.clamp(1, 90);
    let mut tid = trace_id.to_lowercase();
    if !tid.starts_with("0x") {
        tid = format!("0x{tid}");
    }
    let (now, bucket, dir, sigs) = cache_context(days);
    let key = sig_key("trace", &[tid.clone(), days.to_string()], bucket, &dir, &sigs);
    cached(key, || {
        let start = now - Duration::days(days);
        if sigs.is_empty() {
            return None;
        }
        let w = span_windows().get(&dir, &sigs, start, now);
        trace_detail(&w, &sigs, &tid)
    })
}

/// Which span a whole re-read line is: `(span_id, end_time bits)`.
fn span_key(s: &Map<String, Value>) -> (String, u64) {
    (py_str(s.get("span_id").unwrap_or(&Value::Null)), num(s.get("end_time")).unwrap_or(0.0).to_bits())
}

/// Every span of trace `tid` in `paths`, parsed whole, by [`span_key`].
fn reread_whole<'a>(paths: impl IntoIterator<Item = &'a str>, tid: &str, out: &mut HashMap<(String, u64), Map<String, Value>>) {
    // Trace ids are written as lowercase hex, whatever the spacing of the line.
    let hex = tid.trim_start_matches("0x");
    for path in paths {
        let Ok(bytes) = std::fs::read(path) else { continue };
        for line in bytes.split(|b| *b == b'\n') {
            if !std::str::from_utf8(line).is_ok_and(|l| l.contains(hex)) {
                continue;
            }
            let Ok(Value::Object(s)) = serde_json::from_slice::<Value>(line) else { continue };
            if py_str(s.get("trace_id").unwrap_or(&Value::Null)).to_lowercase() == tid {
                out.insert(span_key(&s), s);
            }
        }
    }
}

/// One trace's spans, every attribute included. The window holds spans kept
/// to what the queries read, so they are read whole again: from the hourly
/// file each one's `end_time` names (where the writer put it), then, for any
/// still missing, from every file of the window.
pub(super) fn trace_detail(w: &SpanWindow, sigs: &Signatures, tid: &str) -> Option<Value> {
    let matching: Vec<&Map<String, Value>> = w.spans.iter().map(|s| &**s).filter(|s| py_str(s.get("trace_id").unwrap_or(&Value::Null)).to_lowercase() == tid).collect();
    if matching.is_empty() {
        return None;
    }
    let window_files: std::collections::HashSet<&str> = sigs.iter().map(|(p, ..)| p.as_str()).collect();
    let hour_file = |s: &Map<String, Value>| {
        let end = num(s.get("end_time"))? as i64;
        let name = format!("{}.jsonl", appv3_core::otel::hourly_partition(Utc.timestamp_nanos(end)));
        sigs.iter().map(|(p, ..)| p.as_str()).find(|p| std::path::Path::new(p).file_name().is_some_and(|n| n.to_string_lossy() == name))
    };
    let mut whole = HashMap::new();
    let likely: BTreeSet<&str> = matching.iter().filter_map(|s| hour_file(s)).collect();
    reread_whole(likely.iter().copied(), tid, &mut whole);
    if matching.iter().any(|s| !whole.contains_key(&span_key(s))) {
        reread_whole(window_files.iter().copied().filter(|p| !likely.contains(p)), tid, &mut whole);
    }
    // A span gone from disk meanwhile shows what the window kept of it.
    let spans: Vec<&Map<String, Value>> = matching.iter().map(|s| whole.get(&span_key(s)).unwrap_or(s)).collect();
    Some(trace_json(spans))
}

/// The trace detail payload for `spans` (one trace), by start time.
pub(super) fn trace_json(mut spans: Vec<&Map<String, Value>>) -> Value {
    let start_key = |s: &Map<String, Value>| num(Some(&ns_or_zero(s.get("start_time")))).unwrap_or(0.0);
    spans.sort_by(|a, b| cmp_f64(start_key(a), start_key(b)));
    let out: Vec<Value> = spans
        .into_iter()
        .map(|s| {
            let attrs: Map<String, Value> = match s.get("attributes") {
                Some(Value::Object(m)) => m.iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k.clone(), v.clone())).collect(),
                _ => Map::new(),
            };
            json!({
                "span_id": py_str(s.get("span_id").unwrap_or(&Value::Null)),
                "parent_span_id": opt_str(s.get("parent_id")),
                "trace_id": py_str(s.get("trace_id").unwrap_or(&Value::Null)),
                "name": str_or(s.get("name"), ""),
                "kind": str_or(s.get("kind"), "INTERNAL"),
                "start_ms": ns_to_ms(&ns_or_zero(s.get("start_time"))),
                "end_ms": ns_to_ms(&ns_or_zero(s.get("end_time"))),
                "duration_ms": py_round(safe_float(s.get("duration_ms")), 1),
                "status": str_or(s.get("status"), "UNSET"),
                "attributes": attrs,
            })
        })
        .collect();
    json!({"trace_id": out[0]["trace_id"], "spans": out})
}
