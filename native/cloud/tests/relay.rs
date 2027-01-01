//! Relay sessions end to end through the fake relay: presence, offer,
//! Noise IK against the verified roster, yamux streams, and revocation.

mod fake_cloud;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

use fake_cloud::accounts::{account, account_with, cloud_via};
use fake_cloud::relay::PresenceMode;
use fake_cloud::Fake;
use openagentd_cloud::account_state::AccountProblem;
use openagentd_cloud::api::Cloud;
use openagentd_cloud::endpoints::Endpoints;
use openagentd_cloud::flows::{self, FlowError, Member};
use openagentd_cloud::keys::{DeviceKeys, Roles};
use openagentd_cloud::mux::Stream;
use openagentd_cloud::relay::{self, EndCause, HostHandler, HostOptions, Join, Keepalive, RelayError, Sessions, TunnelEnd};
use openagentd_cloud::roster::Roster;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::oneshot;

/// A host that echoes each stream back, uppercased, from its roster.
struct Echo {
    roster: Mutex<Roster>,
    me: String,
    rosters: Mutex<Vec<(u64, Vec<String>)>>,
    /// Sessions that ended, as the host saw them.
    ends: Mutex<Vec<TunnelEnd>>,
}

impl HostHandler for Echo {
    fn controller_box(&self, id: &str) -> Option<[u8; 32]> {
        if id == self.me {
            return None;
        }
        self.roster.lock().unwrap().body.client(id).map(|d| d.box_key())
    }
    fn serve(&self, mut stream: Stream, _from: String) {
        tokio::spawn(async move {
            let mut got = Vec::new();
            stream.read_to_end(&mut got).await.unwrap();
            stream.write_all(&got.to_ascii_uppercase()).await.unwrap();
            stream.shutdown().await.unwrap();
        });
    }
    fn on_roster(&self, version: u64, revoked: Vec<String>) {
        self.rosters.lock().unwrap().push((version, revoked));
    }
    fn on_session_end(&self, _from: &str, end: &TunnelEnd) {
        self.ends.lock().unwrap().push(*end);
    }
}

fn echo(server: &Member) -> Arc<Echo> {
    Arc::new(Echo { roster: Mutex::new(server.roster.clone().unwrap()), me: server.cloud.device_id(), rosters: Mutex::new(vec![]), ends: Mutex::new(vec![]) })
}

async fn start_host(server: &Member) -> (Arc<Echo>, Sessions, oneshot::Sender<()>) {
    let handler = echo(server);
    let sessions = Sessions::default();
    let (stop, stop_rx) = oneshot::channel();
    let c = Arc::new(Cloud::new(reqwest::Client::new(), server.cloud.endpoints.clone(), server.cloud.keys.clone(), server.cloud.account_id.clone()));
    tokio::spawn(relay::host(c, relay::http1_client(), handler.clone(), sessions.clone(), Join(Duration::from_millis(2)), stop_rx));
    tokio::time::sleep(Duration::from_millis(200)).await;
    (handler, sessions, stop)
}

#[tokio::test]
async fn a_controller_reaches_the_host_through_the_relay() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (phone, server) = account(&fake, &base).await;
    let (_h, sessions, _stop) = start_host(&server).await;
    let host_box = phone.box_of(&server.cloud.device_id()).unwrap();
    let tunnel = relay::connect(&phone.cloud, &relay::http1_client(), &server.cloud.device_id(), &host_box, Join(Duration::from_millis(2))).await.unwrap();
    for i in 0..3 {
        let mut s = tunnel.session.open().unwrap();
        let body = format!("get /api/health {i} ").repeat(10_000);
        s.write_all(body.as_bytes()).await.unwrap();
        s.shutdown().await.unwrap();
        let mut back = Vec::new();
        s.read_to_end(&mut back).await.unwrap();
        assert_eq!(back, body.to_ascii_uppercase().into_bytes());
    }
    assert_eq!(sessions.count(), 1);
}

/// Sends one stream through `tunnel` and checks the echo.
async fn round_trip(tunnel: &relay::Tunnel, text: &str) {
    let mut s = tunnel.session.open().unwrap();
    s.write_all(text.as_bytes()).await.unwrap();
    s.shutdown().await.unwrap();
    let mut back = Vec::new();
    tokio::time::timeout(Duration::from_secs(5), s.read_to_end(&mut back)).await.unwrap().unwrap();
    assert_eq!(back, text.to_ascii_uppercase().into_bytes());
}

