//! The `patch` tool.

use crate::args::Args;
use crate::paths::WorkspacePaths;
use crate::{Tool, ToolContext, ToolError, ToolOutput, ToolResult};
use async_trait::async_trait;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

mod matching;
use matching::{adjust_indent, find_above_cursor, find_blank_tolerant, find_indent_tolerant, find_matches, fits_above, strip_line_numbers};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Add,
    Update,
    Delete,
    /// The whole file, byte for byte, replacing any file there. Only
    /// [`write_file`] makes one; no envelope can say it.
    Write,
}

/// A hunk line's kind: unchanged context, removed (`-`) or added (`+`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Op {
    Keep,
    Del,
    Add,
}

#[derive(Debug, Default, Clone)]
pub struct Chunk {
    pub old: Vec<String>,
    pub new: Vec<String>,
    pub raw_old: Vec<String>,
    pub raw_new: Vec<String>,
    pub scope_anchor: Option<String>,
    pub scope_is_literal: bool,
    pub context_pairs: Vec<(usize, usize)>,
    /// Each hunk line's kind, in the order written.
    pub ops: Vec<Op>,
    /// Lines that came with no `@@` line above them.
    pub headerless: bool,
}

#[derive(Debug, Clone)]
pub struct FilePatch {
    pub kind: Kind,
    pub path: String,
    pub move_to: Option<String>,
    pub contents: Vec<String>,
    pub chunks: Vec<Chunk>,
    /// The bytes of a [`Kind::Write`].
    pub exact: String,
    /// Whether a [`Kind::Write`] must replace a file that is there (true) or
    /// create one where none is (false).
    pub replace: bool,
}

fn verr(s: impl Into<String>) -> ToolError {
    ToolError::Execution(s.into())
}

const FILE_OPS: [(&str, Kind); 3] = [("*** Add File: ", Kind::Add), ("*** Update File: ", Kind::Update), ("*** Delete File: ", Kind::Delete)];

pub fn clean_patch_text(t: &str) -> String {
    let mut text = t.trim().to_string();
    if text.starts_with("```") {
        let mut lines: Vec<&str> = text.split('\n').collect();
        if lines.first().map(|l| l.starts_with("```")).unwrap_or(false) {
            lines.remove(0);
        }
        if lines.last().map(|l| l.trim().starts_with("```")).unwrap_or(false) {
            lines.pop();
        }
        text = lines.join("\n").trim().to_string();
    }
    // The closing marker starts its line. Text that only mentions it inside
    // a line is content, and must not cut the patch short there.
    let starts_line = |at: usize| text[..at].rsplit('\n').next().is_some_and(|before| before.trim().is_empty());
    // Without an opening marker, text before the patch is not dropped (the
    // parser names it), but text after the closing line still is.
    let b = text.find("*** Begin Patch");
    let e = text.rmatch_indices("*** End Patch").map(|(at, _)| at).find(|at| starts_line(*at));
    if let Some(e) = e.filter(|e| b.is_none_or(|b| b <= *e)) {
        text = text[b.unwrap_or(0)..e + "*** End Patch".len()].to_string();
    }
    text
}

