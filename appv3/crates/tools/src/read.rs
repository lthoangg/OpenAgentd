//! The `read` tool and its per-type handlers.

use crate::args::Args;
use crate::{Tool, ToolContext, ToolError, ToolOutput, ToolResult};
use appv3_core::pystr::thousands;
use appv3_providers::ContentBlock;
use async_trait::async_trait;
use base64::Engine;
use serde_json::Value;
use std::path::Path;

mod clip;

pub const MAX_READ_BYTES: usize = 5_242_880;
pub const MAX_CONTEXT_CHARS: usize = 50_000;
pub const MAX_LINE_CHARS: usize = 2_000;
pub const MAX_IMAGE_BYTES: u64 = 10_485_760;
/// Directory listings show this many entries, then how many more there are.
pub const MAX_DIR_ENTRIES: usize = 500;
/// A NUL byte this early means binary content, which is not decoded.
const BINARY_SNIFF_BYTES: usize = 8192;

/// `.svg` is not here: it is XML, and models take it as text (no provider
/// accepts `image/svg+xml` as an image).
const IMAGE_EXT: &[&str] = &[".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".tiff", ".tif"];
const DOC_EXT: &[&str] = &[".pdf", ".docx"];

pub fn ext_of(p: &Path) -> String {
    p.extension().map(|e| format!(".{}", e.to_string_lossy().to_lowercase())).unwrap_or_default()
}

pub fn classify_file(p: &Path) -> &'static str {
    let e = ext_of(p);
    if IMAGE_EXT.contains(&e.as_str()) {
        "image"
    } else if DOC_EXT.contains(&e.as_str()) {
        "document"
    } else if appv3_providers::media::media_type_for_ext(e.trim_start_matches('.')).is_some() {
        "media"
    } else {
        "text"
    }
}

pub fn image_mime(p: &Path) -> String {
    match ext_of(p).as_str() {
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".bmp" => "image/bmp",
        ".svg" => "image/svg+xml",
        ".ico" => "image/vnd.microsoft.icon",
        ".tiff" | ".tif" => "image/tiff",
        ".pdf" => "application/pdf",
        ".docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        _ => "application/octet-stream",
    }
    .to_string()
}

fn py_len(s: &str) -> usize {
    s.chars().count()
}

pub fn cap_long_lines(text: &str) -> std::borrow::Cow<'_, str> {
    // A line within MAX_LINE_CHARS bytes is within it in chars too, so only
    // longer lines are counted; most files have none and are not copied.
    if text.split('\n').all(|l| l.len() <= MAX_LINE_CHARS || py_len(l) <= MAX_LINE_CHARS) {
        return std::borrow::Cow::Borrowed(text);
    }
    let trailing = text.ends_with('\n');
    let body = if trailing { &text[..text.len() - 1] } else { text };
    let capped: Vec<String> = body
        .split('\n')
        .map(|l| {
            if py_len(l) > MAX_LINE_CHARS {
                format!("{}… (line truncated to {} chars)", l.chars().take(MAX_LINE_CHARS).collect::<String>(), MAX_LINE_CHARS)
            } else {
                l.to_string()
            }
        })
        .collect();
    std::borrow::Cow::Owned(capped.join("\n") + if trailing { "\n" } else { "" })
}

fn cap_for_context(text: &str, rel: &str) -> String {
    let n = py_len(text);
    if n <= MAX_CONTEXT_CHARS {
        return text.to_string();
    }
    let preview: String = text.chars().take(MAX_CONTEXT_CHARS).collect();
    format!(
        "{}\n\n[read output truncated for LLM context: {rel} is {} characters; shown first {}. Use offset and limit to read a smaller line range, or search with shell (`rg -n`) to find the lines you need.]",
        preview.trim_end(),
        thousands(n),
        thousands(MAX_CONTEXT_CHARS)
    )
}

/// Decode as UTF-8, else Latin-1.
pub fn decode_text(raw: &[u8]) -> String {
    match std::str::from_utf8(raw) {
        Ok(s) => s.to_string(),
        Err(_) => raw.iter().map(|b| *b as char).collect(),
    }
}

