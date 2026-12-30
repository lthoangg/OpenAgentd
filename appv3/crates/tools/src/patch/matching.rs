//! Where a hunk's block sits in the file: the exact and
//! trailing-whitespace search, and the looser fallbacks `apply_chunks`
//! tries in order when that finds nothing (line numbers copied from a
//! read, a uniform indentation shift, blank lines added or dropped).

use super::{Chunk, Op, Written};
use regex::Regex;
use std::collections::HashMap;
use std::sync::OnceLock;

pub(super) fn strip_line_numbers(lines: &[String]) -> Option<Vec<String>> {
    static RX: OnceLock<Regex> = OnceLock::new();
    let rx = RX.get_or_init(|| Regex::new(r"^\s*\d+:\s?").unwrap());
    if lines.is_empty() {
        return None;
    }
    lines.iter().map(|l| rx.find(l).map(|m| l[m.end()..].to_string())).collect()
}

pub(super) fn find_matches(content: &[String], old: &[String], trimmed: bool) -> Vec<usize> {
    if old.is_empty() || old.len() > content.len() {
        return vec![];
    }
    let target: Vec<&str> = old.iter().map(|l| if trimmed { l.trim_end() } else { l.as_str() }).collect();
    (0..=content.len() - old.len()).filter(|&i| content[i..i + old.len()].iter().zip(&target).all(|(c, t)| if trimmed { c.trim_end() == *t } else { c == t })).collect()
}

fn indent_len(s: &str) -> usize {
    s.len() - s.trim_start().len()
}

pub(super) fn find_indent_tolerant(content: &[String], old: &[String]) -> Vec<usize> {
    if old.is_empty() || old.len() > content.len() {
        return vec![];
    }
    let st: Vec<&str> = old.iter().map(|l| l.trim()).collect();
    if !st.iter().any(|s| !s.is_empty()) {
        return vec![];
    }
    let mut out = vec![];
    for i in 0..=content.len() - old.len() {
        let w = &content[i..i + old.len()];
        if w.iter().map(|l| l.trim()).collect::<Vec<_>>() != st {
            continue;
        }
        let deltas: std::collections::HashSet<i64> =
            w.iter().zip(old).filter(|(c, e)| !c.trim().is_empty() && !e.trim().is_empty()).map(|(c, e)| indent_len(c) as i64 - indent_len(e) as i64).collect();
        if deltas.len() == 1 {
            out.push(i);
        }
    }
    out
}

pub(super) fn adjust_indent(window: &[String], old: &[String], new: &[String]) -> Vec<String> {
    for (c, o) in window.iter().zip(old) {
        if !c.trim().is_empty() && !o.trim().is_empty() {
            let delta = indent_len(c) as i64 - indent_len(o) as i64;
            if delta > 0 {
                let pad = " ".repeat(delta as usize);
                return new.iter().map(|l| if l.trim().is_empty() { l.clone() } else { format!("{pad}{l}") }).collect();
            }
            if delta < 0 {
                let trim = " ".repeat((-delta) as usize);
                return new.iter().map(|l| l.strip_prefix(trim.as_str()).map(String::from).unwrap_or_else(|| l.clone())).collect();
            }
            break;
        }
    }
    new.to_vec()
}

struct BlankSearch {
    /// The block's non-blank old lines, by index.
    want: Vec<usize>,
    /// The file's non-blank lines from the scope, by index.
    text: Vec<usize>,
    /// Where in `text` the block starts, once per match.
    hits: Vec<usize>,
}

/// Every place [`find_blank_tolerant`] would accept, or nothing for a block
/// it does not place.
fn blank_search(lines: &[String], c: &Chunk, scope: usize) -> Option<BlankSearch> {
    let old_ops: Vec<Op> = c.ops.iter().copied().filter(|op| *op != Op::Add).collect();
    if old_ops.len() != c.old.len() || c.old.iter().zip(&old_ops).any(|(l, op)| *op == Op::Del && l.trim().is_empty()) {
        return None;
    }
    let want: Vec<usize> = (0..c.old.len()).filter(|&i| !c.old[i].trim().is_empty()).collect();
    let text: Vec<usize> = (scope..lines.len()).filter(|&i| !lines[i].trim().is_empty()).collect();
    if want.is_empty() || want.len() > text.len() {
        return None;
    }
    let hits = (0..=text.len() - want.len()).filter(|&j| want.iter().enumerate().all(|(n, &oi)| lines[text[j + n]].trim_end() == c.old[oi].trim_end())).collect();
    Some(BlankSearch { want, text, hits })
}

