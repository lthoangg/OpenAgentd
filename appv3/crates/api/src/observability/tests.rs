use super::traces::list_traces;
use super::*;

#[test]
fn quantiles_and_percent() {
    assert_eq!(quantile(&[], 0.5), 0.0);
    assert_eq!(quantile(&[3.0], 0.95), 3.0);
    assert!((quantile(&[1.0, 2.0, 3.0, 4.0], 0.95) - 3.85).abs() < 1e-9);
    assert_eq!(percent(1.0, 3.0), 33.3);
    assert_eq!(percent(1.0, 0.0), 0.0);
}

#[test]
fn py_str_forms() {
    assert_eq!(py_str(&json!(1.0)), "1.0");
    assert_eq!(py_str(&json!(true)), "True");
    assert_eq!(py_str(&json!(["a", 1])), "['a', 1]");
    assert_eq!(safe_int(Some(&json!(2.9))), 2);
    assert_eq!(safe_int(Some(&json!("7"))), 7);
    assert_eq!(safe_int(Some(&json!("7.5"))), 0);
}

pub(super) const DAY_NS: f64 = 86_400e9;

pub(super) fn span(name: &str, trace: &str, status: &str, end_ns: f64, attrs: Value) -> Map<String, Value> {
    let Value::Object(m) = json!({
        "name": name, "trace_id": trace, "span_id": format!("{trace}-{name}"), "status": status,
        "start_time": end_ns - 1e9, "end_time": end_ns, "duration_ms": 1000.0, "attributes": attrs,
    }) else {
        unreachable!()
    };
    m
}

pub(super) fn turn(trace: &str, workspace: Option<&str>, model: &str, status: &str, end_ns: f64, cost: f64) -> Vec<Map<String, Value>> {
    let (provider, model) = model.split_once(':').unwrap();
    let mut run_attrs = json!({"gen_ai.provider.name": provider, "gen_ai.request.model": model, "gen_ai.conversation.id": format!("s-{trace}")});
    if let Some(ws) = workspace {
        run_attrs[WORKSPACE_ATTR] = json!(ws);
    }
    vec![
        span("agent_run lead", trace, status, end_ns, run_attrs),
        span(
            "chat m",
            trace,
            "OK",
            end_ns,
            json!({"gen_ai.provider.name": provider, "gen_ai.request.model": model, "gen_ai.usage.input_tokens": 100, "gen_ai.usage.output_tokens": 10, "gen_ai.usage.estimated_cost_usd": cost, "gen_ai.conversation.id": format!("s-{trace}")}),
        ),
    ]
}

pub(super) fn fixture() -> Vec<Map<String, Value>> {
    let base = 1_700_000_000e9;
    let mut spans = vec![];
    spans.extend(turn("0xa", Some("/w/app"), "openai:gpt", "OK", base, 0.5));
    spans.extend(turn("0xb", Some("/w/app"), "anthropic:claude", "ERROR", base + DAY_NS, 1.25));
    spans.extend(turn("0xc", Some("/w/site"), "openai:gpt", "OK", base + DAY_NS, 0.25));
    // Recorded before workspaces were written on spans.
    spans.extend(turn("0xd", None, "openai:gpt", "OK", base, 0.125));
    // Title generation outside any run, attributed through its session.
    spans.push(span("title_generation", "0xe", "OK", base, json!({"gen_ai.conversation.id": "s-0xc", "gen_ai.usage.estimated_cost_usd": 0.01})));
    spans
}

fn summary_for(spans: &[Map<String, Value>], f: &Filters) -> Value {
    summary_with(spans, f, &KnownWorkspaces::new())
}

fn summary_with(spans: &[Map<String, Value>], f: &Filters, known: &KnownWorkspaces) -> Value {
    summary_full(spans, f, known, &SessionLeads::new())
}

