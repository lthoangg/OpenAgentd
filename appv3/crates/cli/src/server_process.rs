//! The background server's process record (`openagentd.pid`), and what it
//! says about the server.
//!
//! A pid alone cannot tell this server from a process that reused its
//! number after a crash or a reboot, and `server stop` signals that pid (its
//! whole group when it leads one). So the record also carries the process's
//! start time, and only a live pid with that same start time counts as the
//! server. `probe` reports every other record as `Stale`, and nothing
//! signals a stale record.
//!
//! Who writes the record:
//! - `server start` holds `openagentd.pid.lock` (`StartLock`) from its probe
//!   until the server answers, so two starts cannot both spawn. It writes
//!   `starting` as soon as the daemon exists.
//! - The daemon rewrites it as `running` once it listens, and removes it
//!   when it shuts down gracefully, so a server stopped from outside the CLI
//!   leaves nothing behind.
//!
//! v2 and older v3 builds wrote a bare pid. Such a record (or one written
//! where the start time cannot be read) is trusted only while that pid runs
//! an `agentd` or `openagentd` executable.
//!
//! The pid stays in this file: no network route reports it.

use std::fs::File;
use std::path::PathBuf;

const LEGACY_EXE_NAMES: [&str; 2] = ["agentd", "openagentd"];

pub fn record_file() -> PathBuf {
    appv3_core::settings().state_dir.join("openagentd.pid")
}

fn lock_file() -> PathBuf {
    appv3_core::settings().state_dir.join("openagentd.pid.lock")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    /// Spawned by `server start`; not listening yet.
    Starting,
    /// Listening.
    Running,
}

impl Phase {
    fn as_str(self) -> &'static str {
        match self {
            Phase::Starting => "starting",
            Phase::Running => "running",
        }
    }
}

/// One parsed record. `start` is `None` for a bare-pid record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Record {
    pid: i32,
    start: Option<u64>,
    phase: Phase,
}

impl Record {
    /// `pid=<pid> start=<start time> state=<phase>`, or a v2 bare pid. The
    /// first non-empty line counts; a pid below 2 is no pid (signalling 0
    /// would reach this process's own group, 1 is init).
    fn parse(text: &str) -> Option<Record> {
        let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
        let (pid, start, phase) = match line.parse::<i32>() {
            Ok(pid) => (Some(pid), None, Phase::Running),
            Err(_) => {
                let (mut pid, mut start, mut phase) = (None, None, Phase::Running);
                for word in line.split_whitespace() {
                    match word.split_once('=') {
                        Some(("pid", v)) => pid = v.parse().ok(),
                        Some(("start", v)) => start = v.parse().ok(),
                        Some(("state", "starting")) => phase = Phase::Starting,
                        _ => {}
                    }
                }
                (pid, start, phase)
            }
        };
        Some(Record { pid: pid.filter(|&p| p > 1)?, start, phase })
    }

    fn render(&self) -> String {
        let start = self.start.map(|s| format!(" start={s}")).unwrap_or_default();
        format!("pid={}{start} state={}\n", self.pid, self.phase.as_str())
    }
}

/// A server process the record vouches for: the only kind anything signals.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Live {
    pid: i32,
    start: Option<u64>,
}

impl Live {
    pub fn pid(&self) -> i32 {
        self.pid
    }

