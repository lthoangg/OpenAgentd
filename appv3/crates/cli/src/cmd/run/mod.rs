//! `agentd run`: one agent turn in a workspace, streamed to stdout.
//!
//! When this install's server runs, the turn goes through it (`remote`), so
//! a session open in the app is never driven by two processes and the app
//! shows the run live. Otherwise the agent runs in this process (`local`).
//!
//! A turn that ends while the session waits for a background command does
//! not end the run: the command's report starts the next turn, as in the
//! app, and the run follows it (`next_turn`) until a turn ends with nothing
//! pending, or `--timeout` passes.
//!
//! `--output text` prints the lead agent's reply; `events` (`--json`) one
//! `{"event": …, "data": …}` line per stream event, starting with the
//! `session` event that carries the session id; `result` one JSON object at
//! the end.

mod follow;
mod input;
mod local;
mod remote;

use crate::cli::{RunArgs, RunOutput};
use crate::ui::coded;
use anyhow::{anyhow, bail, Context, Result};
use appv3_agent::agent::limits::OneShotLimits;
use appv3_agent::retry::format_duration;
use follow::{End, Follow, Step};
use futures::{Stream, StreamExt};
use input::Input;
use serde_json::Value;
use std::io::{IsTerminal, Write};
use std::path::PathBuf;
use std::pin::Pin;

/// The longest a run waits for a provider's usage limit to reset. Nobody
/// watches a one-shot run, and a script around it cannot tell a longer wait
/// from a hang.
const QUOTA_WAIT_LIMIT_SECONDS: f64 = 900.0;

/// How often a run whose turn ended looks for the session's next turn.
const NEXT_TURN_POLL: std::time::Duration = std::time::Duration::from_millis(100);

/// A turn's stream events as `(event, data)`.
type Events = Pin<Box<dyn Stream<Item = Result<(String, String)>>>>;

