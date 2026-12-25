//! The lifecycles of an MCP runner and of the manager that owns them
//! (`appv3/AGENTS.md` → State machines).

use appv3_core::machine::Machine;

/// A server's state as the API, SSE, the agent's tools and the CLI read it
/// (`ServerStatus.state`). Callers match on it, not on its string.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServerState {
    Stopped,
    Starting,
    Ready,
    Error,
    AuthRequired,
    NeedsApproval,
}

impl ServerState {
    /// The wire string (`mcp_server_status` events, `GET /api/mcp/servers`).
    pub fn as_str(self) -> &'static str {
        match self {
            ServerState::Stopped => "stopped",
            ServerState::Starting => "starting",
            ServerState::Ready => "ready",
            ServerState::Error => "error",
            ServerState::AuthRequired => "auth_required",
            ServerState::NeedsApproval => "needs_approval",
        }
    }
}

impl std::fmt::Display for ServerState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Lifecycle of one runner (a restart replaces the runner). `Starting` and
/// `Stopping` are the unsettled states: the others end the start attempt, and
/// only `Ready` means the server is usable. A ready server can still stop,
/// fail, or lose its connection, which takes it back to `Starting` while the
/// runner connects again, and an `Unreachable` one can become ready; every other settled state is final, so a late
/// completion cannot overwrite it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RunnerState {
    Stopped,
    Starting,
    Ready,
    /// The quick tries did not reach the server; the runner keeps trying
    /// slowly. Reads as `error`, and nothing waits for it.
    Unreachable,
    Error,
    AuthRequired,
    /// A project's server the user has not approved (as it is now): it does
    /// not run. Approving replaces the runner.
    NeedsApproval,
    /// A stop was asked for and the runner's task is closing the client.
    /// `keep_session`: the whole process is stopping, so an HTTP server's
    /// session is left open for the next process instead of being ended.
    Stopping {
        keep_session: bool,
    },
}

impl RunnerState {
    /// What `ServerStatus.state` says. A runner on its way down reads as
    /// `stopped`: the web knows no other word for it, and it is gone from
    /// the lists as soon as the stop is done.
    pub(crate) fn server_state(self) -> ServerState {
        match self {
            RunnerState::Stopped | RunnerState::Stopping { .. } => ServerState::Stopped,
            RunnerState::Starting => ServerState::Starting,
            RunnerState::Ready => ServerState::Ready,
            RunnerState::Unreachable | RunnerState::Error => ServerState::Error,
            RunnerState::AuthRequired => ServerState::AuthRequired,
            RunnerState::NeedsApproval => ServerState::NeedsApproval,
        }
    }

    /// The start attempt is over (successfully or not) and no stop is under way.
    pub(crate) fn settled(self) -> bool {
        !matches!(self, RunnerState::Starting | RunnerState::Stopping { .. })
    }

    /// Whether the session is to be left open on the server as the runner closes.
    pub(crate) fn keeps_session(self) -> bool {
        matches!(self, RunnerState::Stopping { keep_session: true })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RunnerEvent {
    /// The server answered and its tools are known.
    Ready,
    /// The start attempt failed, or the runner gave up reconnecting.
    Failed,
    /// The quick tries ran out without reaching the server.
    Unreachable,
    /// A ready server's connection ended: the runner connects again.
    Lost,
    /// The server needs the user to sign in, or to add OAuth credentials.
    NeedsAuth,
    /// Someone asked the runner to stop.
    Stop { keep_session: bool },
    /// The runner's task ended (or was aborted) after a stop.
    Finished,
}

pub(crate) struct RunnerMachine;

impl Machine for RunnerMachine {
    const NAME: &'static str = "mcp runner";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("starting", "ready", "ready"),
        ("starting", "failed", "error"),
        ("starting", "needs_auth", "auth_required"),
        ("starting", "unreachable", "unreachable"),
        ("starting", "stop", "stopping"),
        // A slow try reached the server, which is ready or answers with an error.
        ("unreachable", "ready", "ready"),
        ("unreachable", "failed", "error"),
        ("unreachable", "needs_auth", "auth_required"),
        ("unreachable", "stop", "stopping"),
        ("ready", "stop", "stopping"),
        // The server's connection ended on its own: connect again, or give up.
        ("ready", "lost", "starting"),
        ("ready", "failed", "error"),
        // A second asker joins the stop in progress; the process going down wins.
        ("stopping", "stop", "stopping"),
        // A start attempt that fails while a stop waits for it still says why.
        ("stopping", "failed", "error"),
        ("stopping", "needs_auth", "auth_required"),
        ("stopping", "finished", "stopped"),
    ];
    type State = RunnerState;
    type Event = RunnerEvent;

    fn state_kind(s: &RunnerState) -> &'static str {
        match s {
            RunnerState::Stopped => "stopped",
            RunnerState::Starting => "starting",
            RunnerState::Ready => "ready",
            RunnerState::Unreachable => "unreachable",
            RunnerState::Error => "error",
            RunnerState::AuthRequired => "auth_required",
            RunnerState::NeedsApproval => "needs_approval",
            RunnerState::Stopping { .. } => "stopping",
        }
    }