#[tokio::test]
async fn a_paired_session_outlives_its_presence_socket() {
    for code in [4008, 4000, 1011] {
        let fake = Fake::new();
        let base = fake.serve().await;
        let (phone, server) = account(&fake, &base).await;
        let (_h, sessions, _stop) = start_host(&server).await;
        let host_box = phone.box_of(&server.cloud.device_id()).unwrap();
        let tunnel = relay::connect(&phone.cloud, &relay::http1_client(), &server.cloud.device_id(), &host_box, Join(Duration::from_millis(2))).await.unwrap();
        round_trip(&tunnel, "before").await;
        // The daily recycle, another copy taking over, or any blip.
        fake.close_presence(code);
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(fake.1.lock().unwrap().presence.is_empty(), "{code}: presence is gone");
        assert!(!tunnel.session.is_closed(), "{code}: the session ended with presence: {:?}", *tunnel.ended.borrow());
        round_trip(&tunnel, "after").await;
        assert_eq!(sessions.count(), 1, "{code}");
    }
}

#[tokio::test]
async fn a_locked_account_or_removed_host_ends_the_sessions_with_presence() {
    for code in [4011, 4012, 4001] {
        let fake = Fake::new();
        let base = fake.serve().await;
        let (phone, server) = account(&fake, &base).await;
        let (_h, sessions, _stop) = start_host(&server).await;
        let host_box = phone.box_of(&server.cloud.device_id()).unwrap();
        let mut tunnel = relay::connect(&phone.cloud, &relay::http1_client(), &server.cloud.device_id(), &host_box, Join(Duration::from_millis(2))).await.unwrap();
        fake.close_presence(code);
        let closed = tokio::time::timeout(Duration::from_secs(5), tunnel.wait_closed()).await.expect("the session ends");
        assert_eq!(closed, code);
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(sessions.count(), 0, "{code}");
    }
}

#[tokio::test]
async fn presence_that_never_opens_times_out() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    // The upgrade is never answered in time.
    fake.1.lock().unwrap().presence_delay = Some(Duration::from_secs(5));
    let (presence, _stop) = spawn_presence(&server, HostOptions { open_timeout: Duration::from_millis(300), ..HostOptions::default() });
    let ended = tokio::time::timeout(Duration::from_secs(3), presence).await.expect("it gives up on its own").unwrap();
    assert_eq!(ended, RelayError::TimedOut);
}

#[tokio::test]
async fn the_usage_view_says_which_hosts_are_online() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (phone, server) = account(&fake, &base).await;
    let host = server.cloud.device_id();
    // Never opened presence: not listed (the caller reads that as offline).
    let usage = phone.cloud.relay_usage().await.unwrap();
    assert!(usage.hosts.is_empty(), "{usage:?}");
    assert_eq!(usage.online().unwrap().get(&host), None);
    let (_h, _sessions, stop) = start_host(&server).await;
    let online = phone.cloud.relay_usage().await.unwrap().online().unwrap();
    assert_eq!(online.get(&host), Some(&true));
    stop.send(()).unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let online = phone.cloud.relay_usage().await.unwrap().online().unwrap();
    assert_eq!(online.get(&host), Some(&false));
    // A cloud that does not say: unknown, not offline.
    fake.0.lock().unwrap().usage_without_online = true;
    let usage = phone.cloud.relay_usage().await.unwrap();
    assert_eq!(usage.hosts.len(), 1);
    assert_eq!(usage.online(), None);
}

#[tokio::test]
async fn a_server_only_device_cannot_open_sessions() {
    let fake = Fake::new();
    let base = fake.serve().await;
    // The first device is a computer that only serves.
    let (computer, server) = account_with(&fake, &base, Roles::SERVER).await;
    assert!(!computer.is_client());
    let (_h, sessions, _stop) = start_host(&server).await;
    let host_box = computer.box_of(&server.cloud.device_id()).unwrap();
    let r = relay::connect(&computer.cloud, &relay::http1_client(), &server.cloud.device_id(), &host_box, Join::default()).await;
    assert!(matches!(r, Err(RelayError::Handshake) | Err(RelayError::Closed(4002))), "{:?}", r.err());
    assert_eq!(sessions.count(), 0);
}

#[tokio::test]
async fn a_controller_with_the_wrong_host_key_fails_the_handshake() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (phone, server) = account(&fake, &base).await;
    let (_h, _s, _stop) = start_host(&server).await;
    // A box key that is not the host's: the cloud could not answer for it.
    let wrong = DeviceKeys::generate().r#box.public();
    let r = relay::connect(&phone.cloud, &relay::http1_client(), &server.cloud.device_id(), &wrong, Join::default()).await;
    assert!(matches!(r, Err(RelayError::Handshake) | Err(RelayError::Closed(_))), "{:?}", r.err());
}

