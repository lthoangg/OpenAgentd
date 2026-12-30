//! Transport-neutral agent entry points.

use crate::broadcaster;
use crate::events::Envelope;
use crate::session::{session_uploads_dir, AgentSession, SessionError, UserMessage};
use crate::stream_store::store;
use appv3_db::{self as db, DbPool, NewMessage};
use serde_json::{json, Map, Value};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

pub const ATTACHMENT_SIZE_LIMIT: usize = 50 * 1024 * 1024;
pub const GLOBAL_SIZE_LIMIT: usize = 50 * 1024 * 1024;
pub const MENTION_MAX_BYTES: usize = 500 * 1024;
pub const MAX_FILENAME_LEN: usize = 200;
const FILENAME_STEM_MAX_LEN: usize = 160;

/// How long a stop may take to wind the turn down before callers give up
/// waiting. A cancelled shell tool alone can spend 2s draining stdout plus 5s
/// reaping the process.
pub const STOP_SETTLE_TIMEOUT: Duration = Duration::from_secs(10);

pub const MIME_CATEGORY: &[(&str, &str)] = &[
    ("text/plain", "text"),
    ("text/csv", "text"),
    ("text/tab-separated-values", "text"),
    ("text/markdown", "text"),
    ("application/json", "text"),
    ("application/x-ndjson", "text"),
    ("text/javascript", "text"),
    ("application/javascript", "text"),
    ("text/typescript", "text"),
    ("application/typescript", "text"),
    ("text/x-python", "text"),
    ("text/x-python-script", "text"),
    ("text/x-go", "text"),
    ("text/x-rustsrc", "text"),
    ("text/x-ruby", "text"),
    ("text/x-java-source", "text"),
    ("text/x-csrc", "text"),
    ("text/x-c++src", "text"),
    ("text/x-chdr", "text"),
    ("text/x-csharp", "text"),
    ("text/x-sh", "text"),
    ("application/x-sh", "text"),
    ("text/x-shellscript", "text"),
    ("application/x-shellscript", "text"),
    ("application/x-yaml", "text"),
    ("text/yaml", "text"),
    ("text/x-yaml", "text"),
    ("application/toml", "text"),
    ("text/x-toml", "text"),
    ("application/xml", "text"),
    ("text/xml", "text"),
    ("text/css", "text"),
    ("text/x-sql", "text"),
    ("application/x-sql", "text"),
    ("text/x-rsrc", "text"),
    ("text/x-scala", "text"),
    ("text/x-swift", "text"),
    ("text/x-kotlin", "text"),
    ("text/x-php", "text"),
    ("application/x-httpd-php", "text"),
    ("image/svg+xml", "text"),
    ("text/html", "document"),
    ("application/xhtml+xml", "document"),
    ("image/jpeg", "image"),
    ("image/png", "image"),
    ("image/gif", "image"),
    ("image/webp", "image"),
    ("image/bmp", "image"),
    ("image/tiff", "image"),
    ("application/pdf", "document"),
    ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "document"),
    ("audio/mpeg", "audio"),
    ("audio/mp4", "audio"),
    ("audio/wav", "audio"),
    ("audio/webm", "audio"),
    ("audio/ogg", "audio"),
    ("audio/flac", "audio"),
    ("video/mp4", "video"),
    ("video/webm", "video"),
    ("video/ogg", "video"),
    ("video/quicktime", "video"),
];
pub const EXT_CATEGORY: &[(&str, &str)] = &[
    (".txt", "text"),
    (".csv", "text"),
    (".tsv", "text"),
    (".md", "text"),
    (".markdown", "text"),
    (".json", "text"),
    (".jsonc", "text"),
    (".json5", "text"),
    (".ndjson", "text"),
    (".jsonl", "text"),
    (".py", "text"),
    (".pyi", "text"),
    (".js", "text"),
    (".mjs", "text"),
    (".cjs", "text"),
    (".jsx", "text"),
    (".ts", "text"),
    (".tsx", "text"),
    (".mts", "text"),
    (".cts", "text"),
    (".astro", "text"),
    (".svelte", "text"),
    (".vue", "text"),
    (".go", "text"),
    (".rs", "text"),
    (".rb", "text"),
    (".java", "text"),
    (".kt", "text"),
    (".kts", "text"),
    (".swift", "text"),
    (".c", "text"),
    (".cpp", "text"),
    (".cc", "text"),
    (".cxx", "text"),
    (".h", "text"),
    (".hpp", "text"),
    (".cs", "text"),
    (".php", "text"),
    (".sh", "text"),
    (".bash", "text"),
    (".zsh", "text"),
    (".fish", "text"),
    (".ps1", "text"),
    (".sql", "text"),
    (".graphql", "text"),
    (".gql", "text"),
    (".proto", "text"),
    (".tf", "text"),
    (".tfvars", "text"),
    (".scala", "text"),
    (".clj", "text"),
    (".ex", "text"),
    (".exs", "text"),
    (".lua", "text"),
    (".r", "text"),
    (".R", "text"),
    (".jl", "text"),
    (".dart", "text"),
    (".vim", "text"),
    (".yaml", "text"),
    (".yml", "text"),
    (".toml", "text"),
    (".ini", "text"),
    (".cfg", "text"),
    (".conf", "text"),
    (".env", "text"),
    (".xml", "text"),
    (".svg", "text"),
    (".css", "text"),
    (".scss", "text"),
    (".sass", "text"),
    (".less", "text"),
    (".mdx", "text"),
    (".rst", "text"),
    (".tex", "text"),
    (".log", "text"),
    (".diff", "text"),
    (".patch", "text"),
    (".jpg", "image"),
    (".jpeg", "image"),
    (".png", "image"),
    (".gif", "image"),
    (".webp", "image"),
    (".bmp", "image"),
    (".tif", "image"),
    (".tiff", "image"),
    (".pdf", "document"),
    (".docx", "document"),
    (".html", "document"),
    (".htm", "document"),
    (".mp3", "audio"),
    (".m4a", "audio"),
    (".wav", "audio"),
    (".ogg", "audio"),
    (".flac", "audio"),
    (".mp4", "video"),
    (".webm", "video"),
    (".mov", "video"),
];

