//! When a signer asks the cloud for the devices waiting to join.
//!
//! The page reads the list from this server every few seconds; each read of
//! the cloud is a signed request that counts against its daily allowance. So
//! the last answer is kept, and the cloud is asked again only when:
//!
//! - its presence socket said a device waits, or just opened (a notice sent
//!   while it was down is lost), or a request was approved or rejected here;
//! - [`QUIET`] passed with that socket open and nothing waiting, in case a
//!   notice was lost. A request lives 10 minutes, so this is well under it;
//! - [`ASKING`] passed otherwise: a device waits (it may give up), the last
//!   read failed, or no socket is open to hear a notice on.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use openagentd_cloud::api::ApiResult;

use super::signer::PendingRow;

const QUIET: Duration = Duration::from_secs(300);
const ASKING: Duration = Duration::from_secs(30);

/// Counts the reasons to read the list again. A read notes the count from
/// before it asked, so a notice that comes during the read causes another.
static NEWS: AtomicU64 = AtomicU64::new(0);

/// The list may have changed: the next read asks the cloud.
pub(super) fn changed() {
    NEWS.fetch_add(1, Ordering::SeqCst);
}

/// The last time the cloud was asked, and what it said.
struct Asked {
    /// The device and account it was asked for.
    by: (String, Option<String>),
    news: u64,
    at: Instant,
    failed: bool,
    rows: Vec<PendingRow>,
}

impl Asked {
    fn due(&self, news: u64, now: Instant, connected: bool) -> bool {
        let quiet = connected && !self.failed && self.rows.is_empty();
        self.news != news || now.duration_since(self.at) >= if quiet { QUIET } else { ASKING }
    }
}

/// Held during a read, so windows asking at the same time share one.
static LAST: tokio::sync::Mutex<Option<Asked>> = tokio::sync::Mutex::const_new(None);

/// The devices waiting, for the device and account `by`: the kept answer, or
/// `read` when one is due. A failed read is reported once; until the next
/// try the answer from before it stands.
pub(super) async fn rows(by: (String, Option<String>), connected: bool, read: impl AsyncFnOnce() -> ApiResult<Vec<PendingRow>>) -> ApiResult<Vec<PendingRow>> {
    let mut last = LAST.lock().await;
    let kept = last.take_if(|a| a.by != by || a.due(NEWS.load(Ordering::SeqCst), Instant::now(), connected));
    if let Some(a) = last.as_ref() {
        return Ok(a.rows.clone());
    }
    let news = NEWS.load(Ordering::SeqCst);
    let answer = read().await;
    let rows = match &answer {
        Ok(rows) => rows.clone(),
        Err(_) => kept.filter(|a| a.by == by).map(|a| a.rows).unwrap_or_default(),
    };
    *last = Some(Asked { by, news, at: Instant::now(), failed: answer.is_err(), rows });
    answer
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row() -> PendingRow {
        PendingRow { enrollment_id: "e".into(), fingerprint: "f".into(), country: None, created_at: None, expires_at: None, kind: None, server: false, client: true }
    }

    fn asked(rows: Vec<PendingRow>, failed: bool) -> Asked {
        Asked { by: ("d".into(), None), news: 3, at: Instant::now(), failed, rows }
    }

    #[test]
    fn a_connected_signer_with_nothing_waiting_asks_every_five_minutes() {
        let a = asked(vec![], false);
        assert!(!a.due(3, a.at + QUIET - Duration::from_secs(1), true));
        assert!(a.due(3, a.at + QUIET, true));
    }

    #[test]
    fn a_notice_asks_at_once() {
        let a = asked(vec![], false);
        assert!(a.due(4, a.at, true));
    }

    #[test]
    fn it_asks_every_thirty_seconds_while_a_device_waits_after_a_failure_and_with_no_socket() {
        for (a, connected) in [(asked(vec![row()], false), true), (asked(vec![], true), true), (asked(vec![], false), false)] {
            assert!(!a.due(3, a.at + ASKING - Duration::from_secs(1), connected));
            assert!(a.due(3, a.at + ASKING, connected));
        }
    }
}