#[tokio::test]
async fn removing_a_device_closes_its_sessions_with_4001() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, server) = account(&fake, &base).await;
    let (handler, sessions, _stop) = start_host(&server).await;
    let host_box = phone.box_of(&server.cloud.device_id()).unwrap();
    let mut tunnel = relay::connect(&phone.cloud, &relay::http1_client(), &server.cloud.device_id(), &host_box, Join::default()).await.unwrap();
    // The host's own decision: revoke the controller's sessions.
    sessions.revoke(&phone.cloud.device_id());
    let code = tokio::time::timeout(Duration::from_secs(5), tunnel.wait_closed()).await.unwrap();
    assert_eq!(code, 4001);
    // Each side says how it ended: the host closed it, the phone was closed.
    let end = tunnel.wait_ended().await.unwrap();
    assert_eq!((end.cause, end.code), (EndCause::Closed, 4001));
    tokio::time::sleep(Duration::from_millis(100)).await;
    let host_end = handler.ends.lock().unwrap().last().copied().expect("the host saw the session end");
    assert_eq!((host_end.cause, host_end.code), (EndCause::Local, 4001));
    // A 4001 is unsigned (here the host sent it): only a signal, and the
    // signed roster fetch says the phone is still in the account.
    assert_eq!(openagentd_cloud::account_state::from_close_code(code), Some(AccountProblem::RemovalSignal));
    assert!(matches!(phone.confirm_removal().await, flows::Removal::NotRemoved(_)));
    // A roster write reaches the host's presence socket.
    phone.remove(&server.cloud.device_id()).await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let seen = handler.rosters.lock().unwrap().clone();
    assert_eq!(seen.last().unwrap().1, vec![server.cloud.device_id()]);
    // The server checks with a signed request, and that confirms it.
    let mut server = server;
    assert!(matches!(server.confirm_removal().await, flows::Removal::Removed));
}

#[tokio::test]
async fn a_removal_signal_without_a_signed_answer_keeps_the_keys() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, mut server) = account(&fake, &base).await;
    // The cloud cannot be reached: no signed answer, so no erase.
    server.cloud.endpoints = Endpoints::custom("http://127.0.0.1:9", "https://account.openagentd.dev");
    assert!(matches!(server.confirm_removal().await, flows::Removal::Unsure(_)));
    // A relay `revoked` answer to a signed request is still only a signal.
    server.cloud.endpoints = Endpoints::custom(&base, "https://account.openagentd.dev");
    let account = server.account_id().unwrap().to_string();
    fake.set_problem(&account, Some((401, serde_json::json!({"error": "revoked"}))));
    assert!(matches!(server.confirm_removal().await, flows::Removal::Unsure(FlowError::Problem(AccountProblem::RemovalSignal))));
    fake.set_problem(&account, None);
    assert!(matches!(server.confirm_removal().await, flows::Removal::NotRemoved(_)));
}

#[tokio::test]
async fn a_leave_is_announced_without_a_new_version() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    let (handler, _sessions, _stop) = start_host(&server).await;
    let version = server.roster.as_ref().unwrap().version();
    server.cloud.leave().await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let seen = handler.rosters.lock().unwrap().clone();
    // The stored version is unchanged; the host itself is listed.
    assert_eq!(seen.last().unwrap(), &(version, vec![server.cloud.device_id()]));
}

#[tokio::test]
async fn an_unavailable_account_refuses_the_relay() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (phone, server) = account(&fake, &base).await;
    let account = phone.account_id().unwrap().to_string();
    fake.set_problem(&account, Some((403, serde_json::json!({"error": "account_unavailable"}))));
    let host_box = phone.box_of(&server.cloud.device_id()).unwrap();
    let r = relay::connect(&phone.cloud, &relay::http1_client(), &server.cloud.device_id(), &host_box, Join::default()).await;
    assert_eq!(r.err().and_then(|e| e.problem()), Some(AccountProblem::Unavailable));
}

/// A host whose streams write `n` small chunks back, separately.
struct Chatty {
    roster: Mutex<Roster>,
    me: String,
    n: usize,
}

impl HostHandler for Chatty {
    fn controller_box(&self, id: &str) -> Option<[u8; 32]> {
        if id == self.me {
            return None;
        }
        self.roster.lock().unwrap().body.client(id).map(|d| d.box_key())
    }
    fn serve(&self, mut stream: Stream, _from: String) {
        let n = self.n;
        tokio::spawn(async move {
            let mut one = [0u8; 1];
            let _ = stream.read(&mut one).await;
            for _ in 0..n {
                stream.write_all(b"0123456789").await.unwrap();
                stream.flush().await.unwrap();
            }
            stream.shutdown().await.unwrap();
        });
    }
    fn on_roster(&self, _: u64, _: Vec<String>) {}
}

