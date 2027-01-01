//! Connected OAuth provider usage — fetch + tray formatting.
//!
//! Mirrors ``app/api/schemas/settings.py``'s ``ProviderUsageSummaryBody`` /
//! ``ProviderUsageSummaryItem`` / ``ProviderUsageResponse`` shapes served by
//! ``GET /api/settings/providers/usage-summary``. That single endpoint
//! fans in usage for every *connected* provider that exposes one — both
//! builtin OAuth providers (Codex, Copilot) and provider plugins that
//! define ``get_usage`` — so this module never needs to know the
//! provider catalog itself.
//!
//! Kept free of Tauri types so the formatting logic (the part worth unit
//! testing) can run without a live app handle — see the `tests` module.

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::Duration;

use crate::servers::ServerId;

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct UsageWindow {
    pub used_percent: f64,
    #[serde(default)]
    pub window_minutes: Option<i64>,
    #[serde(default)]
    pub resets_at: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct UsageCredits {
    pub has_credits: bool,
    pub unlimited: bool,
    #[serde(default)]
    pub balance: Option<String>,
}

/// A spend cap, independent of any rate-limit window. ``reached`` is the
/// authoritative "am I blocked" signal — a provider can keep reporting
/// available credits while the cap is already exhausted.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct UsageSpend {
    pub reached: bool,
    /// Mirrors the backend schema; the tray has no room for it.
    #[allow(dead_code)]
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub limit: Option<f64>,
    #[serde(default)]
    pub used: Option<f64>,
    #[serde(default)]
    pub remaining: Option<f64>,
    /// Can exceed 100 once the cap is breached — clamp the bar, not the text.
    #[serde(default)]
    pub used_percent: Option<f64>,
    #[serde(default)]
    pub resets_at: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct UsageLimit {
    #[serde(default)]
    pub limit_name: Option<String>,
    #[serde(default)]
    pub primary: Option<UsageWindow>,
    #[serde(default)]
    pub secondary: Option<UsageWindow>,
    #[serde(default)]
    pub credits: Option<UsageCredits>,
    #[serde(default)]
    pub spend: Option<UsageSpend>,
    #[serde(default)]
    pub plan_type: Option<String>,
    #[serde(default)]
    pub rate_limit_reached_type: Option<String>,
    #[serde(default)]
    pub period_start_at: Option<i64>,
    #[serde(default)]
    pub period_end_at: Option<i64>,
    /// A one-time allowance in tokens (the hosted model's), for the popup.
    #[serde(default)]
    pub tokens: Option<UsageTokens>,
    /// The allowance's length in days, for before its period starts.
    #[serde(default)]
    pub days: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct UsageTokens {
    pub total: i64,
    pub used: i64,
    pub left: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct UsageResponse {
    #[allow(dead_code)]
    pub provider: String,
    #[serde(default)]
    pub limits: Vec<UsageLimit>,
    /// When the backend last read these numbers (unix seconds), if it says.
    #[serde(default, deserialize_with = "lenient_i64")]
    pub updated_at: Option<i64>,
}

/// Optional timing fields come from a backend that may be newer or older
/// than the shell: anything that is not a number reads as "unknown" rather
/// than failing the whole summary. Fractions round up so "retry in 12.2s"
/// never reads as already due.
fn lenient_i64<'de, D>(deserializer: D) -> Result<Option<i64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(value.and_then(|value| {
        value.as_i64().or_else(|| {
            value
                .as_f64()
                .filter(|float| float.is_finite())
                .map(|float| float.ceil() as i64)
        })
    }))
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct UsageSummaryItem {
    pub provider: String,
    pub label: String,
    pub status: String,
    #[serde(default)]
    pub usage: Option<UsageResponse>,
    /// True when the backend substituted this provider's last-known-good
    /// payload because the live fetch failed transiently.
    #[serde(default)]
    pub stale: bool,
    /// Unix seconds before which a throttled (``rate_limited``) provider
    /// should not be polled again, when the upstream said.
    #[serde(default, deserialize_with = "lenient_i64")]
    pub retry_at: Option<i64>,
    /// Seconds to wait, as of the response; ``retry_at`` is preferred.
    #[serde(default, deserialize_with = "lenient_i64")]
    pub retry_after: Option<i64>,
    /// The account whose limits these are, when the provider pools more than
    /// one (the one its next request uses). Older servers omit it.
    #[serde(default)]
    pub account: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Default)]