fn summary_full(spans: &[Map<String, Value>], f: &Filters, known: &KnownWorkspaces, leads: &SessionLeads) -> Value {
    let index = TurnIndex::build(spans);
    let r = Resolver { index: &index, known };
    let now = Utc::now();
    run_queries(&apply_filters(spans, &r, f), &r, leads, now, now)
}

fn workspace_row<'a>(v: &'a Value, ws: Option<&str>) -> Option<&'a Value> {
    v["by_workspace"].as_array().unwrap().iter().find(|w| w["workspace"].as_str() == ws)
}

fn cost(v: &Value) -> f64 {
    v["estimated_cost_usd"].as_f64().unwrap()
}

/// `/compact` and idle compaction wrote no `agent_run` span before
/// v3.21, and their LLM-call span names no session: only its parent
/// `summarization` span in the same trace does.
#[test]
fn compaction_spend_without_a_run_span_is_attributed_through_its_trace() {
    let mut spans = fixture();
    let base = 1_700_000_000e9;
    spans.push(span("summarization", "0xs", "OK", base, json!({"gen_ai.conversation.id": "s-0xc", "gen_ai.agent.name": "lead"})));
    spans.push(span(
        "summarization_llm_call",
        "0xs",
        "OK",
        base,
        json!({"gen_ai.operation.name": "summarization", "gen_ai.usage.input_tokens": 1000, "gen_ai.usage.estimated_cost_usd": 0.5}),
    ));
    let v = summary_for(&spans, &Filters::default());
    assert!((cost(workspace_row(&v, Some("/w/site")).unwrap()) - 0.76).abs() < 1e-9, "{}", v["by_workspace"]);
    // Only the pre-tracking turn stays unrecorded.
    assert!((cost(workspace_row(&v, None).unwrap()) - 0.125).abs() < 1e-9, "{}", v["by_workspace"]);

    let site = summary_for(&spans, &Filters { workspaces: Some(BTreeSet::from(["/w/site".to_string()])), ..Default::default() });
    assert!((site["totals"]["estimated_cost_usd"].as_f64().unwrap() - 0.76).abs() < 1e-9);
    let session = summary_for(&spans, &Filters { sessions: Some(BTreeSet::from(["s-0xc".to_string()])), ..Default::default() });
    assert!((session["totals"]["estimated_cost_usd"].as_f64().unwrap() - 0.76).abs() < 1e-9);
}

/// A running turn has no `agent_run` span yet; its chat spans carry
/// the workspace themselves.
#[test]
fn spans_of_a_turn_still_running_use_their_own_workspace() {
    let mut spans = fixture();
    let base = 1_700_000_000e9;
    spans.push(span(
        "chat m",
        "0xp",
        "OK",
        base,
        json!({"gen_ai.conversation.id": "s-new", WORKSPACE_ATTR: "/w/app", "gen_ai.usage.input_tokens": 10, "gen_ai.usage.estimated_cost_usd": 0.3}),
    ));
    let v = summary_for(&spans, &Filters::default());
    assert!((cost(workspace_row(&v, Some("/w/app")).unwrap()) - 2.05).abs() < 1e-9, "{}", v["by_workspace"]);
    let app = summary_for(&spans, &Filters { workspaces: Some(BTreeSet::from(["/w/app".to_string()])), ..Default::default() });
    assert_eq!(app["totals"]["turns"], 2);
    assert!((app["totals"]["estimated_cost_usd"].as_f64().unwrap() - 2.05).abs() < 1e-9);
}

