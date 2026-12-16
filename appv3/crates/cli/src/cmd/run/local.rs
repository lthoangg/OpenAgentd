//! A run with no server: the agent runs in this process, as before.

use super::remote::Message;
use super::Started;
use crate::ui::coded;
use anyhow::{anyhow, Result};
use appv3_agent::service::RawAttachment;
use appv3_agent::session::AgentSession;
use appv3_agent::{manager, service, stream_store};
use std::sync::Arc;

pub struct Local {
    pool: appv3_db::DbPool,
    session: Arc<AgentSession>,
    /// Taken once by the caller.
    pub started: Option<Started>,
}

impl Local {
    pub async fn start(pool: appv3_db::DbPool, m: &Message<'_>) -> Result<Local> {
        // The server refreshes models.dev at startup; a run without one does
        // it here, or a fresh install knows no model's inputs or context
        // limit. A cache younger than its TTL is used as is.
        appv3_providers::registry::refresh_model_registry(false).await;
        manager::init(pool.clone(), appv3_agent::loader::default_provider_factory());
        let Some(session) = manager::get_or_start_agent_session(m.workspace, Some(m.session_id)).await.map_err(|e| anyhow!("{e}"))? else {
            return Err(coded(3, "no agent is configured", Some("open the app once to set up the agent, or check `agentd doctor`")));
        };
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
        let (session_id, _, _) = service::dispatch_user_message(&session, dispatch).await.map_err(|e| anyhow!("{e}"))?;
        let events: super::Events = match stream_store::store().attach(&session_id) {
            Some(mut sub) => Box::pin(async_stream::stream! {
                while let Some(ev) = sub.next().await {
                    yield Ok((ev.event.clone(), ev.data.clone()));
                }
            }),
            None => Box::pin(futures::stream::empty()),
        };
        let lead = vec![session.name()];
        Ok(Local { pool, session, started: Some(Started { session_id, events, lead }) })
    }

    pub async fn interrupt(&self, session_id: &str) {
        service::interrupt_agent(&self.session, Some(session_id)).await;
    }

    pub async fn delete(&self, session_id: &str) -> Result<()> {
        appv3_api::routes::agent::chat::delete_session(&self.pool, session_id).await?;
        Ok(())
    }
}