pub struct UsageSummaryBody {
    #[serde(default)]
    pub items: Vec<UsageSummaryItem>,
    #[serde(default)]
    pub checked_at: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct TrayServerOption {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct TrayUsageResult {
    pub summary: Option<UsageSummaryBody>,
    pub server_name: String,
    pub server_id: String,
    pub servers: Vec<TrayServerOption>,
    pub selected_server_id: String,
    #[serde(default)]
    pub error: Option<String>,
}

pub fn extract_host_port(base_url: &str) -> String {
    let trimmed = base_url.trim();
    let without_scheme = if let Some(stripped) = trimmed.strip_prefix("https://") {
        stripped
    } else if let Some(stripped) = trimmed.strip_prefix("http://") {
        stripped
    } else {
        trimmed
    };
    without_scheme.trim_end_matches('/').to_string()
}

pub fn resolve_server_display_name(base_url: &str, servers: &[crate::config::SavedAppServer]) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    for server in servers {
        if server.base_url.trim().trim_end_matches('/') == trimmed {
            if let Some(ref name) = server.name {
                let name_trimmed = name.trim();
                if !name_trimmed.is_empty() {
                    return name_trimmed.to_string();
                }
            }
        }
    }
    extract_host_port(base_url)
}

const FETCH_TIMEOUT: Duration = Duration::from_secs(10);

/// Process-wide HTTP client shared by every usage poll. Building a
/// ``reqwest::Client`` per request throws away its connection pool (and
/// pays a TLS handshake for external backends) every 5 minutes for the
/// lifetime of the app — a single lazily-built client keeps connections
/// warm. Also reused by ``commands.rs::wait_for_health`` via
/// [`shared_client`] for a saved external server.
static HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

/// Lazily-built shared client. Falls back to ``reqwest::Client::new()``
/// semantics on builder failure (which cannot realistically fail with
/// this configuration, but avoid panicking in release builds regardless).
pub fn shared_client() -> &'static reqwest::Client {
    HTTP_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(FETCH_TIMEOUT)
            .build()
            .unwrap_or_default()
    })
}

static LOOPBACK_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

/// Client for the bundled sidecar on 127.0.0.1 (plain HTTP). Built without
/// the system root certificates: loading them reads the keychain (~190 ms on
/// macOS), and the launch's first health check would wait on it.
pub fn loopback_client() -> &'static reqwest::Client {
    LOOPBACK_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(FETCH_TIMEOUT)
            .tls_built_in_root_certs(false)
            .no_proxy()
            .build()
            .unwrap_or_default()
    })
}

pub async fn is_server_available(base_url: &str) -> bool {
    let client = shared_client();
    let url = format!("{}/api/health/live", base_url.trim_end_matches('/'));
    match client.get(&url).timeout(Duration::from_secs(2)).send().await {
        Ok(res) => res.status().is_success(),
        Err(_) => false,
    }
}

/// Fetch the aggregate usage summary from the local (or configured
/// external) OpenAgentd backend. ``token`` is the desktop session token
/// used for the bundled sidecar; external servers behind an access key
/// would also pass it as a bearer token.
pub async fn fetch_usage_summary(
    base_url: &str,
    token: Option<&str>,
    force_refresh: bool,
) -> Result<UsageSummaryBody> {
    let url = format!(
        "{}/api/settings/providers/usage-summary?force_refresh={}",
        base_url.trim_end_matches('/'),
        force_refresh
    );
    let mut request = shared_client().get(&url);
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let response = request
        .send()
        .await
        .context("request provider usage summary")?
        .error_for_status()
        .context("provider usage summary returned an error status")?;
    response
        .json::<UsageSummaryBody>()
        .await
        .context("parse provider usage summary response")
}

/// One formatted tray row. ``id_suffix`` becomes part of the row's menu
/// item id (``usage_row:<id_suffix>``) — informational rows are disabled
/// so the id is never actually dispatched, but it must stay stable and
/// unique so repeated rebuilds don't confuse the underlying platform menu.
#[derive(Debug, Clone, PartialEq)]
pub struct UsageRow {
    pub id_suffix: String,
    pub text: String,
}

/// The app's menu bar window has the same rule (`meterTone` in
/// web/src/tray/usage.ts): red from 90%; orange when use runs more than 10
/// points ahead of the part of the window that has gone, or from 70% where
/// the window's start is unknown.
fn status_glyph(percent: f64, gone: Option<f64>) -> &'static str {
    let warn_from = gone.map_or(70.0, |gone| gone + 10.0);
    if percent >= 90.0 {
        "\u{1F534}" // 🔴
    } else if percent >= warn_from {
        "\u{1F7E0}" // 🟠
    } else {
        "\u{1F7E2}" // 🟢
    }
}

/// How much of a rolling window has gone (0-100), when its length and reset
/// are known.
fn window_gone(window: &UsageWindow, now_unix: i64) -> Option<f64> {
    let total = window.window_minutes.filter(|minutes| *minutes > 0)? * 60;
    let left = window.resets_at? - now_unix;
    Some((100.0 * (1.0 - left as f64 / total as f64)).clamp(0.0, 100.0))
}

/// How much of a limit's own period has gone (0-100), when both ends are known.
fn period_gone(limit: &UsageLimit, now_unix: i64) -> Option<f64> {
    let (start, end) = (limit.period_start_at?, limit.period_end_at?);
    (end > start)
        .then(|| (100.0 * (now_unix - start) as f64 / (end - start) as f64).clamp(0.0, 100.0))
}