fn normalized(v: Option<&str>) -> Option<String> {
    v.map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

/// The error for a model whose provider could not be asked for its models
/// (`why`). On a system that trusts no certificate authority (a bare
/// container image such as `ubuntu:24.04`) every HTTPS request fails,
/// whatever the provider: the hint says what to install.
fn models_unavailable(provider: &str, model: &str, why: &str) -> anyhow::Error {
    let message = format!("could not get {provider}'s models ({why}), so {model:?} could not be checked");
    if rustls_native_certs::load_native_certs().certs.is_empty() {
        return crate::ui::hinted(message, "this system has no CA certificates, so HTTPS requests fail: install the ca-certificates package, or set SSL_CERT_FILE to a CA bundle");
    }
    anyhow!(message)
}

/// The error that ends the run when `status` (a `provider_status` event)
/// announces a wait for a usage limit longer than [`QUOTA_WAIT_LIMIT_SECONDS`].
fn quota_wait_error(status: &serde_json::Map<String, Value>) -> Option<String> {
    if status.get("status").and_then(Value::as_str) != Some("waiting_quota") {
        return None;
    }
    let wait = status.get("delay_seconds").and_then(Value::as_f64).filter(|w| *w > QUOTA_WAIT_LIMIT_SECONDS)?;
    let model = status.get("model").and_then(Value::as_str).unwrap_or("the model");
    Some(format!(
        "{model} is at its provider's usage limit, which resets in {}; a run waits at most {} for a reset",
        format_duration(wait),
        format_duration(QUOTA_WAIT_LIMIT_SECONDS)
    ))
}

/// `(workspace, session id)` for `--session`, `--continue`, or a new session.
async fn pick_session(pool: &appv3_db::DbPool, args: &RunArgs) -> Result<(String, String)> {
    use appv3_agent::manager;
    if let Some(id) = args.session.as_deref() {
        let s = appv3_db::get_session(pool, id).await?.ok_or_else(|| anyhow!("session not found: {id}"))?;
        let workspace = manager::validate_workspace(&s.workspace, true).map_err(|e| anyhow!(e))?;
        return Ok((workspace, appv3_db::codec::api_uuid(&s.id)));
    }
    let cwd = std::env::current_dir().context("read the current directory")?;
    let dir: PathBuf = match &args.cd {
        Some(d) if d.is_absolute() => d.clone(),
        Some(d) => cwd.join(d),
        None => cwd,
    };
    let workspace = manager::validate_workspace(&dir.display().to_string(), true).map_err(|e| anyhow!(e))?;
    let latest = if args.continue_session { appv3_db::get_latest_top_level_session(pool, &workspace).await? } else { None };
    let id = latest.map(|s| appv3_db::codec::api_uuid(&s.id)).unwrap_or_else(|| uuid::Uuid::now_v7().to_string());
    Ok((workspace, id))
}

async fn check_model(model: &str) -> Result<()> {
    if appv3_api::providers::is_registered_model_id(model) {
        return Ok(());
    }
    let provider = model.split(':').next().unwrap_or_default();
    let mut listed = appv3_api::providers::list_models_if_none(provider).await;
    if listed.is_err() {
        // Once more, after a pause: a list request times out now and then on
        // a loaded machine, and a throttled one needs a moment.
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        listed = appv3_api::providers::list_models_if_none(provider).await;
    }
    if !appv3_api::providers::is_registered_model_id(model) {
        if let Err(why) = listed {
            return Err(models_unavailable(provider, model, &why));
        }
        bail!("unknown model {model:?}; choose a model from the registry (`agentd models`)");
    }
    Ok(())
}

/// Where the turn runs.
enum Backend {
    Local(local::Local),
    Remote(remote::Remote),
}

impl Backend {
    async fn interrupt(&self, session_id: &str) {
        match self {
            Backend::Local(l) => l.interrupt(session_id).await,
            Backend::Remote(r) => r.interrupt(session_id).await,
        }
    }

    async fn delete(&self, session_id: &str) -> Result<()> {
        match self {
            Backend::Local(l) => l.delete(session_id).await,
            Backend::Remote(r) => r.delete(session_id).await,
        }
    }

    async fn attach(&self, session_id: &str) -> Result<Option<Events>> {
        match self {
            Backend::Local(l) => Ok(l.attach(session_id)),
            Backend::Remote(r) => r.attach(session_id).await,
        }
    }

    async fn owes_a_turn(&self, session_id: &str) -> Result<bool> {
        match self {
            Backend::Local(l) => Ok(l.owes_a_turn(session_id).await),
            Backend::Remote(r) => Ok(r.state(session_id).await?.1),
        }
    }

    async fn messages(&self, session_id: &str) -> Result<Vec<Value>> {
        match self {
            Backend::Local(l) => l.messages(session_id).await,
            Backend::Remote(r) => r.messages(session_id).await,
        }
    }

    /// Waits up to `most` for the session's next turn to start; a server's
    /// is looked for again after the full wait.
    async fn wait_for_turn(&self, session_id: &str, most: std::time::Duration) {
        match self {
            Backend::Local(l) => l.wait_for_turn(session_id, most).await,
            Backend::Remote(_) => tokio::time::sleep(most).await,
        }
    }
}

/// What the message sent: the session, its event stream, and the names
/// the lead agent's events carry.
struct Started {
    session_id: String,
    /// The id of the message the run sent.
    message_id: Option<String>,
    events: Events,
    lead: Vec<String>,
}

/// How following the events ended.
enum Ending {
    /// The stream ended (after `done`, or without it).
    Ended,
    /// [`Follow::on`] asked to stop the turn.
    Stop,
    TimedOut,
    Interrupted,
}

/// What a run finds after a turn ends.
enum Next {
    /// The session's next turn runs: its events.
    Turn(Events),
    /// Nothing will run the session again: the run is over.
    Idle,
    TimedOut,
    Interrupted,
}

/// After a turn ends, waits for the session's next one while the session
/// still owes one: a background command it waits for starts a turn with its
/// report when it ends, as in the app. A run ends only when a turn ends with
/// nothing pending.
async fn next_turn(backend: &Backend, session_id: &str, deadline: Option<tokio::time::Instant>) -> Result<Next> {
    loop {
        if let Some(events) = backend.attach(session_id).await? {
            return Ok(Next::Turn(events));
        }
        if !backend.owes_a_turn(session_id).await? {
            // A turn that started between the two reads still counts.
            return Ok(match backend.attach(session_id).await? {
                Some(events) => Next::Turn(events),
                None => Next::Idle,
            });
        }
        if deadline.is_some_and(|d| tokio::time::Instant::now() >= d) {
            return Ok(Next::TimedOut);
        }
        tokio::select! {
            () = backend.wait_for_turn(session_id, NEXT_TURN_POLL) => {}
            _ = tokio::signal::ctrl_c() => return Ok(Next::Interrupted),
        }
    }
}

async fn follow_events(f: &mut Follow, events: &mut Events, deadline: Option<tokio::time::Instant>) -> Result<Ending> {
    let mut out = std::io::stdout().lock();
    let sleep = async {
        match deadline {
            Some(d) => tokio::time::sleep_until(d).await,
            None => std::future::pending().await,
        }
    };
    tokio::pin!(sleep);
    loop {
        tokio::select! {
            ev = events.next() => match ev {
                None => return Ok(Ending::Ended),
                Some(Err(e)) => return Err(e),
                Some(Ok((event, data))) => match f.on(&mut out, &event, &data)? {
                    Step::Go => {}
                    Step::Stop => return Ok(Ending::Stop),
                    Step::Done => return Ok(Ending::Ended),
                },
            },
            () = &mut sleep => return Ok(Ending::TimedOut),
            _ = tokio::signal::ctrl_c() => return Ok(Ending::Interrupted),
        }
    }
}

async fn run_turn(args: &RunArgs, input: Input) -> Result<()> {
    let output = if args.json { RunOutput::Events } else { args.output };
    let model = normalized(args.model.as_deref());
    let thinking = normalized(args.thinking.as_deref());
    // The server's process would run the agent and never see this one's
    // options: refuse before anything else is done.
    let server = crate::client::Client::running().await;
    if server.is_some() && (args.time_limit.is_some() || args.final_check) {
        return Err(coded(2, "--time-limit and --final-check need a run with no server", Some("stop the server (`agentd server stop`) and run again")));
    }
    if let Some(m) = &model {
        check_model(m).await?;
    }
    // One line per startup phase: a run that hangs before its first event
    // shows in the app log where it stopped.
    tracing::info!("run_phase model_checked");
    appv3_api::startup::ensure_workspace_initialized()?;
    let pool = appv3_db::pool::create_pool(&appv3_core::settings().database_path).await?;
    let (workspace, session_id) = pick_session(&pool, args).await?;
    tracing::info!("run_phase database_ready session={session_id}");
    let deadline = args.timeout.map(|t| tokio::time::Instant::now() + t);

    let message =
        remote::Message { workspace: &workspace, session_id: &session_id, prompt: &input.prompt, files: &input.files, model: model.as_deref(), thinking: thinking.as_deref() };
    let limits = OneShotLimits::new(args.time_limit, args.final_check);
    let (backend, started) = match server {
        Some(client) => {
            let r = remote::Remote::new(client, workspace.clone());
            let started = r.start(&message).await?;
            (Backend::Remote(r), started)
        }
        None => {
            appv3_core::otel::setup("openagentd-cli", None);
            let mut l = local::Local::start(pool.clone(), &message, limits.clone()).await?;
            let started = l.started.take().expect("a local run starts once");
            (Backend::Local(l), started)
        }
    };
    // `seen`: the newest message the run has accounted for. Replies after it
    // that no followed turn shows (a turn that ran and ended between two
    // looks) are read from the history.
    let Started { session_id, message_id: mut seen, mut events, lead } = started;
    tracing::info!("run_phase turn_started backend={}", if matches!(backend, Backend::Local(_)) { "local" } else { "server" });
    let mut f = Follow::new(output, lead);
    f.final_check = args.final_check;
    f.limits = limits;
    if output == RunOutput::Events {
        let ev = appv3_agent::events::session(&session_id).to_wire();
        let mut out = std::io::stdout().lock();
        writeln!(out, "{}", follow::json_line(&ev.event, &ev.data))?;
        out.flush()?;
    }
    let mut ending = follow_events(&mut f, &mut events, deadline).await?;
    drop(events);
    if matches!(ending, Ending::Ended) {
        settle_if_unseen(&mut f, &backend, &session_id, deadline, args, output, &mut seen).await?;
        if f.saw_done && f.end.is_none() {
            f.account(&mut std::io::stdout().lock(), &backend.messages(&session_id).await?, &mut seen)?;
        }
    }
    while matches!(ending, Ending::Ended) && f.end.is_none() {
        ending = match next_turn(&backend, &session_id, deadline).await? {
            Next::Idle => {
                let unseen = remote::replies_since(&backend.messages(&session_id).await?, seen.as_deref());
                f.add_unseen(&mut std::io::stdout().lock(), &unseen)?;
                break;
            }
            Next::TimedOut => Ending::TimedOut,
            Next::Interrupted => Ending::Interrupted,
            Next::Turn(mut events) => {
                f.next_turn();
                let ending = follow_events(&mut f, &mut events, deadline).await?;
                drop(events);
                if f.saw_done {
                    f.account(&mut std::io::stdout().lock(), &backend.messages(&session_id).await?, &mut seen)?;
                }
                ending
            }
        };
    }
    let mut interrupted = false;
    match ending {
        Ending::Ended => {}
        Ending::Stop => backend.interrupt(&session_id).await,
        Ending::TimedOut => {
            backend.interrupt(&session_id).await;
            f.end = Some(timed_out(args));
        }
        Ending::Interrupted => {
            backend.interrupt(&session_id).await;
            interrupted = true;
        }
    }
    let res = finish(args, output, &f, &backend, &session_id, interrupted).await;
    if let Backend::Local(l) = &backend {
        l.close().await;
    }
    res
}

fn timed_out(args: &RunArgs) -> End {
    End::Limit(format!("the run took longer than --timeout {}", format_duration(args.timeout.unwrap_or_default().as_secs_f64())))
}

/// Through a server, a turn that ended before the stream attached (or whose
/// stream broke off) is read from the history: every reply since the run's
/// message, of which text output prints what it has not printed yet.
async fn settle_if_unseen(
    f: &mut Follow,
    backend: &Backend,
    session_id: &str,
    deadline: Option<tokio::time::Instant>,
    args: &RunArgs,
    output: RunOutput,
    seen: &mut Option<String>,
) -> Result<()> {
    let Backend::Remote(r) = backend else { return Ok(()) };
    if f.saw_done || f.end.is_some() {
        return Ok(());
    }
    match r.settle(session_id, deadline).await? {
        Some((reply, newest)) => {
            if output == RunOutput::Text {
                print!("{}", reply.strip_prefix(f.reply.as_str()).unwrap_or(&reply));
            }
            f.reply = reply;
            *seen = newest.or(seen.take());
        }
        None => {
            backend.interrupt(session_id).await;
            f.end = Some(timed_out(args));
        }
    }
    Ok(())
}

async fn finish(args: &RunArgs, output: RunOutput, f: &Follow, backend: &Backend, session_id: &str, interrupted: bool) -> Result<()> {
    if output == RunOutput::Events {
        f.print_notes(&mut std::io::stdout().lock())?;
    }
    if output == RunOutput::Text && !f.reply.is_empty() {
        println!();
    }
    if let Some(path) = &args.output_file {
        std::fs::write(path, f.answer()).with_context(|| format!("write the reply to {}", path.display()))?;
    }
    if output == RunOutput::Result {
        println!("{}", f.result(session_id));
    }
    let _ = std::io::stdout().flush();
    if interrupted {
        return Err(coded(130, "stopped (Ctrl-C)", None));
    }
    let clean = f.end.is_none();
    if clean && args.ephemeral {
        backend.delete(session_id).await.context("delete the session (--ephemeral)")?;
    } else if output != RunOutput::Events && std::io::stderr().is_terminal() {
        eprintln!();
        eprintln!("{}", footer(session_id, crate::ui::color_allowed_on_stderr()));
    }
    match &f.end {
        None => Ok(()),
        Some(e @ End::NotConfigured(_)) => {
            Err(coded(e.code(), e.message(), Some("connect a model provider in the app (Settings → Model providers), or import keys with `agentd credentials import <.env>`")))
        }
        Some(e) => Err(coded(e.code(), e.message(), None)),
    }
}

/// The dim line under a reply: the session, and how to continue it.
fn footer(session_id: &str, color: bool) -> String {
    let text = format!("session {session_id}  ·  continue: agentd run --session {session_id} \"…\"");
    if color {
        format!("\x1b[2m{text}\x1b[0m")
    } else {
        text
    }
}

pub fn run(args: &RunArgs) -> Result<()> {
    appv3_core::env::init_env();
    appv3_core::env::load_config_env(&appv3_core::settings().config_dir);
    appv3_core::credentials::enable_shared_cooldowns();
    crate::logging::setup("ERROR", "DEBUG", true);
    let input = Input::gather(args)?;
    // The agent's commands inherit this: see `AGENT_MARKER_ENV`.
    appv3_core::auth::mark_agent_process();
    appv3_agent::agent::mark_one_shot_run();
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build()?;
    let res = rt.block_on(run_turn(args, input));
    // Remote runs never initialized a writer in this process. Local runs
    // must drain it even when startup, following or the turn itself failed.
    appv3_core::otel::shutdown();
    rt.shutdown_background();
    res
}

#[cfg(test)]
mod tests {
    use super::{footer, quota_wait_error};
    use serde_json::json;

    #[test]
    fn only_a_long_wait_for_a_usage_limit_ends_the_run() {
        let status = |status: &str, delay: f64| json!({"status": status, "model": "acme:big", "delay_seconds": delay}).as_object().unwrap().clone();
        assert_eq!(quota_wait_error(&status("retrying", 4000.0)), None);
        assert_eq!(quota_wait_error(&status("waiting_quota", 122.0)), None, "a reset two minutes away is waited out");
        let error = quota_wait_error(&status("waiting_quota", 11_879.0)).unwrap();
        assert_eq!(error, "acme:big is at its provider's usage limit, which resets in 3h 17m; a run waits at most 15m for a reset");
    }

    #[test]
    fn the_footer_says_how_to_continue() {
        assert_eq!(footer("abc", false), "session abc  ·  continue: agentd run --session abc \"…\"");
        assert!(footer("abc", true).starts_with("\x1b[2m"));
    }
}
