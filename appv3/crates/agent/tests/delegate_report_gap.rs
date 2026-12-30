//! From a delegate's last turn to the lead's turn on its report, no look at
//! the lead finds it with nothing to come: `agentd run` ends at the first one.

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
            let more = will_run(&l.pool, &l.sid).await;
            assert!(more || calls() == round * 3, "round {round}: read as finished before the report's turn");
        }
        common::wait_until_async("the lead to finish", || async { !will_run(&l.pool, &l.sid).await }).await;
    }
}