/// Render a countdown like "2h 14m" / "38m" / "resetting now" from a unix
/// timestamp. We deliberately avoid wall-clock/timezone formatting here —
/// the tray has no reliable way to know the user's preferred locale, and
/// a relative countdown reads fine in any timezone.
fn format_reset_in(resets_at: i64, now_unix: i64) -> String {
    let remaining = resets_at - now_unix;
    if remaining <= 0 {
        return "resetting".to_string();
    }
    let minutes = remaining / 60;
    if minutes < 1 {
        return "resets <1m".to_string();
    }
    if minutes < 60 {
        return format!("resets {minutes}m");
    }
    let hours = minutes / 60;
    let rem_minutes = minutes % 60;
    if hours < 24 {
        return if rem_minutes == 0 {
            format!("resets {hours}h")
        } else {
            format!("resets {hours}h {rem_minutes}m")
        };
    }
    let days = hours / 24;
    let rem_hours = hours % 24;
    if rem_hours == 0 {
        format!("resets {days}d")
    } else {
        format!("resets {days}d {rem_hours}h")
    }
}

fn format_period_end_in(period_end_at: i64, now_unix: i64) -> String {
    let remaining = period_end_at - now_unix;
    if remaining <= 0 {
        return "ending now".to_string();
    }
    let minutes = remaining / 60;
    if minutes < 1 {
        return "ends <1m".to_string();
    }
    if minutes < 60 {
        return format!("ends {minutes}m");
    }
    let hours = minutes / 60;
    let rem_minutes = minutes % 60;
    if hours < 24 {
        return if rem_minutes == 0 {
            format!("ends {hours}h")
        } else {
            format!("ends {hours}h {rem_minutes}m")
        };
    }
    let days = hours / 24;
    let rem_hours = hours % 24;
    if rem_hours == 0 {
        format!("ends {days}d")
    } else {
        format!("ends {days}d {rem_hours}h")
    }
}

/// Hard cap on a single tray row's rendered width. Long plugin-supplied
/// limit names (or, in principle, a translated/localised label) could
/// otherwise stretch the native menu uncomfortably wide — mirrors the
/// same guardrail `menu.rs::TRAY_SESSION_MAX_LEN` applies to the session
/// line.
const MAX_ROW_LEN: usize = 96;

fn truncate_row(text: String) -> String {
    if text.chars().count() <= MAX_ROW_LEN {
        return text;
    }
    let mut truncated: String = text.chars().take(MAX_ROW_LEN.saturating_sub(1)).collect();
    truncated.push('\u{2026}');
    truncated
}

/// Truncate `text` so that `suffix` always survives: the old / retry marker
/// is the part that says the numbers cannot be trusted as current.
fn truncate_row_keeping_suffix(text: String, suffix: &str) -> String {
    let suffix_len = suffix.chars().count();
    if suffix_len == 0 {
        return truncate_row(text);
    }
    let base = truncate_row_to(text, MAX_ROW_LEN.saturating_sub(suffix_len));
    format!("{base}{suffix}")
}

fn truncate_row_to(text: String, max: usize) -> String {
    if text.chars().count() <= max {
        return text;
    }
    let mut truncated: String = text.chars().take(max.saturating_sub(1)).collect();
    truncated.push('\u{2026}');
    truncated
}

/// Status of a provider whose usage endpoint answered HTTP 429. It says
/// nothing about the inference quota, so it is neither "fresh" nor "hot".
const RATE_LIMITED: &str = "rate_limited";

/// Longest retry wait worth showing; anything beyond reads as "retry later".
const MAX_RETRY_SECONDS: i64 = 30 * 86_400;

fn is_rate_limited(item: &UsageSummaryItem) -> bool {
    item.status == RATE_LIMITED
}

/// An item whose usage check did not complete: throttled, or unavailable
/// with last-known-good numbers. Those numbers are old and say nothing
/// about the inference quota, so they never drive the badge or alerts.
fn is_held(item: &UsageSummaryItem) -> bool {
    is_rate_limited(item) || item.status == "unavailable"
}

/// Unavailable, but the backend still sent last-known-good limits.
fn is_unavailable_with_numbers(item: &UsageSummaryItem) -> bool {
    item.status == "unavailable"
        && item.usage.as_ref().is_some_and(|usage| !usage.limits.is_empty())
}

/// "retry in 5m" / "retrying soon" / "retry later" — relative, like the
/// reset countdowns. ``retry_at`` outranks ``retry_after`` (which is only
/// relative to the response); no timing at all is a normal case.
fn format_retry(item: &UsageSummaryItem, now_unix: i64) -> String {
    let seconds = item
        .retry_at
        .map(|at| at.saturating_sub(now_unix))
        .or(item.retry_after);
    match seconds {
        None => "retry later".to_string(),
        Some(seconds) if seconds > MAX_RETRY_SECONDS => "retry later".to_string(),
        Some(seconds) if seconds <= 0 => "retrying soon".to_string(),
        Some(seconds) => {
            let minutes = seconds / 60;
            let span = if minutes < 1 {
                "<1m".to_string()
            } else if minutes < 60 {
                format!("{minutes}m")
            } else if minutes < 24 * 60 {
                let (hours, rem) = (minutes / 60, minutes % 60);
                if rem == 0 { format!("{hours}h") } else { format!("{hours}h {rem}m") }
            } else {
                let (days, rem) = (minutes / (24 * 60), (minutes / 60) % 24);
                if rem == 0 { format!("{days}d") } else { format!("{days}d {rem}h") }
            };
            format!("retry in {span}")
        }
    }
}



