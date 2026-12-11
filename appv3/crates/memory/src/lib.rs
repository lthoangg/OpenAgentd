//! Persistent Markdown memory (store, context compilation, search, lint).
#![forbid(unsafe_code)]

use appv3_core::pyyaml::Py;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

mod catalog;
pub mod edit;
pub mod folder;

pub use catalog::Entry as CatalogEntry;

pub const MAX_MEMORY_PAGE_BYTES: u64 = 256 * 1024;
pub const MAX_TOTAL_CATALOG_CHARS: usize = 4000;
pub const MAX_PREFERENCES_CHARS: usize = 1500;
/// `user.md` is pinned in full up to this length, so the agent knows who
/// the user is without reading a page first.
pub const MAX_USER_PROFILE_CHARS: usize = 1000;
pub const MAX_COMPONENT_CATALOG_CHARS: usize = 2600;
pub const MAX_CATALOG_ENTRY_CHARS: usize = 200;

/// Pages pinned in full rather than listed in the catalog.
const PREFERENCES_PAGE: &str = "preferences.md";
const USER_PROFILE_PAGE: &str = "user.md";

/// Last catalog line when pages are left out. It names the agent's own
/// tools: the `/memory` slash command is the user's, not the agent's.
const MORE_PAGES: &str = "    ... more pages in global_root: list or search them with `ls` or `rg` in shell";

/// Body of a fresh `preferences.md`, written at startup.
pub const PREFERENCES_TEMPLATE: &str = "# User Preferences\n\nStanding directives and preferences across all workspaces.\n";

/// How a refused memory write's result starts (telemetry counts these).
pub const REFUSAL_PREFIX: &str = "Memory not saved:";

/// A knowledge page past this size reads as a work log, not facts.
pub const JOURNAL_PAGE_BYTES: usize = 8 * 1024;

/// The most of a pinned page each session shows, by its path under the root.
pub fn pinned_limit(rel: &str) -> Option<usize> {
    match rel {
        PREFERENCES_PAGE => Some(MAX_PREFERENCES_CHARS),
        USER_PROFILE_PAGE => Some(MAX_USER_PROFILE_CHARS),
        _ => None,
    }
}

/// The length that counts against a pinned page's limit: its body without
/// frontmatter, as the session shows it.
pub fn shown_chars(content: &str) -> usize {
    let (_, body) = parse_frontmatter(content);
    chars_len(normalize_text(&body).trim())
}

/// `1574` → `1,574`.
fn grouped(n: usize) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// Checks what an agent is about to save as page `rel`. `Err` refuses the
/// write: a pinned page past its limit would be cut in every session
/// without anyone being told. `Ok(Some(note))` saves it with a note for
/// the agent (a page grown into a log).
pub fn check_page(rel: &str, content: &str) -> Result<Option<String>, String> {
    if let Some(limit) = pinned_limit(rel) {
        let n = shown_chars(content);
        if n > limit {
            return Err(format!(
                "{REFUSAL_PREFIX} {rel} would be {} chars, and each session shows only the first {}. Merge near-duplicate lines, shorten them, or move detail to a topic page, then save it again.",
                grouped(n),
                grouped(limit)
            ));
        }
        return Ok(None);
    }
    let bytes = content.len();
    Ok((bytes > JOURNAL_PAGE_BYTES).then(|| {
        format!(
            "Note: {rel} is now {} KB. Memory pages hold current facts, not a log: rewrite it to what is true now and drop superseded entries (the page list shows only its first lines).",
            bytes.div_ceil(1024)
        )
    }))
}

