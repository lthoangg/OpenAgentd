//! The server's built-in modules: the startup and shutdown steps the
//! server always had, each wrapped as it was. Every service the server
//! starts is a kernel module; `GET /api/modules` and `agentd doctor` show
//! their state.
//!
//! They are listed in start order. `deps` names only hard requirements
//! (restarting a module restarts what depends on it); the rest of the
//! order comes from this list. Stopping runs in reverse, which keeps the
//! shutdown order the server relies on: restart resume marks first, the
//! scheduler stops before the session manager, and member agents finish
//! their last saves before MCP, LSP and the database go away.
//! Plugin modules start after this list, so [`stop_for_shutdown`] stops
//! the session manager before them: a turn calls plugin hooks and tools
//! until it ends.
//!
//! Place a new entry where its stop belongs.
//! `builtin_modules_stop_in_the_servers_shutdown_order` pins that order:
//! change it only for a deliberate change. Mark a module `critical` only
//! when the server must not run without it; any other failure leaves the
//! rest running.

use appv3_agent::{loader, manager, scheduler};
use appv3_core::settings;
use appv3_db::DbPool;
use appv3_kernel::{FnModule, Kernel};
use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

type StartFut = Pin<Box<dyn Future<Output = anyhow::Result<()>> + Send>>;
type StopFut = Pin<Box<dyn Future<Output = ()> + Send>>;

struct Spec {
    id: &'static str,
    deps: &'static [&'static str],
    critical: bool,
    start: Option<fn(DbPool) -> StartFut>,
    stop: Option<fn() -> StopFut>,
}