pub fn parse_patch(patch_text: &str) -> Result<Vec<FilePatch>, ToolError> {
    let cleaned = clean_patch_text(patch_text);
    let norm = cleaned.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines: Vec<&str> = norm.split('\n').collect();
    if lines.last() == Some(&"") {
        lines.pop();
    }
    if lines.is_empty() {
        return Err(verr("Patch must start with '*** Begin Patch' and end with '*** End Patch'."));
    }
    // Name the missing marker and quote where the text starts, so a model
    // that dropped it resends the whole patch rather than guessing.
    let quote = |l: &str| l.trim().chars().take(80).collect::<String>();
    let is_file_op = |l: &str| FILE_OPS.iter().any(|(p, _)| l.starts_with(p));
    // A patch that opens directly with a file operation line only lacks its
    // opening marker; any other first line is not a patch at all.
    let first = if lines[0].trim() == "*** Begin Patch" {
        1
    } else if is_file_op(lines[0]) {
        0
    } else {
        return Err(verr(format!(
            "patch_text does not start with '*** Begin Patch'; it starts with: `{}`. Resend the whole patch with '*** Begin Patch' as its first line.",
            quote(lines[0])
        )));
    };
    // The closing line is optional: models sometimes leave it out of a
    // complete patch, and text cut off mid-reply never gets here (a tool
    // call whose arguments are not whole JSON is dropped before it runs).
    let end = if lines.len() > first && lines[lines.len() - 1].trim() == "*** End Patch" { lines.len() - 1 } else { lines.len() };
    // The marker written as a hunk line would become a line of the file.
    let last = lines[lines.len() - 1];
    if end == lines.len() && last.strip_prefix(['+', '-']).is_some_and(|rest| rest.trim() == "*** End Patch") {
        return Err(verr(format!(
            "patch_text has no closing line: its last line is `{}`. Put '*** End Patch' on a line of its own, with nothing before it. If that text is meant as a line of the file, add the closing line after it.",
            quote(last)
        )));
    }
    let mut patches: Vec<FilePatch> = vec![];
    let mut chunk: Option<Chunk> = None;
    macro_rules! finish {
        () => {
            if let Some(c) = chunk.take() {
                if let Some(cur) = patches.last_mut() {
                    cur.chunks.push(c);
                }
            }
        };
    }
    let body = &lines[first..end];
    let mut i = 0;
    while i < body.len() {
        let line = body[i];
        i += 1;
        // A model that closes each file's section with the closing line and
        // then starts the next file means a section break. Read as a context
        // line, it would make the hunk above it unfindable.
        if line.trim_end() == "*** End Patch" {
            let blanks_from = |at: usize| body[at..].iter().take_while(|l| l.trim().is_empty()).count();
            let next = i + blanks_from(i);
            if next < body.len() && (is_file_op(body[next]) || body[next].trim() == "*** Begin Patch") {
                finish!();
                i = next;
                if body[i].trim() == "*** Begin Patch" {
                    i += 1 + blanks_from(i + 1);
                }
                continue;
            }
        }
        let header = FILE_OPS.iter().find_map(|(p, k)| line.strip_prefix(p).map(|rest| (*k, rest.trim().to_string())));
        if let Some((kind, path)) = header {
            finish!();
            patches.push(FilePatch { kind, path, move_to: None, contents: vec![], chunks: vec![], exact: String::new(), replace: false });
            continue;
        }
        let Some(cur) = patches.last_mut() else {
            return Err(verr("Patch content must follow a file operation header."));
        };
        if let Some(rest) = line.strip_prefix("*** Move to: ") {
            if cur.kind != Kind::Update {
                return Err(verr("Move is only valid inside an update operation."));
            }
            cur.move_to = Some(rest.trim().to_string());
            continue;
        }
        if let Some(rest) = line.strip_prefix("@@ in:") {
            finish!();
            let anchor = rest.trim();
            if anchor.is_empty() {
                return Err(verr("A scoped hunk must include an anchor after '@@ in:'."));
            }
            chunk = Some(Chunk { scope_anchor: Some(anchor.into()), scope_is_literal: true, ..Default::default() });
            continue;
        }
        if let Some(rest) = line.strip_prefix("@@") {
            finish!();
            let a = rest.strip_prefix(' ').unwrap_or(rest).trim();
            chunk = Some(Chunk { scope_anchor: if a.is_empty() { None } else { Some(a.into()) }, ..Default::default() });
            continue;
        }
        let cur = patches.last_mut().unwrap();
        match cur.kind {
            Kind::Add => {
                if let Some(r) = line.strip_prefix('+') {
                    cur.contents.push(r.into());
                } else if line.starts_with('*') {
                    return Err(verr(format!(
                        "Unexpected '*'-prefixed line inside an Add File section (malformed header?): {}. Prefix content lines with '+'.",
                        crate::py_repr_str(line)
                    )));
                } else {
                    cur.contents.push(line.into());
                }
                continue;
            }
            Kind::Delete => return Err(verr("Delete file operations must not include content.")),
            Kind::Update | Kind::Write => {}
        }
        // Hunk lines with no `@@` above them are one hunk with an empty header.
        let c = chunk.get_or_insert_with(|| Chunk { headerless: true, ..Default::default() });
        if let Some(r) = line.strip_prefix('+') {
            c.ops.push(Op::Add);
            c.new.push(r.into());
            c.raw_new.push(r.into());
        } else if let Some(r) = line.strip_prefix('-') {
            c.ops.push(Op::Del);
            c.old.push(r.into());
            c.raw_old.push(r.into());
        } else {
            let text = line.strip_prefix(' ').unwrap_or(line);
            c.ops.push(Op::Keep);
            c.context_pairs.push((c.old.len(), c.new.len()));
            c.old.push(text.into());
            c.new.push(text.into());
            c.raw_old.push(line.into());
            c.raw_new.push(line.into());
        }
    }
    finish!();
    if patches.is_empty() {
        return Err(verr("Patch contains no file operations."));
    }
    for p in &patches {
        // Nothing locates a headerless hunk that only adds lines, and an
        // empty `old` inserts at the top of the file.
        if p.kind == Kind::Update && p.chunks.iter().any(|c| c.headerless && c.old.is_empty()) {
            return Err(verr(format!(
                "Update section for {} has a hunk with no '@@' header and no context or '-' line, so there is nowhere to place its '+' lines. Add unchanged context lines beside them, or an '@@' header line above them.",
                p.path
            )));
        }
        if p.kind == Kind::Update && p.move_to.is_none() && !p.chunks.iter().any(|c| c.old != c.new) {
            let detail = if p.chunks.is_empty() { "it has no '@@' hunk" } else { "no hunk line starts with '-' or '+', so every line reads as unchanged context" };
            return Err(verr(format!(
                "Update section for {} would change nothing: {detail}. Prefix every line you want removed with '-' and every line you want added with '+', or use '*** Move to: <path>' to rename the file.",
                p.path
            )));
        }
    }
    Ok(patches)
}

