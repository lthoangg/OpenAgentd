//! A skill's actions, read from its own "Commands" table, for the composer's
//! `/` menu: `/<skill> ` lists `polish [target]`, `audit [target]`, ….
//!
//! There is no frontmatter field for this in any skill format, so the source
//! is a convention some skills already follow: a heading named
//! "Commands", then a pipe table whose first column is one code span,
//! `` `name [args]` ``. Anything else gives no actions.

use serde::Serialize;

/// At most this many rows are read from the table.
const MAX_ACTIONS: usize = 50;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SkillAction {
    /// The word typed after `/<skill> `.
    pub name: String,
    /// What follows the name in the table (`[target]`), shown after it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub args: Option<String>,
    pub description: String,
    /// The table's Category cell, when it has that column.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}

/// A Markdown heading's level and title, outside fenced code.
fn heading(line: &str) -> Option<(usize, &str)> {
    let t = line.trim_start();
    let level = t.bytes().take_while(|&b| b == b'#').count();
    if !(1..=6).contains(&level) {
        return None;
    }
    let rest = &t[level..];
    (rest.is_empty() || rest.starts_with(' ')).then(|| (level, rest.trim().trim_end_matches('#').trim()))
}

fn cells(line: &str) -> Vec<String> {
    let t = line.trim();
    let t = t.strip_prefix('|').unwrap_or(t);
    let t = t.strip_suffix('|').unwrap_or(t);
    t.split('|').map(|c| c.trim().to_string()).collect()
}

fn is_separator(line: &str) -> bool {
    let cs = cells(line);
    !cs.is_empty() && cs.iter().all(|c| !c.is_empty() && c.chars().all(|ch| matches!(ch, '-' | ':' | ' ')) && c.contains('-'))
}

/// `` `polish [target]` `` → (`polish`, `[target]`); anything but one code
/// span starting with a lowercase word → None.
fn action_cell(cell: &str) -> Option<(String, Option<String>)> {
    let inner = cell.strip_prefix('`')?.strip_suffix('`')?;
    if inner.contains('`') {
        return None;
    }
    let (name, args) = match inner.split_once(' ') {
        Some((n, a)) => (n, Some(a.trim().to_string()).filter(|a| !a.is_empty())),
        None => (inner, None),
    };
    let mut chars = name.chars();
    let valid = chars.next().is_some_and(|c| c.is_ascii_lowercase()) && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    valid.then(|| (name.to_string(), args))
}

/// Plain text of a cell: links keep their text, code marks go.
fn plain(cell: &str) -> String {
    static LINK: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let link = LINK.get_or_init(|| regex::Regex::new(r"\[([^\]]*)\]\([^)]*\)").unwrap());
    link.replace_all(cell, "$1").replace('`', "").trim().to_string()
}

/// The actions a skill's body lists under its "Commands" heading.
pub fn parse_actions(body: &str) -> Vec<SkillAction> {
    let lines: Vec<&str> = body.lines().collect();
    let mut fenced = false;
    let mut start = None;
    for (i, line) in lines.iter().enumerate() {
        if line.trim_start().starts_with("```") {
            fenced = !fenced;
            continue;
        }
        if fenced {
            continue;
        }
        if let Some((level, title)) = heading(line) {
            if title.eq_ignore_ascii_case("commands") {
                start = Some((i + 1, level));
                break;
            }
        }
    }
    let Some((from, level)) = start else { return vec![] };

    // The first table before the next heading of the same or a higher level.
    let mut i = from;
    while i < lines.len() {
        let line = lines[i];
        if heading(line).is_some_and(|(l, _)| l <= level) {
            return vec![];
        }
        if line.trim_start().starts_with('|') {
            break;
        }
        i += 1;
    }
    if i + 1 >= lines.len() || !is_separator(lines[i + 1]) {
        return vec![];
    }
    let header: Vec<String> = cells(lines[i]).iter().map(|c| c.to_ascii_lowercase()).collect();
    if header.len() < 2 {
        return vec![];
    }
    let desc_col = header.iter().position(|h| h == "description").unwrap_or(1);
    let group_col = header.iter().position(|h| h == "category");

    let mut out = vec![];
    for line in lines[i + 2..].iter().take_while(|l| l.trim_start().starts_with('|')) {
        if out.len() == MAX_ACTIONS {
            break;
        }
        let row = cells(line);
        let Some((name, args)) = row.first().and_then(|c| action_cell(c)) else { continue };
        let description = row.get(desc_col).map(|c| plain(c)).unwrap_or_default();
        let group = group_col.and_then(|g| row.get(g)).map(|c| plain(c)).filter(|g| !g.is_empty());
        out.push(SkillAction { name, args, description, group });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const DESIGN_SKILL: &str = "Intro.\n\n## Commands\n\n| Command | Category | Description | Reference |\n|---|---|---|---|\n| `shape [feature]` | Build | Plan UX/UI before writing code | [reference/shape.md](reference/shape.md) |\n| `init` | Build | Capture context in `PRODUCT.md` | [x](x) |\n| `audit [target]` | Evaluate | Checks, see [the rubric](r.md) | [a](a) |\n\nRouting:\n";

    #[test]
    fn reads_a_commands_table() {
        let a = parse_actions(DESIGN_SKILL);
        assert_eq!(a.len(), 3);
        assert_eq!(a[0], SkillAction { name: "shape".into(), args: Some("[feature]".into()), description: "Plan UX/UI before writing code".into(), group: Some("Build".into()) });
        assert_eq!((a[1].name.as_str(), a[1].args.as_deref(), a[1].description.as_str()), ("init", None, "Capture context in PRODUCT.md"));
        assert_eq!(a[2].description, "Checks, see the rubric", "links keep their text");
    }

    #[test]
    fn without_description_or_category_columns_uses_the_second_column() {
        let body = "# Commands\n| Name | What |\n|:--|--:|\n| `go [where]` | Go somewhere |\n";
        assert_eq!(parse_actions(body), vec![SkillAction { name: "go".into(), args: Some("[where]".into()), description: "Go somewhere".into(), group: None }]);
        assert!(parse_actions("# Commands\n| Only |\n|---|\n| `go` |\n").is_empty(), "one column is not a list of actions");
    }

    #[test]
    fn skips_rows_that_are_not_one_lowercase_code_span() {
        let body = "## Commands\n| Command | Description |\n|---|---|\n| polish | plain |\n| `Polish` | capital |\n| `a` and `b` | two spans |\n| `ok-2` | fine |\n";
        let names: Vec<_> = parse_actions(body).into_iter().map(|a| a.name).collect();
        assert_eq!(names, ["ok-2"]);
    }

    #[test]
    fn no_heading_or_a_table_under_another_heading_gives_nothing() {
        assert!(parse_actions("| Command | Description |\n|---|---|\n| `go` | Go |\n").is_empty());
        assert!(parse_actions("## Commands\nSee below.\n## Options\n| Command | Description |\n|---|---|\n| `go` | Go |\n").is_empty());
        assert!(parse_actions("```\n## Commands\n```\n| Command | Description |\n|---|---|\n| `go` | Go |\n").is_empty(), "a heading in a code block does not count");
        assert!(parse_actions("## Commands\n| Command | Description |\n| `go` | no separator row |\n").is_empty());
    }

    #[test]
    fn a_deeper_heading_does_not_end_the_section() {
        let body = "## Commands\n### The list\n| Command | Description |\n|---|---|\n| `go` | Go |\n";
        assert_eq!(parse_actions(body).len(), 1);
    }

    #[test]
    fn reads_at_most_fifty_rows() {
        let rows: String = (0..60).map(|i| format!("| `a{i}` | row {i} |\n")).collect();
        let a = parse_actions(&format!("## Commands\n| Command | Description |\n|---|---|\n{rows}"));
        assert_eq!(a.len(), 50);
        assert_eq!(a[49].name, "a49");
    }
}