/// Number of segments in the inline text progress bar rendered next to
/// every percent figure — the closest a native (plain-text) tray menu
/// can get to CodexBar's popover meter bars.
const BAR_WIDTH: usize = 10;

/// Render a fixed-width block-character meter like ``\u{2588}\u{2588}\u{2588}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}``
/// for `percent`. Filled segments use a solid block, empty ones a light
/// shade block, so the row reads as a tiny bar even in a plain-text
/// native menu — mirroring CodexBar's popover meters (see its
/// screenshot in the project README) without needing custom menu
/// rendering, which Tauri's native `MenuItem` doesn't support.
fn render_bar(percent: f64) -> String {
    let filled = ((percent.clamp(0.0, 100.0) / 100.0) * BAR_WIDTH as f64).round() as usize;
    let filled = filled.min(BAR_WIDTH);
    let empty = BAR_WIDTH - filled;
    format!("{}{}", "\u{2588}".repeat(filled), "\u{2591}".repeat(empty))
}

/// The measurable tail of a limit row: ``42% \u{2588}\u{2588}\u{2588}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591}\u{2591} · resets in 2h 14m · LIMIT
/// REACHED: …``. Shared by the single-row and grouped renderings.
/// ``None`` when the limit has no percent window at all (credits-only).
fn format_window_suffix(
    window: &UsageWindow,
    rate_limit_reached_type: Option<&str>,
    now_unix: i64,
) -> (&'static str, String) {
    let percent = window.used_percent.round() as i64;
    let glyph = status_glyph(window.used_percent, window_gone(window, now_unix));
    let bar = render_bar(window.used_percent);
    let reset_suffix = window
        .resets_at
        .map(|resets_at| format!(" \u{00B7} {}", format_reset_in(resets_at, now_unix)))
        .unwrap_or_default();
    // Compact: the fact that the limit is reached is the signal; the
    // provider-specific reason string is Settings → Model providers material.
    let reached_suffix = rate_limit_reached_type
        .filter(|t| !t.is_empty())
        .map(|_| " \u{00B7} LIMIT REACHED")
        .unwrap_or_default();
    (glyph, format!("{percent}% {bar}{reset_suffix}{reached_suffix}"))
}

fn format_window_name(window: &UsageWindow, position: usize) -> String {
    match window.window_minutes {
        Some(minutes) if minutes > 0 && minutes % (24 * 60) == 0 => {
            format!("{}d", minutes / (24 * 60))
        }
        Some(minutes) if minutes > 0 && minutes % 60 == 0 => format!("{}h", minutes / 60),
        Some(minutes) if minutes > 0 => format!("{minutes}m"),
        _ => format!("Window {}", position + 1),
    }
}

/// Row name given to a spend cap, appended to the limit's own name when
/// it has one so ``Codex · Spend cap`` stays self-explanatory.
const SPEND_LABEL: &str = "Spend cap";

/// A spend cap only earns its own row once it carries amounts. A bare
/// ``reached`` flag has nothing to measure — it steers the credits line
/// (see [`format_credits_line`]) instead of rendering an empty meter.
fn spend_figures(limit: &UsageLimit) -> Option<&UsageSpend> {
    limit
        .spend
        .as_ref()
        .filter(|spend| spend.limit.is_some() || spend.used.is_some())
}

/// Percent of the cap consumed. Prefers the upstream figure and falls
/// back to used/limit; can exceed 100 on a breached cap.
fn spend_percent(spend: &UsageSpend) -> f64 {
    if let Some(percent) = spend.used_percent {
        return percent;
    }
    match (spend.used, spend.limit) {
        (Some(used), Some(limit)) if limit > 0.0 => used / limit * 100.0,
        _ => 0.0,
    }
}

