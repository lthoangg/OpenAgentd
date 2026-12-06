//! Text for `desktop_notification` events. A native notification is read at
//! a glance, so the title is a short status plus the workspace name and the
//! body is a single clamped line.

use std::path::Path;

/// Longest body, in characters, before it is cut with an ellipsis.
const MAX_BODY_CHARS: usize = 100;
/// Longest headline, in characters, the ellipsis included.
const MAX_HEADLINE_CHARS: usize = 90;
/// Words whose dot does not end a sentence.
const ABBREVIATIONS: &[&str] = &["e.g.", "i.e.", "vs.", "cf.", "approx.", "incl.", "mr.", "mrs.", "ms.", "dr.", "st."];

/// `"<status> · <workspace name>"`, or just the status without a workspace.
/// The name is the one the workspace list uses: "Chat" for the Chat
/// workspace (its folder is the home directory, named after the login),
/// else the folder's name.
pub fn title(status: &str, workspace: Option<&str>) -> String {
    if workspace.is_some_and(|w| appv3_core::settings::settings().is_chat_workspace(Some(Path::new(w)))) {
        return format!("{status} · Chat");
    }
    let name = workspace.and_then(|w| Path::new(w).file_name()).map(|n| n.to_string_lossy()).filter(|n| !n.trim().is_empty());
    match name {
        Some(n) => format!("{status} · {n}"),
        None => status.to_string(),
    }
}

/// `text` on one line: whitespace runs collapse to a space, and anything past
/// `MAX_BODY_CHARS` is replaced by `…`. `None` when nothing is left.
pub fn body(text: &str) -> Option<String> {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.is_empty() {
        return None;
    }
    if line.chars().count() <= MAX_BODY_CHARS {
        return Some(line);
    }
    let head = crate::util::head_chars(&line, MAX_BODY_CHARS - 1).trim_end();
    Some(format!("{head}…"))
}

/// The headline of a turn's final `answer`, for the Done notification and
/// the phone push that forwards it: its first sentence as plain text, cut on
/// a word to [`MAX_HEADLINE_CHARS`]. Markdown goes (inline code keeps its
/// text, a link keeps its label); code blocks and headings are skipped, a
/// heading counting only when nothing else is written. A paragraph, list
/// item or quote ends a sentence too. `None` for an answer with no text.
pub fn headline(answer: &str) -> Option<String> {
    let (blocks, headings) = plain_blocks(answer);
    let block = blocks.into_iter().chain(headings).next()?;
    let sentence = first_sentence(&block);
    if sentence.chars().count() <= MAX_HEADLINE_CHARS {
        return Some(sentence.to_string());
    }
    let head = crate::util::head_chars(sentence, MAX_HEADLINE_CHARS - 1);
    // Back to the last whole word, unless the cut already falls between two.
    let cut = if sentence[head.len()..].starts_with(char::is_whitespace) { head } else { head.rfind(char::is_whitespace).map_or(head, |i| &head[..i]) };
    Some(format!("{}…", cut.trim_end().trim_end_matches([',', ';', ':', '-', '—'])))
}

/// The answer's prose blocks and its headings, each on one line with its
/// Markdown removed; fenced code is dropped.
fn plain_blocks(answer: &str) -> (Vec<String>, Vec<String>) {
    let (mut blocks, mut headings) = (vec![], vec![]);
    let mut current: Vec<String> = vec![];
    let mut fence: Option<&str> = None;
    fn flush(current: &mut Vec<String>, blocks: &mut Vec<String>) {
        let text = current.join(" ").split_whitespace().collect::<Vec<_>>().join(" ");
        if !text.is_empty() {
            blocks.push(text);
        }
        current.clear();
    }
    for line in answer.lines() {
        let t = line.trim();
        if let Some(open) = fence {
            if t.starts_with(open) {
                fence = None;
            }
            continue;
        }
        if let Some(open) = ["```", "~~~"].into_iter().find(|f| t.starts_with(f)) {
            flush(&mut current, &mut blocks);
            fence = Some(open);
            continue;
        }
        if t.is_empty() {
            flush(&mut current, &mut blocks);
        } else if t.starts_with('#') {
            flush(&mut current, &mut blocks);
            let text = strip_inline(t.trim_start_matches('#'));
            if !text.trim().is_empty() {
                headings.push(text.split_whitespace().collect::<Vec<_>>().join(" "));
            }
        } else if let Some(item) = block_start(t) {
            flush(&mut current, &mut blocks);
            current.push(strip_inline(item));
        } else {
            current.push(strip_inline(t));
        }
    }
    flush(&mut current, &mut blocks);
    (blocks, headings)
}

