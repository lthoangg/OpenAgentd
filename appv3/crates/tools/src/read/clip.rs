//! A small copy of a video for the hosted model, made when `read` opens it.
//!
//! The hosted model looks at no more than [`FRAMES`] frames of a clip, spread
//! over its length, and hears nothing. The copy holds just those, at most
//! [`EDGE`] pixels on the long side, so a screen recording of many megabytes
//! goes out as about one.
//!
//! The chat keeps the copy, not the original: the history is sent again every
//! turn, and a clip rendered again under the same name would otherwise change
//! what the model was shown before, and end the prompt cache there.
//!
//! Needs the user's own `ffmpeg` and `ffprobe`. Without them, or when they
//! fail, `read` goes on with the original and its size limit.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

/// The long side of the copy, in pixels: small interface text stays readable.
const EDGE: u32 = 1280;
/// The most frames the hosted model samples from one clip.
const FRAMES: u32 = 20;
/// The fewest it samples, however short the clip.
const MIN_FRAMES: u32 = 4;
/// Frames it samples for each second, up to [`FRAMES`].
const SAMPLED_FPS: f64 = 2.0;
/// A long film is given up rather than holding the turn.
const TIMEOUT: Duration = Duration::from_secs(60);

/// The demuxer for `media_type`. Named, not guessed from the content: a
/// playlist called `clip.mp4` would make ffmpeg open the files it lists.
fn demuxer(media_type: &str) -> Option<&'static str> {
    match media_type {
        "video/mp4" | "video/quicktime" | "video/3gpp" => Some("mov"),
        "video/webm" => Some("matroska"),
        "video/mpeg" => Some("mpeg"),
        "video/x-msvideo" => Some("avi"),
        "video/x-flv" => Some("flv"),
        "video/x-ms-wmv" => Some("asf"),
        _ => None,
    }
}

/// How many frames a clip of `seconds` keeps.
fn frames_for(seconds: f64) -> u32 {
    ((seconds * SAMPLED_FPS).ceil() as u32).clamp(MIN_FRAMES, FRAMES)
}

/// Runs `program` to its end; its stdout, or `None` when it failed or took
/// longer than [`TIMEOUT`].
async fn run(program: &Path, args: &[&OsStr]) -> Option<Vec<u8>> {
    let mut cmd = tokio::process::Command::new(program);
    appv3_core::proctree::hide_window(&mut cmd).args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let failure = match tokio::time::timeout(TIMEOUT, cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => return Some(out.stdout),
        Ok(Ok(out)) => format!("{}: {}", out.status, String::from_utf8_lossy(&out.stderr).trim()),
        Ok(Err(e)) => e.to_string(),
        Err(_) => "timed out".into(),
    };
    tracing::info!("read_clip_tool_failed program={} error={failure}", program.display());
    None
}

fn os<const N: usize>(args: [&str; N]) -> [&OsStr; N] {
    args.map(OsStr::new)
}