/// Python `str.splitlines(keepends=True)`.
pub fn splitlines_keepends(text: &str) -> Vec<&str> {
    let mut out = vec![];
    let mut start = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((idx, c)) = chars.next() {
        let is_break = matches!(c, '\n' | '\r' | '\x0b' | '\x0c' | '\x1c' | '\x1d' | '\x1e' | '\u{85}' | '\u{2028}' | '\u{2029}');
        if is_break {
            let mut end = idx + c.len_utf8();
            if c == '\r' && chars.next_if(|&(_, n)| n == '\n').is_some() {
                end += 1;
            }
            out.push(&text[start..end]);
            start = end;
        }
    }
    if start < text.len() {
        out.push(&text[start..]);
    }
    out
}

pub fn read_text(resolved: &Path, rel: &str, offset: i64, limit: Option<i64>) -> std::io::Result<String> {
    use std::io::Read;
    let mut f = std::fs::File::open(resolved)?;
    let mut raw = Vec::new();
    (&mut f).take((MAX_READ_BYTES + 1) as u64).read_to_end(&mut raw)?;
    if raw.len() > MAX_READ_BYTES {
        tracing::warn!("file_read_truncated path={} size={}", resolved.display(), raw.len());
        raw.truncate(MAX_READ_BYTES);
    }
    if raw[..raw.len().min(BINARY_SNIFF_BYTES)].contains(&0) {
        let size = f.metadata().map(|m| m.len() as usize).unwrap_or(raw.len());
        return Ok(format!("[{rel} is a binary file ({} bytes); not shown. Use the shell (for example `file` or `xxd | head`) to inspect it.]", thousands(size)));
    }
    let text = decode_text(&raw);
    if offset == 1 && limit.is_none() {
        return Ok(cap_for_context(&cap_long_lines(&text), rel));
    }
    let lines = splitlines_keepends(&text);
    let total = lines.len();
    let start = (offset - 1).max(0) as usize;
    if start >= total {
        return Ok(format!("[no content: offset {offset} is past the end of {rel}, which has {total} lines]"));
    }
    let end = match limit {
        None => total,
        Some(l) => total.min(start + l as usize),
    };
    let header = format!("[{}-{}/{}]\n", start + 1, end, total);
    let selected = lines[start..end].concat();
    let body = cap_long_lines(&selected);
    Ok(cap_for_context(&(header + &body), rel))
}

pub fn format_directory(resolved: &Path) -> std::io::Result<String> {
    // Sort on the kinds readdir reports; stat only the entries shown.
    let mut entries: Vec<(bool, String, std::path::PathBuf)> = std::fs::read_dir(resolved)?
        .filter_map(|e| e.ok())
        .map(|e| {
            let p = e.path();
            let is_file = match e.file_type() {
                Ok(t) if t.is_file() => true,
                Ok(t) if t.is_dir() => false,
                _ => p.is_file(),
            };
            (is_file, e.file_name().to_string_lossy().to_string(), p)
        })
        .collect();
    entries.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
    if entries.is_empty() {
        return Ok("(empty directory)".into());
    }
    let shown: Vec<String> = entries
        .iter()
        .take(MAX_DIR_ENTRIES)
        .map(|(f, n, p)| if *f { format!("[f] {n}  ({} bytes)", std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)) } else { format!("[d] {n}/") })
        .collect();
    let mut out = shown.join("\n");
    if entries.len() > MAX_DIR_ENTRIES {
        out.push_str(&format!(
            "\n\n[{} more entries not shown ({} in total). List specific files with shell (`rg --files -g GLOB`).]",
            entries.len() - MAX_DIR_ENTRIES,
            entries.len()
        ));
    }
    Ok(out)
}