/// The text of a line that starts a list item or a quote, without its marker.
fn block_start(line: &str) -> Option<&str> {
    for marker in ["- ", "* ", "+ ", "> "] {
        if let Some(rest) = line.strip_prefix(marker) {
            return Some(rest);
        }
    }
    if line == ">" {
        return Some("");
    }
    let digits = line.len() - line.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    (digits > 0).then(|| line[digits..].strip_prefix(". ").or_else(|| line[digits..].strip_prefix(") "))).flatten()
}

/// One line without inline Markdown: emphasis and strike markers go, code
/// spans keep their text, links and images keep their label. A `_` inside a
/// word (`snake_case`) and a `*` between spaces (`2 * 3`) stay.
fn strip_inline(line: &str) -> String {
    let chars: Vec<char> = line.chars().collect();
    let mut out = String::new();
    let mut code = false;
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let prev = i.checked_sub(1).map(|p| chars[p]);
        let run = chars[i..].iter().take_while(|&&x| x == c).count();
        let next = chars.get(i + run).copied();
        if c == '`' {
            code = !code;
            i += run;
            continue;
        }
        if code {
            out.push(c);
            i += 1;
            continue;
        }
        let label = match c {
            '!' if next == Some('[') && run == 1 => link_at(&chars, i + 1),
            '[' => link_at(&chars, i),
            _ => None,
        };
        if let Some((text, end)) = label {
            out.push_str(&strip_inline(&text));
            i = end;
            continue;
        }
        let space = |x: Option<char>| x.is_none_or(char::is_whitespace);
        let word = |x: Option<char>| x.is_some_and(char::is_alphanumeric);
        let marker = match c {
            '*' => run >= 2 || !(space(prev) && space(next)),
            '_' => !(word(prev) && word(next)),
            '~' => run >= 2,
            _ => false,
        };
        if !marker {
            out.extend(&chars[i..i + run]);
        }
        i += run;
    }
    out
}

/// A `[label](target)` starting at `open`: the label and the index after it.
fn link_at(chars: &[char], open: usize) -> Option<(String, usize)> {
    let close = open + chars[open..].iter().position(|&c| c == ']')?;
    if chars.get(close + 1) != Some(&'(') {
        return None;
    }
    let end = close + 1 + chars[close + 1..].iter().position(|&c| c == ')')?;
    Some((chars[open + 1..close].iter().collect(), end + 1))
}

/// The first sentence of `text`: up to the first `.`, `!` or `?` followed by
/// a space, or all of it. A dot inside a token (`v1.2`, `e.g.`) does not end one.
fn first_sentence(text: &str) -> &str {
    let mut start = 0;
    for (i, c) in text.char_indices() {
        if c.is_whitespace() {
            start = i + c.len_utf8();
            continue;
        }
        if !matches!(c, '.' | '!' | '?') {
            continue;
        }
        let end = i + c.len_utf8();
        let rest = &text[end..];
        let after = rest.trim_start_matches(['"', '\'', ')', '”', '’']);
        if !(after.is_empty() || after.starts_with(char::is_whitespace)) {
            continue;
        }
        let word = text[start..end].trim_start_matches(['(', '"', '\'', '“', '‘']).to_lowercase();
        if c == '.' && ABBREVIATIONS.contains(&word.as_str()) {
            continue;
        }
        return &text[..end + (rest.len() - after.len())];
    }
    text
}

/// What became of a goal whose last turn just ended (`achieved`,
/// `blocked` or `paused`), from the goal's `status` and `pause_reason`;
/// `None` while it still runs (or was cleared), so the turn's own status is
/// used. It goes on the notification as `goal`, for clients that mark it
/// (the macOS notch).
pub fn goal_outcome(status: &str, pause_reason: Option<&str>) -> Option<&'static str> {
    match (status, pause_reason) {
        ("achieved", _) => Some("achieved"),
        ("paused", Some("blocked")) => Some("blocked"),
        ("paused", _) => Some("paused"),
        _ => None,
    }
}

