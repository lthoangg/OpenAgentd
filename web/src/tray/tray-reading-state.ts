import type { TrayUsageResult } from './usage'
import { defineMachine } from '@/utils/machine'

/**
 * The tray popup's usage reading (``TrayPopup``): the last one it showed,
 * and the read on its way, if any.
 *
 * - ``idle``: nothing asked; ``last`` is what shows.
 * - ``reading``: a read is on its way (the popup came up, the shell said to
 *   read again, or Refresh, which reads past the cache: ``refreshing``).
 * - ``switching``: a server was just picked. The popup shows placeholders
 *   under its name (``to``) until its reading arrives, never the last
 *   server's numbers.
 *
 * ``last.error``: the call itself failed (the shell answers server errors
 * inside the reading). ``n`` is the newest request; an answer to an older
 * one is dropped.
 */
export interface TrayOutcome {
  result: TrayUsageResult | null
  error: string | null
}

export type TrayReading =
  | { kind: 'idle'; n: number; last: TrayOutcome }
  | { kind: 'reading'; n: number; last: TrayOutcome; refreshing: boolean }
  | { kind: 'switching'; n: number; last: TrayOutcome; to: string; target: string; refreshing: boolean }

export type TrayReadingEvent =
  | { type: 'read'; force: boolean }
  /** ``target``: the server id picked (or Auto); ``to``: its name. */
  | { type: 'switch'; to: string; target: string }
  | { type: 'answered'; n: number; result: TrayUsageResult }
  | { type: 'failed'; n: number; reason: string }

/** The picker's first option, and its server id: the server the app is on. */
export const AUTO_SERVER = 'auto'

export const NOT_READ: TrayReading = { kind: 'idle', n: 0, last: { result: null, error: null } }

const refreshingOf = (s: TrayReading): boolean => s.kind !== 'idle' && s.refreshing

const read = (s: TrayReading, e: Extract<TrayReadingEvent, { type: 'read' }>): TrayReading =>
  s.kind === 'switching'
    ? { ...s, n: s.n + 1, refreshing: s.refreshing || e.force }
    : { kind: 'reading', n: s.n + 1, last: s.last, refreshing: refreshingOf(s) || e.force }

const pick = (s: TrayReading, e: Extract<TrayReadingEvent, { type: 'switch' }>): TrayReading =>
  // A pick starts clean: the last call's failure was the last server's.
  ({ kind: 'switching', n: s.n + 1, last: { result: s.last.result, error: null }, to: e.to, target: e.target, refreshing: refreshingOf(s) })

function answered(s: Exclude<TrayReading, { kind: 'idle' }>, e: Extract<TrayReadingEvent, { type: 'answered' }>): TrayReading {
  if (e.n !== s.n) return s
  return { kind: 'idle', n: s.n, last: { result: e.result, error: null } }
}

function failed(s: Exclude<TrayReading, { kind: 'idle' }>, e: Extract<TrayReadingEvent, { type: 'failed' }>): TrayReading {
  if (e.n !== s.n) return s
  if (s.kind === 'reading') return { kind: 'idle', n: s.n, last: { result: s.last.result, error: e.reason } }
  // Nothing was read from the picked server: say so under its name, with
  // nothing left of the last one's reading.
  const last = s.last.result
  const result = last && {
    ...last,
    summary: null,
    error: e.reason,
    server_name: s.to,
    server_id: s.target === AUTO_SERVER ? last.server_id : s.target,
  }
  return { kind: 'idle', n: s.n, last: { result, error: e.reason } }
}

/** An answer to a request a newer one replaced, after the newer one came back. */
const stale = (s: TrayReading): TrayReading => s

export const trayReadingMachine = defineMachine<TrayReading, TrayReadingEvent>('tray reading', {
  idle: { read, switch: pick, answered: stale, failed: stale },
  reading: { read, switch: pick, answered, failed },
  switching: { read, switch: pick, answered, failed },
})

export const isRefreshing = refreshingOf

/** The picked server's name while its first reading is on the way, or ``null``. */
export const switchingTo = (s: TrayReading): string | null => (s.kind === 'switching' ? s.to : null)