/// A window `start..end`, the lines that replace it, and which of them are
/// lines of the window: (place in the window, place in the lines).
pub(super) type BlankMatch = (usize, usize, Vec<String>, Vec<(usize, usize)>);

/// The block's non-blank old lines (context and `-`), compared without
/// trailing whitespace, as consecutive non-blank file lines from `scope`
/// with only blank lines between them. Returns the window `start..end` and
/// the text to write in its place with the window's lines it keeps (their
/// places in the window and in the text), or nothing unless exactly one window
/// matches. A block with no text, or a blank `-` line (no defined file
/// line to remove), is not placed.
pub(super) fn find_blank_tolerant(lines: &[String], c: &Chunk, scope: usize) -> Option<BlankMatch> {
    let BlankSearch { want, text, hits } = blank_search(lines, c, scope)?;
    let [j] = hits[..] else { return None };
    let at: HashMap<usize, usize> = want.iter().enumerate().map(|(n, &oi)| (oi, text[j + n])).collect();
    let (start, end) = (at[&want[0]], at[&want[want.len() - 1]] + 1);
    // Walk the block: context keeps the file's line, `-` drops it, `+` goes
    // right after the line above it, ahead of the file's blank lines. The
    // file's blank lines stay, except between two removed lines.
    let (mut out, mut kept) = (vec![], vec![]);
    let (mut next_file, mut after_del) = (start, false);
    let (mut oi, mut ni) = (0, 0);
    for op in &c.ops {
        if *op == Op::Add {
            out.push(c.new[ni].clone());
            ni += 1;
            continue;
        }
        let this = oi;
        oi += 1;
        if *op == Op::Keep {
            ni += 1;
        }
        // A blank context line in the block: the file's layout wins.
        let Some(&f) = at.get(&this) else { continue };
        if !(after_del && *op == Op::Del) {
            kept.extend((next_file..f).enumerate().map(|(n, blank)| (blank - start, out.len() + n)));
            out.extend_from_slice(&lines[next_file..f]);
        }
        if *op == Op::Keep {
            kept.push((f - start, out.len()));
            out.push(lines[f].clone());
        }
        next_file = f + 1;
        after_del = *op == Op::Del;
    }
    Some((start, end, out, kept))
}

/// A hunk whose text is above the cursor, from a patch that lists hunks out
/// of file order: the old side (or its raw form) matched exactly or without
/// trailing whitespace, once in the whole file, clear of every range this
/// section already wrote. Returns the start and the old and new lines.
pub(super) fn find_above_cursor(lines: &[String], c: &Chunk, written: &[Written]) -> Option<(usize, Vec<String>, Vec<String>)> {
    let find = |old: &[String]| {
        let exact = find_matches(lines, old, false);
        if exact.is_empty() {
            find_matches(lines, old, true)
        } else {
            exact
        }
    };
    let (mut starts, mut old, mut new) = (find(&c.old), &c.old, &c.new);
    if starts.is_empty() && c.raw_old != c.old {
        (starts, old, new) = (find(&c.raw_old), &c.raw_old, &c.raw_new);
    }
    let [s] = starts[..] else { return None };
    clear_of(written, s, old.len()).then(|| (s, old.clone(), new.clone()))
}

/// Whether `len` lines from `start` hold nothing an earlier hunk wrote.
fn clear_of(written: &[Written], start: usize, len: usize) -> bool {
    !written.iter().any(|w| start < w.end && w.start < start + len)
}

/// Where else, in the `limit` lines above the search, a hunk fits by the rule
/// that placed it (`old` is the text it matched). File order rules these out,
/// so they matter only once the patch turns out not to follow it.
pub(super) fn fits_above(lines: &[String], c: &Chunk, rule: &str, old: &[String], written: &[Written], limit: usize) -> Vec<usize> {
    let starts = match rule {
        // Matched once in the whole file.
        "above_cursor" => return vec![],
        "exact" => find_matches(lines, old, false),
        "indent" => find_indent_tolerant(lines, &c.old),
        "blank_lines" => blank_search(lines, c, 0).map(|b| b.hits.iter().map(|&j| b.text[j]).collect()).unwrap_or_default(),
        _ => find_matches(lines, old, true),
    };
    starts.into_iter().filter(|&s| s < limit && clear_of(written, s, old.len())).collect()
}
