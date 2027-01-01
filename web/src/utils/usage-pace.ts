/**
 * When a usage limit asks for attention: one rule for the menu bar's window
 * and Settings, so a limit has one colour in both.
 */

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
  window: { resets_at?: number | null; window_minutes?: number | null } | null,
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