async fn start_chatty(server: &Member, n: usize, join: Join) -> (Sessions, oneshot::Sender<()>) {
    let handler = Arc::new(Chatty { roster: Mutex::new(server.roster.clone().unwrap()), me: server.cloud.device_id(), n });
    let sessions = Sessions::default();
    let (stop, stop_rx) = oneshot::channel();
    let c = Arc::new(Cloud::new(reqwest::Client::new(), server.cloud.endpoints.clone(), server.cloud.keys.clone(), server.cloud.account_id.clone()));
    tokio::spawn(relay::host(c, relay::http1_client(), handler, sessions.clone(), join, stop_rx));
    tokio::time::sleep(Duration::from_millis(200)).await;
    (sessions, stop)
}

#[tokio::test]
async fn small_writes_are_joined_into_few_messages() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (phone, server) = account(&fake, &base).await;
    let (_s, _stop) = start_chatty(&server, 200, Join::default()).await;
    let host_box = phone.box_of(&server.cloud.device_id()).unwrap();
    let tunnel = relay::connect(&phone.cloud, &relay::http1_client(), &server.cloud.device_id(), &host_box, Join::default()).await.unwrap();
    let before = fake.1.lock().unwrap().host_frames.len();
    let mut s = tunnel.session.open().unwrap();
    s.write_all(b"go").await.unwrap();
    let mut back = Vec::new();
    s.read_to_end(&mut back).await.unwrap();
    assert_eq!(back.len(), 2000);
    let frames = fake.1.lock().unwrap().host_frames[before..].to_vec();
    // 200 writes (plus window updates and FIN) in a few 50 ms windows.
    assert!(frames.len() <= 8, "{frames:?}");
    assert!(frames.iter().all(|&n| n <= openagentd_cloud::noise::MAX_MESSAGE), "{frames:?}");
}

#[tokio::test]
async fn large_writes_are_split_at_the_noise_limit() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (phone, server) = account(&fake, &base).await;
    let (_h, _s, _stop) = start_host(&server).await;
    let host_box = phone.box_of(&server.cloud.device_id()).unwrap();
    let tunnel = relay::connect(&phone.cloud, &relay::http1_client(), &server.cloud.device_id(), &host_box, Join::default()).await.unwrap();
    let mut s = tunnel.session.open().unwrap();
    let body = vec![b'a'; 200_000];
    s.write_all(&body).await.unwrap();
    s.shutdown().await.unwrap();
    let mut back = Vec::new();
    s.read_to_end(&mut back).await.unwrap();
    assert_eq!(back.len(), body.len());
    let frames = fake.1.lock().unwrap().host_frames.clone();
    assert!(frames.iter().all(|&n| n <= openagentd_cloud::noise::MAX_MESSAGE));
    assert!(frames.contains(&openagentd_cloud::noise::MAX_MESSAGE), "a full message was sent: {frames:?}");
}

#[tokio::test]
async fn pause_holds_the_hosts_writes_until_resume() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (phone, server) = account(&fake, &base).await;
    let (sessions, _stop) = start_chatty(&server, 5, Join(Duration::from_millis(2))).await;
    let host_box = phone.box_of(&server.cloud.device_id()).unwrap();
    let tunnel = relay::connect(&phone.cloud, &relay::http1_client(), &server.cloud.device_id(), &host_box, Join(Duration::from_millis(2))).await.unwrap();
    let to_host = fake.1.lock().unwrap().to_host.last().unwrap().clone();
    let ctl = |t: &str| axum::extract::ws::Message::Text(serde_json::json!({"type": t}).to_string().into());
    // A resume with nothing paused is harmless; pause twice is one pause.
    to_host.send(ctl("resume")).unwrap();
    to_host.send(ctl("pause")).unwrap();
    to_host.send(ctl("pause")).unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let before = fake.1.lock().unwrap().host_frames.len();
    let mut s = tunnel.session.open().unwrap();
    s.write_all(b"go").await.unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(fake.1.lock().unwrap().host_frames.len(), before, "nothing is written while paused");
    to_host.send(ctl("resume")).unwrap();
    to_host.send(ctl("resume")).unwrap();
    let mut back = Vec::new();
    tokio::time::timeout(Duration::from_secs(5), s.read_to_end(&mut back)).await.unwrap().unwrap();
    assert_eq!(back.len(), 50);

    // A revoke while paused still closes the session.
    to_host.send(ctl("pause")).unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let mut s2 = tunnel.session.open().unwrap();
    s2.write_all(b"go").await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    sessions.revoke(&phone.cloud.device_id());
    let mut tunnel = tunnel;
    let code = tokio::time::timeout(Duration::from_secs(5), tunnel.wait_closed()).await.unwrap();
    assert_eq!(code, 4001);
}

/// A host that answers every stream with a video of `size` bytes, while it
/// reads whatever the controller uploads on it.
struct Videos {
    roster: Mutex<Roster>,
    size: usize,
}

