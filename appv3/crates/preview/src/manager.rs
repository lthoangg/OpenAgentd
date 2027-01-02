//! Preview registry: one listener per (workspace, backend, audience).
//!
//! The human's Preview tab and the agent never share a listener, so they
//! never share a page: the agent's clicks cannot move the page the human
//! reads, and only the agent's page takes the agent's commands.

use crate::agent::AgentChannel;
use crate::console::{ConsoleBuffer, ConsoleEntry};
use crate::target::Backend;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::watch;

/// Most listeners kept open at once for each [`Audience`]; its least recently
/// used one closes, so the agent's pages never close the human's.
pub const MAX_PREVIEWS: usize = 8;
/// A preview with no open connection closes after this long.
pub const IDLE_SECS: u64 = 30 * 60;
/// Most extra loopback ports (device relays) one preview answers on.
pub const MAX_ALIAS_PORTS: usize = 4;
/// Most tunnels (`/api/preview/{id}/tunnel`) open into one preview.
pub const MAX_TUNNELS: usize = 32;
/// A page the agent opened stays wanted (an app window keeps it loaded out
/// of sight) until the agent has not used it for this long.
pub const AGENT_PAGE_TTL_SECS: u64 = 15 * 60;
/// How often lapsed holds on agent pages are looked for.
const SWEEP_EVERY_SECS: u64 = 5;
/// Counts the agent's opens and uses of pages, so the latest can be told.
static AGENT_ORDER: AtomicU64 = AtomicU64::new(1);

/// Whose page a listener serves.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Audience {
    /// The Preview tab, and file tabs that show a page.
    Human,
    /// The agent's `preview` tool, loaded out of sight.
    Agent,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct PreviewInfo {
    pub id: String,
    pub workspace: String,
    pub audience: Audience,
    /// `url` for a dev server, `file` for a workspace directory.
    pub kind: &'static str,
    /// The proxied origin or the served directory.
    pub target: String,
    /// The listener's port.
    pub port: u16,
    /// Where the iframe loads the preview from.
    pub origin: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PreviewError {
    Invalid(String),
    Bind(String),
}

impl fmt::Display for PreviewError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PreviewError::Invalid(m) | PreviewError::Bind(m) => f.write_str(m),
        }
    }
}

impl std::error::Error for PreviewError {}

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub struct Entry {
    pub id: String,
    pub workspace: String,
    pub audience: Audience,
    pub backend: Backend,
    pub port: u16,
    last_active: AtomicU64,
    active: AtomicUsize,
    console: Mutex<ConsoleBuffer>,
    /// Commands from the agent to its page. A human's page polls too, which
    /// keeps its listener from closing as idle, but is never sent any.
    pub agent: AgentChannel,
    /// Ports of device relays that reach this listener through a tunnel:
    /// their pages send `Host: 127.0.0.1:<relay port>`.
    alias_ports: Mutex<VecDeque<u16>>,
    tunnels: AtomicUsize,
    stop: watch::Sender<bool>,
    /// What the agent opened here and which sessions use it.
    agent_page: Mutex<AgentPage>,
    /// Its place among the pages the agent opened or used ([`AGENT_ORDER`]);
    /// 0 for a page the agent never touched.
    agent_order: AtomicU64,
}

/// The page the agent opened in a preview and the sessions holding it.
#[derive(Default)]
struct AgentPage {
    /// What the agent opened (`{"kind": "url", "url"}` or `{"kind": "file",
    /// "path"}`, the web's `PreviewTarget`).
    target: Option<serde_json::Value>,
    /// Each session using the page, with when it last did.
    holds: HashMap<String, u64>,
    /// See [`Entry::agent_load`].
    load: u64,
}

/// Marks a request or WebSocket as in flight; the preview is not idle while
/// one is alive.
pub struct ActiveGuard(Arc<Entry>);

impl Drop for ActiveGuard {
    fn drop(&mut self) {
        self.0.active.fetch_sub(1, Ordering::SeqCst);
        self.0.touch();
    }
}

/// One open tunnel into a preview; frees its slot when dropped.
pub struct TunnelSlot(Arc<Entry>);

