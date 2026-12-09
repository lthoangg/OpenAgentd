//! Which chat a session is.
//!
//! A session made for a chat is bound to it from the start. One made without
//! an id (the manager's sessionless one, which serves the agent registry, or a
//! test's) takes the id of the first chat that uses it. Once bound, the id
//! never changes: events, rows and the manager's map are keyed by it, and a
//! session that moved to another chat's id would run that chat's turn here
//! while this chat's turn was still running.

use super::{AgentSession, SessionError};
use appv3_db::{self as db, codec::db_id};

#[derive(Debug)]
pub(super) enum SessionKey {
    /// No chat yet. The placeholder only gives events somewhere to go.
    Unbound(String),
    Bound(String),
}

impl SessionKey {
    pub(super) fn new(id: Option<String>) -> Self {
        match id.filter(|s| !s.is_empty()) {
            Some(id) => Self::Bound(id),
            None => Self::Unbound(uuid::Uuid::new_v4().to_string()),
        }
    }

    pub(super) fn id(&self) -> &str {
        match self {
            Self::Unbound(id) | Self::Bound(id) => id,
        }
    }

    /// Whether a call for `sid` may run here: an unbound session takes any
    /// chat, a bound one only its own (in either id form).
    pub(super) fn accepts(&self, sid: &str) -> bool {
        match self {
            Self::Unbound(_) => true,
            Self::Bound(id) => db_id(id) == db_id(sid),
        }
    }

    /// Bind to `sid`; `false`, changing nothing, when bound to another chat.
    pub(super) fn bind(&mut self, sid: &str) -> bool {
        if !self.accepts(sid) {
            return false;
        }
        if matches!(self, Self::Unbound(_)) {
            *self = Self::Bound(sid.to_string());
        }
        true
    }
}

impl AgentSession {
    /// Binds the session to `session_id` (refused when it is another chat's)
    /// and makes or fills in its row.
    pub async fn bind_session(&self, session_id: &str, workspace: Option<&str>, title: Option<&str>) -> anyhow::Result<()> {
        if !self.session_id.lock().unwrap().bind(session_id) {
            anyhow::bail!("This session belongs to another chat.");
        }
        if let Some(w) = workspace {
            *self.workspace.lock().unwrap() = w.to_string();
        }
        self.ensure_db_session(title).await
    }

    pub async fn attach_to_session(&self, session_id: &str, title: Option<&str>) -> anyhow::Result<()> {
        let ws = self.workspace();
        self.bind_session(session_id, Some(&ws), title).await
    }

    /// Refuses a call for another chat before it touches anything.
    pub(super) fn require_own_chat(&self, session_id: &str) -> Result<(), SessionError> {
        if self.session_id.lock().unwrap().accepts(session_id) {
            return Ok(());
        }
        tracing::warn!("session_other_chat_refused session_id={} requested={}", self.session_id(), session_id);
        Err(SessionError::precondition("This session belongs to another chat."))
    }

    async fn ensure_db_session(&self, title: Option<&str>) -> anyhow::Result<()> {
        let sid = self.session_id();
        let Some(uuid) = db::codec::parse_uuid(&sid) else {
            return Ok(());
        };
        let ws = self.workspace();
        match db::get_session(&self.pool, &sid).await? {
            None => {
                db::create_session(
                    &self.pool,
                    db::NewSession {
                        id: Some(uuid),
                        parent_session_id: self.parent_session_id.clone(),
                        agent_name: Some(self.name()),
                        title: title.map(String::from),
                        workspace: ws,
                        model: self.agent().model_id.clone(),
                        ..Default::default()
                    },
                )
                .await?;
            }
            Some(row) => {
                let mut upd = db::SessionUpdate::default();
                if !ws.is_empty() && row.workspace.is_empty() {
                    upd.workspace = Some(ws);
                }
                if let Some(t) = title.filter(|t| !t.is_empty()) {
                    if row.title.as_deref().map(|x| x.is_empty()).unwrap_or(true) {
                        upd.title = Some(Some(t.to_string()));
                    }
                }
                db::update_session(&self.pool, &sid, upd).await?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::SessionKey;

    #[test]
    fn binds_once_and_keeps_its_chat() {
        let mut key = SessionKey::new(None);
        assert!(key.bind("a"));
        assert!(key.bind("a"));
        assert!(!key.bind("b"));
        assert_eq!(key.id(), "a");
    }

    #[test]
    fn a_session_made_for_a_chat_is_bound_from_the_start() {
        let mut key = SessionKey::new(Some("a".into()));
        assert!(!key.accepts("b"));
        assert!(!key.bind("b"));
        assert_eq!(key.id(), "a");
    }

    #[test]
    fn either_id_form_names_the_same_chat() {
        let id = uuid::Uuid::now_v7();
        let key = SessionKey::new(Some(id.hyphenated().to_string()));
        assert!(key.accepts(&id.simple().to_string()));
    }
}