/// Group an amount the way the web panel's en-US `Intl.NumberFormat`
/// does (at most 2 fraction digits, no trailing zeros): `1811.965…` →
/// `1,811.97`, `700` → `700`.
fn format_amount(value: f64) -> String {
    let rounded = ((value * 100.0).round() / 100.0).abs();
    let whole = rounded.trunc() as i64;
    let cents = ((rounded - whole as f64) * 100.0).round() as i64;
    let digits = whole.to_string();
    let mut out = String::with_capacity(digits.len() + 4);
    if value.is_sign_negative() && (whole != 0 || cents != 0) {
        out.push('-');
    }
    for (idx, ch) in digits.char_indices() {
        if idx > 0 && (digits.len() - idx).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    if cents != 0 {
        out.push('.');
        out.push_str(format!("{cents:02}").trim_end_matches('0'));
    }
    out
}

/// The measurable tail of a spend-cap row: ``259% ██████████ · resets 24d
/// · 1,811.97 of 700 used``. The bar clamps at 100 but the percent does
/// not — hiding the overage is what makes a breached cap unreadable.
fn format_spend_suffix(
    spend: &UsageSpend,
    gone: Option<f64>,
    now_unix: i64,
) -> (&'static str, String) {
    let percent = spend_percent(spend);
    let glyph = if spend.reached {
        "\u{1F534}" // 🔴 — blocked, whatever the percent says.
    } else {
        status_glyph(percent, gone)
    };
    let reset_suffix = spend
        .resets_at
        .map(|resets_at| format!(" \u{00B7} {}", format_reset_in(resets_at, now_unix)))
        .unwrap_or_default();
    // Amounts answer "how much is left"; `remaining` is left to Settings
    // → Providers so the row still fits a native menu.
    let amounts = match (spend.used, spend.limit) {
        (Some(used), Some(limit)) => format!(
            " \u{00B7} {} of {} used",
            format_amount(used),
            format_amount(limit)
        ),
        (Some(used), None) => format!(" \u{00B7} {} used", format_amount(used)),
        (None, Some(limit)) => format!(" \u{00B7} {} cap", format_amount(limit)),
        (None, None) => String::new(),
    };
    (
        glyph,
        format!(
            "{}% {}{reset_suffix}{amounts}",
            percent.round() as i64,
            render_bar(percent)
        ),
    )
}

/// One renderable measurement inside a provider: a rate-limit window or a
/// spend cap. A limit can yield both — a cap is orthogonal to a rolling
/// window, so neither hides the other.
struct LimitEntry {
    glyph: &'static str,
    /// Row name in the grouped rendering; `None` falls back to the
    /// provider label.
    name: Option<String>,
    suffix: String,
}

fn limit_entries(limit: &UsageLimit, now_unix: i64) -> Vec<LimitEntry> {
    let mut entries = Vec::new();
    let multiple_windows = limit.primary.is_some() && limit.secondary.is_some();
    for (position, window) in [limit.primary.as_ref(), limit.secondary.as_ref()]
        .into_iter()
        .flatten()
        .enumerate()
    {
        let (glyph, suffix) =
            format_window_suffix(window, limit.rate_limit_reached_type.as_deref(), now_unix);
        let name = if multiple_windows {
            let window_name = format_window_name(window, position);
            Some(
                limit
                    .limit_name
                    .as_deref()
                    .filter(|name| !name.is_empty())
                    .map(|name| format!("{name} \u{00B7} {window_name}"))
                    .unwrap_or(window_name),
            )
        } else {
            limit.limit_name.clone()
        };
        entries.push(LimitEntry {
            glyph,
            name,
            suffix,
        });
    }
    if let Some(spend) = spend_figures(limit) {
        let (glyph, suffix) = format_spend_suffix(spend, period_gone(limit, now_unix), now_unix);
        let name = match limit.limit_name.as_deref() {
            Some(limit_name) if !limit_name.is_empty() => {
                format!("{limit_name} \u{00B7} {SPEND_LABEL}")
            }
            _ => SPEND_LABEL.to_string(),
        };
        entries.push(LimitEntry {
            glyph,
            name: Some(name),
            suffix,
        });
    }
    entries
}

/// Render a provider with exactly one measurement as a single row that
/// always leads with the provider label — ``🟢 GitHub Copilot · Premium
/// requests · 0%`` — so the provider is identifiable even when the
/// measurement has its own name.
fn format_flat_line(label: &str, entry: &LimitEntry) -> String {
    let name_part = entry
        .name
        .as_deref()
        .filter(|name| !name.is_empty() && *name != label)
        .map(|name| format!(" \u{00B7} {name}"))
        .unwrap_or_default();
    format!(
        "{} {label}{name_part} \u{00B7} {}",
        entry.glyph, entry.suffix
    )
}

/// Indentation for grouped limit rows under a provider header.
const GROUP_INDENT: &str = "      ";

fn format_credits_line(label: &str, credits: &UsageCredits, spend: Option<&UsageSpend>) -> String {
    // A reached cap outranks has_credits, which stays true while blocked.
    let text = if spend.is_some_and(|spend| spend.reached) {
        format!("\u{1F534} {label} \u{00B7} usage limit reached")
    } else if credits.unlimited {
        match credits.balance.as_deref().filter(|balance| !balance.is_empty()) {
            Some(balance) => format!("\u{1F7E2} {label} \u{00B7} {balance}"),
            None => format!("\u{1F7E2} {label} \u{00B7} unlimited usage"),
        }
    } else if credits.has_credits {
        let balance = credits
            .balance
            .as_deref()
            .map(|b| format!(" ({b})"))
            .unwrap_or_default();
        format!("\u{1F7E2} {label} \u{00B7} credits available{balance}")
    } else {
        format!("\u{1F534} {label} \u{00B7} no usage credits left")
    };
    truncate_row(text)
}

fn format_period_line(label: &str, limit: &UsageLimit, now_unix: i64) -> String {
    let name = limit.limit_name.as_deref().unwrap_or(label);
    let end = limit
        .period_end_at
        .map(|period_end_at| {
            format!(
                " \u{00B7} {}",
                format_period_end_in(period_end_at, now_unix)
            )
        })
        .unwrap_or_default();
    truncate_row(format!(
        "\u{26AA} {label} \u{00B7} {name} \u{00B7} period available{end}"
    ))
}

/// Build the tray's dynamic usage rows for one provider's summary item.
/// A single connected provider can report multiple limit windows (e.g.
/// Codex's primary quota plus per-feature add-ons); each becomes its own
/// row so nothing is silently hidden, capped at `max_limits_per_provider`
/// to keep the menu scannable.
fn format_item_rows(item: &UsageSummaryItem, now_unix: i64, max_limits: usize) -> Vec<UsageRow> {
    match item.status.as_str() {
        "credentials_missing" => vec![UsageRow {
            id_suffix: format!("{}:missing", item.provider),
            text: truncate_row(format!("\u{26AA} {} \u{00B7} reconnect", item.label)),
        }],
        "unavailable" if !is_unavailable_with_numbers(item) => vec![UsageRow {
            id_suffix: format!("{}:unavailable", item.provider),
            text: truncate_row(format!(
                "\u{26A0}\u{FE0F} {} \u{00B7} unavailable",
                item.label
            )),
        }],
        // Throttled and nothing last-known-good to show.
        RATE_LIMITED if item.usage.is_none() => vec![UsageRow {
            id_suffix: format!("{}:rate_limited", item.provider),
            text: truncate_row_keeping_suffix(
                format!("\u{23F3} {}", item.label),
                &format!(" \u{00B7} rate limited \u{00B7} {}", format_retry(item, now_unix)),
            ),
        }],
        _ => {
            let Some(usage) = item.usage.as_ref() else {
                return vec![UsageRow {
                    id_suffix: format!("{}:empty", item.provider),
                    text: truncate_row(format!("\u{26AA} {} \u{00B7} no usage data", item.label)),
                }];
            };
            // Backend substituted last-known-good data for a transient
            // failure — keep the numbers visible but mark them, compactly.
            // A throttled or unavailable provider's numbers are old whatever
            // `stale` says.
            let stale_suffix = if is_rate_limited(item) {
                format!(
                    " (old \u{00B7} rate limited \u{00B7} {})",
                    format_retry(item, now_unix)
                )
            } else if is_unavailable_with_numbers(item) {
                " (old \u{00B7} unavailable)".to_string()
            } else if item.stale {
                " (old)".to_string()
            } else {
                String::new()
            };
            let measurable: Vec<LimitEntry> = usage
                .limits
                .iter()
                .flat_map(|limit| limit_entries(limit, now_unix))
                .collect();

            if measurable.is_empty() {
                let first = usage.limits.first();
                let text = if let Some(credits) = first.and_then(|l| l.credits.as_ref()) {
                    format_credits_line(&item.label, credits, first.and_then(|l| l.spend.as_ref()))
                } else if let Some(period_limit) = usage
                    .limits
                    .iter()
                    .find(|limit| limit.period_start_at.is_some() || limit.period_end_at.is_some())
                {
                    format_period_line(&item.label, period_limit, now_unix)
                } else {
                    truncate_row(format!("\u{26AA} {} \u{00B7} no usage data", item.label))
                };
                return vec![UsageRow {
                    id_suffix: format!("{}:0", item.provider),
                    text: truncate_row_keeping_suffix(text, &stale_suffix),
                }];
            }

            // Single measurement: one flat row leading with the provider label.
            if measurable.len() == 1 {
                let line = format_flat_line(&item.label, &measurable[0]);
                return vec![UsageRow {
                    id_suffix: format!("{}:0", item.provider),
                    text: truncate_row_keeping_suffix(line, &stale_suffix),
                }];
            }

            // Multiple measurements (per-model providers, multi-window
            // providers, or a window plus a spend cap): one provider
            // header carrying the *worst* glyph, then indented rows so
            // names aren't each prefixed with the (repetitive) provider
            // label.
            let worst = ["\u{1F534}", "\u{1F7E0}"]
                .into_iter()
                .find(|glyph| measurable.iter().any(|entry| entry.glyph == *glyph))
                .unwrap_or("\u{1F7E2}");
            let mut rows = vec![UsageRow {
                id_suffix: format!("{}:header", item.provider),
                text: truncate_row_keeping_suffix(format!("{worst} {}", item.label), &stale_suffix),
            }];
            let truncated = measurable.len() > max_limits;
            for (idx, entry) in measurable.iter().take(max_limits).enumerate() {
                let name = entry.name.as_deref().unwrap_or(&item.label);
                rows.push(UsageRow {
                    id_suffix: format!("{}:{idx}", item.provider),
                    text: truncate_row(format!(
                        "{GROUP_INDENT}{} {name} \u{00B7} {}",
                        entry.glyph, entry.suffix
                    )),
                });
            }
            if truncated {
                rows.push(UsageRow {
                    id_suffix: format!("{}:more", item.provider),
                    text: format!(
                        "{GROUP_INDENT}\u{2026} {} more",
                        measurable.len() - max_limits
                    ),
                });
            }
            rows
        }
    }
}

/// Build every dynamic tray row for the whole summary, in stable
/// provider order. Empty input means "no connected usage-capable
/// providers" — callers render a single explanatory placeholder row in
/// that case (kept out of this pure function so it stays trivially
/// testable without special-casing).
pub fn format_summary_rows(body: &UsageSummaryBody, now_unix: i64) -> Vec<UsageRow> {
    const MAX_LIMITS_PER_PROVIDER: usize = 3;
    body.items
        .iter()
        .flat_map(|item| format_item_rows(item, now_unix, MAX_LIMITS_PER_PROVIDER))
        .collect()
}

/// Footer row text summarising when the snapshot was taken.
pub fn format_footer(body: &UsageSummaryBody, now_unix: i64) -> String {
    if body.checked_at <= 0 {
        return "Not checked yet".to_string();
    }
    let age_s = (now_unix - body.checked_at).max(0);
    let age = if age_s < 60 {
        "just now".to_string()
    } else if age_s < 3600 {
        format!("{}m ago", age_s / 60)
    } else {
        format!("{}h ago", age_s / 3600)
    };
    // "(cached)" dropped — an implementation detail users don't act on.
    format!("Checked {age}")
}

/// Footer text when a refresh failed. With a previous snapshot the rows
/// stay rendered and the footer carries both the snapshot age and the
/// failure marker; with nothing cached the raw error is all we have.
pub fn format_failed_footer(previous: Option<&UsageSummaryBody>, now_unix: i64, error: &str) -> String {
    match previous {
        Some(body) if body.checked_at > 0 => {
            format!("\u{26A0} {} \u{00B7} refresh failed", format_footer(body, now_unix))
        }
        _ => format!("\u{26A0} Refresh failed: {error}"),
    }
}

/// Exponential backoff for the background poll loop after consecutive
/// failures (upstream outage, expired OAuth token, backend briefly
/// unreachable during a reload, …). Doubles per consecutive failure,
/// capped at `max_backoff` so a long-running app still recovers promptly
/// once the underlying issue clears rather than backing off forever.
/// `consecutive_failures == 0` (the healthy path) always returns `base`.
pub fn backoff_delay(base: Duration, consecutive_failures: u32, max_backoff: Duration) -> Duration {
    if consecutive_failures == 0 {
        return base;
    }
    let factor = 1u32 << consecutive_failures.min(16);
    base.saturating_mul(factor).min(max_backoff)
}

/// Usage percentage at/above which a provider is considered "critical" —
/// drives the tray badge and the one-shot native notification. Matches
/// the 🔴 glyph threshold in [`status_glyph`].
pub const CRITICAL_USAGE_PERCENT: f64 = 90.0;

fn item_is_critical(item: &UsageSummaryItem) -> bool {
    // A usage check that did not complete is not evidence about the
    // inference quota, so its old snapshot never drives the badge or a
    // notification.
    if is_held(item) {
        return false;
    }
    item.usage.as_ref().is_some_and(|usage| {
        usage.limits.iter().any(|limit| {
            let window_hot = [limit.primary.as_ref(), limit.secondary.as_ref()]
                .into_iter()
                .flatten()
                .any(|window| window.used_percent >= CRITICAL_USAGE_PERCENT);
            // A spend cap blocks requests just as hard as an exhausted
            // rate-limit window — and on a capped account it is often the
            // only signal, since upstream stops sending windows entirely.
            let spend_hot = limit.spend.as_ref().is_some_and(|spend| {
                spend.reached || spend_percent(spend) >= CRITICAL_USAGE_PERCENT
            });
            window_hot || spend_hot
        })
    })
}

/// Provider ids currently at/above the critical threshold. Stale
/// (last-known-good) items still count — the user is just as rate-limited
/// whether or not the latest poll succeeded.
pub fn critical_providers(body: &UsageSummaryBody) -> HashSet<String> {
    body.items
        .iter()
        .filter(|item| item_is_critical(item))
        .map(|item| item.provider.clone())
        .collect()
}

/// Whether any connected provider is at or above the "hot" usage
/// threshold — used to decide whether the tray should surface a subtle
/// warning affordance (see `menu.rs::update_tray_usage`).
pub fn has_critical_usage(body: &UsageSummaryBody) -> bool {
    body.items.iter().any(item_is_critical)
}

/// Compute which providers *newly crossed* the critical threshold since
/// the previous poll — these get a one-shot native notification. Returns
/// ``(providers_to_notify, next_notified_set)``.
///
/// Dedup rules:
/// - A provider already in ``previously_notified`` is never re-notified
///   while it stays critical (no notification spam every poll).
/// - A provider that drops below the threshold (quota window reset) is
///   removed from the notified set, re-arming its notification for the
///   next time it crosses.
pub fn notification_transitions(
    current_critical: &HashSet<String>,
    previously_notified: &HashSet<String>,
) -> (Vec<String>, HashSet<String>) {
    let mut to_notify: Vec<String> = current_critical
        .difference(previously_notified)
        .cloned()
        .collect();
    to_notify.sort(); // deterministic order for stable notification text
    // Providers no longer critical fall out; still-critical ones stay armed.
    let next: HashSet<String> = previously_notified
        .intersection(current_critical)
        .cloned()
        .chain(to_notify.iter().cloned())
        .collect();
    (to_notify, next)
}

/// Body text for the "usage limit almost reached" native notification.
pub fn format_notification_body(labels: &[String]) -> String {
    format!(
        "{} {} its usage limit. New requests may be rejected until the quota resets.",
        labels.join(", "),
        if labels.len() == 1 { "is near" } else { "are near" },
    )
}

/// One usage fetch per server at a time: overlapping triggers (the
/// background poll, a manual refresh, the tray opening) share it, and a slow
/// server does not hold up another's.
#[derive(Default)]
pub struct InflightFetches {
    /// Each running fetch, and whether it reads past the backend's cache.
    running: std::sync::Mutex<HashMap<ServerId, (tokio::sync::watch::Receiver<()>, bool)>>,
}

/// What a caller that wants to fetch from a server gets.
pub enum FetchTurn {
    /// Nobody else is fetching: fetch, then drop the guard.
    Mine(FetchGuard),
    /// A fetch is already running.
    Running(RunningFetch),
}

/// Held for the length of a fetch. Dropping it frees the server, also when
/// the fetch is cancelled, so one lost task never blocks later refreshes.
pub struct FetchGuard {
    fetches: std::sync::Arc<InflightFetches>,
    server: ServerId,
    _running: tokio::sync::watch::Sender<()>,
}

impl Drop for FetchGuard {
    fn drop(&mut self) {
        // Never panic in a drop: a poisoned map is still the map.
        self.fetches.running.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&self.server);
    }
}