fn lines_to_text(lines: &[String]) -> String {
    if lines.is_empty() {
        String::new()
    } else {
        lines.join("\n") + "\n"
    }
}

fn lines_str(starts: &[usize]) -> String {
    let mut s = starts.iter().take(5).map(|i| format!("line {}", i + 1)).collect::<Vec<_>>().join(", ");
    if starts.len() > 5 {
        s.push_str(&format!(" (and {} more)", starts.len() - 5));
    }
    s
}

fn anchor_matches(content: &[String], anchor: &str, scope_start: usize, literal: bool) -> Vec<usize> {
    let a = vec![anchor.to_string()];
    let mut starts: Vec<usize> = find_matches(content, &a, false).into_iter().filter(|s| *s >= scope_start).collect();
    if starts.is_empty() {
        starts = content.iter().enumerate().filter(|(i, l)| *i >= scope_start && l.trim_end() == anchor.trim_end()).map(|(i, _)| i).collect();
    }
    if starts.is_empty() && !literal {
        let needle = anchor.trim();
        starts = content
            .iter()
            .enumerate()
            .filter(|(i, l)| {
                let s = l.trim();
                *i >= scope_start
                    && s.starts_with(needle)
                    && (s.len() == needle.len() || {
                        let c = s[needle.len()..].chars().next().unwrap();
                        !c.is_alphanumeric() && c != '_'
                    })
            })
            .map(|(i, _)| i)
            .collect();
    }
    starts
}

fn find_anchor(content: &[String], anchor: &str, path: &str, scope_start: usize, literal: bool) -> Result<usize, ToolError> {
    let starts = anchor_matches(content, anchor, scope_start, literal);
    if starts.is_empty() {
        return Err(verr(format!("Could not find scope anchor in {path}: {}. Check that it matches a unique line in the current file.", crate::py_repr_str(anchor))));
    }
    if starts.len() > 1 {
        let hint = if literal { "Use a unique literal anchor after '@@ in:'." } else { "Use a unique literal anchor after '@@'." };
        return Err(verr(format!("Scope anchor is ambiguous in {path}. Found {} matching locations at {}. {hint}", starts.len(), lines_str(&starts))));
    }
    Ok(starts[0])
}

fn sample(old: &[String]) -> String {
    let n = old.len().min(5);
    let mut s = old[..n].iter().map(|l| format!("  | {l}")).collect::<Vec<_>>().join("\n");
    if old.len() > n {
        s.push_str(&format!("\n  | ... ({} more lines)", old.len() - n));
    }
    s
}

fn miss_error(path: &str, content: &[String], old: &[String]) -> ToolError {
    let mut hint = String::new();
    if let Some((k, first)) = old.iter().map(|l| l.trim()).enumerate().find(|(_, l)| !l.is_empty()) {
        let cands: Vec<usize> = content.iter().enumerate().filter(|(_, l)| l.contains(first)).map(|(i, _)| i + 1).collect();
        if !cands.is_empty() {
            let s = cands.iter().take(3).map(|i| format!("line {i}")).collect::<Vec<_>>().join(", ");
            hint = format!("\nNote: Similar text found at {s} in {path}, but surrounding context differed.");
            // The file's current lines where the block most likely starts:
            // the candidate whose lines agree with the most block lines.
            let agree = |start: usize| (0..old.len()).filter(|n| content.get(start + n).is_some_and(|l| l.trim() == old[*n].trim())).count();
            let mut best = (cands[0] - 1).saturating_sub(k);
            for c in &cands[1..] {
                let start = (c - 1).saturating_sub(k);
                if agree(start) > agree(best) {
                    best = start;
                }
            }
            // Long lines are cut as the read tool cuts them.
            let cap = crate::read::MAX_LINE_CHARS;
            let shown = |l: &String| if l.chars().count() > cap { format!("{}… (line truncated to {cap} chars)", l.chars().take(cap).collect::<String>()) } else { l.clone() };
            let window = content[best..content.len().min(best + 8)].iter().map(|l| format!("  | {}", shown(l))).collect::<Vec<_>>().join("\n");
            hint.push_str(&format!("\nCurrent lines of {path} from line {}:\n{window}", best + 1));
        }
    }
    verr(format!(
        "Could not find patch context in {path}.\nThe patch was looking for this block:\n{}{hint}\nCheck that context lines match the current file contents exactly.",
        sample(old)
    ))
}

fn ambiguous_error(path: &str, starts: &[usize], old: &[String]) -> ToolError {
    verr(format!(
        "Patch context is ambiguous in {path}.\nFound {} matching locations at {}.\nThe ambiguous block was:\n{}\nAdd more surrounding context lines above or below this block to uniquely identify the target location.",
        starts.len(),
        lines_str(starts),
        sample(old)
    ))
}

