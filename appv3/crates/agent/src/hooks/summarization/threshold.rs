//! When automatic compaction starts: the model's prompt-token threshold and
//! the user's `summarization.prompt_token_threshold` override.

use super::{CONTEXT_RATIO, DEFAULT_PROMPT_TOKEN_THRESHOLD};
use appv3_providers::registry::get_model_limits;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime};

pub fn prompt_token_threshold_for_model(model_id: Option<&str>) -> i64 {
    let l = get_model_limits(model_id);
    let known: Vec<i64> = [l.context_length, l.max_input_tokens].into_iter().flatten().collect();
    match known.iter().min() {
        Some(m) => (*m as f64 * CONTEXT_RATIO) as i64,
        None => DEFAULT_PROMPT_TOKEN_THRESHOLD,
    }
}

pub fn resolve_prompt_token_threshold(model_id: Option<&str>, custom: Option<i64>) -> i64 {
    let auto = prompt_token_threshold_for_model(model_id);
    match custom {
        Some(c) if c < auto => c,
        _ => auto,
    }
}

/// Source of the user's `summarization.prompt_token_threshold` override.
pub type CustomThreshold = Arc<dyn Fn() -> Option<i64> + Send + Sync>;

pub(super) fn custom_threshold_from_settings() -> Option<i64> {
    cached_custom_threshold(&appv3_core::settings::settings().runtime_settings_path())
}

/// Files modified this recently are always re-read: on filesystems with
/// coarse mtimes a second save in the same tick keeps the same stamp.
const RACY_WINDOW: Duration = Duration::from_secs(2);

struct CachedThreshold {
    path: PathBuf,
    /// `(mtime, len)` of `settings.yaml`, `None` when it could not be stat'ed.
    stamp: Option<(SystemTime, u64)>,
    value: Option<i64>,
}

static CUSTOM_THRESHOLD_CACHE: Mutex<Option<CachedThreshold>> = Mutex::new(None);

fn file_stamp(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

/// `summarization.prompt_token_threshold` from `path`, re-parsed only when the
/// file's mtime or size changes (a stat is ~1µs; a parse is ~1ms).
pub(super) fn cached_custom_threshold(path: &Path) -> Option<i64> {
    let stamp = file_stamp(path);
    let racy = stamp.is_some_and(|(mtime, _)| SystemTime::now().duration_since(mtime).map_or(true, |age| age < RACY_WINDOW));
    let mut cache = CUSTOM_THRESHOLD_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(hit) = cache.as_ref().filter(|c| !racy && c.path == path && c.stamp == stamp) {
        return hit.value;
    }
    let value = appv3_core::runtime_settings::load_runtime_settings_from(path).ok().and_then(|s| s.summarization.prompt_token_threshold);
    *cache = Some(CachedThreshold { path: path.to_path_buf(), stamp, value });
    value
}
