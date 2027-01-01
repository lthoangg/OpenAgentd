//! The agent's `schedule` tool: parses and checks the model's arguments,
//! drives [`TaskScheduler`] and words its replies for the model.

use super::{cron, local_timezone, pydantic_error_text, scheduler, task_session, validate_cron, TaskCreate, TaskScheduler, TaskUpdate};
use appv3_db::{codec, ScheduledTask};
use appv3_tools::{Tool, ToolContext, ToolOutput, ToolResult};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde_json::{Map, Value};
use std::sync::Arc;

/// Python `str(datetime)` for an aware UTC datetime stored in DB form.
fn py_str_dt(raw: &Option<String>) -> Option<String> {
    raw.as_deref().and_then(codec::parse_dt).map(|d| codec::py_isoformat(&d).replacen('T', " ", 1))
}

fn fmt_task(t: &ScheduledTask) -> String {
    let schedule = match t.schedule_type.as_str() {
        "at" => py_str_dt(&t.at_datetime).map(|d| format!("at {d}")).unwrap_or_else(|| "at ?".into()),
        "every" => t.every_seconds.filter(|s| *s != 0).map(|s| format!("every {s}s")).unwrap_or_else(|| "every ?".into()),
        "cron" => t.cron_expression.clone().filter(|c| !c.is_empty()).map(|c| format!("cron '{c}' ({})", t.timezone)).unwrap_or_else(|| "cron ?".into()),
        _ => String::new(),
    };
    let target = if t.workspace.is_empty() { "coding workspace".to_string() } else { format!("workspace={}", t.workspace) };
    let mut parts = vec![
        format!("slug={}", t.slug),
        format!("name={}", t.name),
        target,
        format!("schedule={schedule}"),
        format!("status={}/{}", if t.enabled { "enabled" } else { "paused" }, t.status),
        format!("runs={}{}", t.run_count, t.max_runs.map(|m| format!("/{m}")).unwrap_or_default()),
    ];
    if let Some(n) = py_str_dt(&t.next_fire_at) {
        parts.push(format!("next={n}"));
    }
    format!("  {}", parts.join(" | "))
}

fn lax_int(v: &Value) -> Result<i64, &'static str> {
    match v {
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Ok(i)
            } else if let Some(f) = n.as_f64() {
                if f.fract() == 0.0 {
                    Ok(f as i64)
                } else {
                    Err("Input should be a valid integer, got a number with a fractional part")
                }
            } else {
                Err("Input should be a valid integer")
            }
        }
        Value::String(s) => s.trim().parse::<i64>().map_err(|_| "Input should be a valid integer, unable to parse string as an integer"),
        Value::Bool(b) => Ok(*b as i64),
        _ => Err("Input should be a valid integer"),
    }
}

/// Python `datetime.fromisoformat` (3.11+) → `(naive, offset_seconds)`.
fn py_fromisoformat(s: &str) -> Result<(chrono::NaiveDateTime, Option<i32>), String> {
    let err = || format!("Invalid isoformat string: {}", appv3_tools::py_repr_str(s));
    let t = s.trim();
    let (body, off) = if let Some(b) = t.strip_suffix('Z').or_else(|| t.strip_suffix('z')) {
        (b.to_string(), Some(0))
    } else if let Some(i) = t.rfind(['+', '-']).filter(|i| *i > 10) {
        let (b, o) = t.split_at(i);
        let sign = if o.starts_with('-') { -1 } else { 1 };
        let digits: String = o[1..].chars().filter(|c| c.is_ascii_digit()).collect();
        let (h, m) = match digits.len() {
            2 => (digits[..2].parse::<i32>().map_err(|_| err())?, 0),
            4 | 6 => (digits[..2].parse::<i32>().map_err(|_| err())?, digits[2..4].parse::<i32>().map_err(|_| err())?),
            _ => return Err(err()),
        };
        (b.to_string(), Some(sign * (h * 3600 + m * 60)))
    } else {
        (t.to_string(), None)
    };
    let fmts = ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%d %H:%M:%S%.f", "%Y-%m-%dT%H:%M", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H", "%Y%m%dT%H%M%S"];
    for f in fmts {
        if let Ok(n) = chrono::NaiveDateTime::parse_from_str(&body, f) {
            return Ok((n, off));
        }
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(&body, "%Y-%m-%d") {
        return Ok((d.and_hms_opt(0, 0, 0).unwrap(), off));
    }
    Err(err())
}