    /// Still that same process: alive, and not a reuse of its pid.
    pub fn is_alive(&self) -> bool {
        crate::paths::pid_alive(self.pid) && vouched(self.pid, self.start)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServerProcess {
    NotRunning,
    Starting(Live),
    Running(Live),
    /// A record naming a process that is gone or is not this server.
    Stale {
        pid: i32,
    },
}

impl ServerProcess {
    /// The server process, while one runs (starting or listening).
    pub fn live(self) -> Option<Live> {
        match self {
            ServerProcess::Starting(l) | ServerProcess::Running(l) => Some(l),
            ServerProcess::NotRunning | ServerProcess::Stale { .. } => None,
        }
    }
}

/// What the record says, checked against the process table. Read-only:
/// the callers that act on a `Stale` record remove it.
pub fn probe() -> ServerProcess {
    let Some(record) = read() else {
        return ServerProcess::NotRunning;
    };
    classify(record, crate::paths::pid_alive(record.pid) && vouched(record.pid, record.start))
}

fn classify(record: Record, vouched_for: bool) -> ServerProcess {
    if !vouched_for {
        return ServerProcess::Stale { pid: record.pid };
    }
    let live = Live { pid: record.pid, start: record.start };
    match record.phase {
        Phase::Starting => ServerProcess::Starting(live),
        Phase::Running => ServerProcess::Running(live),
    }
}

/// `pid` is the process the record means: the same start time, or for a
/// record without one, an `agentd` executable.
fn vouched(pid: i32, start: Option<u64>) -> bool {
    match start {
        Some(s) => process_start_time(pid) == Some(s),
        None => exe_stem(pid).is_some_and(|n| LEGACY_EXE_NAMES.contains(&n.as_str())),
    }
}

/// Records `pid` (with its start time when it can be read) in `phase`.
/// Written whole through a temporary file, so a reader never sees half.
/// `Starting` never replaces the daemon's own `running` record, which a
/// quick daemon can write before `server start` gets here.
pub fn write(pid: u32, phase: Phase) -> std::io::Result<()> {
    let pid = i32::try_from(pid).map_err(std::io::Error::other)?;
    if phase == Phase::Starting && read().is_some_and(|r| r.pid == pid) {
        return Ok(());
    }
    let record = Record { pid, start: process_start_time(pid), phase };
    let file = record_file();
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = file.with_extension("pid.tmp");
    std::fs::write(&tmp, record.render())?;
    std::fs::rename(&tmp, &file)
}

pub fn clear() {
    let _ = std::fs::remove_file(record_file());
}

/// The daemon on its way out: removes the record only while it names this
/// process, never a newer server's.
pub fn clear_own() {
    let own = std::process::id() as i32;
    if read().is_some_and(|r| r.pid == own) {
        clear();
    }
}

fn read() -> Option<Record> {
    Record::parse(&std::fs::read_to_string(record_file()).ok()?)
}

/// Held by `server start` from its probe until the server answers; the OS
/// releases it when the process exits, however it exits.
pub struct StartLock {
    _file: File,
}

impl StartLock {
    /// `Ok(None)` while another start holds it.
    pub fn try_acquire() -> std::io::Result<Option<StartLock>> {
        Self::try_acquire_at(&lock_file())
    }

    fn try_acquire_at(path: &std::path::Path) -> std::io::Result<Option<StartLock>> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(path)?;
        match file.try_lock() {
            Ok(()) => Ok(Some(StartLock { _file: file })),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(e)) => Err(e),
        }
    }
}

/// When `pid` started, in a unit fixed per platform; `None` when it is gone
/// or cannot be read (another user's process).
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
fn process_start_time(pid: i32) -> Option<u64> {
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: `info` is a zeroed plain-data struct of exactly `size` bytes,
    // which the call fills at most.
    unsafe {
        let mut info: libc::proc_bsdinfo = std::mem::zeroed();
        let n = libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, (&mut info as *mut libc::proc_bsdinfo).cast(), size);
        (n == size).then(|| info.pbi_start_tvsec.saturating_mul(1_000_000).saturating_add(info.pbi_start_tvusec))
    }
}

