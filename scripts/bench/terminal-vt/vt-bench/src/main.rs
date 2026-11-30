//! Server side of the terminal benchmark: what the backend would do with
//! libghostty-vt mirroring each PTY.
//!
//! - `restore <in> <out>`: feed `<in>` (raw PTY bytes) into a terminal in
//!   64 KiB chunks, then write the VT stream a fresh client would get on
//!   reattach. Prints timings and sizes as JSON.
//! - `throughput <in>`: feed `<in>` repeatedly; prints per-run time and the
//!   terminal's memory as JSON.
//! - `sessions <in> <count>`: keep `<count>` terminals alive, each fed
//!   `<in>`; prints their total memory.
//!
//! Common flags: `--cols`, `--rows`, `--scrollback <lines>`, `--no-unwrap`
//! (emit each screen row as its own line instead of the logical line).

use libghostty_vt::fmt::{Extras, Format, Formatter};
use libghostty_vt::screen::Screen;
use libghostty_vt::snapshot::Decoder;
use libghostty_vt::terminal::CompressionMode;
use libghostty_vt::Terminal;
use serde_json::json;
use std::time::Instant;

/// Same as `READ_CHUNK` in appv3/crates/terminal.
const CHUNK: usize = 64 * 1024;

struct Opts {
    cols: u16,
    rows: u16,
    scrollback: usize,
    runs: usize,
    unwrap: bool,
    pos: Vec<String>,
}

fn opts() -> Opts {
    let mut o = Opts { cols: 120, rows: 36, scrollback: 5000, runs: 7, unwrap: true, pos: vec![] };
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        let mut val = || args.next().expect("flag value");
        match a.as_str() {
            "--cols" => o.cols = val().parse().unwrap(),
            "--rows" => o.rows = val().parse().unwrap(),
            "--scrollback" => o.scrollback = val().parse().unwrap(),
            "--runs" => o.runs = val().parse().unwrap(),
            "--unwrap" => o.unwrap = true,
            "--no-unwrap" => o.unwrap = false,
            _ => o.pos.push(a),
        }
    }
    o
}

fn new_terminal(o: &Opts) -> Terminal<'static, 'static> {
    let mut t = Terminal::new(o.cols, o.rows).unwrap();
    // The default byte cap is ~10 KB; match the client's 5000 lines instead.
    t.set_scrollback_max_bytes(Some(usize::MAX)).unwrap();
    t.set_scrollback_max_lines(Some(o.scrollback)).unwrap();
    // Keep an unfinished escape sequence / UTF-8 char at the end of the last
    // write, so a restore can hand it to the client (PTY reads split anywhere).
    t.set_continuation_max_bytes(64 * 1024).unwrap();
    t
}

fn feed(t: &mut Terminal, data: &[u8]) {
    for chunk in data.chunks(CHUNK) {
        t.vt_write(chunk);
    }
}

/// `trim` drops trailing blank rows: wanted on the alternate screen only,
/// where they would scroll the app's screen away on a shorter client; the
/// primary screen needs them to keep its rows and history in place.
fn format_vt(t: &Terminal, extras: Extras, unwrap: bool, trim: bool) -> Vec<u8> {
    let mut f = Formatter::new(t).unwrap();
    f.set_format(Format::Vt).unwrap().set_trim(trim).unwrap().set_unwrap(unwrap).unwrap().set_extras(extras).unwrap();
    f.format_alloc(None).unwrap().to_vec()
}

fn resident(t: &Terminal) -> u64 {
    let m = t.memory_usage().unwrap();
    m.primary.resident_bytes + m.alternate.resident_bytes
}