pub struct ScheduleTaskTool;

/// The chat session that made this tool call, if any.
fn caller_session(ctx: &ToolContext) -> Option<String> {
    ctx.metadata.lock().unwrap().get("session_id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from)
}

/// `session_id='current'` → the calling chat session.
fn resolve_current_session(ctx: &ToolContext, session_id: Option<String>) -> Result<Option<String>, String> {
    if session_id.as_deref() != Some("current") {
        return Ok(session_id);
    }
    caller_session(ctx).map(Some).ok_or_else(|| "Error: session_id='current' is unavailable outside an active chat session.".to_string())
}

/// Parse an ISO-8601 `at_datetime`; naive values are read in `timezone`.
fn parse_at_datetime(at: Option<&str>, timezone: &str) -> Result<Option<DateTime<Utc>>, String> {
    let Some(a) = at.filter(|a| !a.is_empty()) else {
        return Ok(None);
    };
    let (naive, off) = py_fromisoformat(a).map_err(|e| format!("Error: invalid at_datetime '{a}': {e}"))?;
    Ok(Some(match off {
        Some(o) => chrono::FixedOffset::east_opt(o).and_then(|fo| naive.and_local_timezone(fo).single()).map(|d| d.with_timezone(&Utc)).unwrap_or_else(|| naive.and_utc()),
        None => {
            let Some(tz) = cron::parse_tz(timezone) else {
                return Err(format!("Error: unknown timezone '{timezone}'."));
            };
            naive.and_local_timezone(tz).earliest().map(|d| d.with_timezone(&Utc)).unwrap_or_else(|| naive.and_utc())
        }
    }))
}

/// The `update` fields as the model sent them; `None` means "leave as is".
struct UpdateArgs {
    schedule_type: Option<String>,
    at_datetime: Option<String>,
    every_seconds: Option<i64>,
    cron_expression: Option<String>,
    timezone: Option<String>,
    prompt: Option<String>,
    session_id: Option<String>,
    max_runs: Option<i64>,
    enabled: Option<bool>,
}

/// `action='update'`: change only the given fields of an existing task.
async fn update_task(s: &Arc<TaskScheduler>, ctx: &ToolContext, existing: &ScheduledTask, a: UpdateArgs) -> ToolResult {
    let fail = |m: String| Ok(ToolOutput::failed(m));
    if let Some(tz) = a.timezone.as_deref().filter(|tz| cron::parse_tz(tz).is_none()) {
        return fail(format!("Error: unknown timezone '{tz}'."));
    }
    let session_id = match resolve_current_session(ctx, a.session_id) {
        Ok(sid) => sid,
        Err(msg) => return fail(msg),
    };
    // Naive `at_datetime` values are read in the new timezone, else the task's own.
    let tz_for_at = a.timezone.clone().unwrap_or_else(|| existing.timezone.clone());
    let at_dt = match parse_at_datetime(a.at_datetime.as_deref(), &tz_for_at) {
        Ok(d) => d,
        Err(msg) => return fail(msg),
    };
    // Restating the current type is not a switch: keep the other schedule fields.
    let schedule_type = a.schedule_type.filter(|t| *t != existing.schedule_type);
    if schedule_type.is_none() {
        let ty = existing.schedule_type.as_str();
        let stray = [("at_datetime", "at", at_dt.is_some()), ("every_seconds", "every", a.every_seconds.is_some()), ("cron_expression", "cron", a.cron_expression.is_some())]
            .into_iter()
            .find(|(_, t, given)| *given && *t != ty);
        if let Some((field, _, _)) = stray {
            return fail(format!("Error: {field} does not apply to this task's schedule_type='{ty}'. To switch types, also set schedule_type and its field."));
        }
        if let Some(c) = a.cron_expression.as_deref().filter(|c| !validate_cron(c)) {
            return fail(format!("Error: invalid task configuration — Invalid cron expression: '{c}'"));
        }
    }
    let mut body = TaskUpdate {
        schedule_type,
        at_datetime: at_dt,
        every_seconds: a.every_seconds,
        cron_expression: a.cron_expression,
        timezone: a.timezone,
        prompt: a.prompt,
        session_id,
        max_runs: a.max_runs,
        max_runs_set: a.max_runs.is_some(),
        enabled: a.enabled,
        ..Default::default()
    };
    if let Err(e) = body.validate() {
        return fail(format!("Error: invalid task configuration — {}", pydantic_error_text("ScheduledTaskUpdate", &e)));
    }
    let updated = match s.apply_update(&existing.slug, body).await {
        Ok(t) => t,
        Err(e) => return fail(format!("Error: failed to update task — {e}")),
    };
    tracing::info!("schedule_tool_update slug={} schedule_type={} next_fire={:?}", updated.slug, updated.schedule_type, updated.next_fire_at);
    Ok(ToolOutput::text(format!("Task '{}' updated.\n{}", updated.name, fmt_task(&updated))))
}

#[async_trait]
impl Tool for ScheduleTaskTool {
    fn name(&self) -> &str {
        "schedule"
    }
    async fn run(&self, ctx: &ToolContext, args: Value) -> ToolResult {
        let o: Map<String, Value> = args.as_object().cloned().unwrap_or_default();
        let mut errs: Vec<String> = vec![];
        let action = match o.get("action") {
            None => {
                errs.push("action: Field required".into());
                String::new()
            }
            Some(Value::String(s)) if ["create", "list", "pause", "resume", "delete", "update", "trigger"].contains(&s.as_str()) => s.clone(),
            Some(_) => {
                errs.push("action: Input should be 'create', 'list', 'pause', 'resume', 'delete', 'update' or 'trigger'".into());
                String::new()
            }
        };
        // Blank strings count as unset: strict-schema models send `""` for
        // every field they do not use.
        let opt_s = |errs: &mut Vec<String>, k: &str, v: Option<&Value>| -> Option<String> {
            match v {
                None | Some(Value::Null) => None,
                Some(Value::String(s)) if s.trim().is_empty() => None,
                Some(Value::String(s)) => Some(s.clone()),
                Some(_) => {
                    errs.push(format!("{k}: Input should be a valid string"));
                    None
                }
            }
        };
        let name = opt_s(&mut errs, "name", o.get("name"));
        let schedule_type = match o.get("schedule_type") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) if s.trim().is_empty() => None,
            Some(Value::String(s)) if ["at", "every", "cron"].contains(&s.as_str()) => Some(s.clone()),
            Some(_) => {
                errs.push("schedule_type: Input should be 'at', 'every' or 'cron'".into());
                None
            }
        };
        let at_datetime = opt_s(&mut errs, "at_datetime", o.get("at_datetime"));
        let mut int_field = |k: &str| -> Option<i64> {
            match o.get(k) {
                None | Some(Value::Null) => None,
                Some(v) => match lax_int(v) {
                    Ok(i) if i > 0 => Some(i),
                    Ok(_) => {
                        errs.push(format!("{k}: Input should be greater than 0"));
                        None
                    }
                    Err(m) => {
                        errs.push(format!("{k}: {m}"));
                        None
                    }
                },
            }
        };
        let every_seconds = int_field("every_seconds");
        let max_runs = int_field("max_runs");
        let cron_expression = opt_s(&mut errs, "cron_expression", o.get("cron_expression"));
        let timezone_arg = match o.get("timezone") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) if s.trim().is_empty() => None,
            Some(Value::String(s)) => Some(s.clone()),
            Some(_) => {
                errs.push("timezone: Input should be a valid string".into());
                None
            }
        };
        let prompt = opt_s(&mut errs, "prompt", o.get("prompt"));
        let session_id = opt_s(&mut errs, "session_id", o.get("session_id"));
        let enabled = match o.get("enabled") {
            None | Some(Value::Null) => None,
            Some(v) => match appv3_tools::args::coerce_bool(v) {
                Some(b) => Some(b),
                None => {
                    errs.push("enabled: Input should be a valid boolean".into());
                    None
                }
            },
        };
        let slug = opt_s(&mut errs, "slug", o.get("slug").or_else(|| o.get("task_slug")));
        if errs.is_empty() {
            let ve = |m: String| format!("Value error, {m}");
            if ["pause", "resume", "delete", "update", "trigger"].contains(&action.as_str()) {
                if slug.as_deref().unwrap_or("").is_empty() {
                    errs.push(ve(format!("slug is required for action='{action}'")));
                } else if action == "update" {
                    let changes = schedule_type.is_some()
                        || at_datetime.is_some()
                        || every_seconds.is_some()
                        || cron_expression.is_some()
                        || timezone_arg.is_some()
                        || prompt.is_some()
                        || session_id.is_some()
                        || max_runs.is_some()
                        || enabled.is_some();
                    if name.is_some() {
                        errs.push(ve("name cannot be changed; delete the task and create a new one to rename it".into()));
                    } else if !changes {
                        errs.push(ve("at least one field to change is required for action='update'".into()));
                    }
                }
            } else if action == "create" {
                if name.as_deref().unwrap_or("").is_empty() {
                    errs.push(ve("name is required for action='create'".into()));
                } else if schedule_type.is_none() {
                    errs.push(ve("schedule_type is required for action='create'".into()));
                } else if prompt.as_deref().unwrap_or("").is_empty() {
                    errs.push(ve("prompt is required for action='create'".into()));
                } else {
                    let st = schedule_type.as_deref().unwrap();
                    let m = match st {
                        "at" if at_datetime.as_deref().unwrap_or("").is_empty() => Some("at_datetime is required for schedule_type='at'"),
                        "at" if every_seconds.is_some() || cron_expression.is_some() => Some("Only at_datetime may be set for schedule_type='at'"),
                        "every" if every_seconds.is_none() => Some("every_seconds is required for schedule_type='every'"),
                        "every" if at_datetime.is_some() || cron_expression.is_some() => Some("Only every_seconds may be set for schedule_type='every'"),
                        "cron" if cron_expression.as_deref().unwrap_or("").is_empty() => Some("cron_expression is required for schedule_type='cron'"),
                        "cron" if at_datetime.is_some() || every_seconds.is_some() => Some("Only cron_expression may be set for schedule_type='cron'"),
                        _ => None,
                    };
                    if let Some(m) = m {
                        errs.push(ve(m.into()));
                    }
                }
            }
        }
        if !errs.is_empty() {
            return Err(crate::tools::invalid_args("schedule", &errs));
        }
        // Tasks store their workspace resolved; compare with the same form.
        let ws = ctx.workspace.clone().unwrap_or_default();
        let ws = if ws.is_empty() { ws } else { crate::manager::validate_workspace(&ws, false).unwrap_or(ws) };
        let s = scheduler();
        let in_scope = |t: &ScheduledTask| t.workspace == ws;
        let exec = appv3_tools::ToolError::exec;
        if action == "list" {
            let tasks: Vec<ScheduledTask> = s.list_tasks().await.map_err(exec)?.into_iter().filter(|t| in_scope(t)).collect();
            if tasks.is_empty() {
                return Ok(ToolOutput::text("No scheduled tasks."));
            }
            let mut lines = vec![format!("Scheduled tasks ({}):", tasks.len())];
            lines.extend(tasks.iter().map(fmt_task));
            return Ok(ToolOutput::text(lines.join("\n")));
        }
        if action != "create" {
            let slug = slug.unwrap_or_default();
            let existing = s.get_task(&slug).await.map_err(exec)?;
            let Some(existing) = existing.filter(|t| in_scope(t)) else {
                return Ok(ToolOutput::failed(format!("Error: no task with slug '{slug}'.")));
            };
            if action == "update" {
                return update_task(
                    &s,
                    ctx,
                    &existing,
                    UpdateArgs { schedule_type, at_datetime, every_seconds, cron_expression, timezone: timezone_arg, prompt, session_id, max_runs, enabled },
                )
                .await;
            }
            let text = match action.as_str() {
                "pause" => {
                    let t = s.pause(&slug).await.map_err(exec)?;
                    format!("Task '{}' paused.", t.name)
                }
                "resume" => {
                    let t = s.resume(&slug).await.map_err(exec)?;
                    format!("Task '{}' resumed. Next fire: {}", t.name, py_str_dt(&t.next_fire_at).unwrap_or_else(|| "None".into()))
                }
                "delete" => {
                    s.remove(&slug).await.map_err(exec)?;
                    format!("Task '{}' deleted.", existing.name)
                }
                _ => {
                    let session = task_session(&existing);
                    if session.is_some() && session == caller_session(ctx) {
                        // The run would land in this session while this turn
                        // holds it, and be skipped: start nothing, say so.
                        let next = py_str_dt(&existing.next_fire_at).unwrap_or_else(|| "none".into());
                        let name = &existing.name;
                        format!("Task '{name}' not run now: it runs in this session, which is busy with your turn, so its next run is at {next}. Do this iteration yourself now.")
                    } else {
                        s.trigger(&slug).await.map_err(exec)?;
                        if session.is_none() {
                            format!("Task '{}' triggered: it runs now in a new session unless its previous run is still going, which moves it to its next run.", existing.name)
                        } else {
                            format!("Task '{}' triggered: it runs now unless its session is busy, which moves it to its next run.", existing.name)
                        }
                    }
                }
            };
            return Ok(ToolOutput::text(text));
        }
        // ── create ──
        let timezone = timezone_arg.unwrap_or_else(local_timezone);
        let session_id = match resolve_current_session(ctx, session_id) {
            Ok(s) => s,
            Err(msg) => return Ok(ToolOutput::failed(msg)),
        };
        let at_dt = match parse_at_datetime(at_datetime.as_deref(), &timezone) {
            Ok(d) => d,
            Err(msg) => return Ok(ToolOutput::failed(msg)),
        };
        let mut body = TaskCreate {
            name: name.unwrap_or_default(),
            slug,
            workspace: ws,
            schedule_type: schedule_type.unwrap_or_default(),
            at_datetime: at_dt,
            every_seconds,
            cron_expression,
            timezone,
            prompt: prompt.unwrap_or_default(),
            session_id,
            max_runs,
            enabled: enabled.unwrap_or(true),
        };
        if let Err(e) = body.validate() {
            return Ok(ToolOutput::failed(format!("Error: invalid task configuration — {}", pydantic_error_text("ScheduledTaskCreate", &e))));
        }
        let created = match s.create(body).await {
            Ok(c) => c,
            Err(e) => return Ok(ToolOutput::failed(format!("Error: failed to create task — {e}"))),
        };
        tracing::info!("schedule_tool_create name={} workspace={} schedule_type={} next_fire={:?}", created.name, created.workspace, created.schedule_type, created.next_fire_at);
        let mut out = format!(
            "Scheduled task created.\n  id          : {}\n  slug        : {}\n  name        : {}\n  workspace   : {}\n  schedule    : {}\n  next fire   : {}\n",
            codec::api_uuid(&created.id),
            created.slug,
            created.name,
            created.workspace,
            created.schedule_type,
            py_str_dt(&created.next_fire_at).unwrap_or_else(|| "None".into())
        );
        out.push_str(&format!("  timezone    : {}\n", created.timezone));
        if let Some(m) = created.max_runs.filter(|m| *m != 0) {
            out.push_str(&format!("  max runs    : {m}\n"));
        }
        out.push_str(&format!("  prompt      : {}", appv3_tools::py_repr_str(&created.prompt)));
        Ok(ToolOutput::text(out))
    }
}

#[cfg(test)]
mod tests;