/// A hunk placed below the one before it, in a patch that then turned out not
/// to list its hunks in file order: `starts` are all the places it fits.
fn out_of_order_error(path: &str, starts: &[usize], old: &[String]) -> ToolError {
    verr(format!(
        "{}\nThe hunks are not listed in file order, so their order does not say which location is meant. List the hunks from the top of the file to the bottom, or add the context lines.",
        ambiguous_error(path, starts, old)
    ))
}

/// `name:count` for each rule that placed a hunk, for the `patch_applied`
/// log line: how often a looser rule decided where an edit went.
fn rule_counts(rules: &[&str]) -> String {
    let mut counts = std::collections::BTreeMap::new();
    for r in rules {
        *counts.entry(*r).or_insert(0usize) += 1;
    }
    counts.iter().map(|(r, n)| format!("{r}:{n}")).collect::<Vec<_>>().join(",")
}

/// Lines an applied hunk wrote, in current-line coordinates, and how many
/// lines it added (negative when it removed lines).
struct Written {
    start: usize,
    end: usize,
    delta: i64,
    /// When the hunk also fits above the search that placed it: every place
    /// it fits, as line indexes of the file before the patch.
    choices: Vec<usize>,
}

fn shift(at: usize, d: i64) -> usize {
    (at as i64 + d) as usize
}

