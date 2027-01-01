// Mirror of the schema returned by the Rust `get_tray_usage_summary` command
// (see desktop/src-tauri/src/usage.rs). Rust serializes `Option` as null, so
// every optional field is nullable here.

export interface TrayUsageWindow {
  used_percent: number
  window_minutes?: number | null
  resets_at?: number | null
}

interface TrayUsageCredits {
  has_credits: boolean
  unlimited: boolean
  balance?: string | null
}

interface TrayUsageSpend {
  reached: boolean
  limit?: number | null
  used?: number | null
  remaining?: number | null
  used_percent?: number | null
  resets_at?: number | null
}

export interface TrayUsageLimit {
  limit_id?: string | null
  limit_name?: string | null
  primary?: TrayUsageWindow | null
  secondary?: TrayUsageWindow | null
  credits?: TrayUsageCredits | null
  spend?: TrayUsageSpend | null
  plan_type?: string | null
  rate_limit_reached_type?: string | null
  period_start_at?: number | null
  period_end_at?: number | null
  /** A one-time allowance in tokens (the hosted model's). */
  tokens?: { total: number; used: number; left: number } | null
  /** The allowance's length in days, for before its period starts. */
  days?: number | null
}

interface TrayUsageResponse {
  provider: string
  limits: TrayUsageLimit[]
  /** When the backend last read these numbers (unix seconds); may be absent. */
  updated_at?: number | null
}

export interface TrayUsageItem {
  provider: string
  label: string
  /** Known: ok, credentials_missing, unavailable, rate_limited; others are tolerated. */
  status: string
  stale: boolean
  usage?: TrayUsageResponse | null
  /** Unix seconds before which a rate-limited provider should not be asked again. */
  retry_at?: number | null
  /** Seconds to wait as of the response; ``retry_at`` is preferred. */
  retry_after?: number | null
  /** The account whose limits these are, when the provider pools several. */
  account?: string | null
}

interface TrayUsageSummary {
  items: TrayUsageItem[]
  checked_at: number
}

export interface TrayServerOption {
  id: string
  name: string
  detail?: string | null
}

export interface TrayUsageResult {
  summary?: TrayUsageSummary | null
  server_name: string
  server_id: string
  servers: TrayServerOption[]
  selected_server_id: string
  error?: string | null
}

export type MeterTone = 'ok' | 'warn' | 'crit'

/** How far past even use (in points) a limit may be before it asks for attention. */
const PACE_MARGIN = 10

/**
 * Same rule as the native menu's marks (`status_glyph` in usage.rs): critical
 * from 90%; before that, a warning when use runs more than 10 points ahead of
 * the part of the window that has gone (``gone``), or from 70% where the
 * window's start is unknown.
 */
export function meterTone(percent: number, gone: number | null = null): MeterTone {
  if (percent >= 90) return 'crit'
  return percent >= (gone === null ? 70 : gone + PACE_MARGIN) ? 'warn' : 'ok'
}

/**
 * How much of a quota window has gone (0–100): from ``resets_at`` and
 * ``window_minutes`` for a rolling window, else from an explicit period. Null
 * when neither pins a start.
 */
export function windowGone(
  window: Pick<TrayUsageWindow, 'resets_at' | 'window_minutes'> | null,
  periodStart: number | null | undefined,
  periodEnd: number | null | undefined,
  now: number,
): number | null {
  if (window && typeof window.resets_at === 'number' && typeof window.window_minutes === 'number' && window.window_minutes > 0) {
    const total = window.window_minutes * 60
    return clampPercent(((now - (window.resets_at - total)) / total) * 100)
  }
  if (typeof periodStart === 'number' && typeof periodEnd === 'number' && periodEnd > periodStart) {
    return clampPercent(((now - periodStart) / (periodEnd - periodStart)) * 100)
  }
  return null
}

export function clampPercent(percent: number): number {
  return Math.max(0, Math.min(100, percent))
}

const amountFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

export function formatAmount(value: number): string {
  return amountFormatter.format(value)
}

export function formatCheckedAt(checkedAt: number): string | null {
  if (!checkedAt) return null
  const age = Math.max(0, Math.floor((Date.now() / 1000 - checkedAt) / 60))
  if (age === 0) return 'Checked just now'
  if (age < 60) return `Checked ${age}m ago`
  return `Checked ${Math.floor(age / 60)}h ago`
}

/** "<1m" / "5m" / "2h 10m" / "3d" for a span in seconds (positive). */
function formatSpan(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  if (minutes < 1) return '<1m'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const remMinutes = minutes % 60
  if (hours < 24) return remMinutes === 0 ? `${hours}h` : `${hours}h ${remMinutes}m`
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  return remHours === 0 ? `${days}d` : `${days}d ${remHours}h`
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Longer than this is not a retry time anyone can act on. */
const MAX_RETRY_SECONDS = 30 * 86_400

/**
 * When a rate-limited provider may be asked again. ``retry_at`` outranks
 * ``retry_after``; unusable timing is "later", an elapsed one "soon".
 */
export function formatRetry(item: Pick<TrayUsageItem, 'retry_at' | 'retry_after'>, now: number): string {
  const seconds = finite(item.retry_at) ? item.retry_at - now : finite(item.retry_after) ? item.retry_after : null
  if (seconds === null || seconds > MAX_RETRY_SECONDS) return 'Retry later'
  if (seconds <= 0) return 'Retrying soon'
  return `Retry in ${formatSpan(seconds)}`
}

/** "12m ago" for a unix-seconds timestamp; null when absent or unusable. */
export function formatAgo(timestamp: unknown, now: number): string | null {
  if (!finite(timestamp) || timestamp <= 0) return null
  const seconds = Math.max(0, now - timestamp)
  return seconds < 60 ? 'just now' : `${formatSpan(seconds)} ago`
}