/// Another caller's fetch.
pub struct RunningFetch {
    ended: tokio::sync::watch::Receiver<()>,
    forced: bool,
}

impl RunningFetch {
    /// Whether its reading is as fresh as a caller with `force_refresh`
    /// wants: a fetch that may answer from the backend's cache is not a
    /// refresh.
    pub fn covers(&self, force_refresh: bool) -> bool {
        self.forced || !force_refresh
    }

    /// Resolves once that fetch is over and its reading is recorded.
    pub async fn ended(mut self) {
        // Nothing is ever sent: the channel closes when the guard drops.
        while self.ended.changed().await.is_ok() {}
    }
}

impl InflightFetches {
    /// `forced`: the caller's fetch would read past the backend's cache.
    pub fn claim(self: &std::sync::Arc<Self>, server: &ServerId, forced: bool) -> FetchTurn {
        let mut running = self.running.lock().unwrap();
        if let Some((ended, forced)) = running.get(server) {
            return FetchTurn::Running(RunningFetch { ended: ended.clone(), forced: *forced });
        }
        let (sender, receiver) = tokio::sync::watch::channel(());
        running.insert(server.clone(), (receiver, forced));
        FetchTurn::Mine(FetchGuard { fetches: self.clone(), server: server.clone(), _running: sender })
    }
}