/// The new text, the hunk line numbers for the diff view, and the rule that
/// placed each hunk.
pub fn apply_chunks(content: &str, chunks: &[Chunk], path: &str) -> Result<(String, Vec<Value>, Vec<&'static str>), ToolError> {
    let crlf = content.contains("\r\n");
    let norm = content.replace("\r\n", "\n").replace('\r', "\n");
    let trailing = norm.ends_with('\n') || norm.is_empty();
    let mut lines: Vec<String> = norm.split('\n').map(String::from).collect();
    if trailing && lines.last().map(|l| l.is_empty()).unwrap_or(false) {
        lines.pop();
    }
    let mut cursor = 0usize;
    let mut written: Vec<Written> = vec![];
    // The hunk behind each of `written`.
    let mut placed: Vec<&Chunk> = vec![];
    let mut rules = vec![];
    for c in chunks {
        let (mut old, mut new) = (c.old.clone(), c.new.clone());
        let mut scope_start = cursor;
        if let Some(a) = &c.scope_anchor {
            scope_start = find_anchor(&lines, a, path, cursor, c.scope_is_literal)? + 1;
        }
        let in_scope = |v: Vec<usize>| -> Vec<usize> { v.into_iter().filter(|s| *s >= scope_start).collect() };
        let or_else = |a: Vec<usize>, b: &dyn Fn() -> Vec<usize>| if a.is_empty() { b() } else { a };
        if old == new {
            if old.is_empty() {
                cursor = scope_start;
                continue;
            }
            let mut rule = "exact";
            let mut starts = in_scope(find_matches(&lines, &old, false));
            if starts.is_empty() {
                rule = "trailing_whitespace";
                starts = in_scope(find_matches(&lines, &old, true));
            }
            if starts.is_empty() && c.raw_old != c.old {
                rule = "raw";
                starts = or_else(in_scope(find_matches(&lines, &c.raw_old, false)), &|| in_scope(find_matches(&lines, &c.raw_old, true)));
            }
            if starts.is_empty() {
                if let Some((_, end, _)) = find_blank_tolerant(&lines, c, scope_start) {
                    cursor = end;
                    rules.push("blank_lines");
                    continue;
                }
            }
            if starts.is_empty() {
                return Err(miss_error(path, &lines, &old));
            }
            if starts.len() > 1 {
                return Err(ambiguous_error(path, &starts, &old));
            }
            cursor = starts[0] + old.len();
            rules.push(rule);
            continue;
        }
        let start;
        let actual_new: Vec<String>;
        if old.is_empty() {
            start = scope_start;
            actual_new = new.clone();
            rules.push("insert");
        } else {
            let mut rule = "exact";
            let mut starts = in_scope(find_matches(&lines, &old, false));
            if starts.is_empty() {
                rule = "trailing_whitespace";
                starts = in_scope(find_matches(&lines, &old, true));
            }
            if starts.is_empty() && c.raw_old != c.old {
                starts = or_else(in_scope(find_matches(&lines, &c.raw_old, false)), &|| in_scope(find_matches(&lines, &c.raw_old, true)));
                if !starts.is_empty() {
                    rule = "raw";
                    old = c.raw_old.clone();
                    new = c.raw_new.clone();
                }
            }
            if starts.is_empty() {
                if let Some(bare) = strip_line_numbers(&old) {
                    let bs = or_else(in_scope(find_matches(&lines, &bare, false)), &|| in_scope(find_matches(&lines, &bare, true)));
                    if !bs.is_empty() {
                        rule = "line_numbers";
                        starts = bs;
                        old = bare;
                        new = strip_line_numbers(&new).unwrap_or(new);
                    }
                }
            }
            if starts.is_empty() {
                let is = in_scope(find_indent_tolerant(&lines, &old));
                if is.len() == 1 {
                    rule = "indent";
                    starts = is;
                    old = lines[starts[0]..starts[0] + old.len()].to_vec();
                    new = adjust_indent(&old, &c.old, &new);
                }
            }
            let blank = if starts.is_empty() { find_blank_tolerant(&lines, c, scope_start) } else { None };
            if blank.is_none() && starts.is_empty() && c.scope_anchor.is_none() {
                if let Some((s, o, n)) = find_above_cursor(&lines, c, &written) {
                    rule = "above_cursor";
                    starts = vec![s];
                    old = o;
                    new = n;
                }
            }
            if let Some((s, end, out)) = blank {
                rules.push("blank_lines");
                start = s;
                old = lines[s..end].to_vec();
                actual_new = out;
            } else {
                if starts.is_empty() {
                    return Err(miss_error(path, &lines, &c.old));
                }
                if starts.len() > 1 {
                    return Err(ambiguous_error(path, &starts, &c.old));
                }
                rules.push(rule);
                start = starts[0];
                let window = lines[start..start + old.len()].to_vec();
                let mut an = new.clone();
                for (oi, ni) in &c.context_pairs {
                    if *oi < window.len() && *ni < an.len() {
                        an[*ni] = window[*oi].clone();
                    }
                }
                actual_new = an;
            }
        }
        let rule = rules[rules.len() - 1];
        if rule == "above_cursor" {
            // The patch is not in file order, so an earlier hunk that was
            // placed by that order was a guess.
            if let Some((w, c)) = written.iter().zip(&placed).find(|(w, _)| !w.choices.is_empty()) {
                return Err(out_of_order_error(path, &w.choices, &c.old));
            }
        }
        let mut choices = match &c.scope_anchor {
            None if old.is_empty() => vec![],
            None => fits_above(&lines, c, rule, &old, &written, cursor),
            // Under an anchor, only what follows a copy of it further up.
            Some(a) => match anchor_matches(&lines[..cursor], a, 0, c.scope_is_literal)[..] {
                [] => vec![],
                [first, ..] if old.is_empty() => vec![first + 1],
                [first, ..] => fits_above(&lines, c, rule, &old, &written, cursor).into_iter().filter(|s| *s > first).collect(),
            },
        };
        if !choices.is_empty() {
            choices.push(start);
            for s in &mut choices {
                let above: i64 = written.iter().filter(|w| w.start <= *s).map(|w| w.delta).sum();
                *s = shift(*s, -above);
            }
        }
        placed.push(c);
        let (end, n) = (start + old.len(), actual_new.len());
        let d = n as i64 - old.len() as i64;
        lines.splice(start..end, actual_new);
        // Ranges below the splice move with it; an insert (an empty splice)
        // moves only those strictly below it.
        for w in &mut written {
            if w.start >= end.max(start + 1) {
                (w.start, w.end) = (shift(w.start, d), shift(w.end, d));
            }
        }
        written.push(Written { start, end: start + n, delta: d, choices });
        // A hunk applied above the cursor moves it by its line change, so
        // later hunks still search below the earlier ones.
        cursor = if cursor >= end { shift(cursor, d) } else { cursor.max(start + n) };
    }
    // Diff-view line numbers in patch order, from where each hunk's lines
    // ended up. A hunk is above another when it starts earlier, or at the
    // same line and came first in the patch.
    let hunks = written
        .iter()
        .enumerate()
        .map(|(i, w)| {
            let above: i64 = written.iter().enumerate().filter(|(j, o)| o.start < w.start || (o.start == w.start && *j < i)).map(|(_, o)| o.delta).sum();
            let new_start = w.start as i64 + 1;
            json!({"old_start": new_start - above, "new_start": new_start})
        })
        .collect();
    let mut next = lines.join("\n");
    if trailing && !lines.is_empty() {
        next.push('\n');
    }
    if crlf {
        next = next.replace('\n', "\r\n");
    }
    Ok((next, hunks, rules))
}

#[derive(Clone)]
struct Snap {
    content: Vec<u8>,
    mode: u32,
}

#[derive(Clone)]
struct VFile {
    content: Vec<u8>,
    mode: u32,
}

const DEFAULT_FILE_MODE: u32 = 0o644;

fn file_mode(p: &Path) -> u32 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(p).map(|m| m.permissions().mode() & 0o7777).unwrap_or(DEFAULT_FILE_MODE)
    }
    #[cfg(not(unix))]
    {
        let _ = p;
        DEFAULT_FILE_MODE
    }
}

fn snapshot(p: &Path) -> Result<Option<Snap>, ToolError> {
    if !p.exists() {
        return Ok(None);
    }
    if !p.is_file() {
        return Err(verr(format!("Path is a directory: {}", p.display())));
    }
    let content = std::fs::read(p)?;
    Ok(Some(Snap { content, mode: file_mode(p) }))
}