/// Turns recorded before spans carried a workspace take their
/// session's workspace from the database.
#[test]
fn turns_before_workspace_tracking_use_the_session_workspace_on_record() {
    let spans = fixture();
    let known = KnownWorkspaces::from([("s-0xd".to_string(), "/w/old".to_string())]);
    let v = summary_with(&spans, &Filters::default(), &known);
    let old = workspace_row(&v, Some("/w/old")).unwrap_or_else(|| panic!("{}", v["by_workspace"]));
    assert_eq!(old["turns"], 1);
    assert!((cost(old) - 0.125).abs() < 1e-9);
    assert!(workspace_row(&v, None).is_none(), "{}", v["by_workspace"]);

    let index = TurnIndex::build(&spans);
    let r = Resolver { index: &index, known: &known };
    assert!(facets(&spans, &r)["workspaces"].as_array().unwrap().contains(&json!("/w/old")));
    let old_only = Filters { workspaces: Some(BTreeSet::from(["/w/old".to_string()])), ..Default::default() };
    let (items, total) = list_traces(&apply_filters(&spans, &r, &old_only), &r, 50, 0, false);
    assert_eq!(total, 1);
    assert_eq!(items[0]["trace_id"], "0xd");
    assert_eq!(items[0]["workspace"], "/w/old");
}

#[test]
fn session_workspaces_on_record_match_either_id_form() {
    let spans = vec![span(
        "agent_run lead",
        "0x1",
        "OK",
        1_700_000_000e9,
        json!({"gen_ai.conversation.id": "0190a1b2-0000-7000-8000-000000000000", "gen_ai.provider.name": "openai", "gen_ai.request.model": "gpt"}),
    )];
    // Stored (hex) id; the span holds the hyphenated form.
    let known = KnownWorkspaces::from([("0190a1b2000070008000000000000000".to_string(), "/w/old".to_string())]);
    let v = summary_with(&spans, &Filters::default(), &known);
    assert_eq!(v["by_workspace"][0]["workspace"], "/w/old");
}

#[test]
fn workspace_filter_keeps_whole_turns_and_session_spans() {
    let spans = fixture();
    let v = summary_for(&spans, &Filters { workspaces: Some(BTreeSet::from(["/w/site".to_string()])), ..Default::default() });
    assert_eq!(v["totals"]["turns"], 1);
    assert!((v["totals"]["estimated_cost_usd"].as_f64().unwrap() - 0.26).abs() < 1e-9);
    assert_eq!(v["by_workspace"][0]["workspace"], "/w/site");
}

#[test]
fn model_filter_matches_the_turn_model() {
    let spans = fixture();
    let v = summary_for(&spans, &Filters { model: Some("openai:gpt".into()), ..Default::default() });
    assert_eq!(v["totals"]["turns"], 3);
    assert_eq!(v["by_model"].as_array().unwrap().len(), 1);
    assert_eq!(v["totals"]["errors"], 0);
}

#[test]
fn model_filter_keeps_spans_outside_a_turn_by_their_own_model() {
    let mut spans = fixture();
    let base = 1_700_000_000e9;
    spans.push(span(
            "title_generation",
            "0xg",
            "OK",
            base,
            json!({"gen_ai.conversation.id": "s-0xa", "gen_ai.provider.name": "openai", "gen_ai.request.model": "mini", "gen_ai.usage.input_tokens": 50, "gen_ai.usage.output_tokens": 5, "gen_ai.usage.estimated_cost_usd": 0.02}),
        ));
    let v = summary_for(&spans, &Filters { model: Some("openai:mini".into()), ..Default::default() });
    assert_eq!(v["totals"]["turns"], 0);
    assert_eq!(v["by_model"][0]["provider_model"], "openai:mini");
    assert!((v["totals"]["estimated_cost_usd"].as_f64().unwrap() - 0.02).abs() < 1e-9);

    // Inside a turn the turn's model still decides, and a span with no
    // recorded model stays out of every real model filter.
    let v = summary_for(&spans, &Filters { model: Some("openai:gpt".into()), ..Default::default() });
    assert_eq!(v["totals"]["turns"], 3);
    assert!((v["totals"]["estimated_cost_usd"].as_f64().unwrap() - 0.875).abs() < 1e-9);
}