impl HostHandler for Videos {
    fn controller_box(&self, id: &str) -> Option<[u8; 32]> {
        self.roster.lock().unwrap().body.client(id).map(|d| d.box_key())
    }
    fn serve(&self, stream: Stream, _from: String) {
        let video = vec![b'v'; self.size];
        tokio::spawn(async move {
            let (mut r, mut w) = tokio::io::split(stream);
            let mut uploaded = tokio::io::sink();
            let _ = tokio::join!(tokio::io::copy(&mut r, &mut uploaded), async {
                w.write_all(&video).await?;
                w.shutdown().await
            });
        });
    }
    fn on_roster(&self, _: u64, _: Vec<String>) {}
}

/// More than a sender may have on its way, with room for acks that a busy
/// machine sends late, and well below the relay's 4 MiB.
const PEAK_AT_MOST: usize = 3 * 1024 * 1024;

/// Watches four videos at once, uploading `up` bytes on each stream.
async fn watch_four(tunnel: &relay::Tunnel, up: usize) -> Vec<Result<usize, String>> {
    let all = futures_util::future::join_all((0..4).map(|_| watch(tunnel, up)));
    tokio::time::timeout(Duration::from_secs(60), all).await.expect("the transfers finish")
}

async fn start_videos(fake: &Fake, size: usize) -> (relay::Tunnel, oneshot::Sender<()>) {
    let base = fake.serve().await;
    let (phone, server) = account(fake, &base).await;
    let handler = Arc::new(Videos { roster: Mutex::new(server.roster.clone().unwrap()), size });
    let (stop, stop_rx) = oneshot::channel();
    let c = Arc::new(Cloud::new(reqwest::Client::new(), server.cloud.endpoints.clone(), server.cloud.keys.clone(), server.cloud.account_id.clone()));
    tokio::spawn(relay::host(c, relay::http1_client(), handler, Sessions::default(), Join::default(), stop_rx));
    tokio::time::sleep(Duration::from_millis(200)).await;
    let host_box = phone.box_of(&server.cloud.device_id()).unwrap();
    let tunnel = relay::connect(&phone.cloud, &relay::http1_client(), &server.cloud.device_id(), &host_box, Join::default()).await.unwrap();
    (tunnel, stop)
}

/// Uploads `up` bytes on a stream of its own while it downloads the video.
async fn watch(tunnel: &relay::Tunnel, up: usize) -> Result<usize, String> {
    let (mut r, mut w) = tokio::io::split(tunnel.session.open().unwrap());
    let body = vec![b'u'; up];
    let upload = async {
        w.write_all(&body).await?;
        w.shutdown().await
    };
    let mut back = Vec::new();
    let (sent, got) = tokio::join!(upload, r.read_to_end(&mut back));
    sent.and(got).map_err(|e| format!("{e} {:?}", *tunnel.ended.borrow()))
}

/// A chat page with several videos on a slow phone: each stream may have
/// 2 MiB on its way, and all of them together used to pass the relay's
/// 4 MiB, which closed the session (4007).
#[tokio::test]
async fn several_large_answers_at_once_stay_within_the_relays_backlog() {
    let fake = Fake::new();
    fake.1.lock().unwrap().controller_delay = Some(Duration::from_millis(5));
    let size = 3 * 1024 * 1024;
    let (tunnel, _stop) = start_videos(&fake, size).await;
    let all = watch_four(&tunnel, 1).await;
    assert!(all.iter().all(|r| r == &Ok(size)), "{all:?}");
    let peak = fake.1.lock().unwrap().peak_unacked[0];
    assert!(peak <= PEAK_AT_MOST, "{peak}");
}

/// Both sides full at once: neither waits for the other for ever.
#[tokio::test]
async fn large_transfers_both_ways_at_once_finish() {
    let fake = Fake::new();
    fake.1.lock().unwrap().controller_delay = Some(Duration::from_millis(2));
    let size = 3 * 1024 * 1024;
    let (tunnel, _stop) = start_videos(&fake, size).await;
    let all = watch_four(&tunnel, size).await;
    assert!(all.iter().all(|r| r == &Ok(size)), "{all:?}");
    let peak = fake.1.lock().unwrap().peak_unacked;
    assert!(peak.iter().all(|&p| p <= PEAK_AT_MOST), "{peak:?}");
}