/// Flush staged bytes before the rename so a crash can't publish a truncated
/// file. On Apple platforms `sync_all` is `F_FULLFSYNC` (~5 ms per file, it
/// also drains the drive cache); plain `fsync(2)` (~0.5 ms) is enough for
/// workspace edits, so the full flush is kept only for memory pages.
fn flush_staged(f: &std::fs::File, full: bool) -> std::io::Result<()> {
    #[cfg(target_vendor = "apple")]
    if !full {
        return nix::unistd::fsync(f).map_err(std::io::Error::from);
    }
    let _ = full;
    f.sync_all()
}

fn stage_file(path: &Path, data: &[u8], mode: u32, full_sync: bool) -> std::io::Result<PathBuf> {
    let parent = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(parent)?;
    let mut tmp = tempfile::Builder::new().prefix(&format!(".{}.", path.file_name().unwrap_or_default().to_string_lossy())).suffix(".tmp").tempfile_in(parent)?;
    use std::io::Write;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tmp.as_file().set_permissions(std::fs::Permissions::from_mode(mode))?;
    }
    let _ = mode;
    tmp.write_all(data)?;
    flush_staged(tmp.as_file(), full_sync)?;
    let (_, p) = tmp.keep().map_err(|e| e.error)?;
    Ok(p)
}

fn is_memory_path(p: &Path) -> bool {
    let root = appv3_core::settings().config_dir.join("memory");
    if crate::paths::resolve(p).starts_with(crate::paths::resolve(&root)) {
        return true;
    }
    let s = p.to_string_lossy();
    s.contains("/.openagentd/memory") || s.contains("\\.openagentd\\memory")
}

pub const MAX_MEMORY_PAGE_BYTES: usize = 256 * 1024;

/// Synchronous apply (caller holds path locks). Returns (result text, changed paths).
pub fn apply_patch(paths: &WorkspacePaths, patch_text: &str) -> Result<(String, Vec<PathBuf>), ToolError> {
    apply_file_patches(paths, &parse_patch(patch_text)?)
}

/// Write `content` to `path` exactly as given, with `patch`'s all-or-nothing
/// writes: `replace` replaces the file there (keeping its mode) and fails when
/// none is; otherwise it creates the file and fails when one is there.
/// Caller holds the path lock.
pub fn write_file(paths: &WorkspacePaths, path: &str, content: &str, replace: bool) -> Result<(String, Vec<PathBuf>), ToolError> {
    apply_file_patches(paths, &[FilePatch { kind: Kind::Write, path: path.into(), move_to: None, contents: vec![], chunks: vec![], exact: content.into(), replace }])
}

