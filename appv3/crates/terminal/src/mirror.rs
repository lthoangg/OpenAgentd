//! Server-side screen mirror (feature `vt-mirror`): a libghostty-vt terminal
//! fed every byte the shell prints, so a client whose ring replay would have
//! a gap gets the rebuilt screen instead (see [`crate::Restore`]).
//!
//! libghostty's types are `!Send`, so each session's terminal lives on its
//! own thread. The PTY reader hands it each chunk *after* pushing it into
//! the ring, so the mirror never runs ahead of the ring. The channel is
//! bounded: the mirror trails the ring by at most [`QUEUE`] reads, far less
//! than the ring holds, so the `seq` of a restore is always still in the ring.
//!
//! Measured against the raw ring replay in `scripts/bench/terminal-vt/`.

use crate::Restore;
use libghostty_vt::build_info::{optimize_mode, OptimizeMode};
use libghostty_vt::fmt::{Extras, Format, Formatter};
use libghostty_vt::screen::Screen;
use libghostty_vt::snapshot::Decoder;
use libghostty_vt::Terminal;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};
use std::sync::{Arc, Mutex};

/// Reads the reader may be ahead of the mirror (each ≤ 64 KiB).
const QUEUE: usize = 8;
/// Matches the client's xterm `scrollback`.
const SCROLLBACK_LINES: usize = 5000;
/// An unfinished escape sequence or UTF-8 character kept for the restore.
const CONTINUATION_BYTES: usize = 64 * 1024;

/// Everything the formatter can restore except the palette: it always sends
/// all 256 colors, libghostty's defaults unless a program changed them,
/// which would repaint the client's theme. A program's own palette changes
/// (OSC 4) are lost on a restore instead.
fn extras() -> Extras {
    Extras::ALL.difference(Extras::PALETTE)
}

pub(crate) enum Msg {
    Bytes(Vec<u8>),
    Restore(tokio::sync::oneshot::Sender<Restore>),
}

pub(crate) struct Mirror {
    tx: Mutex<Option<SyncSender<Msg>>>,
    /// `cols << 16 | rows`, applied before the next message is handled.
    size: Arc<AtomicU32>,
}

fn pack(rows: u16, cols: u16) -> u32 {
    (u32::from(cols) << 16) | u32::from(rows)
}

impl Mirror {
    /// Start a session's mirror, or `None` when libghostty is a Debug build.
    /// Debug parses thousands of times slower and would stall the shell
    /// through the bounded channel; libghostty-vt-sys picks Debug whenever
    /// its profile has debug info, which the workspace's profile override for
    /// it prevents.
    pub(crate) fn spawn(rows: u16, cols: u16) -> Option<Mirror> {
        let mode = optimize_mode().ok()?;
        if mode == OptimizeMode::Debug {
            static WARNED: std::sync::Once = std::sync::Once::new();
            WARNED.call_once(|| {
                tracing::warn!("terminal_mirror_disabled reason=debug_build hint=\"set debug = false for libghostty-vt-sys, or LIBGHOSTTY_VT_SYS_OPTIMIZE=ReleaseFast\"")
            });
            return None;
        }
        let (tx, rx) = sync_channel(QUEUE);
        let size = Arc::new(AtomicU32::new(pack(rows, cols)));
        let s = size.clone();
        std::thread::Builder::new().name("terminal-mirror".into()).spawn(move || run(rx, &s)).ok()?;
        Some(Mirror { tx: Mutex::new(Some(tx)), size })
    }

    /// The sender the PTY reader feeds output through.
    pub(crate) fn feeder(&self) -> Option<SyncSender<Msg>> {
        self.tx.lock().unwrap().clone()
    }

    pub(crate) fn resize(&self, rows: u16, cols: u16) {
        self.size.store(pack(rows, cols), Ordering::Relaxed);
    }

    /// The screen as of everything fed so far, or `None` once stopped.
    pub(crate) async fn restore(&self) -> Option<Restore> {
        let tx = self.feeder()?;
        let (reply, rx) = tokio::sync::oneshot::channel();
        // A full queue waits for the mirror to take one read: microseconds.
        tokio::task::spawn_blocking(move || tx.send(Msg::Restore(reply))).await.ok()?.ok()?;
        rx.await.ok()
    }

    /// Let the thread end once the reader stops feeding it.
    pub(crate) fn stop(&self) {
        self.tx.lock().unwrap().take();
    }
}

fn unpack(size: u32) -> (u16, u16) {
    ((size & 0xffff) as u16, (size >> 16) as u16)
}