const BUILTIN: &[Spec] = &[
    Spec { id: "workspace", deps: &[], critical: true, start: Some(|_| Box::pin(async { crate::startup::ensure_workspace_initialized() })), stop: None },
    Spec {
        id: "otel",
        deps: &[],
        critical: false,
        start: Some(|_| {
            Box::pin(async {
                appv3_core::otel::setup("openagentd", None);
                appv3_core::otel::start_retention();
                Ok(())
            })
        }),
        stop: Some(|| {
            Box::pin(async {
                appv3_core::otel::stop_retention();
                appv3_core::otel::shutdown();
            })
        }),
    },
    Spec {
        id: "lsp",
        deps: &["workspace"],
        critical: false,
        start: Some(|_| {
            Box::pin(async {
                appv3_tools::lsp::set_event_publisher(appv3_agent::broadcaster::publish);
                appv3_tools::lsp::lsp_manager().start();
                Ok(())
            })
        }),
        stop: Some(|| Box::pin(appv3_tools::lsp::lsp_manager().stop())),
    },
    Spec {
        id: "mcp",
        deps: &["workspace"],
        critical: false,
        start: Some(|_| {
            Box::pin(async {
                appv3_mcp::set_event_publisher(appv3_agent::broadcaster::publish);
                // Created even with no server, so the agent built next has
                // the `mcp` tool: a plugin's servers arrive after it.
                let manager = appv3_mcp::mcp_manager();
                match appv3_mcp::config::load_config() {
                    Err(e) => tracing::error!("mcp_config_invalid err={}", e),
                    Ok(c) if c.servers.is_empty() => tracing::info!("mcp_no_servers_configured"),
                    Ok(_) => manager.start().await,
                }
                Ok(())
            })
        }),
        stop: Some(|| Box::pin(async { appv3_mcp::mcp_manager().stop().await })),
    },
    // Background `shell` commands end with the server, after the turns and
    // members that could start one; the next start tells their sessions
    // (`restart_resume`).
    Spec {
        id: "commands",
        deps: &[],
        critical: false,
        start: Some(|_| {
            Box::pin(async {
                appv3_agent::background_commands::install();
                Ok(())
            })
        }),
        stop: Some(|| {
            Box::pin(async {
                appv3_agent::background_commands::stop_all().await;
            })
        }),
    },
    Spec {
        id: "sessions",
        deps: &["workspace"],
        critical: true,
        start: Some(|pool| {
            Box::pin(async move {
                manager::init(pool, loader::default_provider_factory());
                Ok(())
            })
        }),
        stop: Some(|| Box::pin(manager::stop())),
    },
    Spec {
        id: "stream_store",
        deps: &[],
        critical: false,
        start: Some(|_| {
            Box::pin(async {
                appv3_agent::stream_store::store().spawn_sweeper();
                Ok(())
            })
        }),
        stop: None,
    },
    Spec {
        id: "snapshots",
        deps: &[],
        critical: false,
        start: Some(|pool| {
            Box::pin(async move {
                appv3_agent::snapshot::retention::start_maintenance(pool);
                Ok(())
            })
        }),
        stop: Some(|| Box::pin(async { appv3_agent::snapshot::retention::stop_maintenance() })),
    },
    Spec {
        id: "agents",
        deps: &["workspace"],
        critical: true,
        start: Some(|_| {
            Box::pin(async {
                // The agent is built in; only its model can be missing: the
                // default agent's profile (`openagentd.md`) names it.
                if !manager::agent_model_configured() {
                    tracing::warn!("agent_model_unconfigured path={}", appv3_agent::profiles::default::default_file(&settings().agents_dir).display());
                }
                Ok(())
            })
        }),
        stop: None,
    },
    Spec {
        id: "scheduler",
        deps: &["sessions", "agents"],
        critical: true,
        start: Some(|pool| {
            Box::pin(async move {
                let sched = scheduler::init(pool);
                if sched.has_enabled_tasks().await {
                    sched.start().await?;
                } else {
                    tracing::info!("scheduler_no_enabled_tasks");
                }
                Ok(())
            })
        }),
        stop: Some(|| Box::pin(async { scheduler::scheduler().stop() })),
    },
    Spec { id: "preview", deps: &[], critical: false, start: None, stop: Some(|| Box::pin(async { appv3_preview::shutdown() })) },
    Spec { id: "terminal", deps: &[], critical: false, start: None, stop: Some(|| Box::pin(appv3_terminal::close_all())) },
    // Refresh the model registry in the background; the registry route
    // awaits it. On shutdown, a refresh still on the network
    // must not outlast the desktop's shutdown grace period.
    Spec {
        id: "model_registry",
        deps: &[],
        critical: false,
        start: Some(|_| {
            Box::pin(async {
                if let Ok(guard) = crate::registry_refresh_gate().try_write_owned() {
                    tokio::spawn(async move {
                        appv3_providers::registry::refresh_model_registry(true).await;
                        drop(guard);
                    });
                }
                Ok(())
            })
        }),
        stop: Some(|| {
            Box::pin(async {
                let _ = tokio::time::timeout(Duration::from_secs(1), crate::registry_refresh_gate().read()).await;
            })
        }),
    },
    Spec {
        id: "shell_snapshot",
        deps: &[],
        critical: false,
        start: Some(|_| {
            Box::pin(async {
                appv3_tools::shell::prewarm_snapshot();
                Ok(())
            })
        }),
        stop: None,
    },
    Spec {
        id: "config_watch",
        deps: &["workspace"],
        critical: false,
        start: Some(|_| {
            Box::pin(async {
                crate::config_watch::start();
                Ok(())
            })
        }),
        stop: None,
    },
    // Turns stopped from shutdown on are continued by the next start.
    Spec {
        id: "restart_resume",
        deps: &["sessions"],
        critical: false,
        start: Some(|pool| {
            Box::pin(async move {
                // Idle-compaction countdowns live in memory; resume the ones
                // the restart dropped while the provider's prompt cache is
                // still warm.
                let p = pool.clone();
                tokio::spawn(async move { appv3_agent::idle_compaction::resume_after_restart(&p).await });
                // Question deadlines live in memory too; a question asked
                // less than a reply window ago still expires on time.
                let p = pool.clone();
                tokio::spawn(async move { appv3_agent::question_expiry::resume_after_restart(&p, appv3_agent::question_expiry::reply_window()).await });
                // File worktrees and subfolders registered as repositories
                // before git's own link decided where a folder belongs.
                let p = pool.clone();
                tokio::spawn(async move { appv3_agent::worktrees::reclassify_workspaces(&p).await });
                // Continue the turns the last server process left running,
                // with their goals; a member it cut off reports that to its
                // lead. Who waits on whom is read from `delegations` as
                // each turn ends, so nothing is restored first.
                tokio::spawn(async move {
                    appv3_agent::restart_resume::resume_after_restart(&pool).await;
                    // After the cut-off turns are continued, so a session
                    // reads the note in the turn that goes on.
                    appv3_agent::background_commands::report_cut_off(&pool).await;
                });
                Ok(())
            })
        }),
        // A turn the shutdown cuts off keeps its mark: `manager::stop` and
        // `stop_all_members` pass the shutdown token to each session.
        stop: None,
    },
    // The daily anonymous usage count (`usage_count`): nothing else needs it.
    Spec {
        id: "usage_count",
        deps: &[],
        critical: false,
        start: Some(|_| {
            Box::pin(async {
                crate::usage_count::start();
                Ok(())
            })
        }),
        stop: Some(|| Box::pin(async { crate::usage_count::stop() })),
    },
    // Daily automatic updates of marketplace plugins (`plugin_updates`).
    Spec {
        id: "plugin_updates",
        deps: &[],
        critical: false,
        start: Some(|_| {
            Box::pin(async {
                crate::plugin_updates::start();
                Ok(())
            })
        }),
        stop: Some(|| Box::pin(async { crate::plugin_updates::stop() })),
    },
    // OpenAgentd Cloud: reconnects a signed-in host. Last in the table, so
    // it stops first: remote sessions close before anything they use.
    Spec { id: "cloud", deps: &["workspace"], critical: false, start: Some(|_| Box::pin(crate::cloud::start())), stop: Some(|| Box::pin(crate::cloud::stop())) },
];