fn apply_file_patches(paths: &WorkspacePaths, patches: &[FilePatch]) -> Result<(String, Vec<PathBuf>), ToolError> {
    let mut original: HashMap<PathBuf, Option<Snap>> = HashMap::new();
    let mut virt: HashMap<PathBuf, Option<VFile>> = HashMap::new();
    let mut touched: Vec<PathBuf> = vec![];
    let mut metadata: Vec<Value> = vec![];
    let mut rules: Vec<&'static str> = vec![];
    let load =
        |p: &PathBuf, original: &mut HashMap<PathBuf, Option<Snap>>, virt: &mut HashMap<PathBuf, Option<VFile>>, touched: &mut Vec<PathBuf>| -> Result<Option<VFile>, ToolError> {
            if !virt.contains_key(p) {
                let s = snapshot(p)?;
                virt.insert(p.clone(), s.as_ref().map(|s| VFile { content: s.content.clone(), mode: s.mode }));
                original.insert(p.clone(), s);
                touched.push(p.clone());
            }
            Ok(virt[p].clone())
        };
    for fp in patches {
        let resolved = paths.resolve_input(&fp.path)?;
        let target = match &fp.move_to {
            Some(m) => Some(paths.resolve_input(m)?),
            None => None,
        };
        let current = load(&resolved, &mut original, &mut virt, &mut touched)?;
        match fp.kind {
            Kind::Add => {
                if current.is_some() {
                    return Err(verr(format!("Path already exists: {}", paths.display_path(&resolved))));
                }
                virt.insert(resolved.clone(), Some(VFile { content: lines_to_text(&fp.contents).into_bytes(), mode: DEFAULT_FILE_MODE }));
                metadata.push(json!({"path": fp.path, "hunks": [{"old_start": 1, "new_start": 1}]}));
                continue;
            }
            Kind::Write => {
                if current.is_some() != fp.replace {
                    return Err(if fp.replace {
                        verr(format!("File not found: {}{}", paths.display_path(&resolved), paths.absolute_path_hint(&fp.path)))
                    } else {
                        verr(format!("Path already exists: {}", paths.display_path(&resolved)))
                    });
                }
                let mode = current.map_or(DEFAULT_FILE_MODE, |c| c.mode);
                virt.insert(resolved.clone(), Some(VFile { content: fp.exact.clone().into_bytes(), mode }));
                metadata.push(json!({"path": fp.path, "hunks": [{"old_start": 1, "new_start": 1}]}));
                continue;
            }
            Kind::Delete => {
                if current.is_none() {
                    return Err(verr(format!("File not found: {}{}", paths.display_path(&resolved), paths.absolute_path_hint(&fp.path))));
                }
                virt.insert(resolved.clone(), None);
                continue;
            }
            Kind::Update => {}
        }
        let Some(cur) = current else {
            return Err(verr(format!("File not found: {}{}", paths.display_path(&resolved), paths.absolute_path_hint(&fp.path))));
        };
        let content = String::from_utf8(cur.content.clone()).map_err(|e| verr(format!("'utf-8' codec can't decode byte: {e}")))?;
        let (new_content, hunks, placed) = apply_chunks(&content, &fp.chunks, &fp.path)?;
        rules.extend(placed);
        let updated = VFile { content: new_content.into_bytes(), mode: cur.mode };
        match target {
            None => {
                virt.insert(resolved.clone(), Some(updated));
            }
            Some(t) if t == resolved => {
                if updated.content == cur.content {
                    return Err(verr(format!("Move for {} has the same path and no content change", fp.path)));
                }
                virt.insert(resolved.clone(), Some(updated));
            }
            Some(t) => {
                if load(&t, &mut original, &mut virt, &mut touched)?.is_some() {
                    return Err(verr(format!("Move destination already exists: {}", paths.display_path(&t))));
                }
                virt.insert(resolved.clone(), None);
                virt.insert(t.clone(), Some(updated));
                if !touched.contains(&t) {
                    touched.push(t);
                }
            }
        }
        metadata.push(json!({"path": fp.path, "hunks": hunks}));
    }
    // Notes for the agent about memory pages it saved (a page grown into a log).
    let mut memory_notes: Vec<String> = vec![];
    for p in &touched {
        if is_memory_path(p) {
            if crate::read::ext_of(p) != ".md" {
                return Err(verr(format!("Memory files must have a .md extension: {}", p.file_name().unwrap_or_default().to_string_lossy())));
            }
            if let Some(Some(v)) = virt.get(p) {
                if v.content.len() > MAX_MEMORY_PAGE_BYTES {
                    return Err(verr(format!("Memory page exceeds maximum size of 256 KiB: {} ({} bytes)", p.file_name().unwrap_or_default().to_string_lossy(), v.content.len())));
                }
                let changed = original.get(p).and_then(|o| o.as_ref()).is_none_or(|o| o.content != v.content);
                if let Some(rel) = appv3_memory::page_of(p).filter(|_| changed) {
                    if let Some(note) = appv3_memory::check_page(&rel, &String::from_utf8_lossy(&v.content)).map_err(verr)? {
                        memory_notes.push(note);
                    }
                }
            }
        }
    }
    let changed: Vec<PathBuf> = touched
        .iter()
        .filter(|p| match (&original[*p], &virt[*p]) {
            (None, None) => false,
            (Some(b), Some(a)) => b.content != a.content || b.mode != a.mode,
            _ => true,
        })
        .cloned()
        .collect();
    let mut staged: Vec<(PathBuf, PathBuf)> = vec![];
    let mut created_dirs: Vec<PathBuf> = vec![];
    let mut applied: Vec<PathBuf> = vec![];
    let result: Result<(), ToolError> = (|| {
        for p in touched.iter().filter(|p| virt[*p].is_some() && changed.contains(p)) {
            let mut parent = p.parent().map(Path::to_path_buf);
            while let Some(pp) = parent {
                if pp.exists() {
                    break;
                }
                created_dirs.push(pp.clone());
                parent = pp.parent().map(Path::to_path_buf);
            }
            let f = virt[p].as_ref().unwrap();
            staged.push((p.clone(), stage_file(p, &f.content, f.mode, is_memory_path(p))?));
        }
        for (p, snap) in &original {
            match snap {
                None => {
                    if p.exists() {
                        return Err(verr(format!("Path changed during patch: {} was created", p.display())));
                    }
                }
                Some(s) => {
                    if !p.is_file() {
                        return Err(verr(format!("Path changed during patch: {} was removed", p.display())));
                    }
                    let c = std::fs::read(p)?;
                    if c != s.content || file_mode(p) != s.mode {
                        return Err(verr(format!("Path changed during patch: {}", p.display())));
                    }
                }
            }
        }
        for p in touched.iter().filter(|p| virt[*p].is_none() && changed.contains(p)) {
            if p.exists() {
                std::fs::remove_file(p)?;
                applied.push(p.clone());
            }
        }
        for (p, tmp) in &staged {
            std::fs::rename(tmp, p)?;
            applied.push(p.clone());
        }
        Ok(())
    })();
    if let Err(e) = result {
        for (_, tmp) in &staged {
            let _ = std::fs::remove_file(tmp);
        }
        for p in applied.iter().rev() {
            match &original[p] {
                None => {
                    let _ = std::fs::remove_file(p);
                }
                Some(s) => {
                    if let Ok(t) = stage_file(p, &s.content, s.mode, is_memory_path(p)) {
                        let _ = std::fs::rename(t, p);
                    }
                }
            }
        }
        created_dirs.sort_by_key(|p| std::cmp::Reverse(p.components().count()));
        for d in created_dirs {
            let _ = std::fs::remove_dir(d);
        }
        return Err(e);
    }
    tracing::info!("patch_applied files={} rules={}", changed.len(), rule_counts(&rules));
    let summary = changed.iter().map(|p| paths.display_path(p)).collect::<Vec<_>>().join("\n");
    let meta = appv3_core::pyjson::dumps_compact(&json!({"files": metadata}));
    let notes: String = memory_notes.iter().map(|n| format!("\n{n}")).collect();
    Ok((format!("@@ openagentd-diff-meta {meta}\nPatch applied successfully. Updated paths:\n{summary}{notes}"), changed))
}