#[derive(Debug, thiserror::Error)]
pub enum MemoryError {
    #[error("{0}")]
    PreconditionRequired(String),
    #[error("{0}")]
    PreconditionFailed(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    TooLarge(String),
    #[error("{0}")]
    Scope(String),
    #[error("{0}")]
    Containment(String),
    #[error("{0}")]
    Io(#[from] std::io::Error),
}

impl MemoryError {
    /// HTTP status v2 maps each error to.
    pub fn status(&self) -> u16 {
        match self {
            MemoryError::PreconditionRequired(_) => 428,
            MemoryError::PreconditionFailed(_) => 412,
            MemoryError::NotFound(_) => 404,
            MemoryError::TooLarge(_) => 413,
            MemoryError::Scope(_) => 403,
            MemoryError::Containment(_) => 400,
            MemoryError::Io(_) => 500,
        }
    }
}

pub fn compute_etag(raw: &[u8]) -> String {
    let d = Sha256::digest(raw);
    format!("\"{}\"", d.iter().map(|b| format!("{b:02x}")).collect::<String>())
}

fn canon(p: &Path) -> PathBuf {
    dunce::canonicalize(p).unwrap_or_else(|_| {
        // Python Path.resolve(strict=False): resolve the existing prefix.
        let mut existing = p.to_path_buf();
        let mut tail = Vec::new();
        while !existing.exists() {
            match (existing.file_name().map(|s| s.to_os_string()), existing.parent()) {
                (Some(n), Some(par)) => {
                    tail.push(n);
                    existing = par.to_path_buf();
                }
                _ => return p.to_path_buf(),
            }
        }
        let mut out = dunce::canonicalize(&existing).unwrap_or(existing);
        for n in tail.into_iter().rev() {
            out.push(n);
        }
        out
    })
}

/// `{OPENAGENTD_CONFIG_DIR}/memory` (resolved).
pub fn global_memory_root() -> PathBuf {
    canon(&canon(&appv3_core::settings().config_dir).join("memory"))
}

#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
pub struct Frontmatter {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default = "general", rename = "type")]
    pub kind: String,
    /// Folders the page is about (`workspaces:`, a path or a list of
    /// them): a session working in one gets the page in full
    /// ([`folder::folder_pages`]).
    #[serde(default)]
    pub workspaces: Vec<String>,
}

fn general() -> String {
    "general".into()
}

/// `parse_frontmatter` → `(frontmatter, body)`.
pub fn parse_frontmatter(text: &str) -> (Option<Frontmatter>, String) {
    if !text.starts_with("---") {
        return (None, text.to_string());
    }
    let lines: Vec<&str> = text.split_inclusive('\n').collect();
    if lines.is_empty() || lines[0].trim() != "---" {
        return (None, text.to_string());
    }
    let Some(end) = (1..lines.len()).find(|&i| lines[i].trim() == "---") else { return (None, text.to_string()) };
    let yaml_text: String = lines[1..end].concat();
    let body: String = lines[end + 1..].concat().trim_start_matches(['\r', '\n']).to_string();
    // `MemoryFrontmatter.model_validate` (lax `str`: accepts str and bytes).
    let as_str = |p: &Py| match p {
        Py::Str(s) => Some(s.clone()),
        Py::Bytes(b) => String::from_utf8(b.clone()).ok(),
        _ => None,
    };
    match appv3_core::pyyaml::safe_load_py(&yaml_text) {
        Ok(m @ Py::Dict(_)) => {
            let title = match m.get("title") {
                None | Some(Py::None) => None,
                Some(p) => match as_str(p) {
                    Some(s) => Some(s),
                    None => return (None, text.to_string()),
                },
            };
            let kind = match m.get("type") {
                None => "general".into(),
                Some(p) => match as_str(p) {
                    Some(s) => s,
                    None => return (None, text.to_string()),
                },
            };
            // Not a list of paths: the page is just not tied to a folder.
            let workspaces = match m.get("workspaces") {
                Some(Py::List(items)) => items.iter().filter_map(as_str).collect(),
                Some(p) => as_str(p).into_iter().collect(),
                None => vec![],
            };
            (Some(Frontmatter { title, kind, workspaces }), body)
        }
        _ => (None, text.to_string()),
    }
}

/// `normalize_text`.
pub fn normalize_text(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n").chars().filter(|&c| c == '\n' || c == '\t' || (c as u32 >= 32 && c as u32 != 127)).collect()
}

