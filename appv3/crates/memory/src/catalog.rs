//! The page list in `<global_knowledge>`: one line per page, newest first.
//! When the lines outgrow their budget, the deepest folder holding several
//! of them folds into one line that names its pages, and again until the
//! list fits, so the list grows with folders rather than pages. Only then
//! do the oldest lines drop off, behind a line pointing at `ls` and `rg`.

use crate::{chars_len, truncate_chars, xml_escape, MAX_CATALOG_ENTRY_CHARS, MORE_PAGES};

/// One page of the list.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Entry {
    /// Path under the memory root, `/`-separated.
    pub rel: String,
    /// `- rel: Title — summary (1 KB, updated 2026-12-10)`, XML-escaped.
    pub line: String,
    /// `2026-12-10`, when the file system knows.
    pub updated: Option<String>,
}

/// A line of the list: a page, or a folded folder (`key` ends in `/`).
struct Item {
    key: String,
    pages: usize,
    line: String,
    updated: Option<String>,
}

/// What a line costs: its indent, text and newline.
fn cost(line: &str) -> usize {
    chars_len(line) + 5
}

/// The folders above `key`, deepest first (`a/b/c.md` → `a/b`, `a`).
fn folders_above(key: &str) -> impl Iterator<Item = &str> {
    let key = key.trim_end_matches('/');
    key.char_indices().rev().filter(|(_, c)| *c == '/').map(move |(i, _)| &key[..i])
}

/// The deepest folder with two or more lines under it, the one with the
/// most lines among equals.
fn folder_to_fold(items: &[Item]) -> Option<String> {
    let mut counts: std::collections::HashMap<&str, usize> = Default::default();
    for it in items {
        for f in folders_above(&it.key) {
            *counts.entry(f).or_default() += 1;
        }
    }
    counts.into_iter().filter(|(_, n)| *n >= 2).max_by_key(|(f, n)| (f.matches('/').count(), *n, std::cmp::Reverse(*f))).map(|(f, _)| f.to_string())
}

/// Replace the lines under `folder` with one, where its newest line was.
fn fold(items: &mut Vec<Item>, folder: &str) {
    let prefix = format!("{folder}/");
    let at = items.iter().position(|it| it.key.starts_with(&prefix)).expect("folder has lines");
    let (inside, rest): (Vec<Item>, Vec<Item>) = std::mem::take(items).into_iter().partition(|it| it.key.starts_with(&prefix));
    let pages = inside.iter().map(|it| it.pages).sum();
    let updated = inside.iter().filter_map(|it| it.updated.clone()).max();
    let mut names = inside.iter().map(|it| &it.key[prefix.len()..]).collect::<Vec<_>>().join(", ");
    if chars_len(&names) > MAX_CATALOG_ENTRY_CHARS {
        names = format!("{}...", truncate_chars(&names, MAX_CATALOG_ENTRY_CHARS - 3));
    }
    let date = updated.as_deref().map(|d| format!(" (updated {d})")).unwrap_or_default();
    let line = xml_escape(&format!("- {prefix}: {pages} pages — {names}{date}"));
    *items = rest;
    items.insert(at, Item { key: prefix, pages, line, updated });
}

/// The list's lines, indented, within `budget` chars, and how many pages
/// they name. `entries` come newest first.
pub(crate) fn fit(entries: &[Entry], budget: usize) -> (Vec<String>, usize) {
    let mut items: Vec<Item> = entries.iter().map(|e| Item { key: e.rel.clone(), pages: 1, line: e.line.clone(), updated: e.updated.clone() }).collect();
    while items.iter().map(|it| cost(&it.line)).sum::<usize>() > budget {
        let Some(folder) = folder_to_fold(&items) else { break };
        fold(&mut items, &folder);
    }
    let mut lines: Vec<(String, usize)> = Vec::new();
    let mut used = 0;
    for it in &items {
        if used + cost(&it.line) <= budget {
            used += cost(&it.line);
            lines.push((format!("    {}", it.line), it.pages));
            continue;
        }
        // Make room for the marker so the list stays within budget.
        while used + chars_len(MORE_PAGES) + 1 > budget {
            let Some((l, _)) = lines.pop() else { break };
            used -= chars_len(&l) + 1;
        }
        lines.push((MORE_PAGES.to_string(), 0));
        break;
    }
    let pages = lines.iter().map(|(_, n)| n).sum();
    (lines.into_iter().map(|(l, _)| l).collect(), pages)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folders_above_runs_deepest_first() {
        assert_eq!(folders_above("a/b/c.md").collect::<Vec<_>>(), ["a/b", "a"]);
        assert_eq!(folders_above("a/b/").collect::<Vec<_>>(), ["a"]);
        assert_eq!(folders_above("c.md").count(), 0);
    }
}