fn run(rx: Receiver<Msg>, size: &AtomicU32) {
    let (rows, cols) = unpack(size.load(Ordering::Relaxed));
    let Some(mut t) = new_terminal(rows, cols) else {
        tracing::warn!("terminal_mirror_failed");
        return;
    };
    let mut current = pack(rows, cols);
    let mut seq = 0u64;
    for msg in rx {
        let want = size.load(Ordering::Relaxed);
        if want != current {
            let (rows, cols) = unpack(want);
            if t.resize(cols, rows, 0, 0).is_ok() {
                current = want;
            }
        }
        match msg {
            Msg::Bytes(b) => {
                t.vt_write(&b);
                seq += b.len() as u64;
            }
            Msg::Restore(reply) => {
                let (rows, cols) = unpack(current);
                let _ = reply.send(Restore { seq, rows, cols, data: restore_stream(&mut t) });
            }
        }
    }
}

pub(crate) fn new_terminal(rows: u16, cols: u16) -> Option<Terminal<'static, 'static>> {
    let mut t = Terminal::new(cols, rows).ok()?;
    // The default byte cap is ~10 KB of history; match the client's lines.
    t.set_scrollback_max_bytes(Some(usize::MAX)).ok()?;
    t.set_scrollback_max_lines(Some(SCROLLBACK_LINES)).ok()?;
    // PTY reads split anywhere: keep a trailing partial sequence for the
    // restore, so the live bytes that follow it complete it on the client.
    t.set_continuation_max_bytes(CONTINUATION_BYTES).ok()?;
    Some(t)
}

/// `trim` drops the blank rows at the end. Only the alternate screen wants
/// it: there they would scroll the app's screen away (it has no history)
/// whenever the client is shorter than the mirror, even for a moment while
/// it lays out. The primary screen keeps them, or the rows above the cursor
/// and the history would shift (measured in scripts/bench/terminal-vt/).
fn format_vt(t: &Terminal, extras: Extras, trim: bool) -> Vec<u8> {
    let run = || -> Result<Vec<u8>, libghostty_vt::Error> {
        let mut f = Formatter::new(t)?;
        // Unwrapped logical lines: the client rewraps them with its own
        // character widths, which differ from libghostty's for a few
        // (regional-indicator flags), instead of breaking every line.
        f.set_format(Format::Vt)?.set_trim(trim)?.set_unwrap(true)?.set_extras(extras)?;
        Ok(f.format_alloc(None)?.to_vec())
    };
    run().unwrap_or_default()
}