impl Drop for TunnelSlot {
    fn drop(&mut self) {
        self.0.tunnels.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Entry {
    pub fn info(&self) -> PreviewInfo {
        let (kind, target) = match &self.backend {
            Backend::Upstream(t) => ("url", t.origin()),
            Backend::Static(root) => ("file", root.display().to_string()),
        };
        let origin = format!("http://127.0.0.1:{}", self.port);
        PreviewInfo { id: self.id.clone(), workspace: self.workspace.clone(), audience: self.audience, kind, target, port: self.port, origin }
    }

    fn serves(&self, workspace: &str, audience: Audience, backend: &Backend) -> bool {
        self.workspace == workspace && self.audience == audience && &self.backend == backend
    }

    fn touch(&self) {
        self.last_active.store(now_secs(), Ordering::SeqCst);
    }

    pub fn begin(self: &Arc<Self>) -> ActiveGuard {
        self.active.fetch_add(1, Ordering::SeqCst);
        self.touch();
        ActiveGuard(self.clone())
    }

    pub fn stop_rx(&self) -> watch::Receiver<bool> {
        self.stop.subscribe()
    }

    /// Answer `Host: 127.0.0.1:<port>` too (a device relay's origin). Ports
    /// at or below 1024 are refused; the oldest alias drops past
    /// [`MAX_ALIAS_PORTS`].
    pub fn add_alias_port(&self, port: u16) -> bool {
        if port <= 1024 {
            return false;
        }
        let mut aliases = self.alias_ports.lock().unwrap_or_else(|e| e.into_inner());
        aliases.retain(|p| *p != port);
        if aliases.len() >= MAX_ALIAS_PORTS {
            aliases.pop_front();
        }
        aliases.push_back(port);
        true
    }

    /// Whether a loopback `Host` on `port` addresses this listener.
    pub fn accepts_port(&self, port: u16) -> bool {
        port == self.port || self.alias_ports.lock().unwrap_or_else(|e| e.into_inner()).contains(&port)
    }

    /// A tunnel slot, or `None` when [`MAX_TUNNELS`] are already open.
    pub fn reserve_tunnel(self: &Arc<Self>) -> Option<TunnelSlot> {
        let prev = self.tunnels.fetch_add(1, Ordering::SeqCst);
        if prev >= MAX_TUNNELS {
            self.tunnels.fetch_sub(1, Ordering::SeqCst);
            return None;
        }
        Some(TunnelSlot(self.clone()))
    }

    /// Stop the listener and let go of every hold. `true` when a session
    /// still held the page, so the app must be told it is gone.
    fn close(&self) -> bool {
        let _ = self.stop.send(true);
        let mut page = self.page();
        let now = now_secs();
        let held = page.holds.values().any(|at| fresh(*at, now));
        page.holds.clear();
        held
    }

    pub fn push_console(&self, entries: Vec<ConsoleEntry>) {
        let mut buf = self.console.lock().unwrap_or_else(|e| e.into_inner());
        for e in entries {
            buf.push(e);
        }
    }

    pub fn console(&self) -> Vec<ConsoleEntry> {
        self.console.lock().unwrap_or_else(|e| e.into_inner()).entries()
    }

    pub fn console_error_count(&self) -> usize {
        self.console.lock().unwrap_or_else(|e| e.into_inner()).error_count()
    }

    pub fn clear_console(&self) {
        self.console.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }

    fn page(&self) -> std::sync::MutexGuard<'_, AgentPage> {
        self.agent_page.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[cfg(test)]
    fn set_hold_at(&self, session: &str, at: u64) {
        self.page().holds.insert(session.to_string(), at);
    }

    /// `session` opened `target` here: any app window may load it out of sight.
    pub fn agent_opened(&self, session: &str, target: serde_json::Value) {
        let mut page = self.page();
        page.target = Some(target);
        page.holds.insert(session.to_string(), now_secs());
        self.agent_order.store(AGENT_ORDER.fetch_add(1, Ordering::SeqCst), Ordering::SeqCst);
    }

    /// Which load of the page this is: an app that framed an earlier one
    /// loads the page anew.
    pub fn agent_load(&self) -> u64 {
        self.page().load
    }

    /// No page answers here (it left for another site, or froze): apps load it anew.
    pub fn agent_reload(&self) {
        self.page().load += 1;
    }

    /// `session` used the page (any page action): it holds it, for longer.
    /// A page the agent never opened gains no hold.
    pub fn agent_used(&self, session: &str) {
        let mut page = self.page();
        if page.target.is_some() {
            page.holds.insert(session.to_string(), now_secs());
            self.agent_order.store(AGENT_ORDER.fetch_add(1, Ordering::SeqCst), Ordering::SeqCst);
        }
    }

    /// `session` lets go of the page.
    pub fn agent_release(&self, session: &str) -> Release {
        let now = now_secs();
        let mut page = self.page();
        let held = page.holds.remove(session).is_some_and(|at| fresh(at, now));
        match (held, page.holds.values().any(|at| fresh(*at, now))) {
            (false, _) => Release::NotHeld,
            (true, true) => Release::Kept,
            (true, false) => {
                page.holds.clear();
                Release::Dropped
            }
        }
    }

    /// Whether `session` holds the page.
    pub fn held_by(&self, session: &str) -> bool {
        self.page().holds.get(session).is_some_and(|at| fresh(*at, now_secs()))
    }

    /// What the agent last opened here, held or not: a later action can
    /// ask for it again.
    pub fn agent_target(&self) -> Option<serde_json::Value> {
        self.page().target.clone()
    }

    /// Drop the holds unused past [`AGENT_PAGE_TTL_SECS`] at `now`; `true`
    /// when that took the last one.
    fn expire_holds(&self, now: u64) -> bool {
        let mut page = self.page();
        let before = page.holds.len();
        page.holds.retain(|_, at| fresh(*at, now));
        before > 0 && page.holds.is_empty()
    }

    /// Larger for the page the agent opened or used later; 0 for one it did
    /// not open, or has not used for [`AGENT_PAGE_TTL_SECS`].
    pub fn agent_order(&self) -> u64 {
        match self.agent_page() {
            Some(_) => self.agent_order.load(Ordering::SeqCst),
            None => 0,
        }
    }

    /// The page the agent wants kept loaded, unless unused past [`AGENT_PAGE_TTL_SECS`].
    pub fn agent_page(&self) -> Option<serde_json::Value> {
        let page = self.page();
        let now = now_secs();
        page.holds.values().any(|at| fresh(*at, now)).then(|| page.target.clone()).flatten()
    }
}

/// A hold last used at `at` still counts at `now`.
fn fresh(at: u64, now: u64) -> bool {
    now.saturating_sub(at) < AGENT_PAGE_TTL_SECS
}

/// What [`Entry::agent_release`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Release {
    /// The session did not hold the page.
    NotHeld,
    /// Another session still holds it.
    Kept,
    /// That was the last hold: no app should keep the page loaded now.
    Dropped,
}

#[derive(Default)]
pub struct Manager {
    entries: Mutex<Vec<Arc<Entry>>>,
    blocked_ports: Mutex<Vec<u16>>,
    reaper_started: AtomicBool,
    /// Told about each page the sweep took the last hold of.
    on_dropped: OnceLock<DroppedHook>,
    /// App windows open now that can keep the agent's pages loaded.
    loaders: Arc<AtomicUsize>,
}

/// Counts an app window that can load the agent's pages while it is held.
pub struct PageLoader(Arc<AtomicUsize>);

impl Drop for PageLoader {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

type DroppedHook = Box<dyn Fn(&Entry) + Send + Sync>;

static GLOBAL: OnceLock<Manager> = OnceLock::new();

/// The process-wide preview registry.
pub fn global() -> &'static Manager {
    GLOBAL.get_or_init(|| {
        let m = Manager::default();
        // The configured API port is blocked even before the server binds.
        m.block_port(appv3_core::settings().api_port);
        m
    })
}

impl Manager {
    fn lock(&self) -> std::sync::MutexGuard<'_, Vec<Arc<Entry>>> {
        self.entries.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// An app window that can load the agent's pages (not a phone) is open
    /// while the returned value lives: its event feed holds it.
    pub fn page_loader(&self) -> PageLoader {
        self.loaders.fetch_add(1, Ordering::SeqCst);
        PageLoader(self.loaders.clone())
    }

