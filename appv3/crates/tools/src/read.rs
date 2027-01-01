//! The `read` tool and its per-type handlers.

use crate::args::Args;
use crate::{Tool, ToolContext, ToolError, ToolOutput, ToolResult};
use appv3_core::pystr::thousands;
use appv3_providers::ContentBlock;
use async_trait::async_trait;
use base64::Engine;
use serde_json::Value;
use std::path::Path;

pub const MAX_READ_BYTES: usize = 5_242_880;
pub const MAX_CONTEXT_CHARS: usize = 50_000;
pub const MAX_LINE_CHARS: usize = 2_000;
/// The largest image, PDF or DOCX file opened, the same as an attachment.
/// Images are shrunk and documents become text before they go to a model.
pub const MAX_IMAGE_BYTES: u64 = 50 * 1024 * 1024;
/// The most bytes of one image or raw PDF that go to a model: every later
/// call of the chat sends them again, and providers refuse larger requests.
const MAX_SENT_BYTES: usize = 10 * 1024 * 1024;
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

/// `text` with each line past [`MAX_LINE_CHARS`] cut, and a note on how to read
/// it whole. `first` is the number of its first line.
fn cap_long_lines(text: &str, first: usize) -> std::borrow::Cow<'_, str> {
    // A line within MAX_LINE_CHARS bytes is within it in chars too, so only
    // longer lines are counted; most files have none and are not copied.
    let long = |l: &str| l.len() > MAX_LINE_CHARS && py_len(l) > MAX_LINE_CHARS;
    if !text.split('\n').any(long) {
        return std::borrow::Cow::Borrowed(text);
    }
    let mut out = String::new();
    for (i, line) in splitlines_keepends(text).into_iter().enumerate() {
        let body = line.trim_end_matches(['\r', '\n']);
        if long(body) {
            out.extend(body.chars().take(MAX_LINE_CHARS));
            out.push_str(&format!("… (line truncated to {MAX_LINE_CHARS} chars; read it alone with offset={} and limit=1)", first + i));
            out.push_str(&line[body.len()..]);
        } else {
            out.push_str(line);
        }
    }
    std::borrow::Cow::Owned(out)
}

/// `text` cut to [`MAX_CONTEXT_CHARS`]. `line` is the number of the one line
/// it holds, when it is a single line: no range can be smaller.
fn cap_for_context(text: &str, rel: &str, line: Option<usize>) -> String {
    let n = py_len(text);
    if n <= MAX_CONTEXT_CHARS {
        return text.to_string();
    }
    let how = match line {
        Some(n) => format!("Read the rest of this line with shell: `sed -n '{n}p' FILE | cut -c {}-`", MAX_CONTEXT_CHARS + 1),
        None => "Use offset and limit to read a smaller line range, or search with shell (`rg -n`) to find the lines you need".into(),
    };
    let preview: String = text.chars().take(MAX_CONTEXT_CHARS).collect();
    format!("{}\n\n[read output truncated for LLM context: {rel} is {} characters; shown first {}. {how}.]", preview.trim_end(), thousands(n), thousands(MAX_CONTEXT_CHARS))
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
    let cut = raw.len() > MAX_READ_BYTES;
    if cut {
        tracing::warn!("file_read_truncated path={} size={}", resolved.display(), raw.len());
        raw.truncate(MAX_READ_BYTES);
        // The cut may fall inside a character; what is left of it would make
        // the whole text decode as Latin-1.
        if let Err(e) = std::str::from_utf8(&raw) {
            if e.error_len().is_none() {
                raw.truncate(e.valid_up_to());
            }
        }
    }
    if raw[..raw.len().min(BINARY_SNIFF_BYTES)].contains(&0) {
        let size = f.metadata().map(|m| m.len() as usize).unwrap_or(raw.len());
        return Ok(format!("[{rel} is a binary file ({} bytes); not shown. Use the shell (for example `file` or `xxd | head`) to inspect it.]", thousands(size)));
    }
    let text = decode_text(&raw);
    // Of a cut file, every count is of the part that was read.
    let part = format!("the first 5 MB of {rel}");
    let (rel, note, more) = if cut {
        let size = f.metadata().map(|m| m.len() as usize).unwrap_or(raw.len());
        let note = format!("[Only {} ({} bytes) can be read. Use the shell for the rest, for example `sed -n '200000,200100p'` or `rg -n`.]\n", part, thousands(size));
        (part.as_str(), note, "+")
    } else {
        (rel, String::new(), "")
    };
    if offset == 1 && limit.is_none() {
        return Ok(note + &cap_for_context(&cap_long_lines(&text, 1), rel, None));
    }
    let lines = splitlines_keepends(&text);
    let total = lines.len();
    let start = (offset - 1).max(0) as usize;
    if start >= total {
        return Ok(format!("{note}[no content: offset {offset} is past the end of {rel}, which has {total} lines]"));
    }
    let end = match limit {
        None => total,
        Some(l) => total.min(start + l as usize),
    };
    let header = format!("[{}-{}/{total}{more}]\n", start + 1, end);
    let selected = lines[start..end].concat();
    // One line asked for alone comes whole: nothing else can show all of it.
    let alone = (end - start == 1).then_some(start + 1);
    let body = if alone.is_some() { selected.as_str().into() } else { cap_long_lines(&selected, start + 1) };
    Ok(note + &cap_for_context(&(header + &body), rel, alone))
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
        return Err(ToolError::Execution(format!("Image '{rel}' is {} MB, over the {} MB limit for images.", size.div_ceil(1024 * 1024), MAX_IMAGE_BYTES / 1024 / 1024)));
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
    if raw.len() > MAX_SENT_BYTES {
        return Err(ToolError::Execution(format!(
            "Image '{rel}' is {} MB and could not be made small enough to send. Make a smaller copy with the shell first, for example `sips -Z 2000 {rel} --out /tmp/image.png` (macOS) or `magick {rel} -resize 2000x2000 /tmp/image.png`, then read that file.",
            size.div_ceil(1024 * 1024)
        )));
    }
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
                "[Document: {rel}] ({mt}, {} bytes)\nFile exceeds the {} MB limit for documents.",
                thousands(size as usize),
                MAX_IMAGE_BYTES / 1024 / 1024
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
        if raw.len() > MAX_SENT_BYTES {
            return Ok(ToolOutput::Parts {
                parts: vec![ContentBlock::text(format!(
                    "[Document: {rel}] ({mt}, {} bytes)\nNo text could be extracted, and the file is too large to send as it is. Turn the pages you need into images with the shell, for example `pdftoppm -r 100 -f 1 -l 5 -png {rel} /tmp/page`, then read those.",
                    thousands(raw.len())
                ))],
                mcp_app: None,
            });
        }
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
            ContentBlock::text(format!("[{noun}: {rel}] ({media_type}, {} bytes){}", thousands(size as usize), appv3_providers::media::viewing_note(model, media_type))),
            ContentBlock::MediaFile { path: resolved.to_string_lossy().into_owned(), media_type: media_type.into() },
        ],
        mcp_app: None,
    })
}