const MAGIC_BYTES: &[(&str, &[&[u8]])] = &[
    ("image/jpeg", &[b"\xff\xd8\xff"]),
    ("image/png", &[b"\x89PNG\r\n\x1a\n"]),
    ("image/gif", &[b"GIF87a", b"GIF89a"]),
    ("image/webp", &[b"RIFF"]),
    ("image/bmp", &[b"BM"]),
    ("application/pdf", &[b"%PDF"]),
    ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", &[b"PK"]),
];

fn lookup(table: &[(&str, &'static str)], key: &str) -> Option<&'static str> {
    table.iter().find(|(k, _)| *k == key).map(|(_, v)| *v)
}

/// Python `PurePath.name`.
pub fn py_name(p: &str) -> String {
    let t = p.trim_end_matches('/');
    t.rsplit('/').next().unwrap_or("").to_string()
}

/// Python `PurePath.suffix`.
pub fn py_suffix(name: &str) -> String {
    let n = py_name(name);
    match n.rfind('.') {
        Some(i) if i > 0 && i < n.len() - 1 => n[i..].to_string(),
        _ => String::new(),
    }
}

/// Python `PurePath.stem`.
pub fn py_stem(name: &str) -> String {
    let n = py_name(name);
    let suf = py_suffix(&n);
    n[..n.len() - suf.len()].to_string()
}

/// `html.escape`.
pub fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#x27;")
}

pub fn categorize(filename: &str, content_type: Option<&str>) -> Option<&'static str> {
    let mime = content_type.unwrap_or("").split(';').next().unwrap_or("").trim().to_lowercase();
    if !mime.is_empty() {
        if let Some(c) = lookup(MIME_CATEGORY, &mime) {
            return Some(c);
        }
    }
    lookup(EXT_CATEGORY, &py_suffix(filename).to_lowercase())
}

fn validate_magic(data: &[u8], mime: &str) -> bool {
    let Some((_, sigs)) = MAGIC_BYTES.iter().find(|(m, _)| *m == mime) else {
        return true;
    };
    sigs.iter().any(|s| !data.is_empty() && data.starts_with(s))
}

fn ext_mime_consistent(filename: &str, mime: &str) -> bool {
    match (lookup(EXT_CATEGORY, &py_suffix(filename).to_lowercase()), lookup(MIME_CATEGORY, mime)) {
        (Some(a), Some(b)) => a == b,
        _ => true,
    }
}

fn default_ext(category: &str) -> &'static str {
    match category {
        "text" => ".txt",
        "image" => ".jpg",
        "document" => ".pdf",
        "audio" => ".mp3",
        "video" => ".mp4",
        _ => ".bin",
    }
}