pub fn handle_image(resolved: &Path, rel: &str) -> Result<ToolOutput, ToolError> {
    let size = std::fs::metadata(resolved)?.len();
    if size > MAX_IMAGE_BYTES {
        return Err(ToolError::Execution(format!("Image '{rel}' is {} KB — exceeds the {} KB limit for vision input.", size / 1024, MAX_IMAGE_BYTES / 1024)));
    }
    let raw = std::fs::read(resolved)?;
    // Fit before encoding (shrink, PNG to lossless WebP): one decode, one base64 pass.
    let (label, raw, media_type) = match appv3_providers::images::fit_tool_image_bytes(&raw, appv3_providers::images::MAX_IMAGE_EDGE) {
        Some(f) if f.from != f.to => (format!("[Image: {rel} (resized {}×{} → {}×{})]", f.from.0, f.from.1, f.to.0, f.to.1), f.bytes, f.media_type.to_string()),
        Some(f) => (format!("[Image: {rel}]"), f.bytes, f.media_type.to_string()),
        None => {
            // Only formats every provider accepts go out as image data: one
            // other block fails the request, and every later turn with it.
            let Some(mt) = appv3_providers::images::sniff_media_type(&raw) else {
                return Ok(ToolOutput::Text(format!(
                    "[Image: {rel}] ({}) is not a format the model can view. Convert it to PNG with the shell first, for example `sips -s format png {rel} --out /tmp/image.png` (macOS) or `magick {rel} /tmp/image.png`, then read that file.",
                    image_mime(resolved)
                )));
            };
            (format!("[Image: {rel}]"), raw, mt.to_string())
        }
    };
    Ok(ToolOutput::Parts {
        parts: vec![ContentBlock::text(label), ContentBlock::ImageData { data: base64::engine::general_purpose::STANDARD.encode(raw).into(), media_type }],
        mcp_app: None,
    })
}

/// Documents (PDF, DOCX) → Markdown via `anydoc`.
///
/// A PDF with no extractable text layer (a scan) fails with `NeedsOcr`; the
/// raw bytes then go to a vision model instead. Encryption is reported as
/// itself, because neither a retry nor a vision model can read it.
pub fn handle_document(resolved: &Path, rel: &str) -> Result<ToolOutput, ToolError> {
    let mt = image_mime(resolved);
    let size = std::fs::metadata(resolved)?.len();
    if size > MAX_IMAGE_BYTES {
        return Ok(ToolOutput::Parts {
            parts: vec![ContentBlock::text(format!(
                "[Document: {rel}] ({mt}, {} bytes)\nFile exceeds the {} KB limit for processing.",
                thousands(size as usize),
                MAX_IMAGE_BYTES / 1024
            ))],
            mcp_app: None,
        });
    }
    let raw = std::fs::read(resolved)?;
    let converted = match crate::web::convert_document(&raw) {
        Ok(md) => Some(md),
        Err(anydoc::ConvertError::Encrypted) => {
            tracing::info!("document_encrypted path={rel} size={}", raw.len());
            return Ok(ToolOutput::Parts {
                parts: vec![ContentBlock::text(format!(
                    "[Document: {rel}] ({mt}, {} bytes)\nThe document is encrypted or password-protected, so its text cannot be extracted.",
                    thousands(raw.len())
                ))],
                mcp_app: None,
            });
        }
        Err(e) => {
            tracing::debug!("document_conversion_failed path={rel} error={e}");
            None
        }
    };
    if let Some(md) = converted.filter(|m| !m.is_empty()) {
        return Ok(ToolOutput::Parts { parts: vec![ContentBlock::text(format!("[Document: {rel}]\n{md}"))], mcp_app: None });
    }
    if ext_of(resolved) == ".pdf" {
        tracing::info!("document_pdf_vision_fallback path={rel} size={}", raw.len());
        return Ok(ToolOutput::Parts {
            parts: vec![
                ContentBlock::text(format!("[Document: {rel}] (PDF — raw, text extraction failed)")),
                ContentBlock::ImageData { data: base64::engine::general_purpose::STANDARD.encode(&raw).into(), media_type: "application/pdf".into() },
            ],
            mcp_app: None,
        });
    }
    Ok(ToolOutput::Parts {
        parts: vec![ContentBlock::text(format!(
            "[Document: {rel}] ({mt}, {} bytes)\nUnable to extract text. File may be corrupted or in an unsupported format.",
            thousands(raw.len())
        ))],
        mcp_app: None,
    })
}

