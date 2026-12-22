//! Accounts on the fake cloud as the end-to-end tests make them: a device
//! signed in through the device code, and a phone with a server joined.

use std::time::Duration;

use openagentd_cloud::api::Cloud;
use openagentd_cloud::endpoints::Endpoints;
use openagentd_cloud::flows::{self, GenesisDraft, Member, Pace};
use openagentd_cloud::keys::{DeviceKeys, Roles};

use super::Fake;

pub const FAST: Pace = Pace { every: Duration::from_millis(20), timeout: Duration::from_secs(10) };

/// A new device on the cloud at `base`.
pub fn cloud(base: &str) -> Cloud {
    Cloud::new(reqwest::Client::new(), Endpoints::custom(base, "https://account.openagentd.dev"), DeviceKeys::generate(), None)
}

/// `member`'s device on the cloud at `base`.
pub fn cloud_via(member: &Member, base: &str) -> Cloud {
    Cloud::new(reqwest::Client::new(), Endpoints::custom(base, "https://account.openagentd.dev"), member.cloud.keys.clone(), member.cloud.account_id.clone())
}

/// Signs `c` in to `account`, approving its device code on the fake.
pub async fn sign_in(fake: &Fake, c: &Cloud, account: &str) -> flows::Session {
    let code = c.device_code().await.unwrap();
    fake.approve(&code.user_code, account);
    flows::wait_for_session(c, &code, None).await.unwrap()
}

/// A phone (signer, client) and a server (member, server only) in one account.
pub async fn account(fake: &Fake, base: &str) -> (Member, Member) {
    account_with(fake, base, Roles::CLIENT).await
}

/// Like [`account`], with the first device's roles chosen.
pub async fn account_with(fake: &Fake, base: &str, first: Roles) -> (Member, Member) {
    let account = fake.new_account();
    let mut phone = Member::new(cloud(base), None);
    phone.cloud.roles = first;
    let s = sign_in(fake, &phone.cloud, &account).await;
    flows::genesis(&mut phone, &s, GenesisDraft::new()).await.unwrap();
    let mut server = Member::new(cloud(base), None);
    server.cloud.roles = Roles::SERVER;
    let s = sign_in(fake, &server.cloud, &account).await;
    let req = flows::request_to_join(&mut server, &s).await.unwrap();
    let p = phone.cloud.pending_list().await.unwrap().remove(0);
    let mut a = flows::begin_approval(&mut phone, p).await.unwrap();
    let jc = flows::await_signer(&mut server, &req, FAST).await.unwrap();
    flows::await_reveal(&mut phone, &mut a, FAST).await.unwrap();
    let (r1, r2) = tokio::join!(flows::confirm_approval(&mut phone, a, flows::Grant { signer: false, roles: Roles::SERVER }), flows::await_added(&mut server, jc, &req, FAST));
    r1.unwrap();
    r2.unwrap();
    (phone, server)
}