    /// Is an app window open that can load the agent's pages?
    pub fn page_loader_present(&self) -> bool {
        self.loaders.load(Ordering::SeqCst) > 0
    }

    pub fn block_port(&self, port: u16) {
        let mut b = self.blocked_ports.lock().unwrap_or_else(|e| e.into_inner());
        if !b.contains(&port) {
            b.push(port);
        }
    }

    fn check_target(&self, backend: &Backend) -> Result<(), PreviewError> {
        let Backend::Upstream(t) = backend else { return Ok(()) };
        let blocked = self.blocked_ports.lock().unwrap_or_else(|e| e.into_inner()).contains(&t.port);
        if blocked {
            return Err(PreviewError::Invalid(format!("Port {} is the OpenAgentd API and cannot be previewed.", t.port)));
        }
        if self.lock().iter().any(|e| e.port == t.port) {
            return Err(PreviewError::Invalid(format!("Port {} is another preview and cannot be previewed.", t.port)));
        }
        Ok(())
    }

    /// The preview `audience` has for `backend` in `workspace`, starting its
    /// listener if needed. `preferred_port` keeps a target on the same origin (and so the
    /// same cookies and storage) across restarts when that port is free.
    pub async fn ensure(&'static self, workspace: &str, audience: Audience, backend: Backend, preferred_port: Option<u16>) -> Result<PreviewInfo, PreviewError> {
        self.ensure_inner(workspace, audience, backend, preferred_port, true).await
    }

