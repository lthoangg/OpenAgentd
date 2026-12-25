//! A run with no server: the agent runs in this process, with the plugin
//! bundles a server would load (their hooks, tools, skills, agents and MCP
//! servers), so a prompt runs the same either way.

use super::remote::Message;
use super::Started;
use crate::ui::coded;
use anyhow::{anyhow, Result};
use appv3_agent::agent::limits::OneShotLimits;
use appv3_agent::service::RawAttachment;
use appv3_agent::session::AgentSession;
use appv3_agent::session_activity;
use appv3_agent::{background_commands, manager, service, stream_store};
use std::sync::Arc;

pub struct Local {
    pool: appv3_db::DbPool,
    session: Arc<AgentSession>,
    /// `session_turn_started` events, so a turn a background command's
    /// report starts is attached to the moment it starts.
    turn_started: tokio::sync::Mutex<tokio::sync::mpsc::UnboundedReceiver<serde_json::Value>>,
    /// Taken once by the caller.
    pub started: Option<Started>,
}

impl Local {
    pub async fn start(pool: appv3_db::DbPool, m: &Message<'_>, limits: Option<Arc<OneShotLimits>>) -> Result<Local> {
        // The server refreshes models.dev at startup; a run without one does
        // it here, or a fresh install knows no model's inputs or context
        // limit. A cache younger than its TTL is used as is.
        appv3_providers::registry::refresh_model_registry(false).await;
        manager::init(pool.clone(), appv3_agent::loader::default_provider_factory());
        appv3_api::plugins::reload().await;
        // A background command's end report starts the session's next turn,
        // as on a server; the run follows that turn too (see `super::next_turn`).
        background_commands::install();
        let Some(session) = manager::get_or_start_agent_session(m.workspace, Some(m.session_id)).await.map_err(|e| anyhow!("{e}"))? else {
            return Err(coded(3, "no agent is configured", Some("open the app once to set up the agent, or check `agentd doctor`")));
        };
        session.set_one_shot_limits(limits);
        let attachments = m.files.iter().map(|f| RawAttachment { filename: f.name.clone(), content_type: None, data: f.data.clone(), source: None }).collect();
        // `agentd run '/name args'` runs that skill, as the chat route does.
        let skill = appv3_api::routes::library::skill_for_message(m.prompt, Some(std::path::Path::new(m.workspace))).await;
        let dispatch = service::Dispatch {
            content: m.prompt.to_string(),
            session_id: Some(m.session_id.to_string()),
            attachments,
            workspace: Some(m.workspace.to_string()),
            model: m.model.map(str::to_string),
            thinking_level: m.thinking.map(str::to_string),
            skill,
            ..Default::default()
        };
        let (session_id, _, message_id) = service::dispatch_user_message(&session, dispatch).await.map_err(|e| anyhow!("{e}"))?;
        let events = attach(&session_id).unwrap_or_else(|| Box::pin(futures::stream::empty()));
        let lead = vec![session.name()];
        let turn_started = tokio::sync::Mutex::new(appv3_agent::broadcaster::broadcaster().tap("session_turn_started"));
        let message_id = Some(appv3_db::codec::api_uuid(&message_id));
        Ok(Local { pool, session, turn_started, started: Some(Started { session_id, message_id, events, lead }) })
    }

    /// The events of the turn running now, if one runs.
    pub fn attach(&self, session_id: &str) -> Option<super::Events> {
        attach(session_id)
    }

    /// The lead's newest messages, oldest first, as the API shows them.
    pub async fn messages(&self, session_id: &str) -> Result<Vec<serde_json::Value>> {
        let (rows, _, _) = appv3_db::history_page(&self.pool, session_id, None).await?;
        Ok(rows.iter().map(|m| serde_json::json!({"id": appv3_db::codec::api_uuid(&m.id), "role": m.role, "kind": m.kind, "content": m.content})).collect())
    }

    /// Waits up to `most` for a turn of `session_id` to start.
    pub async fn wait_for_turn(&self, session_id: &str, most: std::time::Duration) {
        let mut rx = self.turn_started.lock().await;
        let started = async {
            while let Some(ev) = rx.recv().await {
                if ev.get("session_id").and_then(serde_json::Value::as_str).is_some_and(|s| appv3_db::codec::api_uuid(s) == session_id) {
                    return;
                }
            }
            std::future::pending::<()>().await
        };
        let _ = tokio::time::timeout(most, started).await;
    }

    /// Whether the session will run again by itself: a turn runs, or it
    /// waits for a background command (or a session it sent work to) whose
    /// report starts its next turn.
    pub async fn owes_a_turn(&self, session_id: &str) -> bool {
        session_activity::will_run(&self.pool, session_id).await
    }

    pub async fn interrupt(&self, session_id: &str) {
        service::interrupt_agent(&self.session, Some(session_id)).await;
    }

    pub async fn delete(&self, session_id: &str) -> Result<()> {
        appv3_api::routes::agent::chat::delete_session(&self.pool, session_id).await?;
        Ok(())
    }

    /// Stops the plugin bundles [`Local::start`] loaded: their `dispose`
    /// runs and their MCP servers end with the run.
    pub async fn close(&self) {
        appv3_api::plugins::stop_all().await;
    }
}

fn attach(session_id: &str) -> Option<super::Events> {
    let mut sub = stream_store::store().attach(session_id)?;
    Some(Box::pin(async_stream::stream! {
        while let Some(ev) = sub.next().await {
            yield Ok((ev.event.clone(), ev.data.clone()));
        }
    }))
}
