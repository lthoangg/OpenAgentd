//! A session's run settings (model, thinking level, pinned account) and
//! the resolve that picks or creates the session for a workspace.

use appv3_db::{self as db, DbPool};

/// Store a session's model, thinking level and pinned credential (each
/// `Some` field; `Some(None)` clears it). A pinned credential must be an
/// enabled credential of the session model's provider, from a provider that
/// pools its credentials; changing the model to another provider returns
/// the session to Auto.
pub async fn save_run_settings(
    pool: &DbPool,
    sid: &str,
    row: db::ChatSession,
    model: Option<Option<String>>,
    thinking: Option<Option<String>>,
    credential: Option<Option<String>>,
) -> Result<db::ChatSession, SessionSettingsError> {
    let effective_model = match &model {
        Some(m) => m.clone(),
        None => row.model.clone(),
    };
    let provider_of = |m: &Option<String>| m.as_deref().and_then(|m| m.split_once(':')).map(|(p, _)| p.to_string());
    let mut credential = credential;
    if let Some(Some(id)) = &credential {
        let Some(owner) = appv3_providers::pool::credential_provider(id) else {
            return Err(SessionSettingsError::Invalid("That account or key no longer exists.".into()));
        };
        if provider_of(&effective_model).is_some_and(|p| p != owner) {
            return Err(SessionSettingsError::Invalid("That account or key belongs to another provider than the session's model.".into()));
        }
        if !appv3_providers::pool::pin_usable(&owner, id) {
            return Err(SessionSettingsError::Invalid("That account or key is turned off, or the provider's key comes from the server's environment.".into()));
        }
        // Picking an account is the user forcing it: one cooling after a
        // 429 is tried on the next request instead of being skipped for
        // hours. If it fails again it cools down again and the turn moves on.
        appv3_core::credentials::clear_cooldown(&owner, id);
    } else if credential.is_none() && model.is_some() {
        let pinned_provider = row.credential_id.as_deref().and_then(appv3_providers::pool::credential_provider);
        if pinned_provider.is_some() && pinned_provider != provider_of(&effective_model) {
            credential = Some(None);
        }
    }
    let upd = db::SessionUpdate { model, thinking_level: thinking, credential_id: credential, ..Default::default() };
    Ok(db::update_session(pool, sid, upd).await.map_err(SessionSettingsError::Db)?.unwrap_or(row))
}

/// The session a workspace resolves to: the newest top-level one, or a new
/// one when `create` is set. A new session can start pinned to an account,
/// and its folder becomes a sidebar workspace. Returns the row and whether
/// it was created. The caller has put `workspace` through
/// `manager::validate_workspace`.
pub async fn resolve_session(
    pool: &DbPool,
    workspace: String,
    model: Option<String>,
    thinking: Option<String>,
    create: bool,
    credential: Option<String>,
) -> Result<(db::ChatSession, bool), SessionSettingsError> {
    let mut session = None;
    if !create {
        session = db::get_latest_top_level_session(pool, &workspace).await.map_err(SessionSettingsError::Db)?;
    }
    let created = session.is_none();
    let session = match session {
        Some(s) => s,
        None => db::create_session(pool, db::NewSession { workspace: workspace.clone(), model, thinking_level: thinking, agent_name: Some("code".into()), ..Default::default() })
            .await
            .map_err(SessionSettingsError::Db)?,
    };
    // A new session can start pinned to an account.
    let session = match credential.filter(|_| created) {
        Some(cred) => save_run_settings(pool, &session.id.clone(), session, None, None, Some(Some(cred))).await?,
        None => session,
    };
    crate::worktrees::register_workspace(pool, &workspace).await.map_err(SessionSettingsError::Db)?;
    Ok((session, created))
}

#[derive(Debug, thiserror::Error)]
pub enum SessionSettingsError {
    #[error("{0}")]
    Invalid(String),
    #[error(transparent)]
    Db(#[from] anyhow::Error),
}