/// `html.escape(text, quote=False)`.
pub fn xml_escape(t: &str) -> String {
    t.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn chars_len(s: &str) -> usize {
    s.chars().count()
}

fn truncate_chars(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn extract_summary(content: &str, fallback: &str) -> (String, String) {
    let (fm, body) = parse_frontmatter(content);
    let mut title = fm.and_then(|f| f.title).filter(|t| !t.is_empty()).unwrap_or_default();
    let mut summary = String::new();
    for raw in body.lines() {
        let line = normalize_text(raw).trim().to_string();
        if line.is_empty() {
            continue;
        }
        if let Some(t) = line.strip_prefix("# ") {
            if title.is_empty() {
                title = t.trim().to_string();
                continue;
            }
        }
        if let Some(t) = line.strip_prefix("## ") {
            if title.is_empty() {
                title = t.trim().to_string();
                continue;
            }
        }
        if !line.starts_with('#') {
            summary = line;
            break;
        }
    }
    if title.is_empty() {
        title = fallback.to_string();
    }
    if chars_len(&summary) > MAX_CATALOG_ENTRY_CHARS {
        summary = format!("{}...", truncate_chars(&summary, MAX_CATALOG_ENTRY_CHARS - 3));
    }
    (title, summary)
}

fn walk_md(root: &Path, out: &mut Vec<PathBuf>) {
    let mut above = Vec::new();
    walk_md_below(root, out, &mut above);
}

/// `above` holds the real path of each folder being walked, so a link back
/// to one of them (a folder linked into itself) is not followed: it would be
/// listed again at every depth the system allows.
fn walk_md_below(dir: &Path, out: &mut Vec<PathBuf>, above: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let Ok(real) = dir.canonicalize() else { return };
    above.push(real);
    for e in rd.flatten() {
        let p = e.path();
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_dir() || (ft.is_symlink() && p.is_dir()) {
            if ft.is_symlink() && p.canonicalize().is_ok_and(|target| above.contains(&target)) {
                continue;
            }
            walk_md_below(&p, out, above);
        } else if p.extension().map(|x| x == "md").unwrap_or(false) {
            out.push(p);
        }
    }
    above.pop();
}

fn rel_posix(root: &Path, p: &Path) -> String {
    p.strip_prefix(root).unwrap_or(p).components().map(|c| c.as_os_str().to_string_lossy().to_string()).collect::<Vec<_>>().join("/")
}

/// Markdown pages under `root` in `rel` order, with the metadata of the one
/// `stat` that filters them.
fn markdown_files(root: &Path) -> Vec<(PathBuf, std::fs::Metadata)> {
    if !root.is_dir() {
        return vec![];
    }
    let mut all = Vec::new();
    walk_md(root, &mut all);
    let mut files: Vec<(String, PathBuf, std::fs::Metadata)> = all
        .into_iter()
        .filter_map(|p| {
            let rel = rel_posix(root, &p);
            if rel.split('/').any(|part| part.starts_with('.')) {
                return None;
            }
            let m = std::fs::metadata(&p).ok()?;
            (m.is_file() && m.len() <= MAX_MEMORY_PAGE_BYTES).then_some((rel, p, m))
        })
        .collect();
    files.sort_by(|a, b| a.0.cmp(&b.0));
    files.into_iter().map(|(_, p, m)| (p, m)).collect()
}

/// Markdown files under `root`.
pub fn iter_markdown_files(root: &Path) -> Vec<PathBuf> {
    markdown_files(root).into_iter().map(|(p, _)| p).collect()
}

fn read_lossy(p: &Path) -> std::io::Result<String> {
    Ok(String::from_utf8_lossy(&std::fs::read(p)?).to_string())
}

/// A page's `(modified, len)`: a change to either means re-reading it.
type Stamp = (Option<std::time::SystemTime>, u64);

/// What the page list needs of a page.
#[derive(Debug, Clone)]
pub(crate) struct PageInfo {
    pub title: String,
    pub summary: String,
    pub workspaces: Vec<String>,
}

type SummaryCache = std::collections::HashMap<PathBuf, (Stamp, PageInfo)>;

/// [`PageInfo`] per page, so a turn re-reads only the pages that changed
/// since the last one. The walk and `stat` still run every time, so edits
/// made outside the app are picked up.
static SUMMARIES: std::sync::LazyLock<std::sync::Mutex<SummaryCache>> = std::sync::LazyLock::new(Default::default);

pub(crate) fn page_info(p: &Path, meta: &std::fs::Metadata) -> Option<PageInfo> {
    let stamp: Stamp = (meta.modified().ok(), meta.len());
    let lock = || SUMMARIES.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((s, info)) = lock().get(p) {
        if *s == stamp {
            return Some(info.clone());
        }
    }
    let raw = read_lossy(p).ok()?;
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let (title, summary) = extract_summary(&raw, &stem);
    let workspaces = parse_frontmatter(&raw).0.map(|f| f.workspaces).unwrap_or_default();
    let info = PageInfo { title, summary, workspaces };
    lock().insert(p.to_path_buf(), (stamp, info.clone()));
    Some(info)
}

/// The day a page was last changed, `2026-11-16`.
fn updated_on(meta: &std::fs::Metadata) -> Option<String> {
    meta.modified().ok().map(|t| chrono::DateTime::<chrono::Utc>::from(t).format("%Y-%m-%d").to_string())
}

/// `(2 KB, updated 2026-11-16)`: how big a listed page is and how fresh,
/// so the agent can tell whether reading it is worth it.
fn size_and_date(meta: &std::fs::Metadata) -> String {
    let kb = (meta.len() as usize).div_ceil(1024).max(1);
    match updated_on(meta) {
        Some(day) => format!("({kb} KB, updated {day})"),
        None => format!("({kb} KB)"),
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct GlobalSnapshot {
    pub preferences_content: String,
    pub user_profile: String,
    /// The knowledge pages, newest first.
    pub catalog: Vec<CatalogEntry>,
    /// Pinned pages cut to their limit.
    pub truncated: Vec<String>,
    /// Knowledge pages on disk (pinned pages not counted).
    pub knowledge_pages: usize,
}

impl GlobalSnapshot {
    /// One line per knowledge page, newest first, before any folding.
    pub fn knowledge_catalog(&self) -> String {
        self.catalog.iter().map(|e| e.line.as_str()).collect::<Vec<_>>().join("\n")
    }
}

/// The body of a pinned page, without frontmatter, cut to `max` chars, and
/// whether it was cut.
fn pinned_page(root: &Path, rel: &str, max: usize) -> (String, bool) {
    let p = root.join(rel);
    if !p.is_file() {
        return (String::new(), false);
    }
    let Ok(raw) = read_lossy(&p) else { return (String::new(), false) };
    let (_, body) = parse_frontmatter(&raw);
    let n = normalize_text(&body).trim().to_string();
    if chars_len(&n) > max {
        (format!("{}...", truncate_chars(&n, max - 3)), true)
    } else {
        (n, false)
    }
}

/// `compile_global_snapshot`.
pub fn compile_global_snapshot(root: &Path) -> GlobalSnapshot {
    compile_snapshot(root, &Default::default())
}

/// The snapshot, leaving out of the list the pages in `shown` (shown in
/// full elsewhere in the block).
fn compile_snapshot(root: &Path, shown: &std::collections::HashSet<String>) -> GlobalSnapshot {
    let (pref, pref_cut) = pinned_page(root, PREFERENCES_PAGE, MAX_PREFERENCES_CHARS);
    let (user_profile, user_cut) = pinned_page(root, USER_PROFILE_PAGE, MAX_USER_PROFILE_CHARS);
    let truncated = [(PREFERENCES_PAGE, pref_cut), (USER_PROFILE_PAGE, user_cut)].into_iter().filter(|(_, cut)| *cut).map(|(p, _)| p.to_string()).collect();
    let mut files = markdown_files(root);
    // Newest first (path order among equals): a full list loses stale pages.
    files.sort_by_key(|(_, m)| std::cmp::Reverse(m.modified().ok()));
    {
        let present: std::collections::HashSet<&Path> = files.iter().map(|(p, _)| p.as_path()).collect();
        SUMMARIES.lock().unwrap_or_else(|e| e.into_inner()).retain(|p, _| !p.starts_with(root) || present.contains(p.as_path()));
    }
    let mut catalog = Vec::new();
    for (p, meta) in &files {
        let rel = rel_posix(root, p);
        if rel == PREFERENCES_PAGE || rel == USER_PROFILE_PAGE || shown.contains(&rel) {
            continue;
        }
        let Some(PageInfo { title, summary, .. }) = page_info(p, meta) else { continue };
        // The page's path under the memory root, so the agent can `read` it as is.
        let mut entry = format!("- {rel}: {title}");
        if !summary.is_empty() && summary != title {
            entry.push_str(&format!(" — {summary}"));
        }
        entry.push_str(&format!(" {}", size_and_date(meta)));
        catalog.push(CatalogEntry { line: xml_escape(&entry), rel, updated: updated_on(meta) });
    }
    let knowledge_pages = catalog.len();
    GlobalSnapshot { preferences_content: pref, user_profile, catalog, truncated, knowledge_pages }
}

/// `compose_memory_context`.
pub fn compose_memory_context(snap: &GlobalSnapshot, global_root: &Path) -> String {
    compose(snap, global_root, &[]).0
}

/// The block, and how many knowledge pages it lists. `folder` pages are
/// shown in full, outside the list's budget.
fn compose(snap: &GlobalSnapshot, global_root: &Path, folder: &[folder::FolderPage]) -> (String, usize) {
    let root = global_root.to_string_lossy().replace('\\', "/");
    let roots_xml = format!("  <memory_roots>\n    <global_root>{root}</global_root>\n  </memory_roots>");
    let prefix = format!("<openagentd_memory>\n{roots_xml}\n");
    let suffix = "</openagentd_memory>";
    let overhead = chars_len(&prefix) + chars_len(suffix);
    let pref_xml =
        if snap.preferences_content.is_empty() { String::new() } else { format!("  <global_preferences>\n{}\n  </global_preferences>\n", xml_escape(&snap.preferences_content)) };
    let user_xml = if snap.user_profile.is_empty() { String::new() } else { format!("  <user_profile>\n{}\n  </user_profile>\n", xml_escape(&snap.user_profile)) };
    let avail = MAX_TOTAL_CATALOG_CHARS as i64 - overhead as i64 - chars_len(&pref_xml) as i64 - chars_len(&user_xml) as i64;
    let avail = avail.max(0);
    let g_budget = avail - chars_len("  <global_knowledge>\n\n  </global_knowledge>\n") as i64;
    let budget = (g_budget.max(0) as usize).min(MAX_COMPONENT_CATALOG_CHARS);
    let (lines, listed) = catalog::fit(&snap.catalog, budget);
    let g_xml = if lines.is_empty() { String::new() } else { format!("  <global_knowledge>\n{}\n  </global_knowledge>\n", lines.join("\n")) };
    let folder_xml = folder::folder_xml(folder);
    (format!("{prefix}{pref_xml}{user_xml}{folder_xml}{g_xml}{suffix}"), listed)
}

/// What a rendered `<openagentd_memory>` block holds, for telemetry
/// (`openagentd.memory.*` span attributes).
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, Deserialize)]
pub struct BlockStats {
    /// Length of the block in chars.
    pub chars: usize,
    /// Pages it shows or lists, pinned pages included.
    pub pages: usize,
    /// Pinned pages cut to their limit.
    pub truncated: Vec<String>,
    /// Knowledge pages that did not fit the list.
    pub left_out: usize,
    /// Pages shown in full because they are about the session's folder.
    #[serde(default)]
    pub folder_pages: usize,
}

/// A rendered `<openagentd_memory>` block and what it holds.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct MemoryBlock {
    pub text: String,
    pub stats: BlockStats,
}

/// The block for the pages under `root`.
pub fn render_block(root: &Path) -> MemoryBlock {
    render_block_for(root, &[])
}

/// The block for the pages under `root`, as a session working in one of
/// `folders` gets it: the pages about that folder in full.
pub fn render_block_for(root: &Path, folders: &[PathBuf]) -> MemoryBlock {
    let folder = folder::folder_pages(root, folders);
    let shown = folder.iter().map(|p| p.rel.clone()).collect();
    let snap = compile_snapshot(root, &shown);
    let (text, listed) = compose(&snap, root, &folder);
    let pinned = [&snap.preferences_content, &snap.user_profile].into_iter().filter(|s| !s.is_empty()).count();
    let stats = BlockStats {
        chars: chars_len(&text),
        pages: pinned + listed + folder.len(),
        truncated: snap.truncated.clone(),
        left_out: snap.knowledge_pages.saturating_sub(listed),
        folder_pages: folder.len(),
    };
    MemoryBlock { text, stats }
}

/// The block for the current disk state.
pub fn memory_block() -> MemoryBlock {
    render_block(&global_memory_root())
}

/// The block for the current disk state, for a session in `folders`.
pub fn memory_block_for(folders: &[PathBuf]) -> MemoryBlock {
    render_block_for(&global_memory_root(), folders)
}

/// The `<openagentd_memory>` block for the current disk state.
pub fn memory_context() -> String {
    memory_block().text
}

/// The page `path` names under the global memory root (`projects/x.md`),
/// or `None` when it is not a memory page.
pub fn page_of(path: &Path) -> Option<String> {
    page_under(&global_memory_root(), path)
}

fn page_under(root: &Path, path: &Path) -> Option<String> {
    let resolved = canon(path);
    let rel = resolved.strip_prefix(root).ok()?;
    let is_md = rel.extension().is_some_and(|e| e.eq_ignore_ascii_case("md"));
    (is_md && !rel.as_os_str().is_empty()).then(|| rel_posix(root, &resolved))
}

/// `search_memory`.
pub fn search_memory(root: &Path, query: &str) -> Vec<Value> {
    let tokens: Vec<String> = query.split_whitespace().map(|t| t.to_lowercase()).collect();
    if tokens.is_empty() {
        return vec![];
    }
    let mut out = Vec::new();
    for p in iter_markdown_files(root) {
        let rel = rel_posix(root, &p);
        let Ok(raw) = read_lossy(&p) else { continue };
        let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        let (title, summary) = extract_summary(&raw, &stem);
        let blob = format!("{rel} {title} {summary} {raw}").to_lowercase();
        if tokens.iter().all(|t| blob.contains(t)) {
            out.push(json!({"path": rel, "title": title}));
        }
    }
    out
}

// ── Store ────────────────────────────────────────────────────────────────────

pub struct Page {
    pub path: String,
    pub content: String,
    pub frontmatter: Option<Frontmatter>,
    pub etag: String,
}

fn assert_no_symlinks(path: &Path) -> Result<(), MemoryError> {
    let mut cur = PathBuf::new();
    for c in path.components() {
        cur.push(c.as_os_str());
        if let Ok(md) = std::fs::symlink_metadata(&cur) {
            if md.file_type().is_symlink() {
                return Err(MemoryError::Containment(format!("Symlinks are strictly forbidden inside memory paths: {}", cur.display())));
            }
        }
    }
    Ok(())
}

/// `assert_authorized_memory_path` (used by file-mutating tools).
pub fn assert_authorized_memory_path(path: &Path) -> Result<(), MemoryError> {
    if path.extension().map(|e| e.to_string_lossy().to_lowercase() != "md").unwrap_or(true) {
        return Err(MemoryError::Containment(format!("Memory files must have a .md extension: {}", path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default())));
    }
    assert_no_symlinks(path)?;
    let root = global_memory_root();
    if !canon(path).starts_with(&root) {
        return Err(MemoryError::Scope(format!("Memory mutation is only allowed in global memory ({}): {}", root.display(), path.display())));
    }
    Ok(())
}

fn resolve_scope_file(root: &Path, rel: &str) -> Result<PathBuf, MemoryError> {
    let norm = Path::new(rel);
    if norm.is_absolute() || norm.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(MemoryError::Containment(format!("Path traversal detected: {rel}")));
    }
    let target = root.join(norm);
    assert_no_symlinks(&target)?;
    let resolved = canon(&target);
    if !resolved.starts_with(root) {
        return Err(MemoryError::Containment(format!("Path escapes memory root: {rel}")));
    }
    if resolved.extension().map(|e| e.to_string_lossy().to_lowercase() != "md").unwrap_or(true) {
        return Err(MemoryError::Containment(format!("Memory page must be a .md file: {rel}")));
    }
    Ok(resolved)
}

