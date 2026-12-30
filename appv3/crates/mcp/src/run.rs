//! A runner's life: connect to the server, serve until its connection ends or
//! a stop is asked for, and connect again after a failure worth retrying.

use crate::client::McpError;
use crate::config::ServerConfig;
use crate::state::RunnerEvent;
use crate::tool::{McpTool, SessionProvider};
use crate::{
    close_session, connect, is_http_auth_failure, is_oauth_registration_failure, oauth_credentials_required_message, open_session, sessions, unresolved_client_id, wait_stopping,
};
use crate::{RunError, Runner, RunnerState};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// A server that loses its connection after it was ready is started again, up
/// to this many times in a row, then the runner fails.
const MAX_RECONNECTS: u32 = 5;
/// A connection that held this long was a good one: the count of tries starts over.
const STABLE_FOR: Duration = Duration::from_secs(60);
/// The wait before the first new try; each next one doubles it, up to 30 times it.
const RECONNECT_UNIT: Duration = if cfg!(test) { Duration::from_millis(10) } else { Duration::from_secs(1) };

/// The wait between tries once the quick ones have not reached the server.
const SLOW_RETRY: Duration = if cfg!(test) { Duration::from_millis(50) } else { Duration::from_secs(60) };
/// What a server in that state shows, in the lists and to the agent.
const UNREACHABLE: &str = "Can't reach the server. Trying again every minute.";

/// The wait before reconnect try `tries` (1 is the first).
fn reconnect_delay(tries: u32) -> Duration {
    (RECONNECT_UNIT * 2u32.saturating_pow(tries - 1)).min(RECONNECT_UNIT * 30)
}

/// How one stretch of a runner's life ended.
enum Served {
    /// A stop was asked for, and the client is closed.
    Stopped,
    /// The server was ready for `held`, then its connection ended.
    Lost { held: Duration },
}

/// What a failed connection means for the runner.
enum Verdict {
    NeedsAuth(String),
    /// `retry`: trying again can help.
    /// `unreachable`: a valid remote server was not reached or did not answer
    /// in time, so even a first start is worth another try, for as long as it
    /// takes; a missing command, a bad config or an error answer is not.
    Failed {
        message: String,
        retry: bool,
        unreachable: bool,
    },
}

/// Whether the failure is a valid http(s) remote that was not reached or did
/// not answer in time.
fn is_unreachable(cfg: &ServerConfig, e: &McpError) -> bool {
    let ServerConfig::Http { url, .. } = cfg else { return false };
    let remote = url::Url::parse(url).map(|u| matches!(u.scheme(), "http" | "https")).unwrap_or(false);
    remote && (matches!(e, McpError::Transport("ConnectError" | "ReadTimeout", _)) || matches!(e, McpError::Deadline(..)))
}

fn judge(name: &str, cfg: &ServerConfig, err: RunError) -> Verdict {
    let e = match err {
        RunError::AuthRequired(m) => {
            tracing::warn!("mcp_server_auth_required name={} transport={} err={}", name, cfg.transport(), m);
            return Verdict::NeedsAuth(m);
        }
        RunError::Failed(e) => e,
    };
    if e.type_name() == "OAuthRequiredError" {
        tracing::warn!("mcp_server_auth_required name={} transport={} err={}", name, cfg.transport(), e);
        return Verdict::NeedsAuth(e.to_string());
    }
    // Only a server with its own Authorization header gets here on a 401: the others sign in.
    // Signing in would not help it, so it is an error, not `auth_required`.
    if matches!(cfg, ServerConfig::Http { .. }) && !cfg.signs_in_with_oauth() && is_http_auth_failure(&e.to_string()) {
        let message = format!("MCP server '{name}' did not accept its Authorization header ({e}). Update the header in Settings -> MCP.");
        return Verdict::Failed { message, retry: false, unreachable: false };
    }
    if is_oauth_registration_failure(&e) || unresolved_client_id(cfg) {
        let m = oauth_credentials_required_message(name);
        tracing::warn!("mcp_server_auth_required name={} transport={} err={}", name, cfg.transport(), m);
        return Verdict::NeedsAuth(m);
    }
    Verdict::Failed { message: e.formatted(), retry: true, unreachable: is_unreachable(cfg, &e) }
}

