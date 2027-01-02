//! The agent crate's integration tests, one module per file beside this one.
//!
//! They build as one test binary instead of one per file: each binary links
//! separately, and on macOS the first run of every newly linked binary can
//! wait for a malware scan, so one binary pays those costs once instead of
//! once per file. nextest still runs every test in
//! its own process, so tests that set environment variables stay isolated.
//! Run one file's tests with `cargo nextest run -p appv3-agent <file_stem>::`.

mod agent_profiles;
mod assistant_saved_before_tools;
mod background_commands;
mod bench_turn;
mod bundled_skill_references;
mod cancel_running_tool;
mod checkpoint_atomicity;
mod common;
mod compaction_restart;
mod compaction_stop;
mod confirm_change;
mod context_overflow;
mod date_note;
mod delegate_pending_work;
mod delegate_report_gap;
mod delegated_session_setup;
mod delegated_work_note;
mod empty_reply;
mod force_stop;
mod gemini_live_steer;
mod global_note;
mod goal_loop;
mod goal_questions;
mod heal_orphans;
mod hosted_continue;
#[allow(dead_code)] // the provider crate's tests read the rest of it.
#[path = "../../providers/tests/common/gate.rs"]
mod hosted_gate;
mod hosted_video;
mod idle_compaction;
mod idle_compaction_restart;
mod inflight_shared_session;
mod lead_eviction_subagents;
mod mcp_hub_tool;
mod memory_note;
mod model_facing_text;
mod nested_rules;
mod note_rows;
mod one_shot_limits;
mod one_shot_note;
mod perf_bench;
mod perf_seed_reopen;
mod permission_gate;
mod pin_switch;
mod plan_review;
mod question_expiry;
mod question_opens_early;
mod question_resolution;
mod queued_messages;
mod quiet_turns;
mod refusal;
mod removed_tools;
mod request_snapshot;
mod restart_resume;
mod restart_resume_cases;
mod retry_continues;
mod run_model_pinning;
mod runtime_protocol;
mod scheduled_session_tools;
mod scheduled_task_sessions;
mod scheduled_turn_race;
mod script_tool;
mod session_eviction;
mod session_frozen;
mod session_pin;
mod session_turn;
mod session_workspace_isolation;
mod shutdown_stops_together;
mod side_question;
mod skills_note;
mod snapshot_maintenance;
mod snapshot_size_cap;
mod sse_contract;
mod steer_model_switch;
mod stop_and_send;
mod stop_dismisses_question;
mod subagent_failure_report;
mod subagent_follow_up_busy;
mod subagent_follow_up_report;
mod subagent_from_lead;
mod subagent_restart_resume;
mod subagent_stall;
mod subagent_summarization;
mod summarization_live_threshold;
mod team;
mod team_filled_fields;
mod team_fork;
mod team_limits;
mod team_reply_cycle;
mod thinking_duration;
mod turn_claims;
mod turn_completed;
mod turn_panic;
mod turn_snapshot;
mod turn_thinking_level;
mod workspace_delivery;
mod workspace_messages;
mod workspace_note;
mod workspace_relocate;
mod workspace_reply_waits;
mod workspace_worktrees;
mod worktree_reconcile;
mod worktree_remove;

/// A file under `tests/` that is not a module above would never compile or run.
#[test]
fn every_test_file_is_a_module_of_this_binary() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let main = std::fs::read_to_string(dir.join("main.rs")).unwrap();
    let mut missing: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            let stem = path.file_stem()?.to_string_lossy().into_owned();
            (path.extension()? == "rs" && stem != "main" && !main.contains(&format!("\nmod {stem};"))).then_some(stem)
        })
        .collect();
    missing.sort();
    assert!(missing.is_empty(), "add `mod <name>;` to tests/main.rs for {missing:?}");
}