/// Audio and video: a reference the provider loads when it builds the
/// request (`appv3_providers::media`), or one line when `model` cannot take
/// the file, so the agent moves on (transcribe it, or ask the user).
/// `flags` are the registry's `(audio, video)` input flags for `model`.
pub fn handle_media(resolved: &Path, rel: &str, model: Option<&str>, flags: (bool, bool)) -> Result<ToolOutput, ToolError> {
    let media_type = appv3_providers::media::media_type_for_ext(ext_of(resolved).trim_start_matches('.')).unwrap_or("application/octet-stream");
    let size = std::fs::metadata(resolved)?.len();
    if let Some(line) = appv3_providers::media::refusal(model, flags, rel, media_type, size) {
        return Ok(ToolOutput::Text(line));
    }
    let noun = if media_type.starts_with("audio/") { "Audio" } else { "Video" };
    Ok(ToolOutput::Parts {
        parts: vec![
            ContentBlock::text(format!("[{noun}: {rel}] ({media_type}, {} bytes)", thousands(size as usize))),
            ContentBlock::MediaFile { path: resolved.to_string_lossy().into_owned(), media_type: media_type.into() },
        ],
        mcp_app: None,
    })
}

pub struct ReadTool;

/// A video for the hosted model as the small copy it is sent as
/// ([`clip::shrink`]), or `None` to go on with the file itself.
async fn read_small_clip(ctx: &ToolContext, path: &str) -> Option<ToolOutput> {
    // A path this session may not read is refused, in words, by the read itself.
    let resolved = ctx.paths.resolve_input(path).ok().filter(|p| p.is_file())?;
    let media_type = appv3_providers::media::media_type_for_ext(ext_of(&resolved).trim_start_matches('.')).filter(|t| t.starts_with("video/"))?;
    let dir = ctx.artifacts_dir().join(".tool_results").join("read");
    let (copy, frames) = clip::shrink(&resolved, media_type, &dir, &crate::lsp::manager::get_user_path(false).await).await?;
    let rel = ctx.paths.display_path(&resolved);
    Some(ToolOutput::Parts {
        parts: vec![
            ContentBlock::text(format!("[Video: {rel}] ({media_type}) Shown as {frames} frames spread over its length, without sound.")),
            ContentBlock::MediaFile { path: copy.to_string_lossy().into_owned(), media_type: "video/mp4".into() },
        ],
        mcp_app: None,
    })
}

#[async_trait]
impl Tool for ReadTool {
    fn name(&self) -> &str {
        "read"
    }
    fn effect(&self) -> crate::ToolEffect {
        crate::ToolEffect::Reads
    }
    async fn run(&self, ctx: &ToolContext, args: Value) -> ToolResult {
        let mut a = Args::new("read", &args);
        let path = a.req_str(&["path", "file_path", "filename", "filepath"]);
        // offset/limit validators: strip non-digits from strings, clamp to >=1
        let offset = match a.raw(&["offset"]) {
            None | Some(Value::Null) => 1,
            Some(Value::String(s)) => {
                let d: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
                d.parse::<i64>().map(|n| n.max(1)).unwrap_or(1)
            }
            Some(_) => a.opt_int(&["offset"], Some(1), None).unwrap_or(1),
        };
        let limit = match a.raw(&["limit"]) {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) if s.is_empty() || s.trim().eq_ignore_ascii_case("all") => None,
            Some(Value::String(s)) => {
                let d: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
                d.parse::<i64>().ok().map(|n| n.max(1))
            }
            Some(_) => a.opt_int(&["limit"], Some(1), None),
        };
        a.finish()?;