/// The ids of the built-in modules, in start order. Tests that drive the
/// real server read the table through this instead of keeping a copy.
pub fn builtin_ids() -> Vec<&'static str> {
    BUILTIN.iter().map(|s| s.id).collect()
}

/// The built-in modules, in start order.
pub fn builtin(pool: &DbPool) -> Vec<FnModule> {
    BUILTIN
        .iter()
        .map(|s| {
            let mut m = FnModule::new(s.id).depends_on(s.deps).critical(s.critical);
            if let Some(start) = s.start {
                let pool = pool.clone();
                m = m.on_start(move || start(pool.clone()));
            }
            if let Some(stop) = s.stop {
                m = m.on_stop(stop);
            }
            m
        })
        .collect()
}

/// Stops every module for the server's shutdown: the built-ins down to
/// `sessions` first, so running turns end while the plugins they call still
/// run, then the rest (plugins, then the remaining built-ins) in reverse
/// start order.
pub async fn stop_for_shutdown(k: &Kernel) {
    let ids = builtin_ids();
    let sessions = ids.iter().position(|id| *id == "sessions").expect("sessions is built in");
    for id in ids[sessions..].iter().rev() {
        k.stop(id).await;
    }
    k.stop_all().await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// The built-in specs with their hooks replaced by recorders, plus one
    /// plugin module added after them as `startup` does.
    async fn run_recorded() -> (Vec<String>, Vec<String>) {
        let (starts, stops) = (Arc::new(Mutex::new(vec![])), Arc::new(Mutex::new(vec![])));
        let k = Kernel::new();
        for s in BUILTIN {
            let (a, b) = (starts.clone(), stops.clone());
            let mut m = FnModule::new(s.id).depends_on(s.deps).critical(s.critical).on_start(move || {
                a.lock().unwrap().push(s.id.to_string());
                async { Ok(()) }
            });
            if s.stop.is_some() {
                m = m.on_stop(move || {
                    b.lock().unwrap().push(s.id.to_string());
                    async {}
                });
            }
            k.add(m).unwrap();
        }
        k.start_all().await.unwrap();
        let b = stops.clone();
        k.add(FnModule::new("plugin:demo").on_stop(move || {
            b.lock().unwrap().push("plugin:demo".to_string());
            async {}
        }))
        .unwrap();
        k.start("plugin:demo").await.unwrap();
        stop_for_shutdown(&k).await;
        let out = (starts.lock().unwrap().clone(), stops.lock().unwrap().clone());
        out
    }

    #[tokio::test]
    async fn builtin_modules_stop_in_the_servers_shutdown_order() {
        let (_, stops) = run_recorded().await;
        assert_eq!(
            stops,
            [
                "cloud",
                "plugin_updates",
                "usage_count",
                "model_registry",
                "terminal",
                "preview",
                "scheduler",
                "snapshots",
                "sessions",
                "plugin:demo",
                "commands",
                "mcp",
                "lsp",
                "otel"
            ]
        );
    }

    #[tokio::test]
    async fn builtin_modules_start_in_the_order_listed() {
        let (starts, _) = run_recorded().await;
        assert_eq!(starts, BUILTIN.iter().map(|s| s.id).collect::<Vec<_>>());
        assert_eq!(starts[0], "workspace", "the workspace exists before anything reads it");
    }

    #[test]
    fn only_steps_that_stopped_the_server_before_are_critical() {
        let critical: Vec<&str> = BUILTIN.iter().filter(|s| s.critical).map(|s| s.id).collect();
        assert_eq!(critical, ["workspace", "sessions", "agents", "scheduler"]);
    }
}