/// The notification status for a goal `outcome` (see [`goal_outcome`]).
pub fn goal_status(outcome: &str) -> &'static str {
    match outcome {
        "achieved" => "Goal achieved",
        "blocked" => "Goal blocked",
        _ => "Goal paused",
    }
}

/// How a finished turn ended, as the notification's `outcome`: `done` or
/// `failed`, or what became of the goal it worked on (`goal`, see
/// [`goal_outcome`]), which says more than the turn's own end. Clients tell
/// a failure from a finish by this, never by the title's words.
pub fn outcome(failed: bool, goal: Option<&str>) -> &'static str {
    match goal {
        Some("achieved") => "goal_achieved",
        Some("blocked") => "goal_blocked",
        Some(_) => "goal_paused",
        None if failed => "failed",
        None => "done",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_goal_turn_names_what_became_of_the_goal() {
        let status = |s, r| goal_outcome(s, r).map(|o| (o, goal_status(o)));
        assert_eq!(status("achieved", None), Some(("achieved", "Goal achieved")));
        assert_eq!(status("paused", Some("blocked")), Some(("blocked", "Goal blocked")));
        assert_eq!(status("paused", Some("turn_limit")), Some(("paused", "Goal paused")));
        assert_eq!(status("active", None), None, "a goal still running says nothing new");
        assert_eq!(status("cleared", None), None);
    }

    #[test]
    fn the_outcome_says_how_the_turn_ended_and_a_goal_outranks_the_turn() {
        assert_eq!(outcome(false, None), "done");
        assert_eq!(outcome(true, None), "failed");
        assert_eq!(outcome(false, Some("achieved")), "goal_achieved");
        assert_eq!(outcome(false, Some("blocked")), "goal_blocked");
        assert_eq!(outcome(false, Some("paused")), "goal_paused");
    }

    #[test]
    fn title_appends_the_workspace_directory_name() {
        assert_eq!(title("Done", Some("/Users/me/code/openagentd")), "Done · openagentd");
        assert_eq!(title("Done", Some("/Users/me/code/openagentd/")), "Done · openagentd");
    }

    #[test]
    fn title_is_the_bare_status_without_a_workspace() {
        assert_eq!(title("Needs input", None), "Needs input");
        assert_eq!(title("Needs input", Some("")), "Needs input");
        assert_eq!(title("Needs input", Some("/")), "Needs input");
    }

    // The Chat workspace's folder is the home directory: its name (the
    // user's login) is not what any other surface calls it.
    #[test]
    fn title_names_the_chat_workspace_chat() {
        let chat = appv3_core::settings::settings().chat_workspace_root().display().to_string();
        assert_eq!(title("Needs you", Some(&chat)), "Needs you · Chat");
    }

    #[test]
    fn body_collapses_whitespace_onto_one_line() {
        assert_eq!(body("  Which\n\ndatabase\tshould I use?  ").as_deref(), Some("Which database should I use?"));
    }

    #[test]
    fn body_is_none_when_blank() {
        assert_eq!(body(" \n\t "), None);
    }

    #[test]
    fn body_keeps_text_at_the_limit() {
        let text = "a".repeat(MAX_BODY_CHARS);
        assert_eq!(body(&text), Some(text));
    }

    #[test]
    fn body_clamps_long_text_with_an_ellipsis() {
        let text = format!("{} tail", "é".repeat(MAX_BODY_CHARS));
        let out = body(&text).unwrap();
        assert_eq!(out.chars().count(), MAX_BODY_CHARS);
        assert!(out.ends_with('…'), "{out}");
    }

    #[test]
    fn body_does_not_leave_a_space_before_the_ellipsis() {
        let text = format!("{} {}", "a".repeat(MAX_BODY_CHARS - 2), "b".repeat(20));
        assert_eq!(body(&text).unwrap(), format!("{}…", "a".repeat(MAX_BODY_CHARS - 2)));
    }

    #[test]
    fn the_headline_is_the_first_sentence() {
        assert_eq!(headline("Fixed the login bug. Tests pass.").as_deref(), Some("Fixed the login bug."));
        assert_eq!(headline("Done!  Want more?").as_deref(), Some("Done!"));
        assert_eq!(headline("It works (mostly.) Next up").as_deref(), Some("It works (mostly.)"));
        assert_eq!(headline("No full stop at all").as_deref(), Some("No full stop at all"));
        assert_eq!(headline("First line\nwraps on.\n\nSecond paragraph.").as_deref(), Some("First line wraps on."));
        assert_eq!(headline("Summary without a stop\n\nNext paragraph.").as_deref(), Some("Summary without a stop"));
    }

    #[test]
    fn abbreviations_and_version_numbers_do_not_end_the_sentence() {
        assert_eq!(headline("Use a cache, e.g. Redis, for this. Then deploy.").as_deref(), Some("Use a cache, e.g. Redis, for this."));
        assert_eq!(headline("Bumped to v1.2.3 and 3.14 works. Done.").as_deref(), Some("Bumped to v1.2.3 and 3.14 works."));
        assert_eq!(headline("Read config.toml (i.e. the root one) first. Ok.").as_deref(), Some("Read config.toml (i.e. the root one) first."));
        assert_eq!(headline("Hmm... it passed. Ok.").as_deref(), Some("Hmm..."));
    }

    #[test]
    fn a_long_sentence_is_cut_on_a_word_with_an_ellipsis() {
        let sentence = format!("{}.", "word ".repeat(40).trim_end());
        assert_eq!(sentence.chars().count(), 200);
        let out = headline(&sentence).unwrap();
        assert!(out.chars().count() <= MAX_HEADLINE_CHARS, "{out}");
        assert!(out.ends_with("word…"), "{out}");
        assert!(sentence.starts_with(out.trim_end_matches('…')), "{out}");
        // One long token has no word to cut on: it is cut where it reaches the limit.
        let out = headline(&"x".repeat(200)).unwrap();
        assert_eq!(out, format!("{}…", "x".repeat(MAX_HEADLINE_CHARS - 1)));
        // A sentence of exactly the limit is kept whole.
        let exact = format!("{}.", "y".repeat(MAX_HEADLINE_CHARS - 1));
        assert_eq!(headline(&exact), Some(exact));
        // No dangling comma before the ellipsis.
        let comma = format!("{}, {}", "a".repeat(MAX_HEADLINE_CHARS - 5), "b".repeat(30));
        assert_eq!(headline(&comma).unwrap(), format!("{}…", "a".repeat(MAX_HEADLINE_CHARS - 5)));
    }

    #[test]
    fn the_headline_is_plain_text() {
        assert_eq!(headline("**Fixed** the _flaky_ ~~old~~ test in `my_mod.rs`.").as_deref(), Some("Fixed the flaky old test in my_mod.rs."));
        assert_eq!(headline("See [the PR](https://x.test/1) and ![chart](c.png).").as_deref(), Some("See the PR and chart."));
        assert_eq!(headline("snake_case and 2 * 3 stay.").as_deref(), Some("snake_case and 2 * 3 stay."));
        assert_eq!(headline("- **Added** a test\n- Fixed it").as_deref(), Some("Added a test"));
        assert_eq!(headline("1. Ran the suite\n2. Fixed").as_deref(), Some("Ran the suite"));
        assert_eq!(headline("> Quoted answer. More.").as_deref(), Some("Quoted answer."));
    }

    #[test]
    fn headings_and_a_leading_code_block_are_skipped() {
        assert_eq!(headline("## Summary\n\nAll tests pass. Details below.").as_deref(), Some("All tests pass."));
        assert_eq!(headline("```rust\nfn main() {}\n```\nThat is the fix. Run it.").as_deref(), Some("That is the fix."));
        assert_eq!(headline("~~~\n# not a heading.\n~~~\n\nAfter the block.").as_deref(), Some("After the block."));
        // Only headings: the first one is all there is to say.
        assert_eq!(headline("# **Done**\n## Next").as_deref(), Some("Done"));
    }

    #[test]
    fn an_answer_with_no_text_has_no_headline() {
        assert_eq!(headline(""), None);
        assert_eq!(headline("  \n\t\n"), None);
        assert_eq!(headline("```\nonly code\n```"), None);
        assert_eq!(headline("**  **"), None);
    }
}