pub struct ReadTool;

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
        let paths = ctx.paths.clone();
        tokio::task::spawn_blocking(move || -> ToolResult {
            let resolved = paths.resolve_input(&path)?;
            let rel = paths.display_path(&resolved);
            if !resolved.exists() {
                let mut hint = paths.absolute_path_hint(&path);
                if classify_file(&resolved) == "image" {
                    hint.push_str("\nList the output directory to check the filename. If a command is creating images, wait for it to finish before retrying.");
                }
                return Err(ToolError::Execution(format!("File not found: {rel}{hint}")));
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

    #[tokio::test]
    async fn missing_image_read_suggests_checking_actual_names_only_for_images() {
        let tmp = tempfile::tempdir().unwrap();
        let ctx = ToolContext {
            session_id: None,
            agent_name: "test".into(),
            tool_call_id: "r".into(),
            paths: std::sync::Arc::new(crate::WorkspacePaths::new(tmp.path(), None)),
            workspace: None,
            output: None,
            metadata: Default::default(),
            messages: None,
        };
        for (path, image) in [("shot.JPG", true), ("shot.png", true), ("note.txt", false)] {
            let error = ReadTool.run(&ctx, serde_json::json!({"path":path})).await.unwrap_err().to_string();
            assert_eq!(error.contains("List the output directory"), image);
        }
    }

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

    /// A file longer than the read limit: the text before the limit decodes
    /// wherever the cut falls, and nothing presents the lines read as all of
    /// the file.
    #[test]
    fn a_file_past_the_read_limit_says_so() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("big.txt");
        // "é" is two bytes: the four files put the cut on each byte of a line.
        for pad in ["", "x", "xx", "xxx"] {
            let line = "é\n";
            std::fs::write(&p, format!("{pad}{}", line.repeat(2_000_000))).unwrap();
            let some = read_text(&p, "big.txt", 1, Some(2)).unwrap();
            let read = splitlines_keepends(&some).len();
            assert!(some.ends_with(&format!("{pad}é\né\n")), "{some}");
            assert!(some.starts_with("[Only the first 5 MB of big.txt"), "{some}");
            assert_eq!(read, 4, "{some}");
            assert!(some.contains("\n[1-2/17476"), "{some}");
            assert!(some.contains("+]\n"), "the total is a lower bound: {some}");
            let past = read_text(&p, "big.txt", 1_900_000, Some(5)).unwrap();
            assert!(past.contains("is past the end of the first 5 MB of big.txt, which has 17476"), "{past}");
            assert!(past.contains("shell"), "{past}");
            let whole = read_text(&p, "big.txt", 1, None).unwrap();
            assert!(whole.starts_with("[Only the first 5 MB of big.txt"), "{}", &whole[..80]);
            assert!(whole.contains("context: the first 5 MB of big.txt is"), "{}", &whole[whole.len() - 300..]);
        }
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

    /// A file of `len` bytes: `head`, then zeros.
    fn padded(head: &[u8], len: usize) -> Vec<u8> {
        let mut v = head.to_vec();
        v.resize(len, 0);
        v
    }

    #[test]
    fn a_large_scan_is_not_sent_raw() {
        let (t, raw) = doc("scan.pdf", &padded(b"%PDF-1.4\nnot really a pdf", MAX_SENT_BYTES + 1));
        assert!(t.contains("too large to send") && t.contains("pdftoppm"), "{t}");
        assert!(!raw);
    }

    #[test]
    fn a_large_image_file_is_opened_and_sent_small() {
        use appv3_providers::images::fixtures;
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("photo.png");
        let bytes = fixtures::photo_png(4000, 3000);
        assert!(bytes.len() > 10 * 1024 * 1024, "fixture: {}", bytes.len());
        std::fs::write(&p, &bytes).unwrap();
        let ToolOutput::Parts { parts, .. } = handle_image(&p, "photo.png").unwrap() else { panic!("parts") };
        assert_eq!(parts[0], ContentBlock::text("[Image: photo.png (resized 4000×3000 → 2000×1500)]"));
        let ContentBlock::ImageData { data, .. } = &parts[1] else { panic!("image") };
        assert!(data.len() < 2 * 1024 * 1024, "{}", data.len());
    }

    #[test]
    fn a_file_over_the_limit_is_refused() {
        let d = tempfile::tempdir().unwrap();
        for name in ["huge.png", "huge.docx"] {
            std::fs::File::create(d.path().join(name)).unwrap().set_len(MAX_IMAGE_BYTES + 1).unwrap();
        }
        let e = handle_image(&d.path().join("huge.png"), "huge.png").unwrap_err().to_string();
        assert!(e.contains("is 51 MB, over the 50 MB limit"), "{e}");
        let ToolOutput::Parts { parts, .. } = handle_document(&d.path().join("huge.docx"), "huge.docx").unwrap() else { panic!("parts") };
        assert!(matches!(&parts[..], [ContentBlock::Text { text }] if text.contains("exceeds the 50 MB limit")));
    }

    #[test]
    fn a_large_image_that_cannot_be_shrunk_is_not_sent() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("broken.png");
        std::fs::write(&p, padded(b"\x89PNG\r\n\x1a\n", MAX_SENT_BYTES + 1)).unwrap();
        let e = handle_image(&p, "broken.png").unwrap_err().to_string();
        assert!(e.contains("could not be made small enough"), "{e}");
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
        assert_eq!(cap_long_lines("short\nlines\n", 1), "short\nlines\n");
        let long = "é".repeat(MAX_LINE_CHARS + 5);
        let input = format!("ok\n{long}\nend");
        let capped = cap_long_lines(&input, 1);
        assert_eq!(capped, format!("ok\n{}… (line truncated to {MAX_LINE_CHARS} chars; read it alone with offset=2 and limit=1)\nend", "é".repeat(MAX_LINE_CHARS)));
        // Exactly at the limit (in chars, though over it in bytes): kept.
        let edge = "é".repeat(MAX_LINE_CHARS);
        assert_eq!(cap_long_lines(&format!("{edge}\n{edge}\n"), 1), format!("{edge}\n{edge}\n"));
        let big = "abcdefghi\n".repeat(MAX_CONTEXT_CHARS / 5);
        let out = cap_for_context(&big, "big.txt", None);
        assert!(out.starts_with("abcdefghi\n"), "{}", &out[..20]);
        assert!(out.ends_with(&format!("[read output truncated for LLM context: big.txt is {} characters; shown first 50,000. Use offset and limit to read a smaller line range, or search with shell (`rg -n`) to find the lines you need.]", thousands(MAX_CONTEXT_CHARS * 2))));
        assert_eq!(cap_for_context("small", "s", None), "small");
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

    /// Lines are cut in a longer read, and one line asked for alone comes
    /// whole, so a long value can be copied exactly.
    #[test]
    fn one_long_line_is_read_whole() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("long.json");
        let long = format!("{{\"text\": \"{}\"}}", "é".repeat(10_000));
        std::fs::write(&p, format!("first\n{long}\nlast\n")).unwrap();

        assert_eq!(read_text(&p, "long.json", 2, Some(1)).unwrap(), format!("[2-2/3]\n{long}\n"));
        let several = read_text(&p, "long.json", 1, Some(3)).unwrap();
        assert!(several.contains("… (line truncated to 2000 chars; read it alone with offset=2 and limit=1)"), "{}", &several[several.len() - 200..]);
        assert!(read_text(&p, "long.json", 1, None).unwrap().contains("read it alone with offset=2 and limit=1"));

        std::fs::write(&p, "x".repeat(MAX_CONTEXT_CHARS + 10)).unwrap();
        let over = read_text(&p, "long.json", 1, Some(1)).unwrap();
        assert!(over.contains("output truncated") && over.contains("cut -c"), "past the output limit the shell reads the rest: {}", &over[over.len() - 300..]);
    }
}