fn truncate_chars(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// Sanitise an uploaded filename.
pub fn sanitize_upload_filename(raw: &str, category: &str) -> String {
    let leaf = py_name(if raw.is_empty() { "upload" } else { raw });
    static RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"[\x00-\x1f\x7f/\\]+").unwrap());
    let mut cleaned = RE.replace_all(&leaf, "_").trim().trim_matches('.').to_string();
    if cleaned.is_empty() {
        cleaned = format!("upload{}", default_ext(category));
    }
    let ext_source = cleaned.split("#L").next().unwrap_or("").to_string();
    let mut ext = py_suffix(&ext_source);
    if ext.is_empty() {
        ext = default_ext(category).to_string();
    }
    let mut stem = py_stem(&ext_source);
    if stem.is_empty() {
        stem = "upload".into();
    }
    stem = truncate_chars(&stem, FILENAME_STEM_MAX_LEN).trim_end().to_string();
    if stem.is_empty() {
        stem = "upload".into();
    }
    let candidate = format!("{stem}{ext}");
    if candidate.chars().count() <= MAX_FILENAME_LEN {
        return candidate;
    }
    let allowed = 1usize.max(MAX_FILENAME_LEN.saturating_sub(ext.chars().count()));
    format!("{}{ext}", truncate_chars(&stem, allowed).trim_end())
}

/// Pick a filename not yet used in `dir`.
pub fn dedupe_upload_filename(dir: &Path, filename: &str) -> String {
    let mut candidate = filename.to_string();
    let stem = {
        let s = py_stem(filename);
        if s.is_empty() {
            "upload".to_string()
        } else {
            s
        }
    };
    let ext = py_suffix(filename);
    let mut i = 1;
    while dir.join(&candidate).exists() {
        let suffix = format!(" ({i})");
        let allowed = 1usize.max(MAX_FILENAME_LEN.saturating_sub(ext.chars().count() + suffix.chars().count()));
        let mut trimmed = truncate_chars(&stem, allowed).trim_end().to_string();
        if trimmed.is_empty() {
            trimmed = "upload".into();
        }
        candidate = format!("{trimmed}{suffix}{ext}");
        i += 1;
    }
    candidate
}

#[derive(Debug, Clone)]
pub struct RawAttachment {
    pub filename: String,
    pub content_type: Option<String>,
    pub data: Vec<u8>,
    pub source: Option<String>,
}

#[derive(Debug, thiserror::Error)]
#[error("{message}")]
pub struct AttachmentError {
    pub message: String,
    pub status: u16,
}

fn att_err(m: String, status: u16) -> AttachmentError {
    AttachmentError { message: m, status }
}