pub fn read_page(root: &Path, rel: &str) -> Result<Page, MemoryError> {
    let target = resolve_scope_file(root, rel)?;
    if !target.is_file() {
        return Err(MemoryError::NotFound(format!("Memory page not found: {rel}")));
    }
    let raw = std::fs::read(&target)?;
    let content = String::from_utf8_lossy(&raw).to_string();
    let (fm, _) = parse_frontmatter(&content);
    Ok(Page { path: rel.replace('\\', "/"), content, frontmatter: fm, etag: compute_etag(&raw) })
}

fn write_atomic(target: &Path, raw: &[u8]) -> std::io::Result<()> {
    let parent = target.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(parent)?;
    let mut tf = tempfile::Builder::new().prefix(".tmp_mem_").tempfile_in(parent)?;
    std::io::Write::write_all(&mut tf, raw)?;
    tf.persist(target).map_err(|e| e.error)?;
    Ok(())
}

/// `write_page` → `(page, is_no_op)`.
pub async fn write_page(root: &Path, rel: &str, content: &str, if_match: Option<&str>) -> Result<(Page, bool), MemoryError> {
    let target = resolve_scope_file(root, rel)?;
    let raw = content.as_bytes();
    if raw.len() as u64 > MAX_MEMORY_PAGE_BYTES {
        return Err(MemoryError::TooLarge(format!("Page size ({} bytes) exceeds limit ({} bytes)", raw.len(), MAX_MEMORY_PAGE_BYTES)));
    }
    let _g = appv3_core::path_lock(&target).await;
    if target.is_file() {
        let Some(im) = if_match else {
            return Err(MemoryError::PreconditionRequired("If-Match header is required to update an existing memory page.".into()));
        };
        let cur = std::fs::read(&target)?;
        let cur_etag = compute_etag(&cur);
        if im.trim() != cur_etag {
            return Err(MemoryError::PreconditionFailed(format!("ETag mismatch: current {cur_etag}, provided {im}")));
        }
        if cur == raw {
            let (fm, _) = parse_frontmatter(content);
            return Ok((Page { path: rel.replace('\\', "/"), content: content.into(), frontmatter: fm, etag: cur_etag }, true));
        }
        if compute_etag(&std::fs::read(&target)?) != cur_etag {
            return Err(MemoryError::PreconditionFailed("Target file was modified before commit.".into()));
        }
    }
    write_atomic(&target, raw)?;
    let (fm, _) = parse_frontmatter(content);
    Ok((Page { path: rel.replace('\\', "/"), content: content.into(), frontmatter: fm, etag: compute_etag(raw) }, false))
}

