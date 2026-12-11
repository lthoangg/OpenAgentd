//! How a session is told the date: a hidden, pinned `<current_date>` note
//! in its history, never the system prompt.
//!
//! The system prompt is the same bytes every call and every day, so its
//! cached prefix holds. The date sits in a note instead, saved with the
//! history before the first message a turn sends. Its stored text is what
//! is sent from then on: a restart, an evicted session, a `/btw` side
//! question and a fork (which copies it with the history) all read the
//! same row.
//!
//! A turn that starts on a later UTC date than the newest note appends one
//! more; the history only grows, so the prefix before it stays cached. A
//! session from before notes existed gets one on its next turn. An undo
//! keeps the notes, and compaction keeps the newest one.

use appv3_db::{self as db, DbPool, NewMessage};
use chrono::NaiveDate;
use serde_json::{json, Map};
use std::sync::Mutex;

pub use appv3_db::DATE_NOTE_KEY;

/// A date [`today`] returns instead of the clock's, for tests.
static TODAY: Mutex<Option<NaiveDate>> = Mutex::new(None);

/// Make [`today`] return `date` (`None`: the clock again). For tests that
/// span days.
#[doc(hidden)]
pub fn set_today(date: Option<NaiveDate>) {
    *TODAY.lock().unwrap() = date;
}

/// Today's UTC date.
pub fn today() -> NaiveDate {
    TODAY.lock().unwrap().unwrap_or_else(|| chrono::Utc::now().date_naive())
}

/// The note's text for `date`.
pub fn text(date: NaiveDate) -> String {
    format!("<current_date>{} (UTC)</current_date>", date.format("%Y-%m-%d"))
}

/// [`ensure_on`] [`today`].
pub async fn ensure(pool: &DbPool, sid: &str) -> anyhow::Result<bool> {
    ensure_on(pool, sid, today()).await
}

/// Save a note for `today` unless the newest one is for `today` or later
/// (a clock set back adds nothing). `Ok(true)` when a note was saved.
pub async fn ensure_on(pool: &DbPool, sid: &str, today: NaiveDate) -> anyhow::Result<bool> {
    let newest = db::newest_date_note(pool, sid).await?;
    let noted = newest.as_ref().and_then(|v| v.as_str()).and_then(|s| NaiveDate::parse_from_str(s, "%Y-%m-%d").ok());
    if noted.is_some_and(|d| d >= today) {
        return Ok(false);
    }
    db::save_message(pool, sid, note(today)).await?;
    tracing::info!("date_note_saved session_id={} date={} first={}", sid, today, noted.is_none());
    Ok(true)
}

/// A hidden, pinned note stating `date`.
fn note(date: NaiveDate) -> NewMessage {
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert("hidden_from_summary".into(), json!(true));
    extra.insert(DATE_NOTE_KEY.into(), json!(date.format("%Y-%m-%d").to_string()));
    NewMessage { kind: Some(db::kind::NOTE.into()), pinned: Some(true), extra: Some(extra), ..NewMessage::user(text(date)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An undo takes back messages, not the date: the notes stay, and the
    /// next turn the same day adds none.
    #[tokio::test]
    async fn an_undo_keeps_the_date_notes() {
        let dir = tempfile::tempdir().unwrap();
        let pool = db::create_pool(dir.path().join("t.db")).await.unwrap();
        let id = uuid::Uuid::now_v7();
        db::create_session(&pool, db::NewSession { id: Some(id), ..Default::default() }).await.unwrap();
        let sid = id.to_string();
        let (d1, d2) = (NaiveDate::from_ymd_opt(2031, 3, 10).unwrap(), NaiveDate::from_ymd_opt(2031, 3, 11).unwrap());
        assert!(ensure_on(&pool, &sid, d1).await.unwrap());
        let first = db::save_message(&pool, &sid, NewMessage::user("first")).await.unwrap();
        assert!(ensure_on(&pool, &sid, d2).await.unwrap());
        db::save_message(&pool, &sid, NewMessage::user("second")).await.unwrap();

        let boundary = db::revert_state(&first, None, true);
        db::update_session(&pool, &sid, db::SessionUpdate { revert: Some(Some(boundary)), ..Default::default() }).await.unwrap();
        db::cleanup_reverted_tail(&pool, &sid).await.unwrap();

        let rows = db::llm_window_rows(&pool, &sid, true).await.unwrap();
        assert!(rows.iter().all(|r| r.pinned && r.kind == db::kind::NOTE));
        let window: Vec<String> = rows.into_iter().filter_map(|r| r.content).collect();
        assert_eq!(window, [text(d1), text(d2)], "the user messages are undone, the notes stay");
        assert!(!ensure_on(&pool, &sid, d2).await.unwrap());
    }
}