/// The VT stream that recreates `t` in a freshly reset client.
///
/// The formatter covers only the active screen and not the title, so: the
/// title goes first (OSC 2); on the alternate screen, the shell history
/// behind it is formatted from a snapshot copy that leaves the alternate
/// screen, then the alternate screen is entered and formatted with every
/// extra (modes, cursor, pen, cwd, …); an unfinished sequence goes last.
pub(crate) fn restore_stream(t: &mut Terminal) -> Vec<u8> {
    let mut out = Vec::new();
    if let Ok(title) = t.title() {
        if !title.is_empty() {
            out.extend_from_slice(b"\x1b]2;");
            out.extend_from_slice(title);
            out.push(0x07);
        }
    }
    let alt = t.active_screen().ok() == Some(Screen::Alternate);
    if alt {
        let mut snap = Vec::new();
        if t.encode_snapshot(&mut snap).is_ok() {
            if let Ok(mut copy) = Decoder::new_buf(&snap).and_then(|d| d.decode()) {
                copy.vt_write(b"\x1b[?1049l");
                // With its cursor: entering the alternate screen saves it,
                // and leaving the app puts the shell's prompt back there.
                out.extend_from_slice(&format_vt(&copy, Extras::CURSOR, false));
            }
        }
        out.extend_from_slice(b"\x1b[?1049h\x1b[H\x1b[2J");
    }
    out.extend_from_slice(&format_vt(t, extras(), alt));
    if let Ok(Some(rest)) = t.continuation_alloc(None) {
        out.extend_from_slice(&rest);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn contains(hay: &[u8], needle: &[u8]) -> bool {
        hay.windows(needle.len()).any(|w| w == needle)
    }

    #[test]
    fn libghostty_is_optimised_in_dev_and_test_builds() {
        // The workspace's profile override, not an environment variable,
        // keeps `make dev` and `cargo test` off libghostty's Debug build.
        assert_ne!(optimize_mode().unwrap(), OptimizeMode::Debug);
    }

    #[test]
    fn a_full_screen_app_is_restored_with_the_shell_history_behind_it() {
        let mut t = new_terminal(24, 80).unwrap();
        t.vt_write(b"\x1b]2;my title\x07$ ls\r\nhistory_line\r\n$ vim\r\n");
        // vim: alternate screen, application cursor keys, bracketed paste.
        t.vt_write(b"\x1b[?1049h\x1b[?1h\x1b[?2004h\x1b[H\x1b[2Jalt_text");
        let s = restore_stream(&mut t);
        let at = |needle: &[u8]| s.windows(needle.len()).position(|w| w == needle);
        assert!(s.starts_with(b"\x1b]2;my title\x07"), "{:?}", String::from_utf8_lossy(&s));
        let (history, enter, alt) = (at(b"history_line").unwrap(), at(b"\x1b[?1049h").unwrap(), at(b"alt_text").unwrap());
        assert!(history < enter && enter < alt, "history, then the alternate screen: {:?}", String::from_utf8_lossy(&s));
        assert!(contains(&s, b"\x1b[?1h") && contains(&s, b"\x1b[?2004h"), "modes are restored: {:?}", String::from_utf8_lossy(&s));
    }

    #[test]
    fn the_client_theme_palette_is_left_alone() {
        let mut t = new_terminal(24, 80).unwrap();
        t.vt_write(b"\x1b[31mred\x1b[0m");
        let s = restore_stream(&mut t);
        assert!(contains(&s, b"red"));
        assert!(!contains(&s, b"\x1b]4;"), "no OSC 4 palette: {:?}", String::from_utf8_lossy(&s));
    }

    #[test]
    fn leaving_the_full_screen_app_puts_the_cursor_back_where_the_shell_left_it() {
        let shell = b"$ ls\r\nhistory_line\r\n$ vim";
        let app = b"\x1b[?1049h\x1b[H\x1b[2Jalt_text";
        let mut truth = new_terminal(24, 80).unwrap();
        truth.vt_write(shell);
        truth.vt_write(app);
        // A fresh client applies the restore; then the app exits.
        let mut client = new_terminal(24, 80).unwrap();
        client.vt_write(&restore_stream(&mut truth));
        for t in [&mut truth, &mut client] {
            t.vt_write(b"\x1b[?1049l");
        }
        assert_eq!((client.cursor_x().unwrap(), client.cursor_y().unwrap()), (truth.cursor_x().unwrap(), truth.cursor_y().unwrap()));
    }

    fn plain_text(t: &Terminal) -> String {
        let mut f = Formatter::new(t).unwrap();
        f.set_format(Format::Plain).unwrap();
        String::from_utf8(f.format_alloc(None).unwrap().to_vec()).unwrap()
    }

    #[test]
    fn a_full_screen_app_survives_a_client_shorter_than_the_mirror() {
        let mut truth = new_terminal(24, 80).unwrap();
        truth.vt_write(b"$ app\r\n\x1b[?1049h\x1b[H\x1b[2Jalt_text");
        // The client lays out at 10 rows before the restore is parsed.
        let mut client = new_terminal(10, 80).unwrap();
        client.vt_write(&restore_stream(&mut truth));
        assert_eq!(client.active_screen().unwrap(), Screen::Alternate);
        assert!(plain_text(&client).contains("alt_text"), "{:?}", plain_text(&client));
    }

    #[test]
    fn an_unfinished_sequence_goes_last_for_the_live_bytes_to_complete() {
        let mut t = new_terminal(24, 80).unwrap();
        t.vt_write(b"plain\x1b[3");
        let s = restore_stream(&mut t);
        assert!(s.ends_with(b"\x1b[3"), "{:?}", String::from_utf8_lossy(&s));
    }

    #[tokio::test]
    async fn a_restore_covers_exactly_the_bytes_fed_before_it_and_follows_resizes() {
        let m = Mirror::spawn(24, 80).unwrap();
        let feed = m.feeder().unwrap();
        feed.send(Msg::Bytes(b"one ".to_vec())).unwrap();
        feed.send(Msg::Bytes(b"two".to_vec())).unwrap();
        let r = m.restore().await.unwrap();
        assert_eq!(r.seq, 7);
        assert!(contains(&r.data, b"one two"), "{:?}", String::from_utf8_lossy(&r.data));
        // At 20 columns a 30-character line wraps: the cursor ends on row 3,
        // column 11 (it would be row 2, column 31 at 80), and the line stays
        // one logical line for the client to rewrap.
        m.resize(10, 20);
        feed.send(Msg::Bytes(format!("\r\n{}", "x".repeat(30)).into_bytes())).unwrap();
        let r = m.restore().await.unwrap();
        assert_eq!((r.seq, r.rows, r.cols), (7 + 32, 10, 20));
        assert!(contains(&r.data, "x".repeat(30).as_bytes()), "{:?}", String::from_utf8_lossy(&r.data));
        assert!(contains(&r.data, b"\x1b[3;11H"), "{:?}", String::from_utf8_lossy(&r.data));
        drop(feed);
        m.stop();
        assert!(m.restore().await.is_none(), "a stopped mirror restores nothing");
    }
}