#[tokio::test]
async fn pause_stops_a_host_with_much_more_to_send() {
    let fake = Fake::new();
    // Slow enough that the videos are still on their way below.
    fake.1.lock().unwrap().controller_delay = Some(Duration::from_millis(20));
    let (tunnel, _stop) = start_videos(&fake, 3 * 1024 * 1024).await;
    let to_host = fake.1.lock().unwrap().to_host.last().unwrap().clone();
    let ctl = |t: &str| axum::extract::ws::Message::Text(serde_json::json!({"type": t}).to_string().into());
    let sent = || fake.1.lock().unwrap().host_frames.len();
    let watching = watch_four(&tunnel, 1);
    let pausing = async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        to_host.send(ctl("pause")).unwrap();
        // The frame already being written may still arrive, late on a busy
        // machine. A host that ignores the pause is quiet only once it has
        // sent everything.
        let mut before = sent();
        loop {
            tokio::time::sleep(Duration::from_millis(300)).await;
            let now = sent();
            if now == before {
                break;
            }
            before = now;
        }
        let bytes: usize = fake.1.lock().unwrap().host_frames.iter().sum();
        assert!(bytes < 4 * 3 * 1024 * 1024, "nothing is written while paused: {bytes}");
        to_host.send(ctl("resume")).unwrap();
    };
    let (all, ()) = tokio::join!(watching, pausing);
    assert!(all.iter().all(|r| r == &Ok(3 * 1024 * 1024)), "{all:?}");
}

/// Keepalive timings a test can wait out: ping every 30 ms, dead after 150 ms.
const QUICK: Keepalive = Keepalive { every: Duration::from_millis(30), dead_after: Duration::from_millis(150), wall_clock: SystemTime::now };

/// The client a host's presence runs with (one per process in the app).
fn presence_cloud(server: &Member) -> Arc<Cloud> {
    Arc::new(Cloud::new(reqwest::Client::new(), server.cloud.endpoints.clone(), server.cloud.keys.clone(), server.cloud.account_id.clone()))
}

/// Starts presence for `server` with `opts`; the handle says how it ended.
fn spawn_presence(server: &Member, opts: HostOptions) -> (tokio::task::JoinHandle<RelayError>, oneshot::Sender<()>) {
    spawn_presence_on(presence_cloud(server), server, opts)
}

fn spawn_presence_on(c: Arc<Cloud>, server: &Member, opts: HostOptions) -> (tokio::task::JoinHandle<RelayError>, oneshot::Sender<()>) {
    let handler = echo(server);
    let (stop, stop_rx) = oneshot::channel();
    (tokio::spawn(relay::host_with(c, relay::http1_client(), handler, Sessions::default(), stop_rx, opts)), stop)
}

/// The cloud's `app_version` rule (spec section 5): `MAJOR.MINOR.PATCH`,
/// an optional `-pre-release`, no leading `v`, at most 32 characters.
fn cloud_accepts_app_version(v: &str) -> bool {
    let (core, pre) = match v.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (v, None),
    };
    let parts: Vec<&str> = core.split('.').collect();
    v.len() <= 32
        && parts.len() == 3
        && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
        && pre.is_none_or(|p| !p.is_empty() && p.split('.').all(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')))
}

#[test]
fn the_app_version_rule_matches_the_cloud() {
    for ok in ["0.15.0", "3.64.0", "0.15.0-beta.1", "10.0.12-rc1"] {
        assert!(cloud_accepts_app_version(ok), "{ok}");
    }
    for bad in ["v0.15.0", "0.15", "0.15.0.1", "0.15.0-", "0.15.0+build", "", "1.2.3-aaaaaaaaaaaaaaaaaaaaaaaaaaaa"] {
        assert!(!cloud_accepts_app_version(bad), "{bad}");
    }
}

#[tokio::test]
async fn the_host_reports_its_app_version_when_it_asks_for_a_relay_token() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    let c =
        Arc::new(Cloud::new(reqwest::Client::new(), server.cloud.endpoints.clone(), server.cloud.keys.clone(), server.cloud.account_id.clone()).with_app_version("0.15.0-beta.1"));
    let (opened_tx, mut opened) = tokio::sync::watch::channel(false);
    let (presence, stop) = spawn_presence_on(c, &server, HostOptions { opened: Some(opened_tx), ..HostOptions::default() });
    tokio::time::timeout(Duration::from_secs(5), opened.wait_for(|open| *open)).await.expect("presence opens").unwrap();
    let body = fake.0.lock().unwrap().relay_token_bodies.last().cloned().expect("a relay token was asked for");
    assert_eq!(body, serde_json::json!({ "app_version": "0.15.0-beta.1" }));
    assert!(cloud_accepts_app_version(body["app_version"].as_str().unwrap()));
    stop.send(()).unwrap();
    presence.await.unwrap();
}

#[tokio::test]
async fn a_client_without_an_app_version_sends_an_empty_body() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    let c = Cloud::new(reqwest::Client::new(), server.cloud.endpoints.clone(), server.cloud.keys.clone(), server.cloud.account_id.clone());
    c.fetch_relay_token().await.unwrap();
    // A detached client keeps the version it was given.
    c.with_app_version("3.64.0").detached().fetch_relay_token().await.unwrap();
    let bodies = fake.0.lock().unwrap().relay_token_bodies.clone();
    assert_eq!(bodies, vec![serde_json::json!({}), serde_json::json!({ "app_version": "3.64.0" })]);
}