    async fn ensure_inner(&'static self, workspace: &str, audience: Audience, backend: Backend, preferred_port: Option<u16>, reaper: bool) -> Result<PreviewInfo, PreviewError> {
        self.check_target(&backend)?;
        if let Some(e) = self.find(workspace, audience, &backend) {
            e.touch();
            return Ok(e.info());
        }
        let listener = bind(preferred_port).await?;
        let port = listener.local_addr().map_err(|e| PreviewError::Bind(e.to_string()))?.port();
        let (stop, stop_rx) = watch::channel(false);
        let entry = Arc::new(Entry {
            id: uuid::Uuid::new_v4().to_string(),
            workspace: workspace.to_string(),
            audience,
            backend: backend.clone(),
            port,
            last_active: AtomicU64::new(now_secs()),
            active: AtomicUsize::new(0),
            console: Mutex::new(ConsoleBuffer::default()),
            agent: AgentChannel::default(),
            alias_ports: Mutex::new(VecDeque::new()),
            tunnels: AtomicUsize::new(0),
            stop,
            agent_page: Mutex::new(AgentPage::default()),
            agent_order: AtomicU64::new(0),
        });
        let mut evicted = None;
        {
            let mut entries = self.lock();
            // Another request may have started the same preview meanwhile.
            if let Some(e) = entries.iter().find(|e| e.serves(workspace, audience, &backend)) {
                return Ok(e.info());
            }
            if entries.iter().filter(|e| e.audience == audience).count() >= MAX_PREVIEWS {
                let victim = entries
                    .iter()
                    .enumerate()
                    .filter(|(_, e)| e.audience == audience)
                    .min_by_key(|(_, e)| (e.active.load(Ordering::SeqCst) > 0, e.last_active.load(Ordering::SeqCst)))
                    .map(|(i, _)| i);
                evicted = victim.map(|i| entries.remove(i));
            }
            entries.push(entry.clone());
        }
        if let Some(old) = evicted {
            self.retire(&old, "preview_evicted");
        }
        tracing::info!("preview_started id={} port={} target={}", entry.id, port, entry.info().target);
        tokio::spawn(crate::proxy::serve(listener, entry.clone(), stop_rx));
        if reaper && !self.reaper_started.swap(true, Ordering::SeqCst) {
            tokio::spawn(async move {
                // Lapsed holds are announced within seconds, so the app
                // closes the page's hidden copy; idle listeners can wait.
                let mut tick = 0u64;
                loop {
                    tick = tick.wrapping_add(1);
                    tokio::time::sleep(std::time::Duration::from_secs(SWEEP_EVERY_SECS)).await;
                    self.sweep_and_announce(now_secs());
                    if tick.is_multiple_of(60 / SWEEP_EVERY_SECS) {
                        self.reap(now_secs(), IDLE_SECS);
                    }
                }
            });
        }
        Ok(entry.info())
    }

