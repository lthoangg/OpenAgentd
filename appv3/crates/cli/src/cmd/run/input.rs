//! What `agentd run` sends: the prompt (with piped stdin) and the files.

use crate::cli::RunArgs;
use crate::ui::coded;
use anyhow::{Context, Result};
use std::io::{IsTerminal, Read};
use std::path::PathBuf;

/// Most piped text a run takes.
pub const MAX_STDIN_BYTES: usize = 1024 * 1024;

/// One attached file.
pub struct File {
    pub name: String,
    pub data: Vec<u8>,
}

pub struct Input {
    pub prompt: String,
    pub files: Vec<File>,
}

/// Whether stdin holds data a script piped in. With a prompt on the command
/// line, only a pipe or a file counts: an inherited socket or terminal that
/// nobody closes would block the run forever. Without one (or with `-`),
/// anything that is not a terminal is read.
fn stdin_is_piped(prompt_given: bool) -> bool {
    let stdin = std::io::stdin();
    if stdin.is_terminal() {
        return false;
    }
    if !prompt_given {
        return true;
    }
    #[cfg(unix)]
    {
        use std::os::fd::AsFd;
        use std::os::unix::fs::FileTypeExt;
        let Ok(fd) = stdin.as_fd().try_clone_to_owned() else { return false };
        std::fs::File::from(fd).metadata().is_ok_and(|m| m.file_type().is_fifo() || m.file_type().is_file())
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{GetFileType, FILE_TYPE_DISK, FILE_TYPE_PIPE};
        // SAFETY: GetFileType only reads the handle's type; stdin's handle
        // stays open for the life of the process.
        #[allow(unsafe_code)]
        let kind = unsafe { GetFileType(stdin.as_raw_handle()) };
        kind == FILE_TYPE_PIPE || kind == FILE_TYPE_DISK
    }
    #[cfg(not(any(unix, windows)))]
    {
        false
    }
}

fn read_stdin() -> Result<String> {
    let mut buf = Vec::new();
    std::io::stdin().lock().take(MAX_STDIN_BYTES as u64 + 1).read_to_end(&mut buf).context("read stdin")?;
    if buf.len() > MAX_STDIN_BYTES {
        return Err(coded(2, "the text on stdin is larger than 1 MB", Some("attach a large file with -f instead")));
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// `prompt` with `piped` under it in a fenced block whose fence no line of
/// `piped` can close.
pub fn with_piped(prompt: &str, piped: &str) -> String {
    let piped = piped.trim_end_matches(['\n', '\r']);
    let longest = piped.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    let fence = "`".repeat(longest.max(2) + 1);
    format!("{prompt}\n\n{fence}\n{piped}\n{fence}")
}

fn read_file(path: &PathBuf) -> Result<File> {
    let data = std::fs::read(path).with_context(|| format!("read {}", path.display()))?;
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
    Ok(File { name, data })
}

impl Input {
    pub fn gather(args: &RunArgs) -> Result<Input> {
        let given = args.text.as_deref().or(args.prompt.as_deref());
        let from_stdin = given == Some("-");
        let piped = if from_stdin || stdin_is_piped(given.is_some()) { Some(read_stdin()?) } else { None };
        let piped = piped.filter(|p| !p.trim().is_empty());
        let prompt = match (given.filter(|_| !from_stdin), piped) {
            (Some(p), Some(piped)) if !p.trim().is_empty() => with_piped(p, &piped),
            (Some(p), _) if !p.trim().is_empty() => p.to_string(),
            (Some(_), _) => return Err(coded(2, "the prompt must not be blank", None)),
            (None, Some(piped)) => piped,
            (None, None) => return Err(coded(2, "a prompt is required", Some("pass it as an argument, with --prompt, or pipe it on stdin"))),
        };
        let files = args.files.iter().map(read_file).collect::<Result<Vec<_>>>()?;
        Ok(Input { prompt, files })
    }
}

#[cfg(test)]
mod tests {
    use super::with_piped;

    #[test]
    fn piped_text_goes_under_the_prompt_in_a_fence_it_cannot_close() {
        assert_eq!(with_piped("Review this", "diff --git a b\n"), "Review this\n\n```\ndiff --git a b\n```");
        assert_eq!(with_piped("Fix", "```rust\nx\n```"), "Fix\n\n````\n```rust\nx\n```\n````");
    }
}