pub async fn delete_page(root: &Path, rel: &str, if_match: Option<&str>) -> Result<(), MemoryError> {
    let target = resolve_scope_file(root, rel)?;
    let _g = appv3_core::path_lock(&target).await;
    if !target.is_file() {
        return Err(MemoryError::NotFound(format!("Memory page not found: {rel}")));
    }
    let Some(im) = if_match else {
        return Err(MemoryError::PreconditionRequired("If-Match header is required to delete an existing memory page.".into()));
    };
    let cur_etag = compute_etag(&std::fs::read(&target)?);
    if im.trim() != cur_etag {
        return Err(MemoryError::PreconditionFailed(format!("ETag mismatch: current {cur_etag}, provided {im}")));
    }
    std::fs::remove_file(&target)?;
    Ok(())
}

/// `list_pages` → `[{path, title, type}]`.
pub fn list_pages(root: &Path) -> Vec<Value> {
    if !root.is_dir() {
        return vec![];
    }
    let mut all = Vec::new();
    walk_md(root, &mut all);
    all.sort_by_key(|p| rel_posix(root, p));
    let mut out = Vec::new();
    for p in all {
        if !p.is_file() {
            continue;
        }
        let rel = rel_posix(root, &p);
        if rel.split('/').any(|x| x.starts_with('.')) {
            continue;
        }
        let Ok(raw) = read_lossy(&p) else { continue };
        let (fm, _) = parse_frontmatter(&raw);
        let mut title = fm.as_ref().and_then(|f| f.title.clone()).filter(|t| !t.is_empty()).unwrap_or_default();
        if title.is_empty() {
            for line in raw.lines() {
                let s = line.trim();
                if let Some(t) = s.strip_prefix("# ") {
                    title = t.trim().into();
                    break;
                }
                if let Some(t) = s.strip_prefix("## ") {
                    title = t.trim().into();
                    break;
                }
            }
        }
        if title.is_empty() {
            title = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        }
        let meta = std::fs::metadata(&p).ok();
        let updated_at = meta.as_ref().and_then(|m| m.modified().ok()).map(|t| chrono::DateTime::<chrono::Utc>::from(t).to_rfc3339_opts(chrono::SecondsFormat::Secs, true));
        let workspaces = fm.as_ref().map(|f| f.workspaces.clone()).unwrap_or_default();
        out.push(json!({
            "path": rel,
            "title": title,
            "type": fm.map(|f| f.kind).unwrap_or_else(general),
            "bytes": meta.map(|m| m.len()).unwrap_or(0),
            "updated_at": updated_at,
            // How much of a pinned page each session is shown, and of what.
            "chars": pinned_limit(&rel).map(|_| shown_chars(&raw)),
            "limit": pinned_limit(&rel),
            "workspaces": workspaces,
        }));
    }
    out
}

