//! Replay delivered prompts in transcript order. Only their surface is stored;
//! the derived note lives in model input, never in the user's transcript.

use super::{is_user_prompt, ChatMessage};
use appv3_core::machine::{self, Machine};
use serde::Deserialize;
use serde_json::json;

#[derive(Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ClientSurface {
    DesktopApp,
    MobileApp,
    DesktopBrowser,
    MobileBrowser,
}

impl ClientSurface {
    fn label(self) -> &'static str {
        match self {
            Self::DesktopApp => "desktop app",
            Self::MobileApp => "mobile app",
            Self::DesktopBrowser => "desktop browser",
            Self::MobileBrowser => "mobile browser",
        }
    }
}

#[derive(Default)]
pub(super) struct Handoff(Option<ClientSurface>);

impl Machine for Handoff {
    const NAME: &'static str = "client_handoff";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[("Unknown", "Delivered", "Known"), ("Known", "Delivered", "Known")];
    type State = Option<ClientSurface>;
    type Event = ClientSurface;
    fn state_kind(state: &Self::State) -> &'static str {
        if state.is_some() {
            "Known"
        } else {
            "Unknown"
        }
    }
    fn event_kind(_: &Self::Event) -> &'static str {
        "Delivered"
    }
    fn step(_: &Self::State, client: &Self::Event) -> Option<Self::State> {
        Some(Some(*client))
    }
}

impl Handoff {
    /// A summary or a live injection starts partway through the transcript.
    /// Only released chat rows count, including those outside the model window.
    pub(super) async fn before(pool: &super::DbPool, row: &super::SessionMessage) -> anyhow::Result<Self> {
        let value: Option<String> = sqlx::query_scalar(
            "SELECT json_extract(extra, '$.client_surface') AS surface FROM session_messages \
             WHERE session_id = ? AND (seq, id) < (?, ?) AND role = 'user' AND kind = 'chat' \
             AND json_valid(extra) AND typeof(surface) = 'text' ORDER BY seq DESC, id DESC LIMIT 1",
        )
        .bind(&row.session_id)
        .bind(row.seq)
        .bind(&row.id)
        .fetch_optional(pool)
        .await?;
        Ok(Self(value.and_then(|v| ClientSurface::deserialize(serde_json::Value::String(v)).ok())))
    }

    pub(super) fn observe(&mut self, msg: &ChatMessage) -> Option<ChatMessage> {
        let value = msg.meta().extra.as_ref()?.get("client_surface")?;
        if !is_user_prompt(msg) {
            return None;
        }
        let client = ClientSurface::deserialize(value).ok()?;
        let previous = self.0;
        machine::apply::<Self>(&mut self.0, &client).ok()?;
        let from = previous.filter(|from| *from != client)?;
        let mut note = ChatMessage::user(format!("The human switched from the {} to the {}. The agent is still running on the same host.", from.label(), client.label()));
        note.meta_mut().kind = appv3_db::kind::NOTE.into();
        note.meta_mut().extra = json!({"hidden_from_user":true,"hidden_from_summary":true,"client_handoff":true}).as_object().cloned();
        Some(note)
    }
}

#[tokio::test]
async fn handoff_across_restart_and_compaction_is_session_local() {
    use appv3_db::{self as db, NewMessage, NewSession};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("history.db");
    let pool = db::create_pool(&path).await.unwrap();
    let session = || NewSession { workspace: "/w".into(), ..Default::default() };
    let a = db::create_session(&pool, session()).await.unwrap().id;
    let b = db::create_session(&pool, session()).await.unwrap().id;
    let prompt = |surface: &str| {
        let mut msg = NewMessage::user("hello");
        msg.extra = json!({"client_surface":surface}).as_object().cloned();
        msg
    };
    db::save_message(&pool, &a, prompt("desktop_app")).await.unwrap();
    let mut summary = NewMessage::user("summary");
    summary.kind = Some(db::kind::SUMMARY.into());
    db::save_message(&pool, &a, summary).await.unwrap();
    pool.close().await;
    let pool = db::create_pool(&path).await.unwrap();
    for (sid, expected) in [(&b, 0), (&a, 1)] {
        db::save_message(&pool, sid, prompt("mobile_app")).await.unwrap();
        let messages = super::get_messages_for_llm(&pool, sid).await.unwrap();
        assert_eq!(messages.iter().filter(|m| m.meta().kind == db::kind::NOTE).count(), expected);
    }
}

#[test]
fn handoff_table() {
    use ClientSurface::*;
    machine::check_table::<Handoff>(&[None, Some(DesktopApp)], &[DesktopApp, MobileApp, DesktopBrowser, MobileBrowser]);
}
