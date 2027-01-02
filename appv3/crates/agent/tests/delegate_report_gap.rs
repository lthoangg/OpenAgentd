//! From a delegate's last turn to the lead's turn on its report, the report's
//! turn always starts: a handover may read finished for one poll while the
//! next turn is claimed — `agentd run` reads `will_run` once more before it
//! ends — but a lead left with nothing to come fails.

use crate::common::{self, lead::start_lead, CopyRouter};

use appv3_agent::session_activity::will_run;
use appv3_providers::mock::MockProvider;
use std::sync::Arc;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_lead_is_never_finished_between_its_delegates_end_and_the_next_turn() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    common::set_default_model("mock:mock");
    let (lead_mock, worker_mock) = (Arc::new(MockProvider::new(vec![])), Arc::new(MockProvider::new(vec![])));
    let l = start_lead(tmp.path(), CopyRouter::factory(lead_mock.clone(), worker_mock.clone())).await;
    let calls = || lead_mock.calls.lock().unwrap().len();
    for round in 1..=20 {
        let args = serde_json::json!({"message": "look at it"}).to_string();
        worker_mock.turns.lock().unwrap().push_back(MockProvider::text("Found it."));
        lead_mock.turns.lock().unwrap().extend([MockProvider::tool_call("c", "team", &args), MockProvider::text("Asked."), MockProvider::text("It found it.")]);
        l.session
            .handle_user_message(appv3_agent::session::UserMessage { content: "have it looked at".into(), session_id: l.sid.clone(), origin: "user".into(), ..Default::default() })
            .await
            .unwrap();
        while calls() < round * 3 {
            if !will_run(&l.pool, &l.sid).await {
                // The link closing before the report is queued (the bug this
                // test was written for) leaves the lead here for good, and
                // the wait times out; a handover that starts the next turn
                // passes, as it does for `agentd run`'s second read.
                common::wait_until_async(&format!("the report's turn to start (round {round})"), || async { calls() >= round * 3 }).await;
            }
        }
        common::wait_until_async("the lead to finish", || async { !will_run(&l.pool, &l.sid).await }).await;
    }
}