// ── Lint ─────────────────────────────────────────────────────────────────────

fn strip_fences(text: &str) -> String {
    let mut in_fence = false;
    let mut fc = String::new();
    let mut out = String::new();
    for line in text.split_inclusive('\n') {
        let s = line.trim();
        if s.starts_with("```") || s.starts_with("~~~") {
            let marker = &s[..3];
            if !in_fence {
                in_fence = true;
                fc = marker.to_string();
                continue;
            } else if marker == fc {
                in_fence = false;
                fc.clear();
                continue;
            }
        }
        if !in_fence {
            out.push_str(line);
        }
    }
    out
}

/// `lint_memory_scope` → `[{code, path, message}]`.
pub fn lint(root: &Path) -> Vec<Value> {
    static WL: OnceLock<Regex> = OnceLock::new();
    let wl = WL.get_or_init(|| Regex::new(r"\[\[([^\]]+)\]\]").unwrap());
    let mut findings = Vec::new();
    if !root.is_dir() {
        return findings;
    }
    let mut all = Vec::new();
    walk_md(root, &mut all);
    all.sort();
    let f = |code: &str, path: &str, msg: String| json!({"code": code, "path": path, "message": msg});
    for p in all {
        if !p.is_file() {
            continue;
        }
        let rel = rel_posix(root, &p);
        match std::fs::metadata(&p) {
            Ok(m) if m.len() > MAX_MEMORY_PAGE_BYTES => {
                findings.push(f("PAGE_TOO_LARGE", &rel, format!("Memory page size ({} bytes) exceeds limit ({} bytes)", m.len(), MAX_MEMORY_PAGE_BYTES)));
                continue;
            }
            Err(e) => {
                findings.push(f("INVALID_PAGE", &rel, format!("Could not stat page: {e}")));
                continue;
            }
            _ => {}
        }
        let content = match std::fs::read_to_string(&p) {
            Ok(c) => c,
            Err(e) => {
                findings.push(f("INVALID_PAGE", &rel, format!("Could not read page: {e}")));
                continue;
            }
        };
        if let Some(limit) = pinned_limit(&rel) {
            let n = shown_chars(&content);
            if n > limit {
                findings.push(f(
                    "PINNED_PAGE_TOO_LONG",
                    &rel,
                    format!("{rel} is {} chars, and each session shows only the first {}: the rest is cut.", grouped(n), grouped(limit)),
                ));
            }
        } else if content.len() > JOURNAL_PAGE_BYTES {
            findings.push(f("PAGE_IS_A_LOG", &rel, format!("{rel} is {} KB: past 8 KB a page reads as a work log. Keep what is true now.", content.len().div_ceil(1024))));
        }
        if content.starts_with("---") {
            let lines: Vec<&str> = content.split_inclusive('\n').collect();
            if let Some(end) = (1..lines.len()).find(|&i| lines[i].trim() == "---") {
                match appv3_core::pyyaml::safe_load_py(&lines[1..end].concat()) {
                    Ok(Py::None) | Ok(Py::Dict(_)) => {}
                    Ok(_) => findings.push(f("INVALID_FRONTMATTER", &rel, "Frontmatter must be a YAML mapping".into())),
                    Err(e) => findings.push(f("INVALID_FRONTMATTER", &rel, format!("Malformed YAML frontmatter: {e}"))),
                }
            }
        }
        for c in wl.captures_iter(&strip_fences(&content)) {
            let raw = c[1].trim();
            if raw.is_empty() {
                continue;
            }
            if raw.starts_with("workspace:") {
                findings.push(f("INVALID_WIKILINK_TARGET", &rel, format!("Workspace memory is not supported; use global memory: [[{raw}]]")));
                continue;
            }
            let sub = raw.strip_prefix("global:").map(str::trim).unwrap_or(raw);
            let tf = if sub.ends_with(".md") { root.join(sub) } else { root.join(format!("{sub}.md")) };
            if !tf.is_file() {
                findings.push(f("BROKEN_LINK", &rel, format!("Broken wikilink target not found: [[{raw}]]")));
            }
        }
    }
    findings
}

#[cfg(test)]
mod tests;
