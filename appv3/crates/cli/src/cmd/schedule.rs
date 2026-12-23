//! `agentd schedule`: the running server's scheduled tasks.

use crate::cli::manage::ScheduleCmd;
use crate::client::{block_on, seg, Client};
use crate::cmd::plugin::prompt::{ask, Consent};
use crate::cmd::sessions::when;
use crate::ui::{dim, Table};
use anyhow::Result;
use serde_json::Value;
use std::process::ExitCode;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// A task's schedule in a few words.
pub fn schedule(t: &Value) -> String {
    match text(t, "schedule_type") {
        "at" => format!("once at {}", when(text(t, "at_datetime"))),
        "every" => {
            let s = t.get("every_seconds").and_then(Value::as_f64).unwrap_or(0.0);
            format!("every {}", appv3_agent::retry::format_duration(s))
        }
        "cron" => format!("cron {} ({})", text(t, "cron_expression"), text(t, "timezone")),
        other => other.to_string(),
    }
}

pub fn schedule_cmd(cmd: &ScheduleCmd) -> Result<ExitCode> {
    block_on(async {
        let client = Client::require("use your `schedule` tool: it lists and changes the app's scheduled tasks").await?;
        let task = |slug: &str, action: &str| format!("/api/scheduler/tasks/{}{action}", seg(slug));
        match cmd {
            ScheduleCmd::List { json } => list(&client, *json).await,
            ScheduleCmd::Pause { slug } => {
                client.post(&task(slug, "/pause"), None).await?;
                crate::ui::mark_line(&crate::ui::ok_mark(), &format!("Paused {slug}"));
                Ok(ExitCode::SUCCESS)
            }
            ScheduleCmd::Resume { slug } => {
                let t = client.post(&task(slug, "/resume"), None).await?;
                let next = text(&t, "next_fire_at");
                let note = if next.is_empty() { String::new() } else { format!("  {}", dim(&format!("next run {}", when(next)))) };
                crate::ui::mark_line(&crate::ui::ok_mark(), &format!("Resumed {slug}{note}"));
                Ok(ExitCode::SUCCESS)
            }
            ScheduleCmd::Run { slug } => {
                client.post(&task(slug, "/trigger"), None).await?;
                crate::ui::mark_line(&crate::ui::ok_mark(), &format!("Started {slug}  {}", dim("it runs in the background; see `agentd sessions list`")));
                Ok(ExitCode::SUCCESS)
            }
            ScheduleCmd::Rm { slug, yes } => {
                match ask(*yes, &format!("Delete the scheduled task {slug}?"))? {
                    Consent::Yes => {}
                    Consent::No => return Ok(ExitCode::FAILURE),
                    Consent::NeedsFlag => {
                        eprintln!("Re-run with --yes to delete.");
                        return Ok(ExitCode::from(2));
                    }
                }
                client.delete(&task(slug, "")).await?;
                crate::ui::mark_line(&crate::ui::ok_mark(), &format!("Deleted {slug}"));
                Ok(ExitCode::SUCCESS)
            }
        }
    })
}

async fn list(client: &Client, as_json: bool) -> Result<ExitCode> {
    let body = client.get("/api/scheduler/tasks").await?;
    let tasks = body.get("tasks").and_then(Value::as_array).cloned().unwrap_or_default();
    if as_json {
        println!("{}", serde_json::to_string_pretty(&Value::Array(tasks))?);
        return Ok(ExitCode::SUCCESS);
    }
    if tasks.is_empty() {
        println!("\n  {}\n", dim("No scheduled tasks. Ask the agent to schedule one, or add one in the app."));
        return Ok(ExitCode::SUCCESS);
    }
    let mut table = Table::new();
    table.row(["SLUG", "STATUS", "SCHEDULE", "NEXT RUN", "NAME"].map(dim));
    for t in &tasks {
        let next = Some(text(t, "next_fire_at")).filter(|n| !n.is_empty()).map(when).unwrap_or_else(|| "-".into());
        table.row([text(t, "slug").to_string(), text(t, "status").to_string(), schedule(t), next, text(t, "name").to_string()]);
    }
    println!();
    table.print();
    println!();
    Ok(ExitCode::SUCCESS)
}

#[cfg(test)]
mod tests {
    use super::schedule;
    use serde_json::json;

    #[test]
    fn schedules_read_as_a_few_words() {
        assert_eq!(schedule(&json!({"schedule_type": "every", "every_seconds": 3600})), "every 1h 00m");
        assert_eq!(schedule(&json!({"schedule_type": "cron", "cron_expression": "0 9 * * 1-5", "timezone": "UTC"})), "cron 0 9 * * 1-5 (UTC)");
    }
}