async fn persist_attachment(att: &RawAttachment, category: &str, dir: &Path, session_id: &str) -> Result<Value, AttachmentError> {
    let data = &att.data;
    if data.is_empty() {
        return Err(att_err(format!("'{}' is empty (0 bytes).", att.filename), 422));
    }
    if data.len() > ATTACHMENT_SIZE_LIMIT {
        return Err(att_err(format!("'{}' is {} KB — exceeds the {} KB limit for {category} files.", att.filename, data.len() / 1024, ATTACHMENT_SIZE_LIMIT / 1024), 413));
    }
    let mut mime = att.content_type.clone().unwrap_or_default().split(';').next().unwrap_or("").trim().to_string();
    if mime.is_empty() {
        mime = "application/octet-stream".into();
    }
    let original = if att.filename.is_empty() { "upload".to_string() } else { att.filename.clone() };
    let safe_storage = sanitize_upload_filename(&original, category);
    let safe_original = html_escape(&safe_storage);
    if !validate_magic(data, &mime) {
        return Err(att_err(format!("'{safe_original}' content does not match its declared type '{mime}'."), 422));
    }
    if !ext_mime_consistent(&safe_storage, &mime) {
        return Err(att_err(format!("'{safe_original}' extension does not match its content type '{mime}'."), 422));
    }
    std::fs::create_dir_all(dir).map_err(|e| att_err(e.to_string(), 500))?;
    let filename = dedupe_upload_filename(dir, &safe_storage);
    let dest = dir.join(&filename);
    tokio::fs::write(&dest, data).await.map_err(|e| att_err(e.to_string(), 500))?;
    let mut meta = json!({
        "filename": filename,
        "path": dest.display().to_string(),
        "workspace_path": dest.display().to_string(),
        "original_name": safe_original,
        "media_type": mime,
        "category": category,
        "url": format!("/api/agent/{session_id}/uploads/{filename}"),
    });
    if let Some(s) = att.source.as_deref().filter(|s| !s.is_empty()) {
        meta["source"] = json!(s);
    }
    Ok(meta)
}

/// `validate_and_persist_attachments`.
pub async fn validate_and_persist_attachments(attachments: &[RawAttachment], session_id: Option<&str>, workspace: Option<&str>) -> Result<(String, Vec<Value>), AttachmentError> {
    let mut valid = vec![];
    let mut total = 0usize;
    for a in attachments {
        if a.filename.is_empty() {
            continue;
        }
        let cat = categorize(&a.filename, a.content_type.as_deref()).unwrap_or("file");
        total += a.data.len();
        if total > GLOBAL_SIZE_LIMIT {
            return Err(att_err("Total upload size exceeds the global limit.".into(), 413));
        }
        valid.push((a, cat));
    }
    let sid = session_id.map(String::from).unwrap_or_else(|| uuid::Uuid::now_v7().to_string());
    let dir = session_uploads_dir(&sid, workspace);
    let mut metas = vec![];
    for (a, cat) in valid {
        metas.push(persist_attachment(a, cat, &dir, &sid).await?);
    }
    Ok((sid, metas))
}