    /// The open preview `audience` has for `backend` in `workspace`, if any.
    pub fn find(&self, workspace: &str, audience: Audience, backend: &Backend) -> Option<Arc<Entry>> {
        self.lock().iter().find(|e| e.serves(workspace, audience, backend)).cloned()
    }

    pub fn get(&self, id: &str) -> Option<Arc<Entry>> {
        self.lock().iter().find(|e| e.id == id).cloned()
    }

    /// Previews of `workspace` (every preview when `None`).
    pub fn list(&self, workspace: Option<&str>) -> Vec<Arc<Entry>> {
        self.lock().iter().filter(|e| workspace.is_none_or(|w| e.workspace == w)).cloned().collect()
    }

    pub fn close(&self, id: &str) -> bool {
        let e = {
            let mut entries = self.lock();
            let Some(i) = entries.iter().position(|e| e.id == id) else { return false };
            entries.remove(i)
        };
        self.retire(&e, "preview_closed");
        true
    }

    /// The one way a preview taken out of the registry goes away: its
    /// listener stops, its holds end, and a page a session still held is
    /// announced, so no app keeps a hidden copy of a page that is gone.
    /// Call it without the registry lock: the hook publishes an event.
    fn retire(&self, entry: &Entry, why: &str) {
        tracing::info!("{why} id={} port={}", entry.id, entry.port);
        if entry.close() {
            self.announce_dropped(entry);
        }
    }

    /// `session` lets go of every page it holds (its session was deleted).
    /// Returns the pages no session holds any more.
    pub fn release_session(&self, session: &str) -> Vec<Arc<Entry>> {
        self.list(None).into_iter().filter(|e| e.agent_release(session) == Release::Dropped).collect()
    }

    /// Drop holds unused past [`AGENT_PAGE_TTL_SECS`] at `now`. Returns the
    /// pages that lost their last hold.
    fn sweep_holds(&self, now: u64) -> Vec<Arc<Entry>> {
        self.lock().iter().filter(|e| e.expire_holds(now)).cloned().collect()
    }

    /// Call `f` for each page the sweep takes the last hold of. Only the
    /// first call sets it.
    pub fn on_agent_page_dropped(&self, f: impl Fn(&Entry) + Send + Sync + 'static) {
        let _ = self.on_dropped.set(Box::new(f));
    }

    /// [`Self::sweep_holds`], telling the hook about each page it dropped.
    fn sweep_and_announce(&self, now: u64) {
        for e in self.sweep_holds(now) {
            tracing::info!("preview_agent_page_lapsed id={}", e.id);
            self.announce_dropped(&e);
        }
    }

    /// Tell the hook (see [`Self::on_agent_page_dropped`]) that no session
    /// holds `entry` any more.
    pub fn announce_dropped(&self, entry: &Entry) {
        if let Some(hook) = self.on_dropped.get() {
            hook(entry);
        }
    }

    /// Close previews with no connection and no activity for `idle_secs`.
    fn reap(&self, now: u64, idle_secs: u64) -> Vec<String> {
        let idle: Vec<_> = {
            let mut entries = self.lock();
            let (idle, keep) = entries.drain(..).partition(|e| e.active.load(Ordering::SeqCst) == 0 && now.saturating_sub(e.last_active.load(Ordering::SeqCst)) >= idle_secs);
            *entries = keep;
            idle
        };
        idle.iter()
            .map(|e| {
                self.retire(e, "preview_idle_closed");
                e.id.clone()
            })
            .collect()
    }

    /// The server is stopping: no app is left to tell.
    pub fn shutdown(&self) {
        for e in self.lock().drain(..) {
            e.close();
        }
    }
}

async fn bind(preferred: Option<u16>) -> Result<tokio::net::TcpListener, PreviewError> {
    if let Some(p) = preferred.filter(|p| *p > 1024) {
        if let Ok(l) = tokio::net::TcpListener::bind(("127.0.0.1", p)).await {
            return Ok(l);
        }
    }
    tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| PreviewError::Bind(format!("Could not start the preview listener: {e}")))
}