    fn event_kind(e: &RunnerEvent) -> &'static str {
        match e {
            RunnerEvent::Ready => "ready",
            RunnerEvent::Failed => "failed",
            RunnerEvent::Unreachable => "unreachable",
            RunnerEvent::Lost => "lost",
            RunnerEvent::NeedsAuth => "needs_auth",
            RunnerEvent::Stop { .. } => "stop",
            RunnerEvent::Finished => "finished",
        }
    }

    fn step(s: &RunnerState, e: &RunnerEvent) -> Option<RunnerState> {
        use RunnerState::*;
        match (s, e) {
            (Starting | Unreachable, RunnerEvent::Ready) => Some(Ready),
            (Starting, RunnerEvent::Unreachable) => Some(Unreachable),
            (Starting | Unreachable | Ready | Stopping { .. }, RunnerEvent::Failed) => Some(Error),
            (Ready, RunnerEvent::Lost) => Some(Starting),
            (Starting | Unreachable | Stopping { .. }, RunnerEvent::NeedsAuth) => Some(AuthRequired),
            (Starting | Unreachable | Ready, RunnerEvent::Stop { keep_session }) => Some(Stopping { keep_session: *keep_session }),
            (Stopping { keep_session: kept }, RunnerEvent::Stop { keep_session }) => Some(Stopping { keep_session: *kept || *keep_session }),
            (Stopping { .. }, RunnerEvent::Finished) => Some(Stopped),
            _ => None,
        }
    }
}

/// Whether the manager has been started: `start` is idempotent and `stop`
/// has nothing to do for one that never ran.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) enum ManagerState {
    #[default]
    Idle,
    Running,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ManagerEvent {
    Start,
    /// The config was reloaded: the manager runs from then on, started or not.
    Reload,
    Stop,
}

pub(crate) struct ManagerMachine;

impl Machine for ManagerMachine {
    const NAME: &'static str = "mcp manager";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("idle", "start", "running"),
        ("idle", "reload", "running"),
        ("running", "reload", "running"),
        ("running", "stop", "idle"),
        // A plugin's server can run in a manager nobody started.
        ("idle", "stop", "idle"),
    ];
    type State = ManagerState;
    type Event = ManagerEvent;

    fn state_kind(s: &ManagerState) -> &'static str {
        match s {
            ManagerState::Idle => "idle",
            ManagerState::Running => "running",
        }
    }

    fn event_kind(e: &ManagerEvent) -> &'static str {
        match e {
            ManagerEvent::Start => "start",
            ManagerEvent::Reload => "reload",
            ManagerEvent::Stop => "stop",
        }
    }

    fn step(s: &ManagerState, e: &ManagerEvent) -> Option<ManagerState> {
        match (s, e) {
            (ManagerState::Idle, ManagerEvent::Start) => Some(ManagerState::Running),
            (_, ManagerEvent::Reload) => Some(ManagerState::Running),
            (_, ManagerEvent::Stop) => Some(ManagerState::Idle),
            _ => None,
        }
    }
}