#[derive(Debug, thiserror::Error)]
pub enum DispatchError {
    #[error(transparent)]
    Attachment(#[from] AttachmentError),
    #[error(transparent)]
    Session(#[from] SessionError),
}

#[derive(Default, Clone)]
pub struct Dispatch {
    pub content: String,
    pub session_id: Option<String>,
    pub attachments: Vec<RawAttachment>,
    pub mention_context_blocks: Option<Vec<String>>,
    pub workspace: Option<String>,
    pub model: Option<String>,
    pub model_provided: bool,
    pub thinking_level: Option<String>,
    pub thinking_level_provided: bool,
    pub mentions: Option<Vec<String>>,
    pub origin: String,
    /// Extra keys stored on the user message row.
    pub extra: Option<serde_json::Map<String, Value>>,
    /// The skill the message runs (`/name args`), saved after it for the model.
    pub skill: Option<crate::skills::invocation::SkillInvocation>,
}

/// `dispatch_user_message` → `(session_id, n_attachments, message_id)`.
pub async fn dispatch_user_message(session: &AgentSession, d: Dispatch) -> Result<(String, usize, String), DispatchError> {
    let sid = d.session_id.clone().unwrap_or_else(|| uuid::Uuid::now_v7().to_string());
    let metas = if d.attachments.is_empty() { vec![] } else { validate_and_persist_attachments(&d.attachments, Some(&sid), d.workspace.as_deref()).await?.1 };
    let n = metas.len();
    let (_, mid) = session
        .handle_user_message(UserMessage {
            content: d.content,
            session_id: sid.clone(),
            attachment_metas: if metas.is_empty() { None } else { Some(metas) },
            mention_context_blocks: d.mention_context_blocks.filter(|b| !b.is_empty()),
            workspace: d.workspace,
            model_provided: d.model_provided || d.model.is_some(),
            model: d.model,
            thinking_level_provided: d.thinking_level_provided || d.thinking_level.is_some(),
            thinking_level: d.thinking_level,
            mentions: d.mentions,
            origin: if d.origin.is_empty() { "user".into() } else { d.origin },
            extra: d.extra,
            skill: d.skill,
        })
        .await?;
    tracing::info!("agent_service_dispatched session_id={} attachments={}", sid, n);
    Ok((sid, n, mid))
}

/// `interrupt_agent` → cancelled agent names.
///
/// Returns once the stopped turn has ended (bounded by
/// [`STOP_SETTLE_TIMEOUT`]), so a reload sees the final transcript and a
/// message sent next starts its own turn instead of queueing behind the
/// stopped one. Unread steers are promoted only then: promoted earlier, they
/// landed before the result of the tool the stop was still cancelling.
pub async fn interrupt_agent(session: &AgentSession, session_id: Option<&str>) -> Vec<String> {
    interrupt_agent_with(session, session_id, false).await
}

/// Stop & send: like [`interrupt_agent`], but an active goal stays active (the
/// user stops the turn only to add context, and the message that follows is
/// the goal's next turn).
pub async fn interrupt_agent_keeping_goal(session: &AgentSession, session_id: Option<&str>) -> Vec<String> {
    interrupt_agent_with(session, session_id, true).await
}

async fn interrupt_agent_with(session: &AgentSession, session_id: Option<&str>, keep_goal: bool) -> Vec<String> {
    let effective = session_id.map(String::from).or_else(|| Some(session.session_id())).filter(|s| !s.is_empty());
    let run_id = effective.as_deref().and_then(|sid| session.pending_turn_run_id(sid));
    session.dismiss_pending_question("dismissed", effective.as_deref()).await;
    let mut names = vec![];
    // A session whose turn ended can still wait for a background command;
    // Stop ends that too.
    let waits = effective.as_deref().is_some_and(crate::background_commands::has_waited);
    // A running turn's end is announced once, below, after Stop has ended
    // what the session waited for: its own close leaves it to us.
    let turn_ran = session.is_busy();
    if turn_ran {
        session.leave_stop_announcement_to_interrupt();
    }
    if session.is_active() || waits {
        if session.is_busy() {
            names.push(session.name());
        }
        if keep_goal {
            session.handle_stop_keeping_goal().await;
        } else {
            session.handle_stop().await;
        }
    }
    // A summary is not stoppable: the turn ends once it is saved, so the
    // settle wait starts only then.
    session.wait_for_compaction().await;
    let settled = session.wait_for_stop(session.stop_settle()).await;
    if !settled {
        tracing::warn!("agent_interrupt_settle_timeout session_id={:?}", effective);
    }
    if let Some(sid) = &effective {
        match crate::snapshot::release_queued(&session.pool, sid).await {
            Ok(r) if !r.is_empty() => tracing::info!("agent_interrupt_released_queued session_id={} count={}", sid, r.len()),
            Ok(_) => {}
            Err(e) => tracing::warn!("agent_interrupt_release_queue_failed session_id={} error={}", sid, e),
        }
        // A turn that closed sent its own `done` (with its changed files).
        if !(turn_ran && settled) {
            store().push_event(sid, &Envelope::from_parts("done", json!({})), true);
            store().mark_done(sid);
            crate::session_activity::set_housekeeping(sid, false);
        }
        let mut payload = json!({"session_id": sid, "status": "stopped"});
        if let Some(parent) = &session.parent_session_id {
            payload["parent_session_id"] = json!(parent);
        }
        let payload = crate::session_activity::with_activity(&session.pool, sid, payload).await;
        broadcaster::publish("session_turn_completed", payload);
        if let Some(run_id) = run_id {
            if let Some(pending) = session.take_turn_completion(sid, &run_id) {
                session.emit_turn_completed(pending, crate::plugins::TurnCompletedStatus::Stopped).await;
            }
        }
    }
    tracing::info!("agent_interrupt session_id={:?} cancelled={:?}", session_id, names);
    names
}

/// Start the queue once a stopping turn has ended. A stopped turn never
/// activates queued messages itself, so one queued while the stop was still
/// winding down would otherwise wait for the next message.
pub async fn activate_queued_after_stop(session: Arc<AgentSession>, session_id: String) {
    session.wait_turn_finished().await;
    let _guard = session.user_message_lock.lock().await;
    if !session.is_busy() {
        session.activate_queued_user_messages(&session_id).await;
    }
}

/// Why queueing a user message failed.
#[derive(Debug, thiserror::Error)]
pub enum QueueError {
    /// An attachment was refused: the status and message it carries.
    #[error(transparent)]
    Attachment(#[from] AttachmentError),
    /// Storing the message failed: the plain 500.
    #[error(transparent)]
    Db(#[from] anyhow::Error),
}

pub struct QueueArgs<'a> {
    pub agent: &'a AgentSession,
    pub session_id: &'a str,
    pub workspace: Option<&'a str>,
    pub message: &'a str,
    pub attachments: &'a [RawAttachment],
    pub mention_context_blocks: &'a [String],
    /// The skill the message runs (`/name args`), saved attached to it.
    pub skill: Option<&'a crate::skills::invocation::SkillInvocation>,
    pub mentions: Option<&'a Vec<String>>,
    pub model: Option<String>,
    pub model_provided: bool,
    pub thinking_level: Option<String>,
    pub thinking_level_provided: bool,
    /// "Queue until done": the running turn does not read it; it starts a
    /// turn of its own once that one ends (`db::HOLD_UNTIL_TURN_END`).
    pub hold_until_turn_end: bool,
    /// More keys for the row's `extra` (a plan decision).
    pub extra: Option<Map<String, Value>>,
}

/// `persist_queued_user_message` → queued message id.
pub async fn persist_queued_user_message(pool: &DbPool, a: QueueArgs<'_>) -> Result<String, QueueError> {
    let mut metas: Vec<Value> = vec![];
    if !a.attachments.is_empty() {
        metas = validate_and_persist_attachments(a.attachments, Some(a.session_id), a.workspace).await.map_err(QueueError::Attachment)?.1;
    }
    let agent_model = a.agent.model_id();
    let mut extra = a.extra.clone().unwrap_or_default();
    let eff = a.model.clone().filter(|m| !m.is_empty()).unwrap_or_else(|| agent_model.clone());
    if !eff.is_empty() {
        extra.insert("model".into(), json!(eff));
    }
    if let Some(t) = a.thinking_level.as_ref().filter(|t| !t.is_empty()) {
        extra.insert("thinking_level".into(), json!(t));
    }
    if !metas.is_empty() {
        extra.insert("attachments".into(), Value::Array(metas.clone()));
    }
    if let Some(m) = a.mentions.filter(|m| !m.is_empty()) {
        extra.insert("mentions".into(), json!(m));
    }
    if let Some(skill) = a.skill {
        extra.insert("skill".into(), crate::skills::invocation::skill_chip(skill));
    }
    if let Some(row) = db::get_session(pool, a.session_id).await? {
        let mut upd = db::SessionUpdate::default();
        if a.model_provided {
            upd.model = Some(a.model.clone());
        }
        if a.thinking_level_provided {
            upd.thinking_level = Some(a.thinking_level.clone());
        }
        let row = db::update_session(pool, a.session_id, upd).await?.unwrap_or(row);
        let eff = row.model.clone().filter(|m| !m.is_empty()).unwrap_or(agent_model);
        if !eff.is_empty() {
            extra.insert("model".into(), json!(eff));
        }
        if let Some(t) = row.thinking_level.as_ref().filter(|t| !t.is_empty()) {
            extra.insert("thinking_level".into(), json!(t));
        }
    }
    let queued = if a.hold_until_turn_end {
        db::save_held_user_message(pool, a.session_id, a.message, Some(extra)).await?
    } else {
        db::save_queued_user_message(pool, a.session_id, a.message, Some(extra)).await?
    };
    broadcaster::publish_session_activity(a.session_id, &queued.created_at);
    let qid = db::codec::api_uuid(&queued.id);
    if let Some(skill) = a.skill {
        let earlier = db::first_skill_load(pool, a.session_id, &skill.name).await?;
        let skill = crate::skills::invocation::repeat_invocation(skill.clone(), earlier.as_deref());
        db::save_message(pool, a.session_id, crate::skills::invocation::skill_load_note(&skill, Some(&qid))).await?;
    }
    for block in a.mention_context_blocks {
        let mut e = Map::new();
        e.insert("hidden_from_user".into(), json!(true));
        e.insert("hidden_from_summary".into(), json!(true));
        e.insert("attachment_for_message_id".into(), json!(qid));
        e.insert("mention_context".into(), json!(true));
        db::save_message(pool, a.session_id, NewMessage { extra: Some(e), ..NewMessage::user(block.clone()) }).await?;
    }
    // `state` and `stream_running` are what a client is shown; a message
    // queued while they read idle is one sent to a session that looked finished.
    tracing::info!(
        "agent_chat_queued session_id={} message_id={} attachments={} state={} stream_running={} held={}",
        a.session_id,
        qid,
        metas.len(),
        a.agent.state(),
        store().is_running(a.session_id),
        a.hold_until_turn_end
    );
    Ok(qid)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filenames_match_python_pathlib() {
        assert_eq!(py_suffix("a.tar.gz"), ".gz");
        assert_eq!(py_suffix(".bashrc"), "");
        assert_eq!(py_stem(".bashrc"), ".bashrc");
        assert_eq!(sanitize_upload_filename("../../etc/passwd", "text"), "passwd.txt");
        assert_eq!(sanitize_upload_filename("", "image"), "upload.jpg");
        assert_eq!(sanitize_upload_filename("main.py#L10-20", "text"), "main.py");
        assert_eq!(categorize("x.PNG", None), Some("image"));
        assert_eq!(categorize("index.astro", None), Some("text"));
        assert_eq!(categorize("x.bin", Some("image/png; q=1")), Some("image"));
        assert!(!validate_magic(b"nope", "image/png"));
        assert_eq!(html_escape("<a'>"), "&lt;a&#x27;&gt;");
    }

    /// "Queue until done" from the composer: the row waits for the running
    /// turn to end, on the server, so it survives the client going away.
    #[tokio::test]
    async fn a_held_message_is_queued_with_the_hold_flag() {
        use appv3_providers::mock::MockProvider;
        let dir = tempfile::tempdir().unwrap();
        let pool = db::create_pool(dir.path().join("t.db")).await.unwrap();
        let provider: Arc<dyn appv3_providers::LlmProvider> = Arc::new(MockProvider::new(vec![]));
        let p2 = provider.clone();
        let factory: crate::loader::ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
        let agent = crate::Agent::new(provider, "code", "Hi", vec![], Some("mock:mock".into()));
        let session = AgentSession::new(agent, None, Some(dir.path().display().to_string()), pool.clone(), factory, None);
        let new = db::NewSession { id: Some(uuid::Uuid::now_v7()), workspace: dir.path().display().to_string(), ..Default::default() };
        let sid = db::codec::api_uuid(&db::create_session(&pool, new).await.unwrap().id);
        let args = |message: &'static str, hold: bool| QueueArgs {
            agent: &session,
            session_id: &sid,
            workspace: None,
            message,
            attachments: &[],
            mention_context_blocks: &[],
            skill: None,
            mentions: None,
            model: None,
            model_provided: false,
            thinking_level: None,
            thinking_level_provided: false,
            hold_until_turn_end: hold,
            extra: None,
        };
        persist_queued_user_message(&pool, args("steer", false)).await.unwrap();
        persist_queued_user_message(&pool, args("then deploy", true)).await.unwrap();
        assert!(db::has_queued_user_messages(&pool, &sid).await.unwrap());
        let rows = db::release_queued_user_messages_with(&pool, &sid, None, false).await.unwrap();
        let texts: Vec<_> = rows.iter().map(|r| r.content.clone().unwrap_or_default()).collect();
        assert_eq!(texts, vec!["steer"], "a held message was offered to the running turn");
        assert!(db::has_queued_user_messages(&pool, &sid).await.unwrap(), "the held message is still queued");
        assert!(!db::has_queued_steers(&pool, &sid).await.unwrap());
    }

    /// A queued `/name args` message brings its skill: the skill's text is
    /// saved attached to it, moves with it when released, and is pinned.
    #[tokio::test]
    async fn a_queued_skill_message_brings_its_skill() {
        use appv3_providers::mock::MockProvider;
        let dir = tempfile::tempdir().unwrap();
        let pool = db::create_pool(dir.path().join("t.db")).await.unwrap();
        let provider: Arc<dyn appv3_providers::LlmProvider> = Arc::new(MockProvider::new(vec![]));
        let p2 = provider.clone();
        let factory: crate::loader::ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
        let agent = crate::Agent::new(provider, "code", "Hi", vec![], Some("mock:mock".into()));
        let session = AgentSession::new(agent, None, Some(dir.path().display().to_string()), pool.clone(), factory, None);
        let new = db::NewSession { id: Some(uuid::Uuid::now_v7()), workspace: dir.path().display().to_string(), ..Default::default() };
        let sid = db::codec::api_uuid(&db::create_session(&pool, new).await.unwrap().id);
        let skill = crate::skills::invocation::SkillInvocation { name: "impeccable".into(), arguments: "polish".into(), text: "SKILL\n\nARGUMENTS: polish".into() };
        let args = QueueArgs {
            agent: &session,
            session_id: &sid,
            workspace: None,
            message: "/impeccable polish",
            attachments: &[],
            mention_context_blocks: &[],
            skill: Some(&skill),
            mentions: None,
            model: None,
            model_provided: false,
            thinking_level: None,
            thinking_level_provided: false,
            hold_until_turn_end: false,
            extra: None,
        };
        persist_queued_user_message(&pool, args).await.unwrap();
        let rows = db::release_queued_user_messages(&pool, &sid, None).await.unwrap();
        let got: Vec<_> = rows.iter().map(|r| (r.content.clone().unwrap_or_default(), r.pinned)).collect();
        assert_eq!(got, vec![("/impeccable polish".to_string(), false), ("SKILL\n\nARGUMENTS: polish".to_string(), true)]);
        assert_eq!(rows[0].extra_json().unwrap()["skill"], json!({"name": "impeccable", "arguments": "polish"}));
        assert_eq!(rows[1].extra_json().unwrap()["skill_load"], json!("impeccable"));
    }
}