/// The tray's usage readings, kept per server: what one server reported is
/// never shown, or alerted on, as another's.
#[derive(Debug, Default)]
pub struct UsageCache {
    /// Last good snapshot from each server, kept so a failed poll can still
    /// show the previous numbers.
    snapshots: HashMap<ServerId, UsageSummaryBody>,
    /// Why the latest fetch from a server failed; a good one clears it.
    errors: HashMap<ServerId, String>,
    /// Providers already notified as critical, per server.
    notified: HashMap<ServerId, HashSet<String>>,
}

impl UsageCache {
    /// Store a good reading from `server`. Returns the providers that newly
    /// crossed the critical threshold there (see [`notification_transitions`]).
    pub fn record(&mut self, server: &ServerId, body: UsageSummaryBody) -> Vec<String> {
        let previous = self.notified.get(server).cloned().unwrap_or_default();
        let (to_notify, mut next) = notification_transitions(&critical_providers(&body), &previous);
        // A throttled poll is no news either way: keep what was already
        // notified so the next real reading doesn't re-fire it.
        next.extend(
            body.items
                .iter()
                .filter(|item| is_held(item) && previous.contains(&item.provider))
                .map(|item| item.provider.clone()),
        );
        self.notified.insert(server.clone(), next);
        self.errors.remove(server);
        self.snapshots.insert(server.clone(), body);
        to_notify
    }

    /// The latest fetch from `server` failed.
    pub fn record_failure(&mut self, server: &ServerId, error: String) {
        self.errors.insert(server.clone(), error);
    }

    /// The last good reading from `server`, and why the latest fetch failed
    /// if it did.
    pub fn reading(&self, server: &ServerId) -> (Option<UsageSummaryBody>, Option<String>) {
        (self.snapshots.get(server).cloned(), self.errors.get(server).cloned())
    }

    /// `server` was removed: nothing of it is kept.
    pub fn forget(&mut self, server: &ServerId) {
        self.snapshots.remove(server);
        self.errors.remove(server);
        self.notified.remove(server);
    }
}

#[cfg(test)]
mod tests;