#[tokio::test]
async fn the_deadline_fires_when_neither_pong_nor_protocol_pong_arrives() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    fake.1.lock().unwrap().mode = PresenceMode::Silent;
    let (presence, _stop) = spawn_presence(&server, HostOptions { keepalive: QUICK, ..HostOptions::default() });
    let ended = tokio::time::timeout(Duration::from_secs(3), presence).await.expect("presence gives up a silent socket").unwrap();
    assert_eq!(ended, RelayError::Network);
}

#[tokio::test]
async fn presence_stays_up_past_several_deadlines_while_the_relay_answers() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    let (presence, stop) = spawn_presence(&server, HostOptions { keepalive: QUICK, ..HostOptions::default() });
    tokio::time::sleep(QUICK.dead_after * 6).await;
    assert!(!presence.is_finished(), "pongs keep it alive");
    assert_eq!(fake.1.lock().unwrap().presence_opens, 1);
    stop.send(()).unwrap();
    assert_eq!(presence.await.unwrap(), RelayError::Closed(1000));
}

/// Milliseconds the test clock is ahead of the real wall clock.
static SLEPT_MS: AtomicU64 = AtomicU64::new(0);

fn slept_clock() -> SystemTime {
    SystemTime::now() + Duration::from_millis(SLEPT_MS.load(Ordering::Relaxed))
}

#[tokio::test]
async fn presence_reconnects_at_once_when_the_wall_clock_says_the_machine_slept() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    // A long deadline: only the clock jump can end it within the test.
    let keepalive = Keepalive { every: Duration::from_millis(30), dead_after: Duration::from_secs(60), wall_clock: SystemTime::now };
    let (presence, _stop) = spawn_presence(&server, HostOptions { keepalive, wall_clock: slept_clock, ..HostOptions::default() });
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!presence.is_finished());
    SLEPT_MS.store(61_000, Ordering::Relaxed);
    let ended = tokio::time::timeout(Duration::from_secs(2), presence).await.expect("the jump ends it at the next ping").unwrap();
    assert_eq!(ended, RelayError::Network);
}

#[tokio::test]
async fn presence_says_open_only_once_the_socket_opened_and_closed_once_it_ends() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    fake.1.lock().unwrap().presence_delay = Some(Duration::from_millis(600));
    let (opened_tx, mut opened) = tokio::sync::watch::channel(false);
    let (presence, stop) = spawn_presence(&server, HostOptions { opened: Some(opened_tx), ..HostOptions::default() });
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!*opened.borrow(), "not open while the upgrade is pending");
    tokio::time::timeout(Duration::from_secs(5), opened.wait_for(|open| *open)).await.expect("open once the upgrade answers").unwrap();
    stop.send(()).unwrap();
    presence.await.unwrap();
    assert!(!*opened.borrow(), "closed once presence ended");
}

#[tokio::test]
async fn the_host_sends_text_pings_and_stays_connected_to_a_relay_that_answers_pong() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    let c = presence_cloud(&server);
    let (presence, stop) = spawn_presence_on(c.clone(), &server, HostOptions { keepalive: QUICK, ..HostOptions::default() });
    tokio::time::sleep(QUICK.dead_after * 6).await;
    assert!(!presence.is_finished(), "still connected");
    let (text_pings, opens) = {
        let r = fake.1.lock().unwrap();
        (r.text_pings, r.presence_opens)
    };
    assert!(text_pings >= 3, "text pings sent: {text_pings}");
    assert_eq!(opens, 1);
    assert!(c.text_keepalive());
    stop.send(()).unwrap();
    assert_eq!(presence.await.unwrap(), RelayError::Closed(1000));
}

#[tokio::test]
async fn an_old_relay_that_closes_1003_on_a_text_ping_gets_one_reconnect_and_no_more_text_pings() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    fake.1.lock().unwrap().mode = PresenceMode::Old;
    let c = presence_cloud(&server);
    let (presence, _stop) = spawn_presence_on(c.clone(), &server, HostOptions { keepalive: QUICK, ..HostOptions::default() });
    let ended = tokio::time::timeout(Duration::from_secs(3), presence).await.expect("the old relay closes it").unwrap();
    assert_eq!(ended, RelayError::Closed(1003));
    assert!(!c.text_keepalive(), "no text keepalive from now on");
    // The caller reconnects as usual: protocol pings only, and it stays up.
    let (presence, stop) = spawn_presence_on(c.clone(), &server, HostOptions { keepalive: QUICK, ..HostOptions::default() });
    tokio::time::sleep(QUICK.dead_after * 6).await;
    assert!(!presence.is_finished(), "the reconnect stays up");
    let (text_pings, opens) = {
        let r = fake.1.lock().unwrap();
        (r.text_pings, r.presence_opens)
    };
    assert_eq!(text_pings, 1, "one text ping, before the downgrade");
    assert_eq!(opens, 2, "one reconnect");
    stop.send(()).unwrap();
    assert_eq!(presence.await.unwrap(), RelayError::Closed(1000));
}