#[test]
fn breakdowns_carry_daily_cost_and_unrecorded_workspaces() {
    let spans = fixture();
    let v = summary_for(&spans, &Filters::default());
    let days = v["daily_turns"].as_array().unwrap();
    assert_eq!(days.len(), 2);
    assert_eq!(days[1]["turns"], 2);
    assert!((days[1]["estimated_cost_usd"].as_f64().unwrap() - 1.5).abs() < 1e-9);
    let unrecorded = v["by_workspace"].as_array().unwrap().iter().find(|w| w["workspace"].is_null()).unwrap();
    assert_eq!(unrecorded["turns"], 1);
    assert_eq!(v["by_workspace"][0]["workspace"], "/w/app");
}

#[test]
fn facets_rank_the_whole_window() {
    let spans = fixture();
    let index = TurnIndex::build(&spans);
    let v = facets(&spans, &Resolver { index: &index, known: &KnownWorkspaces::new() });
    assert_eq!(v["workspaces"], json!(["/w/app", "/w/site"]));
    assert_eq!(v["models"], json!(["openai:gpt", "anthropic:claude"]));
}

#[test]
fn summary_reports_time_to_first_chunk_and_output_speed() {
    let base = 1_700_000_000e9;
    let chat = |trace: &str, model: &str, timing: Option<(f64, f64)>| {
        let (provider, model) = model.split_once(':').unwrap();
        let mut attrs = json!({"gen_ai.provider.name": provider, "gen_ai.request.model": model, "gen_ai.usage.input_tokens": 100, "gen_ai.usage.output_tokens": 10});
        if let Some((ttft_s, tps)) = timing {
            attrs[TTFT_ATTR] = json!(ttft_s);
            attrs[OUTPUT_TPS_ATTR] = json!(tps);
        }
        span("chat m", trace, "OK", base, attrs)
    };
    let spans = vec![
        chat("0x1", "openai:gpt", Some((0.5, 40.0))),
        chat("0x2", "openai:gpt", Some((1.5, 60.0))),
        // Recorded before timing was: counts as a call, not as a sample.
        chat("0x3", "openai:gpt", None),
        chat("0x4", "anthropic:claude", Some((2.0, 100.0))),
    ];
    let v = summary_for(&spans, &Filters::default());
    assert_eq!(v["latency_ms"]["ttft_p50"], 1500.0);
    assert_eq!(v["latency_ms"]["ttft_p95"], 1950.0);
    assert_eq!(v["output_tps"]["p50"], 60.0);
    assert_eq!(v["output_tps"]["p5"], 42.0);
    let gpt = v["by_model"].as_array().unwrap().iter().find(|m| m["provider_model"] == "openai:gpt").unwrap();
    assert_eq!(gpt["calls"], 3);
    assert_eq!(gpt["ttft_p50_ms"], 1000.0);
    assert_eq!(gpt["output_tps_p50"], 50.0);

    let v = summary_for(&fixture(), &Filters::default());
    assert_eq!(v["latency_ms"]["ttft_p50"], 0.0);
    assert_eq!(v["by_model"][0]["output_tps_p50"], 0.0);
}

#[test]
fn trace_list_filters_failed_turns_and_reports_workspace() {
    let spans = fixture();
    let turns = TurnIndex::build(&spans);
    let index = Resolver { index: &turns, known: &KnownWorkspaces::new() };
    let all: Vec<&Map<String, Value>> = spans.iter().collect();
    let (items, total) = list_traces(&all, &index, 50, 0, true);
    assert_eq!(total, 1);
    assert_eq!(items[0]["trace_id"], "0xb");
    assert_eq!(items[0]["workspace"], "/w/app");
    assert_eq!(items[0]["error"], true);

    let (items, _) = list_traces(&apply_filters(&spans, &index, &Filters { workspaces: Some(BTreeSet::from(["/w/app".to_string()])), ..Default::default() }), &index, 50, 0, false);
    assert_eq!(items.len(), 2);
}