/// Runs a server for as long as the runner lives: the first start ends in
/// ready, auth required or error; a ready server that loses its connection is
/// started again with a growing wait, up to [`MAX_RECONNECTS`] tries in a row.
/// A remote server those tries do not reach is tried every [`SLOW_RETRY`]
/// until it answers, whatever it answers.
pub(crate) async fn run_server(name: String, cfg: ServerConfig, runner: Arc<Runner>, kept: Arc<sessions::SessionStore>) {
    // Reconnect tries since the last stable connection; `lost_once`: a
    // connection was lost, so a failed start is a failed try, not a first start.
    let mut tries = 0u32;
    let mut lost_once = false;
    loop {
        let slow = runner.state() == RunnerState::Unreachable;
        let (error, retry, unreachable) = match serve(&name, &cfg, &runner, &kept, slow).await {
            Ok(Served::Stopped) => {
                runner.settle(RunnerEvent::Finished, None);
                return;
            }
            Ok(Served::Lost { held }) => {
                if held >= STABLE_FOR {
                    tries = 0;
                }
                lost_once = true;
                ("The connection to the server closed.".to_string(), true, false)
            }
            Err(e) => match judge(&name, &cfg, e) {
                Verdict::NeedsAuth(m) => {
                    runner.settle(RunnerEvent::NeedsAuth, Some(m));
                    return;
                }
                // A server that answers a slow try with an error was reached: that is final.
                Verdict::Failed { message, retry, unreachable } => (message, retry && ((lost_once && !slow) || unreachable), unreachable),
            },
        };
        tries += 1;
        let wait = if unreachable && (slow || tries > MAX_RECONNECTS) {
            if slow {
                tracing::debug!("mcp_server_still_unreachable name={} transport={} err={}", name, cfg.transport(), error);
            } else {
                tracing::warn!("mcp_server_unreachable name={} transport={} retry_s={} err={}", name, cfg.transport(), SLOW_RETRY.as_secs(), error);
                if !runner.settle(RunnerEvent::Unreachable, Some(format!("{UNREACHABLE}\n{error}"))) {
                    return finish_stop(&runner).await;
                }
            }
            // Once it is back, a new loss gets its quick tries again.
            tries = 0;
            SLOW_RETRY
        } else if !retry || tries > MAX_RECONNECTS {
            let message = if lost_once && retry { format!("{error} It did not come back after {MAX_RECONNECTS} tries.") } else { error };
            // The failure is final here: a retry that follows is logged as `mcp_server_reconnecting`.
            tracing::error!("mcp_server_failed name={} transport={} err={}", name, cfg.transport(), message);
            // After a stop got there first this is refused, and the stop ends the runner.
            if !runner.settle(RunnerEvent::Failed, Some(message)) {
                finish_stop(&runner).await;
            }
            return;
        } else {
            tracing::warn!("mcp_server_reconnecting name={} transport={} try={} err={}", name, cfg.transport(), tries, error);
            // A ready server goes back to `starting`; a start already being
            // retried (a lost connection, or a first start worth trying again)
            // is there already. A stop that got there first ends the runner.
            let reconnecting = match runner.state() {
                RunnerState::Ready => runner.lose(format!("{error} Reconnecting.")),
                RunnerState::Starting => true,
                _ => false,
            };
            if !reconnecting {
                return finish_stop(&runner).await;
            }
            reconnect_delay(tries)
        };
        let stopping = runner.state.subscribe();
        tokio::select! {
            _ = tokio::time::sleep(wait) => {}
            _ = wait_stopping(stopping) => {
                runner.settle(RunnerEvent::Finished, None);
                return;
            }
        }
    }
}

/// Ends a runner whose move was refused because a stop got there first.
async fn finish_stop(runner: &Runner) {
    wait_stopping(runner.state.subscribe()).await;
    runner.settle(RunnerEvent::Finished, None);
}

/// One connection of a runner: connect, list the tools, become ready, then
/// wait for a stop or for the connection to end. The handshake of a `slow` try
/// leaves no trace spans.
async fn serve(name: &str, cfg: &ServerConfig, runner: &Arc<Runner>, kept: &Arc<sessions::SessionStore>, slow: bool) -> Result<Served, RunError> {
    let keep = || runner.state().keeps_session();
    let client = Arc::new(connect(name, runner.plugin.as_deref(), cfg).await?);
    client.set_untraced(slow);
    let setup = open_session(&client, name, cfg, kept);
    let stopping = runner.state.subscribe();
    let defs = tokio::select! {
        r = setup => match r {
            Ok(d) => d,
            Err(e) => {
                match e {
                    McpError::Rpc(_) | McpError::Session(..) | McpError::Deadline(..) => client.close().await,
                    McpError::Transport(..) => client.abort().await,
                }
                return Err(e.into());
            }
        },
        _ = wait_stopping(stopping.clone()) => {
            close_session(&client, name, keep(), kept).await;
            return Ok(Served::Stopped);
        }
    };
    client.set_untraced(false);
    let weak: std::sync::Weak<dyn SessionProvider> = Arc::downgrade(&(runner.clone() as Arc<dyn SessionProvider>));
    let display = runner.display_name().to_string();
    let tools: Vec<Arc<McpTool>> = defs.into_iter().map(|d| Arc::new(McpTool::new(&display, d, weak.clone()).on_runner(name))).collect();
    let count = tools.len();
    if !runner.become_ready(client.clone(), tools) {
        close_session(&client, name, keep(), kept).await;
        return Ok(Served::Stopped);
    }
    let ready_at = Instant::now();
    tracing::info!("mcp_server_ready name={} transport={} tools={}", name, cfg.transport(), count);
    tokio::select! {
        _ = wait_stopping(stopping) => {}
        _ = client.lost() => {
            tracing::warn!("mcp_server_lost name={} transport={}", name, cfg.transport());
            client.abort().await;
            return Ok(Served::Lost { held: ready_at.elapsed() });
        }
    }
    *runner.client.lock().unwrap() = None;
    tracing::info!("mcp_server_stopping name={}", name);
    close_session(&client, name, keep(), kept).await;
    Ok(Served::Stopped)
}

#[cfg(test)]
mod tests;