#[tokio::test]
async fn a_1003_after_a_pong_is_a_real_close_not_a_downgrade() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    let c = presence_cloud(&server);
    let (presence, _stop) = spawn_presence_on(c.clone(), &server, HostOptions { keepalive: QUICK, ..HostOptions::default() });
    while fake.1.lock().unwrap().text_pings == 0 {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // The pong is answered at once; give it time to arrive.
    tokio::time::sleep(Duration::from_millis(200)).await;
    fake.close_presence(1003);
    let ended = tokio::time::timeout(Duration::from_secs(3), presence).await.unwrap().unwrap();
    assert_eq!(ended, RelayError::Closed(1003));
    assert!(c.text_keepalive(), "the relay had answered pong: keep the text keepalive");
}

#[tokio::test]
async fn a_quiet_tunnel_stays_up_when_protocol_pings_get_no_pong() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (phone, server) = account(&fake, &base).await;
    // Both devices reach the relay where protocol pings get no answer
    // either can read: only the text keepalive comes back.
    let via = fake_cloud::proxy::without_protocol_pongs(&base).await;
    let opts = HostOptions { keepalive: QUICK, join: Join(Duration::from_millis(2)), ..HostOptions::default() };
    let (_presence, _stop) = spawn_presence_on(Arc::new(cloud_via(&server, &via)), &server, opts);
    tokio::time::sleep(Duration::from_millis(200)).await;
    let host_box = phone.box_of(&server.cloud.device_id()).unwrap();
    let tunnel = relay::connect_with(&cloud_via(&phone, &via), &relay::http1_client(), &server.cloud.device_id(), &host_box, Join(Duration::from_millis(2)), QUICK).await.unwrap();
    // Nothing to say for several deadlines.
    tokio::time::sleep(QUICK.dead_after * 6).await;
    assert!(!tunnel.session.is_closed(), "the quiet tunnel is still open, but it ended: {:?}", *tunnel.ended.borrow());
    // And it still carries a request.
    let mut s = tunnel.session.open().unwrap();
    s.write_all(b"still here").await.unwrap();
    s.shutdown().await.unwrap();
    let mut back = Vec::new();
    tokio::time::timeout(Duration::from_secs(5), s.read_to_end(&mut back)).await.unwrap().unwrap();
    assert_eq!(back, b"STILL HERE");
    assert!(fake.1.lock().unwrap().data_text_pings >= 3);
}

#[tokio::test]
async fn an_old_relay_that_closes_a_data_socket_on_a_text_ping_gets_one_reconnect_with_protocol_pings_only() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (phone, server) = account(&fake, &base).await;
    let opts = HostOptions { keepalive: QUICK, join: Join(Duration::from_millis(2)), ..HostOptions::default() };
    let host_cloud = presence_cloud(&server);
    let (_presence, _stop) = spawn_presence_on(host_cloud.clone(), &server, opts);
    tokio::time::sleep(Duration::from_millis(200)).await;
    fake.1.lock().unwrap().data_old = true;
    let host_box = phone.box_of(&server.cloud.device_id()).unwrap();
    let mut first = relay::connect_with(&phone.cloud, &relay::http1_client(), &server.cloud.device_id(), &host_box, Join(Duration::from_millis(2)), QUICK).await.unwrap();
    let end = tokio::time::timeout(Duration::from_secs(3), first.wait_ended()).await.expect("the old relay closes it").unwrap();
    assert_eq!((end.cause, end.code, end.ponged), (EndCause::Closed, 1003, false));
    assert!(!phone.cloud.text_keepalive(), "no text keepalive from this phone from now on");
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!host_cloud.text_keepalive(), "nor from the host, which saw the same close");
    // The reconnect sends protocol pings only, and stays up.
    let pings = fake.1.lock().unwrap().data_text_pings;
    let second = relay::connect_with(&phone.cloud, &relay::http1_client(), &server.cloud.device_id(), &host_box, Join(Duration::from_millis(2)), QUICK).await.unwrap();
    tokio::time::sleep(QUICK.dead_after * 6).await;
    assert!(!second.session.is_closed(), "the reconnect stays up: {:?}", *second.ended.borrow());
    assert_eq!(fake.1.lock().unwrap().data_text_pings, pings, "no text ping after the downgrade");
}