/// Writes the copy of `src` into `dir` and returns its path and frame count,
/// or `None` when it cannot be made. `path` is where `ffmpeg` is looked for.
pub async fn shrink(src: &Path, media_type: &str, dir: &Path, path: &str) -> Option<(PathBuf, u32)> {
    let format = demuxer(media_type)?;
    let find = |name| appv3_core::which::which_in(name, path);
    let (ffmpeg, ffprobe) = (find("ffmpeg")?, find("ffprobe")?);
    let input = os(["-v", "error", "-protocol_whitelist", "file", "-f", format]);

    let probe = [&input[..], &os(["-show_entries", "format=duration", "-of", "csv=p=0"]), &[src.as_os_str()]].concat();
    // A clip with no length in its header (as browsers record) keeps its original.
    let seconds: f64 = String::from_utf8_lossy(&run(&ffprobe, &probe).await?).trim().parse().ok().filter(|s: &f64| s.is_finite() && *s > 0.0)?;
    let frames = frames_for(seconds);

    tokio::fs::create_dir_all(dir).await.ok()?;
    let copy = dir.join(format!("{}.mp4", uuid::Uuid::now_v7()));
    let filter = format!("fps={frames}/{seconds},scale=w='min({EDGE},iw)':h='min({EDGE},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p");
    let count = frames.to_string();
    let args = [
        &input[..],
        &os(["-nostdin", "-i"]),
        &[src.as_os_str()],
        &os(["-map", "0:v:0", "-an", "-sn", "-dn", "-map_metadata", "-1", "-vf", &filter, "-frames:v", &count]),
        &os(["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-movflags", "+faststart"]),
        &[copy.as_os_str()],
    ]
    .concat();
    if run(&ffmpeg, &args).await.is_none() {
        let _ = tokio::fs::remove_file(&copy).await;
        return None;
    }
    Some((copy, frames))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_clip_keeps_the_frames_the_model_samples() {
        assert_eq!([0.5, 3.9, 10.0, 3600.0].map(frames_for), [4, 8, 20, 20]);
    }

    /// `PATH` when it has ffmpeg; `None` where there is none (CI).
    fn path_with_ffmpeg() -> Option<String> {
        let path = std::env::var("PATH").ok()?;
        let found = ["ffmpeg", "ffprobe"].iter().all(|n| appv3_core::which::which_in(n, &path).is_some());
        if !found {
            eprintln!("skipped: no ffmpeg on PATH");
        }
        found.then_some(path)
    }

    async fn tool(path: &str, name: &str, args: &[&str]) -> String {
        let args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
        String::from_utf8(run(&appv3_core::which::which_in(name, path).unwrap(), &args).await.expect(name)).unwrap()
    }

    async fn make_clip(path: &str, to: &Path, size: &str, seconds: u32) {
        let source = format!("testsrc2=size={size}:rate=30:duration={seconds}");
        tool(path, "ffmpeg", &["-v", "error", "-f", "lavfi", "-i", &source, "-pix_fmt", "yuv420p", to.to_str().unwrap()]).await;
    }

    #[tokio::test]
    async fn a_long_large_clip_becomes_twenty_small_frames() {
        let Some(path) = path_with_ffmpeg() else { return };
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("a clip.mov");
        make_clip(&path, &src, "1920x1080", 30).await;

        let (copy, frames) = shrink(&src, "video/quicktime", &dir.path().join("out"), &path).await.unwrap();

        assert_eq!(frames, 20);
        let show = |entries: &'static str| {
            let (path, copy) = (path.clone(), copy.to_str().unwrap().to_string());
            async move { tool(&path, "ffprobe", &["-v", "error", "-show_entries", entries, "-of", "csv=p=0", &copy]).await.trim().to_string() }
        };
        assert_eq!(show("stream=codec_type,width,height,nb_frames").await, "video,1280,720,20");
        let seconds: f64 = show("format=duration").await.parse().unwrap();
        assert!((29.0..31.0).contains(&seconds), "not spread over the clip's length: {seconds}");
    }

    /// ffmpeg opens what a playlist lists, whatever the file is called.
    #[tokio::test]
    async fn a_playlist_named_like_a_clip_is_not_followed() {
        let Some(path) = path_with_ffmpeg() else { return };
        let dir = tempfile::tempdir().unwrap();
        let (listed, list, out) = (dir.path().join("listed.mp4"), dir.path().join("list.mp4"), dir.path().join("out"));
        make_clip(&path, &listed, "320x240", 1).await;
        std::fs::write(&list, format!("#EXTM3U\n#EXTINF:1,\n{}\n#EXT-X-ENDLIST\n", listed.display())).unwrap();
        assert!(shrink(&list, "video/mp4", &out, &path).await.is_none());
    }

    #[tokio::test]
    async fn without_ffmpeg_there_is_no_copy() {
        let dir = tempfile::tempdir().unwrap();
        assert!(shrink(&dir.path().join("a.mp4"), "video/mp4", dir.path(), "").await.is_none());
    }
}