/// The VT stream that recreates `t` in a fresh client.
///
/// The formatter only covers the active screen. On the alternate screen the
/// primary screen (the shell history the user returns to) is recovered from
/// a snapshot copy that leaves the alternate screen, then the alternate
/// screen is entered and drawn with every extra.
/// The formatter does not restore the window title, so it is sent with
/// OSC 2 first; any unfinished sequence (continuation) goes last, so the
/// live bytes that follow complete it.
fn restore_stream(t: &mut Terminal, unwrap: bool) -> (Vec<u8>, bool) {
    let alt = t.active_screen().unwrap() == Screen::Alternate;
    let mut out = Vec::new();
    let title = t.title().unwrap().to_vec();
    if !title.is_empty() {
        out.extend_from_slice(b"\x1b]2;");
        out.extend_from_slice(&title);
        out.push(0x07);
    }
    if alt {
        let mut snap = Vec::new();
        t.encode_snapshot(&mut snap).unwrap();
        let mut copy = Decoder::new_buf(&snap).unwrap().decode().unwrap();
        copy.vt_write(b"\x1b[?1049l");
        // With its cursor: entering the alternate screen saves it, and
        // leaving the app puts the shell's prompt back there.
        out.extend_from_slice(&format_vt(&copy, Extras::CURSOR, unwrap, false));
        out.extend_from_slice(b"\x1b[?1049h\x1b[H\x1b[2J");
    }
    // Not the palette: it is always all 256 colors (libghostty's defaults
    // unless a program set them), which would repaint the client's theme.
    out.extend_from_slice(&format_vt(t, Extras::ALL.difference(Extras::PALETTE), unwrap, alt));
    if let Some(rest) = t.continuation_alloc(None).unwrap() {
        out.extend_from_slice(&rest);
    }
    (out, alt)
}

fn main() {
    let o = opts();
    // Timings from a Debug libghostty are meaningless (see Cargo.toml).
    let mode = format!("{:?}", libghostty_vt::build_info::optimize_mode().unwrap());
    assert!(mode.contains("ReleaseFast"), "libghostty-vt built as {mode}; rebuild with LIBGHOSTTY_VT_SYS_OPTIMIZE=ReleaseFast");
    let cmd = o.pos.first().cloned().unwrap_or_default();
    let input = std::fs::read(o.pos.get(1).expect("input file")).unwrap();
    match cmd.as_str() {
        "restore" => {
            let mut t = new_terminal(&o);
            let t0 = Instant::now();
            feed(&mut t, &input);
            let feed_ms = t0.elapsed().as_secs_f64() * 1e3;
            let t1 = Instant::now();
            let (out, alt) = restore_stream(&mut t, o.unwrap);
            let format_ms = t1.elapsed().as_secs_f64() * 1e3;
            std::fs::write(o.pos.get(2).expect("output file"), &out).unwrap();
            println!("{}", json!({
                "input_bytes": input.len(), "feed_ms": feed_ms, "format_ms": format_ms,
                "restore_bytes": out.len(), "alternate": alt, "resident_bytes": resident(&t),
                "scrollback_rows": t.scrollback_rows().unwrap(),
            }));
        }
        "throughput" => {
            let mut runs = Vec::new();
            let mut mem = 0;
            for _ in 0..o.runs {
                let mut t = new_terminal(&o);
                let t0 = Instant::now();
                feed(&mut t, &input);
                runs.push(t0.elapsed().as_secs_f64() * 1e3);
                mem = resident(&t);
            }
            println!("{}", json!({ "input_bytes": input.len(), "runs_ms": runs, "resident_bytes": mem }));
        }
        "sessions" => {
            let count: usize = o.pos.get(2).expect("count").parse().unwrap();
            let terms: Vec<_> = (0..count).map(|_| { let mut t = new_terminal(&o); feed(&mut t, &input); t }).collect();
            let total: u64 = terms.iter().map(resident).sum();
            // What a detached (idle) session could shrink to.
            let mut terms = terms;
            let t0 = Instant::now();
            for t in &mut terms { t.compress(CompressionMode::Full).unwrap(); }
            let compress_ms = t0.elapsed().as_secs_f64() * 1e3;
            let compressed: u64 = terms.iter().map(resident).sum();
            println!("{}", json!({
                "count": count, "resident_bytes_total": total, "resident_bytes_each": total / count as u64,
                "compressed_bytes_total": compressed, "compress_ms": compress_ms,
            }));
        }
        "widths" => {
            // One string per input line: how many cells libghostty advances.
            let text = String::from_utf8(input).unwrap();
            let mut out = Vec::new();
            for line in text.lines() {
                let mut t = new_terminal(&o);
                t.vt_write(line.as_bytes());
                out.push(json!({ "text": line, "cells": t.cursor_x().unwrap() }));
            }
            println!("{}", serde_json::Value::Array(out));
        }
        _ => panic!("usage: vt-bench restore|throughput|sessions <in> ..."),
    }
}