/// The argument of a `patch` call that stands for a whole-file write, set
/// only by `repair_tool_call`: `{path, content}`. The `patch_text` beside it
/// is what permission checks, cards and labels read, and is not run; the
/// write runs only when that text is [`write_stub`] for the same path and for
/// the file's state when it runs (a file that exists needs the delete and add,
/// so an ask-before-delete rule has asked), so a model cannot show one file
/// and write another, or overwrite a file under a card that says "add".
pub const WRITE_ARGUMENT: &str = "write";

/// The `patch_text` of a repaired whole-file write: an add, preceded by a
/// delete when the file already exists (an overwrite asks like a delete).
pub fn write_stub(path: &str, exists: bool) -> String {
    let delete = if exists { format!("*** Delete File: {path}\n") } else { String::new() };
    format!("*** Begin Patch\n{delete}*** Add File: {path}\n*** End Patch")
}

pub struct PatchTool;

impl PatchTool {
    async fn write(&self, ctx: &ToolContext, w: &Value, patch_text: Option<&str>) -> ToolResult {
        let (Some(path), Some(content)) = (w.get("path").and_then(Value::as_str), w.get("content").and_then(Value::as_str)) else {
            return Err(verr("A whole-file write needs a path and content."));
        };
        // The card shows the path trimmed, one line.
        if path != path.trim() || path.contains(['\n', '\r']) {
            return Err(verr("The write path must have no surrounding whitespace or line breaks."));
        }
        let resolved = ctx.paths.resolve_input(path)?;
        let _guard = appv3_core::acquire_all_locks(std::slice::from_ref(&resolved)).await;
        let exists = resolved.exists();
        let text = patch_text.unwrap_or_default();
        if text != write_stub(path, exists) {
            if text == write_stub(path, !exists) {
                let now = if exists { "now exists" } else { "no longer exists" };
                return Err(verr(format!("{path} {now} since this write was approved; send the write again.")));
            }
            return Err(verr("The patch_text does not describe this write."));
        }
        let (paths, path, content) = (ctx.paths.clone(), path.to_string(), content.to_string());
        let (out, _changed) = tokio::task::spawn_blocking(move || write_file(&paths, &path, &content, exists)).await.map_err(ToolError::exec)??;
        Ok(ToolOutput::Text(out))
    }
}

#[async_trait]
impl Tool for PatchTool {
    fn name(&self) -> &str {
        "patch"
    }
    fn effect(&self) -> crate::ToolEffect {
        crate::ToolEffect::Edits
    }
    async fn run(&self, ctx: &ToolContext, args: Value) -> ToolResult {
        // A `write {path, content}` call repaired to run here (`repair_tool_call`).
        if let Some(w) = args.get(WRITE_ARGUMENT) {
            return self.write(ctx, w, args.get("patch_text").and_then(Value::as_str)).await;
        }
        let mut a = Args::new("patch", &args);
        let text = match a.raw(&["patch_text", "patch", "text", "content", "diff"]) {
            None => {
                a.err("patch_text", "Field required");
                String::new()
            }
            Some(Value::String(s)) => {
                if let Err(e) = parse_patch(s) {
                    a.err("patch_text", &format!("Value error, {e}"));
                }
                s.clone()
            }
            Some(_) => {
                a.err("patch_text", "Value error, patch_text must be a string.");
                String::new()
            }
        };
        a.finish()?;
        let mut paths: Vec<PathBuf> = vec![];
        for p in parse_patch(&text)? {
            paths.push(ctx.paths.resolve_input(&p.path)?);
            if let Some(m) = &p.move_to {
                paths.push(ctx.paths.resolve_input(m)?);
            }
        }
        paths.sort();
        paths.dedup();
        let _guards = appv3_core::acquire_all_locks(&paths).await;
        let paths = ctx.paths.clone();
        let (out, _changed) = tokio::task::spawn_blocking(move || apply_patch(&paths, &text)).await.map_err(ToolError::exec)??;
        Ok(ToolOutput::Text(out))
    }
}

#[cfg(test)]
mod tests;