/// A static backend for `root`, which must be an existing directory.
pub fn static_backend(root: &Path) -> Backend {
    Backend::Static(appv3_tools::paths::resolve(root))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::target::parse_url_target;

    fn leak() -> &'static Manager {
        Box::leak(Box::default())
    }

    #[test]
    fn a_page_loader_counts_while_its_window_is_open() {
        let m = leak();
        assert!(!m.page_loader_present(), "no window, or only phones");
        let a = m.page_loader();
        let b = m.page_loader();
        assert!(m.page_loader_present());
        drop(a);
        assert!(m.page_loader_present());
        drop(b);
        assert!(!m.page_loader_present());
    }

    fn upstream(raw: &str) -> Backend {
        Backend::Upstream(parse_url_target(raw).unwrap().0)
    }

    #[tokio::test]
    async fn reuses_the_preview_for_the_same_target() {
        let m = leak();
        let a = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        let b = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173/other"), None, false).await.unwrap();
        let c = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:3000"), None, false).await.unwrap();
        let d = m.ensure_inner("/x", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        assert_eq!(a.id, b.id);
        assert_ne!(a.id, c.id);
        assert_ne!(a.id, d.id);
        assert_eq!(a.origin, format!("http://127.0.0.1:{}", a.port));
        assert_eq!(m.list(Some("/w")).len(), 2);
        m.shutdown();
    }

    /// The same address opened by the human and by the agent is two pages.
    #[tokio::test]
    async fn the_human_and_the_agent_never_share_a_page() {
        let m = leak();
        let mine = m.ensure_inner("/w", Audience::Human, upstream("http://localhost:5173"), None, false).await.unwrap();
        let theirs = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        assert_ne!((mine.id.as_str(), mine.port), (theirs.id.as_str(), theirs.port));
        assert_eq!((mine.audience, theirs.audience), (Audience::Human, Audience::Agent));
        let again = m.ensure_inner("/w", Audience::Human, upstream("http://localhost:5173/login"), None, false).await.unwrap();
        assert_eq!(again.id, mine.id);
        m.shutdown();
    }

    #[tokio::test]
    async fn the_agents_pages_never_close_the_humans() {
        let m = leak();
        let mine = m.ensure_inner("/w", Audience::Human, upstream("http://localhost:9000"), None, false).await.unwrap();
        m.get(&mine.id).unwrap().last_active.store(1, Ordering::SeqCst);
        for i in 0..=MAX_PREVIEWS {
            m.ensure_inner("/w", Audience::Agent, upstream(&format!("http://localhost:{}", 9000 + i)), None, false).await.unwrap();
        }
        assert!(m.get(&mine.id).is_some());
        assert_eq!(m.list(None).len(), MAX_PREVIEWS + 1);
        m.shutdown();
    }

    #[tokio::test]
    async fn refuses_the_api_port_and_other_previews() {
        let m = leak();
        m.block_port(4082);
        assert!(m.ensure_inner("/w", Audience::Agent, upstream("http://127.0.0.1:4082"), None, false).await.is_err());
        let a = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        let err = m.ensure_inner("/w", Audience::Agent, upstream(&format!("http://127.0.0.1:{}", a.port)), None, false).await.unwrap_err();
        assert!(err.to_string().contains("another preview"));
        m.shutdown();
    }

    #[tokio::test]
    async fn uses_a_free_preferred_port() {
        let m = leak();
        let probe = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = probe.local_addr().unwrap().port();
        drop(probe);
        let a = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), Some(port), false).await.unwrap();
        assert_eq!(a.port, port);
        m.shutdown();
    }

    #[tokio::test]
    async fn evicts_the_least_recently_used_preview() {
        let m = leak();
        let first = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:9000"), None, false).await.unwrap();
        m.get(&first.id).unwrap().last_active.store(1, Ordering::SeqCst);
        for i in 1..MAX_PREVIEWS {
            m.ensure_inner("/w", Audience::Agent, upstream(&format!("http://localhost:{}", 9000 + i)), None, false).await.unwrap();
        }
        assert!(m.get(&first.id).is_some());
        m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:9999"), None, false).await.unwrap();
        assert!(m.get(&first.id).is_none());
        assert_eq!(m.list(None).len(), MAX_PREVIEWS);
        m.shutdown();
    }

    #[tokio::test]
    async fn close_and_reap() {
        let m = leak();
        let a = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        let b = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:3000"), None, false).await.unwrap();
        let busy = m.get(&b.id).unwrap();
        let _guard = busy.begin();
        assert_eq!(m.reap(now_secs() + IDLE_SECS + 1, IDLE_SECS), vec![a.id.clone()]);
        assert!(m.get(&b.id).is_some());
        assert!(m.close(&b.id));
        assert!(!m.close(&b.id));
    }

    #[tokio::test]
    async fn alias_ports_and_tunnel_slots() {
        let m = leak();
        let a = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        let e = m.get(&a.id).unwrap();
        assert!(e.accepts_port(a.port));
        assert!(!e.accepts_port(40001));
        assert!(!e.add_alias_port(80));
        assert!(e.add_alias_port(40001));
        assert!(e.accepts_port(40001));
        for p in 40002..40002 + MAX_ALIAS_PORTS as u16 {
            e.add_alias_port(p);
        }
        assert!(!e.accepts_port(40001), "the oldest alias drops past the cap");
        assert!(e.accepts_port(40002 + MAX_ALIAS_PORTS as u16 - 1));

        let slots: Vec<_> = (0..MAX_TUNNELS).map(|_| e.reserve_tunnel().unwrap()).collect();
        assert!(e.reserve_tunnel().is_none());
        drop(slots);
        assert!(e.reserve_tunnel().is_some());
        m.shutdown();
    }

    fn page(path: &str) -> serde_json::Value {
        serde_json::json!({"kind": "file", "path": path})
    }

    #[tokio::test]
    async fn a_page_stays_wanted_until_the_last_session_lets_go() {
        let m = leak();
        let a = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        let e = m.get(&a.id).unwrap();
        assert_eq!(e.agent_release("s1"), Release::NotHeld, "nobody held it yet");
        e.agent_opened("s1", page("a.html"));
        e.agent_used("s2");
        assert!(e.held_by("s1") && e.held_by("s2"));
        assert!(!e.held_by("s3"));

        assert_eq!(e.agent_release("s1"), Release::Kept);
        assert!(!e.held_by("s1"));
        assert_eq!(e.agent_page(), Some(page("a.html")), "s2 still uses it");
        assert_eq!(e.agent_release("s1"), Release::NotHeld);

        assert_eq!(e.agent_release("s2"), Release::Dropped);
        assert_eq!(e.agent_page(), None);
        assert_eq!(e.agent_order(), 0, "a page no session holds is not the agent's latest");
        m.shutdown();
    }

    #[tokio::test]
    async fn using_a_page_nobody_opened_holds_nothing() {
        let m = leak();
        let a = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        let e = m.get(&a.id).unwrap();
        e.agent_used("s1");
        assert!(!e.held_by("s1"));
        assert_eq!(e.agent_page(), None);
        m.shutdown();
    }

    #[tokio::test]
    async fn the_sweep_drops_holds_unused_past_the_ttl() {
        let m = leak();
        let a = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        let b = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:3000"), None, false).await.unwrap();
        let (ea, eb) = (m.get(&a.id).unwrap(), m.get(&b.id).unwrap());
        ea.agent_opened("s1", page("a.html"));
        eb.agent_opened("s1", page("b.html"));
        let now = now_secs();
        assert!(m.sweep_holds(now).is_empty(), "nothing has lapsed yet");

        let later = now + AGENT_PAGE_TTL_SECS + 1;
        let dropped: Vec<String> = m.sweep_holds(later).iter().map(|e| e.id.clone()).collect();
        assert_eq!(dropped.len(), 2, "{dropped:?}");
        assert!(!ea.held_by("s1"));
        assert!(m.sweep_holds(later).is_empty(), "each page is reported once");
        m.shutdown();
    }

    #[tokio::test]
    async fn the_sweep_keeps_a_page_another_session_used_lately() {
        let m = leak();
        let a = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        let e = m.get(&a.id).unwrap();
        e.agent_opened("old", page("a.html"));
        e.set_hold_at("old", now_secs().saturating_sub(AGENT_PAGE_TTL_SECS + 5));
        e.agent_used("new");
        assert!(m.sweep_holds(now_secs()).is_empty());
        assert!(!e.held_by("old"));
        assert!(e.held_by("new"));
        m.shutdown();
    }

    #[tokio::test]
    async fn a_deleted_session_lets_go_of_all_its_pages() {
        let m = leak();
        let a = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        let b = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:3000"), None, false).await.unwrap();
        let (ea, eb) = (m.get(&a.id).unwrap(), m.get(&b.id).unwrap());
        ea.agent_opened("gone", page("a.html"));
        eb.agent_opened("gone", page("b.html"));
        eb.agent_used("other");
        let dropped: Vec<String> = m.release_session("gone").iter().map(|e| e.id.clone()).collect();
        assert_eq!(dropped, vec![a.id.clone()], "b is still another session's");
        assert_eq!(ea.agent_page(), None);
        assert!(eb.held_by("other") && !eb.held_by("gone"));
        m.shutdown();
    }

    #[tokio::test]
    async fn the_sweep_tells_whoever_listens() {
        let m = leak();
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let sink = seen.clone();
        m.on_agent_page_dropped(move |e: &Entry| sink.lock().unwrap().push(e.id.clone()));
        let a = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        m.get(&a.id).unwrap().agent_opened("s1", page("a.html"));
        m.sweep_and_announce(now_secs() + AGENT_PAGE_TTL_SECS + 1);
        assert_eq!(*seen.lock().unwrap(), vec![a.id.clone()]);
        m.shutdown();
    }

    /// A manager whose dropped-page hook records each preview id it hears.
    fn listening() -> (&'static Manager, Arc<Mutex<Vec<String>>>) {
        let m = leak();
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let sink = seen.clone();
        m.on_agent_page_dropped(move |e: &Entry| sink.lock().unwrap().push(e.id.clone()));
        (m, seen)
    }

    #[tokio::test]
    async fn closing_a_held_page_announces_it_and_lets_go() {
        let (m, seen) = listening();
        let held = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        let free = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:3000"), None, false).await.unwrap();
        let e = m.get(&held.id).unwrap();
        e.agent_opened("s1", page("a.html"));
        assert!(m.close(&held.id));
        assert!(m.close(&free.id));
        assert_eq!(*seen.lock().unwrap(), vec![held.id.clone()], "only the page a session held");
        assert!(!e.held_by("s1"), "a closed page is held by nobody");
        assert_eq!(e.agent_page(), None);
    }

    #[tokio::test]
    async fn evicting_a_held_page_announces_it() {
        let (m, seen) = listening();
        let first = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:9000"), None, false).await.unwrap();
        let e = m.get(&first.id).unwrap();
        e.agent_opened("s1", page("a.html"));
        e.last_active.store(1, Ordering::SeqCst);
        for i in 1..=MAX_PREVIEWS {
            m.ensure_inner("/w", Audience::Agent, upstream(&format!("http://localhost:{}", 9000 + i)), None, false).await.unwrap();
        }
        assert!(m.get(&first.id).is_none(), "the oldest preview was evicted");
        assert_eq!(*seen.lock().unwrap(), vec![first.id.clone()]);
        m.shutdown();
    }

    #[tokio::test]
    async fn reaping_an_idle_held_page_announces_it() {
        let (m, seen) = listening();
        let a = m.ensure_inner("/w", Audience::Agent, upstream("http://localhost:5173"), None, false).await.unwrap();
        m.get(&a.id).unwrap().agent_opened("s1", page("a.html"));
        assert_eq!(m.reap(now_secs() + IDLE_SECS + 1, IDLE_SECS), vec![a.id.clone()]);
        assert_eq!(*seen.lock().unwrap(), vec![a.id.clone()]);
    }
}