#[test]
fn session_filter_keeps_the_session_turns_and_its_title_span() {
    let spans = fixture();
    let v = summary_for(&spans, &Filters { sessions: Some(BTreeSet::from(["s-0xc".to_string()])), ..Default::default() });
    assert_eq!(v["totals"]["turns"], 1);
    assert!((v["totals"]["estimated_cost_usd"].as_f64().unwrap() - 0.26).abs() < 1e-9);

    let turns = TurnIndex::build(&spans);
    let index = Resolver { index: &turns, known: &KnownWorkspaces::new() };
    let f = Filters { sessions: Some(BTreeSet::from(["s-0xb".to_string()])), ..Default::default() };
    let (items, total) = list_traces(&apply_filters(&spans, &index, &f), &index, 50, 0, false);
    assert_eq!(total, 1);
    assert_eq!(items[0]["session_id"], "s-0xb");
}

#[test]
fn session_filter_keeps_every_session_in_the_set() {
    let spans = fixture();
    let family = Filters { sessions: Some(BTreeSet::from(["s-0xa".to_string(), "s-0xb".to_string()])), ..Default::default() };
    let v = summary_for(&spans, &family);
    assert_eq!(v["totals"]["turns"], 2);
    assert!((v["totals"]["estimated_cost_usd"].as_f64().unwrap() - 1.75).abs() < 1e-9);
    let ids: Vec<&str> = v["by_session"].as_array().unwrap().iter().map(|s| s["session_id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["s-0xb", "s-0xa"]);
    // The whole set is part of the cache key.
    let lead_only = Filters { sessions: Some(BTreeSet::from(["s-0xa".to_string()])), ..Default::default() };
    assert_ne!(family.key_parts(), lead_only.key_parts());
}

#[test]
fn by_session_ranks_by_spend_and_skips_runs_outside_sessions() {
    let mut spans = fixture();
    let base = 1_700_000_000e9;
    spans.push(span("agent_run lead", "0xf", "OK", base, json!({"gen_ai.conversation.id": "no-session", "gen_ai.provider.name": "openai", "gen_ai.request.model": "gpt"})));
    spans.push(span(
        "chat m",
        "0xf",
        "OK",
        base,
        json!({"gen_ai.usage.input_tokens": 400, "gen_ai.usage.cache_read.input_tokens": 100, "gen_ai.usage.estimated_cost_usd": 9.0, "gen_ai.conversation.id": "no-session"}),
    ));
    let v = summary_for(&spans, &Filters::default());
    let sessions = v["by_session"].as_array().unwrap();
    let ids: Vec<&str> = sessions.iter().map(|s| s["session_id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["s-0xb", "s-0xa", "s-0xc", "s-0xd"]);
    let top = &sessions[0];
    assert_eq!(top["turns"], 1);
    assert_eq!(top["errors"], 1);
    assert_eq!(top["workspace"], "/w/app");
    assert_eq!(top["model"], "anthropic:claude");
    assert_eq!(top["input_tokens"], 100);
    assert_eq!(top["last_active_ms"], ns_to_ms(&json!(base + DAY_NS)));
    // The title span counts toward its session.
    assert!((sessions[2]["estimated_cost_usd"].as_f64().unwrap() - 0.26).abs() < 1e-9);
}

/// A lead turn and a sub-agent turn it started: the sub-agent's run is
/// written into the lead's trace. Each run's spans carry its `run_id`.
fn lead_and_sub_agent() -> Vec<Map<String, Value>> {
    let base = 1_700_000_000e9;
    let run = |id: &str, session: &str, model: &str, ws: &str, end: f64| {
        let mut s = span(
            &format!("agent_run {id}"),
            "0xt",
            "OK",
            end,
            json!({"run_id": id, "gen_ai.conversation.id": session, "gen_ai.agent.name": id, "gen_ai.provider.name": "openai", "gen_ai.request.model": model, WORKSPACE_ATTR: ws}),
        );
        s.insert("span_id".into(), json!(format!("span-{id}")));
        s
    };
    let chat = |id: &str, run: &str, session: &str, input: i64, cost: f64| {
        let mut s = span(
            "chat m",
            "0xt",
            "OK",
            base,
            json!({"run_id": run, "gen_ai.conversation.id": session, "gen_ai.usage.input_tokens": input, "gen_ai.usage.output_tokens": 1, "gen_ai.usage.estimated_cost_usd": cost}),
        );
        s.insert("span_id".into(), json!(id));
        s
    };
    vec![
        chat("c-lead", "r-lead", "s-lead", 1000, 1.0),
        chat("c-sub", "r-sub", "s-sub", 10, 0.01),
        run("r-sub", "s-sub", "mini", "/w/sub", base + 1e9),
        // Written last: the lead's run ends after its sub-agent's.
        run("r-lead", "s-lead", "gpt", "/w/lead", base + 2e9),
    ]
}

#[test]
fn a_sub_agent_turn_in_the_lead_trace_keeps_its_own_spend() {
    let spans = lead_and_sub_agent();
    let v = summary_for(&spans, &Filters::default());
    let session = |id: &str| v["by_session"].as_array().unwrap().iter().find(|s| s["session_id"] == id).cloned().unwrap_or_else(|| panic!("{}", v["by_session"]));
    assert_eq!(session("s-lead")["input_tokens"], 1000);
    assert_eq!(session("s-sub")["input_tokens"], 10);
    assert_eq!(session("s-sub")["model"], "openai:mini");
    assert!((cost(workspace_row(&v, Some("/w/sub")).unwrap()) - 0.01).abs() < 1e-9, "{}", v["by_workspace"]);

    let sub = summary_for(&spans, &Filters { sessions: Some(BTreeSet::from(["s-sub".to_string()])), ..Default::default() });
    assert_eq!(sub["totals"]["turns"], 1);
    assert_eq!(sub["totals"]["input_tokens"], 10);
    let mini = summary_for(&spans, &Filters { model: Some("openai:mini".into()), ..Default::default() });
    assert_eq!(mini["totals"]["input_tokens"], 10);
}

#[test]
fn each_turn_row_counts_only_its_own_run() {
    let spans = lead_and_sub_agent();
    let turns = TurnIndex::build(&spans);
    let r = Resolver { index: &turns, known: &KnownWorkspaces::new() };
    let all: Vec<&Map<String, Value>> = spans.iter().collect();
    let (items, total) = list_traces(&all, &r, 50, 0, false);
    assert_eq!(total, 2);
    let row = |run: &str| items.iter().find(|i| i["run_id"] == run).unwrap();
    assert_eq!(row("r-lead")["input_tokens"], 1000);
    assert_eq!(row("r-lead")["llm_calls"], 1);
    assert_eq!(row("r-sub")["input_tokens"], 10);
    assert_eq!(row("r-sub")["workspace"], "/w/sub");
}

/// A sub-agent still running when its lead's turn ended has no run span
/// yet: its calls stay its own, not the lead turn's.
#[test]
fn calls_of_a_run_not_yet_written_are_not_charged_to_another_turn_in_the_trace() {
    let spans: Vec<_> = lead_and_sub_agent().into_iter().filter(|s| s["name"] != "agent_run r-sub").collect();
    let v = summary_for(&spans, &Filters::default());
    let sub = v["by_session"].as_array().unwrap().iter().find(|s| s["session_id"] == "s-sub").cloned().unwrap_or_else(|| panic!("{}", v["by_session"]));
    assert_eq!(sub["input_tokens"], 10);
    let lead = summary_for(&spans, &Filters { sessions: Some(BTreeSet::from(["s-lead".to_string()])), ..Default::default() });
    assert_eq!(lead["totals"]["input_tokens"], 1000);
}

#[test]
fn session_leads_follow_the_chain_to_its_top() {
    let leads = session_leads(vec![("b".into(), "a".into()), ("c".into(), "b".into()), ("x".into(), "y".into()), ("y".into(), "x".into())]);
    assert_eq!(leads.get("b").map(String::as_str), Some("a"));
    assert_eq!(leads.get("c").map(String::as_str), Some("a"));
    assert!(!leads.contains_key("a"));
    // A loop ends at the last session before it repeats.
    assert_eq!(leads.get("x").map(String::as_str), Some("y"));
    assert_eq!(leads.get("y").map(String::as_str), Some("x"));
}

/// `s-0xa` started `s-0xb`, which started `s-0xc`: all three fold under
/// `s-0xa`, ranked by their total, ahead of `s-0xd`.
#[test]
fn by_session_folds_agents_under_their_lead_and_ranks_by_the_total() {
    let spans = fixture();
    let leads = SessionLeads::from([("s-0xb".to_string(), "s-0xa".to_string()), ("s-0xc".to_string(), "s-0xa".to_string())]);
    let v = summary_full(&spans, &Filters::default(), &KnownWorkspaces::new(), &leads);
    let rows = v["by_session"].as_array().unwrap();
    let ids: Vec<&str> = rows.iter().map(|s| s["session_id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["s-0xa", "s-0xb", "s-0xc", "s-0xd"]);
    let lead = &rows[0];
    assert!(lead["lead_session_id"].is_null());
    assert!((cost(lead) - 0.5).abs() < 1e-9, "own spend stays own: {lead}");
    let all = &lead["with_agents"];
    assert_eq!(all["agent_count"], 2);
    assert_eq!(all["turns"], 3);
    assert_eq!(all["errors"], 1);
    assert!((cost(all) - 2.01).abs() < 1e-9, "{all}");
    assert_eq!(rows[1]["lead_session_id"], "s-0xa");
    assert!(rows[1].get("with_agents").is_none());
    assert_eq!(rows[3]["with_agents"]["agent_count"], 0);
    assert!((v["totals"]["agent_cost_usd"].as_f64().unwrap() - 1.51).abs() < 1e-9, "{}", v["totals"]);
}

/// An agent whose lead had no turn in the window still folds under it:
/// the lead is listed with no numbers of its own.
#[test]
fn an_agent_whose_lead_is_outside_the_window_heads_a_lead_row() {
    let spans = fixture();
    let lead_id = "0190a1b2000070008000000000000000";
    let leads = SessionLeads::from([("s-0xb".to_string(), lead_id.to_string())]);
    let v = summary_full(&spans, &Filters::default(), &KnownWorkspaces::new(), &leads);
    let rows = v["by_session"].as_array().unwrap();
    let i = rows.iter().position(|s| s["session_id"] == "0190a1b2-0000-7000-8000-000000000000").unwrap_or_else(|| panic!("{}", v["by_session"]));
    assert_eq!(i, 0, "ranked by its agent's spend");
    assert_eq!(rows[0]["turns"], 0);
    assert_eq!(rows[0]["with_agents"]["turns"], 1);
    assert_eq!(rows[0]["last_active_ms"], rows[1]["last_active_ms"]);
    assert_eq!(rows[1]["session_id"], "s-0xb");
    assert_eq!(rows[1]["lead_session_id"], "0190a1b2-0000-7000-8000-000000000000");
}

#[test]
fn a_workspace_filter_keeps_every_workspace_in_the_set() {
    let spans = fixture();
    let both = Filters { workspaces: Some(BTreeSet::from(["/w/app".to_string(), "/w/site".to_string()])), ..Default::default() };
    let v = summary_for(&spans, &both);
    assert_eq!(v["totals"]["turns"], 3);
    let app = Filters { workspaces: Some(BTreeSet::from(["/w/app".to_string()])), ..Default::default() };
    assert_ne!(both.key_parts(), app.key_parts());
}