/// Field 22 of `/proc/<pid>/stat`: clock ticks after boot. The command name
/// before it may hold spaces and parentheses, so fields count from the last `)`.
#[cfg(target_os = "linux")]
fn process_start_time(pid: i32) -> Option<u64> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    stat.rsplit_once(')')?.1.split_whitespace().nth(19)?.parse().ok()
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn process_start_time(pid: i32) -> Option<u64> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME};
    use windows_sys::Win32::System::Threading::{GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: the handle is checked for null before use and closed once;
    // the FILETIMEs are plain data the call fills.
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid as u32);
        if h.is_null() {
            return None;
        }
        let zero = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
        let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
        let ok = GetProcessTimes(h, &mut created, &mut exited, &mut kernel, &mut user) != 0;
        CloseHandle(h);
        ok.then(|| (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn process_start_time(_pid: i32) -> Option<u64> {
    None
}

/// The file stem of the executable `pid` runs (`agentd` for `agentd.exe`).
#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
fn exe_stem(pid: i32) -> Option<String> {
    let mut buf = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
    // SAFETY: the buffer is valid for `buf.len()` bytes, which the call
    // writes at most; it returns how many it wrote.
    let n = unsafe { libc::proc_pidpath(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    let path = std::str::from_utf8(buf.get(..usize::try_from(n).ok().filter(|&n| n > 0)?)?).ok()?;
    stem(std::path::Path::new(path))
}

#[cfg(target_os = "linux")]
fn exe_stem(pid: i32) -> Option<String> {
    stem(&std::fs::read_link(format!("/proc/{pid}/exe")).ok()?)
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn exe_stem(pid: i32) -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    let mut buf = [0u16; 1024];
    let mut len = buf.len() as u32;
    // SAFETY: the handle is checked for null before use and closed once;
    // the buffer is valid for `len` UTF-16 units, and `len` comes back as
    // the count written.
    let ok = unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid as u32);
        if h.is_null() {
            return None;
        }
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) != 0;
        CloseHandle(h);
        ok
    };
    let path = String::from_utf16(buf.get(..len as usize)?).ok().filter(|_| ok)?;
    stem(std::path::Path::new(&path))
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn exe_stem(_pid: i32) -> Option<String> {
    None
}

#[cfg(any(target_os = "macos", target_os = "linux", windows))]
fn stem(path: &std::path::Path) -> Option<String> {
    Some(path.file_stem()?.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_round_trip_and_v2_bare_pids_still_parse() {
        let r = Record { pid: 4321, start: Some(99), phase: Phase::Starting };
        assert_eq!(Record::parse(&r.render()), Some(r));
        assert_eq!(Record::parse("4321\n"), Some(Record { pid: 4321, start: None, phase: Phase::Running }));
        assert_eq!(Record::parse("\n  77 \n88\n").map(|r| r.pid), Some(77), "the first line counts");
        assert_eq!(Record::parse("pid=5 state=running").map(|r| r.start), Some(None));
    }

    #[test]
    fn no_record_names_this_process_group_or_init() {
        for text in ["0", "1", "-5", "pid=0 start=3", "start=3 state=running", "garbage", ""] {
            assert_eq!(Record::parse(text), None, "{text:?}");
        }
    }

    #[test]
    fn only_a_vouched_record_is_a_live_server() {
        let rec = |phase| Record { pid: 42, start: Some(7), phase };
        assert_eq!(classify(rec(Phase::Running), false), ServerProcess::Stale { pid: 42 });
        assert_eq!(classify(rec(Phase::Starting), false).live(), None);
        let live = Live { pid: 42, start: Some(7) };
        assert_eq!(classify(rec(Phase::Starting), true), ServerProcess::Starting(live));
        assert_eq!(classify(rec(Phase::Running), true), ServerProcess::Running(live));
    }

    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    #[test]
    fn this_process_is_vouched_for_only_with_its_own_start_time() {
        let pid = std::process::id() as i32;
        let start = process_start_time(pid).expect("own start time");
        assert_eq!(process_start_time(pid), Some(start), "stable across reads");
        assert!(vouched(pid, Some(start)));
        assert!(!vouched(pid, Some(start + 1)), "a reused pid has another start time");
        assert!(!vouched(pid, None), "a bare pid that runs no agentd executable");
    }

    #[test]
    fn a_second_start_cannot_take_the_lock() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("openagentd.pid.lock");
        let first = StartLock::try_acquire_at(&path).unwrap().expect("the first start takes it");
        assert!(StartLock::try_acquire_at(&path).unwrap().is_none(), "a second start must wait");
        drop(first);
        assert!(StartLock::try_acquire_at(&path).unwrap().is_some(), "free once the first start ends");
    }
}