        // The model this run talks to decides whether images, audio and video go out.
        let model = ctx.metadata.lock().unwrap().get("effective_model").and_then(Value::as_str).map(String::from);
        let hosted_watches = model.as_deref().is_some_and(|m| m.starts_with("agentd:") && appv3_providers::media::input_flags(Some(m)).1);
        if hosted_watches {
            if let Some(clip) = read_small_clip(ctx, &path).await {
                return Ok(clip);
            }
        }
        let paths = ctx.paths.clone();
        tokio::task::spawn_blocking(move || -> ToolResult {
            let resolved = paths.resolve_input(&path)?;
            let rel = paths.display_path(&resolved);
            if !resolved.exists() {
                return Err(ToolError::Execution(format!("File not found: {rel}{}", paths.absolute_path_hint(&path))));
            }
            if resolved.is_dir() {
                return Ok(ToolOutput::Text(format_directory(&resolved)?));
            }
            if !resolved.is_file() {
                return Err(ToolError::Execution(format!("Path is not a regular file: {rel}")));
            }
            match classify_file(&resolved) {
                // A request carrying an image the model cannot take fails, and
                // so does every later turn that replays it.
                "image" if !appv3_providers::registry::may_take_images(model.as_deref()) => {
                    Ok(ToolOutput::Text(appv3_providers::registry::no_images_note(&format!("Image: {rel}"), model.as_deref())))
                }
                "image" => handle_image(&resolved, &rel),
                "document" => handle_document(&resolved, &rel),
                "media" => handle_media(&resolved, &rel, model.as_deref(), appv3_providers::media::input_flags(model.as_deref())),
                _ => Ok(ToolOutput::Text(read_text(&resolved, &rel, offset, limit)?)),
            }
        })
        .await
        .map_err(ToolError::exec)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The PR reviewer's case: with `workspace_only`, `read` returns nothing
    /// from outside the workspace, whatever path the model is talked into.
    #[cfg(unix)]
    #[tokio::test]
    async fn workspace_only_read_refuses_files_outside() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path().join("ws");
        let secret = tmp.path().join("environ");
        std::fs::write(&secret, "MODEL_KEY=sk-test").unwrap();
        let paths = crate::WorkspacePaths::new(&ws, Some("s1".into())).workspace_only(true);
        std::fs::write(ws.join("a.py"), "print(1)\n").unwrap();
        std::os::unix::fs::symlink(&secret, ws.join("env-link")).unwrap();
        let ctx = ToolContext {
            session_id: Some("s1".into()),
            agent_name: "reviewer".into(),
            tool_call_id: "c1".into(),
            paths: std::sync::Arc::new(paths),
            workspace: Some(ws.to_string_lossy().into_owned()),
            output: None,
            metadata: Default::default(),
            messages: None,
        };
        let ok = ReadTool.run(&ctx, serde_json::json!({"path": "a.py"})).await.unwrap();
        assert!(matches!(&ok, ToolOutput::Text(t) if t.contains("print(1)")));
        for p in [secret.to_str().unwrap(), "/proc/self/environ", "../environ", "env-link"] {
            let err = ReadTool.run(&ctx, serde_json::json!({"path": p})).await.unwrap_err().to_string();
            assert!(err.contains("limited to the workspace") && !err.contains("sk-test"), "{p}: {err}");
        }
    }

    #[test]
    fn paginates_like_v2() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("a.txt");
        std::fs::write(&p, "l1\nl2\nl3\n").unwrap();
        assert_eq!(read_text(&p, "a.txt", 1, None).unwrap(), "l1\nl2\nl3\n");
        assert_eq!(read_text(&p, "a.txt", 2, Some(1)).unwrap(), "[2-2/3]\nl2\n");
        assert_eq!(read_text(&p, "a.txt", 9, None).unwrap(), "[no content: offset 9 is past the end of a.txt, which has 3 lines]");
    }

    use crate::web::tests::{minimal_docx, minimal_pdf};

    fn doc(name: &str, bytes: &[u8]) -> (String, bool) {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join(name);
        std::fs::write(&p, bytes).unwrap();
        let ToolOutput::Parts { parts, .. } = handle_document(&p, name).unwrap() else { panic!("parts") };
        let text = parts.iter().filter_map(|b| if let ContentBlock::Text { text, .. } = b { Some(text.clone()) } else { None }).collect::<Vec<_>>().join("\n");
        let has_pdf = parts.iter().any(|b| matches!(b, ContentBlock::ImageData { media_type, .. } if media_type == "application/pdf"));
        (text, has_pdf)
    }

    #[test]
    fn pdf_and_docx_convert_to_text() {
        let (t, raw) = doc("report.pdf", &minimal_pdf("Hello Anydoc World", false));
        assert!(t.starts_with("[Document: report.pdf]\n") && t.contains("Hello Anydoc World"), "{t}");
        assert!(!raw, "converted text must not also send the raw bytes");
        let (t, _) = doc("notes.docx", &minimal_docx("Hello from DOCX"));
        assert_eq!(t, "[Document: notes.docx]\nHello from DOCX");
    }

    #[test]
    fn unreadable_pdf_falls_back_to_vision_and_other_formats_report_failure() {
        // No text layer (here: not a PDF at all) → the raw bytes go to a vision model.
        let (t, raw) = doc("scan.pdf", b"%PDF-1.4\nnot really a pdf");
        assert_eq!(t, "[Document: scan.pdf] (PDF — raw, text extraction failed)");
        assert!(raw);
        let (t, raw) = doc("broken.docx", b"this is not a docx at all");
        assert!(t.contains("Unable to extract text. File may be corrupted or in an unsupported format."), "{t}");
        assert!(!raw);
    }

    #[test]
    fn encrypted_document_says_it_is_password_protected() {
        let (t, raw) = doc("payroll.pdf", &minimal_pdf("secret", true));
        assert!(t.contains("The document is encrypted or password-protected"), "{t}");
        assert!(!raw);
    }

    #[test]
    fn images_are_fitted_before_encoding_and_small_jpegs_sent_as_is() {
        use appv3_providers::images::{dimensions_b64, fixtures};
        let d = tempfile::tempdir().unwrap();
        let big = d.path().join("big.png");
        std::fs::write(&big, fixtures::png(2400, 1600)).unwrap();
        let ToolOutput::Parts { parts, .. } = handle_image(&big, "big.png").unwrap() else { panic!("parts") };
        assert_eq!(parts[0], ContentBlock::text("[Image: big.png (resized 2400×1600 → 2000×1333)]"));
        let ContentBlock::ImageData { data, media_type } = &parts[1] else { panic!("image") };
        assert_eq!((dimensions_b64(data), media_type.as_str()), (Some((2000, 1333)), "image/webp"));

        // A PNG that fits is stored as lossless WebP here, so execute() has nothing left to do.
        let png = d.path().join("shot.png");
        std::fs::write(&png, fixtures::png(1200, 800)).unwrap();
        let ToolOutput::Parts { parts, .. } = handle_image(&png, "shot.png").unwrap() else { panic!("parts") };
        assert_eq!(parts[0], ContentBlock::text("[Image: shot.png]"));
        let ContentBlock::ImageData { data, media_type } = &parts[1] else { panic!("image") };
        assert_eq!((dimensions_b64(data), media_type.as_str()), (Some((1200, 800)), "image/webp"));

        let small_bytes = fixtures::jpeg(320, 200);
        let small = d.path().join("small.jpg");
        std::fs::write(&small, &small_bytes).unwrap();
        let ToolOutput::Parts { parts, .. } = handle_image(&small, "small.jpg").unwrap() else { panic!("parts") };
        assert_eq!(parts[0], ContentBlock::text("[Image: small.jpg]"));
        assert_eq!(parts[1], ContentBlock::ImageData { data: base64::engine::general_purpose::STANDARD.encode(&small_bytes).into(), media_type: "image/jpeg".into() });
    }

    #[test]
    fn image_media_type_comes_from_the_bytes_not_the_extension() {
        use appv3_providers::images::fixtures;
        let d = tempfile::tempdir().unwrap();
        let jpeg_bytes = fixtures::jpeg(64, 48);
        let p = d.path().join("shot.png");
        std::fs::write(&p, &jpeg_bytes).unwrap();
        let ToolOutput::Parts { parts, .. } = handle_image(&p, "shot.png").unwrap() else { panic!("parts") };
        let ContentBlock::ImageData { media_type, .. } = &parts[1] else { panic!("image") };
        assert_eq!(media_type, "image/jpeg");
    }

    /// SVG is XML: sent as `image/svg+xml` it made every provider reject the
    /// request (and every later turn of the session).
    #[test]
    fn audio_and_video_go_out_only_to_models_that_take_them() {
        let dir = tempfile::tempdir().unwrap();
        let clip = dir.path().join("talk.mp3");
        std::fs::write(&clip, b"ID3").unwrap();
        assert_eq!(classify_file(&clip), "media");
        let ToolOutput::Parts { parts, .. } = handle_media(&clip, "talk.mp3", Some("googlegenai:gemini-4-carbon"), (true, true)).unwrap() else { panic!("parts") };
        assert_eq!(parts[0], ContentBlock::text("[Audio: talk.mp3] (audio/mpeg, 3 bytes)"));
        assert_eq!(parts[1], ContentBlock::MediaFile { path: clip.to_string_lossy().into_owned(), media_type: "audio/mpeg".into() });
        let ToolOutput::Text(line) = handle_media(&clip, "talk.mp3", Some("anthropic:claude-x"), (false, false)).unwrap() else { panic!("text") };
        assert_eq!(line, "[Audio: talk.mp3] anthropic:claude-x can't hear audio files. Transcribe or describe it with another tool, or ask the user what it contains.");
        let film = dir.path().join("demo.MOV");
        std::fs::write(&film, b"x").unwrap();
        let ToolOutput::Text(line) = handle_media(&film, "demo.MOV", None, (false, false)).unwrap() else { panic!("text") };
        assert!(line.starts_with("[Video: demo.MOV] This model can't watch video files."), "{line}");
    }

    /// A clip is often rendered again under the same name. What the model was
    /// shown before must not change with it.
    #[tokio::test]
    async fn the_chat_keeps_the_small_copy_when_the_clip_is_rendered_again() {
        let path = crate::lsp::manager::get_user_path(false).await;
        let Some(ffmpeg) = appv3_core::which::which_in("ffmpeg", &path) else {
            eprintln!("skipped: no ffmpeg on PATH");
            return;
        };
        let tmp = tempfile::tempdir().unwrap();
        std::env::set_var("OPENAGENTD_DATA_DIR", tmp.path().join("data"));
        appv3_core::settings::install(appv3_core::settings::Settings::from_env());
        let ws = tmp.path().join("ws");
        std::fs::create_dir(&ws).unwrap();
        let render = |size: &str| {
            let source = format!("testsrc2=size={size}:rate=30:duration=3");
            let done = std::process::Command::new(&ffmpeg).args(["-v", "error", "-y", "-f", "lavfi", "-i", &source, "-pix_fmt", "yuv420p"]).arg(ws.join("out.mp4")).status();
            assert!(done.unwrap().success());
        };
        let ctx = ToolContext {
            session_id: Some("s1".into()),
            agent_name: "editor".into(),
            tool_call_id: "c1".into(),
            paths: std::sync::Arc::new(crate::WorkspacePaths::new(&ws, Some("s1".into()))),
            workspace: Some(ws.to_string_lossy().into_owned()),
            output: None,
            metadata: Default::default(),
            messages: None,
        };
        render("1920x1080");
        let Some(ToolOutput::Parts { parts, .. }) = read_small_clip(&ctx, "out.mp4").await else { panic!("no copy") };
        assert_eq!(parts[0], ContentBlock::text("[Video: out.mp4] (video/mp4) Shown as 6 frames spread over its length, without sound."));
        let ContentBlock::MediaFile { path: copy, .. } = &parts[1] else { panic!("{parts:?}") };
        assert!(Path::new(copy).starts_with(ctx.artifacts_dir()), "goes with the session: {copy}");
        let shown = std::fs::read(copy).unwrap();

        render("640x360");
        let Some(ToolOutput::Parts { parts: again, .. }) = read_small_clip(&ctx, "out.mp4").await else { panic!("no copy") };
        assert_ne!(again[1], parts[1]);
        assert_eq!(std::fs::read(copy).unwrap(), shown);
    }

    #[test]
    fn svg_reads_as_text() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("logo.svg");
        std::fs::write(&p, "<svg xmlns=\"http://www.w3.org/2000/svg\"><circle r=\"4\"/></svg>\n").unwrap();
        assert_eq!(classify_file(&p), "text");
        assert_eq!(read_text(&p, "logo.svg", 1, None).unwrap(), "<svg xmlns=\"http://www.w3.org/2000/svg\"><circle r=\"4\"/></svg>\n");
    }

    #[test]
    fn images_models_cannot_take_are_reported_not_sent() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("icon.bmp");
        std::fs::write(&p, b"BM\x3a\x00\x00\x00\x00\x00\x00\x00\x36\x00\x00\x00").unwrap();
        let ToolOutput::Text(t) = handle_image(&p, "icon.bmp").unwrap() else { panic!("expected a text note, not image data") };
        assert!(t.starts_with("[Image: icon.bmp] (image/bmp) is not a format the model can view."), "{t}");
        assert!(t.contains("sips -s format png icon.bmp --out"), "{t}");
    }

    #[test]
    fn splitlines_follows_python() {
        assert_eq!(splitlines_keepends("a\nb\r\nc\rd\x0be\u{2028}f\u{85}g"), ["a\n", "b\r\n", "c\r", "d\x0b", "e\u{2028}", "f\u{85}", "g"]);
        assert_eq!(splitlines_keepends("x\n\n"), ["x\n", "\n"]);
        assert_eq!(splitlines_keepends("\r"), ["\r"]);
        assert!(splitlines_keepends("").is_empty());
    }

    #[test]
    fn long_lines_and_large_files_are_capped() {
        assert_eq!(cap_long_lines("short\nlines\n"), "short\nlines\n");
        let long = "é".repeat(MAX_LINE_CHARS + 5);
        let input = format!("ok\n{long}\nend");
        let capped = cap_long_lines(&input);
        assert_eq!(capped, format!("ok\n{}… (line truncated to {MAX_LINE_CHARS} chars)\nend", "é".repeat(MAX_LINE_CHARS)));
        // Exactly at the limit (in chars, though over it in bytes): kept.
        let edge = "é".repeat(MAX_LINE_CHARS);
        assert_eq!(cap_long_lines(&format!("{edge}\n{edge}\n")), format!("{edge}\n{edge}\n"));
        let big = "abcdefghi\n".repeat(MAX_CONTEXT_CHARS / 5);
        let out = cap_for_context(&big, "big.txt");
        assert!(out.starts_with("abcdefghi\n"), "{}", &out[..20]);
        assert!(out.ends_with(&format!("[read output truncated for LLM context: big.txt is {} characters; shown first 50,000. Use offset and limit to read a smaller line range, or search with shell (`rg -n`) to find the lines you need.]", thousands(MAX_CONTEXT_CHARS * 2))));
        assert_eq!(cap_for_context("small", "s"), "small");
    }

    #[test]
    fn small_directories_list_dirs_then_files() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir(d.path().join("sub")).unwrap();
        std::fs::write(d.path().join("b.txt"), "hey").unwrap();
        std::fs::write(d.path().join("a.txt"), "x").unwrap();
        assert_eq!(format_directory(d.path()).unwrap(), "[d] sub/\n[f] a.txt  (1 bytes)\n[f] b.txt  (3 bytes)");
        let e = tempfile::tempdir().unwrap();
        assert_eq!(format_directory(e.path()).unwrap(), "(empty directory)");
    }

    #[test]
    fn large_directories_are_capped() {
        let d = tempfile::tempdir().unwrap();
        for i in 0..10 {
            std::fs::create_dir(d.path().join(format!("d{i:02}"))).unwrap();
        }
        for i in 0..(MAX_DIR_ENTRIES + 90) {
            std::fs::write(d.path().join(format!("f{i:04}")), "").unwrap();
        }
        let out = format_directory(d.path()).unwrap();
        let lines: Vec<&str> = out.lines().collect();
        assert_eq!(lines.len(), MAX_DIR_ENTRIES + 2, "entries, a blank line, the note");
        assert_eq!(lines[0], "[d] d00/");
        assert_eq!(lines[10], "[f] f0000  (0 bytes)");
        assert_eq!(
            lines[MAX_DIR_ENTRIES + 1],
            format!("[100 more entries not shown ({} in total). List specific files with shell (`rg --files -g GLOB`).]", MAX_DIR_ENTRIES + 100)
        );
    }

    #[test]
    fn binary_files_are_reported_not_decoded() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("blob.bin");
        let mut bytes = b"MZ\x90\x00\x03".to_vec();
        bytes.extend(std::iter::repeat_n(0xffu8, 2000));
        std::fs::write(&p, &bytes).unwrap();
        assert_eq!(
            read_text(&p, "blob.bin", 1, None).unwrap(),
            "[blob.bin is a binary file (2,005 bytes); not shown. Use the shell (for example `file` or `xxd | head`) to inspect it.]"
        );
        // Latin-1 text without NUL bytes still decodes as before.
        let t = d.path().join("latin.txt");
        std::fs::write(&t, b"caf\xe9\n").unwrap();
        assert_eq!(read_text(&t, "latin.txt", 1, None).unwrap(), "café\n");
    }
}
