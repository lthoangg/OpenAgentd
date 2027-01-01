/** A message's time, "07:03": 24-hour and zero-padded whatever the system locale (DESIGN.md → Dates). */
export function formatTime(date: Date): string {
  return format(date, 'HH:mm')
}

/** When a message was sent: its time, with the date once that is not today ("Nov 21, 19:40"). */
export function formatMessageTime(date: Date, now: Date = new Date()): string {
  return isSameDay(date, now) ? formatTime(date) : `${formatCompactDate(date, now)}, ${formatTime(date)}`
}

/**
 * A precise timestamp for tooltips and detail rows: ``formatRelativeDate``
 * to the second ("Today 14:32:05", "Oct 29, 14:32:05").
 */
export function formatFullDateTime(date: Date, now: Date = new Date()): string {
  return dayAndTime(date, now, 'HH:mm:ss')
}

/**
 * A duration in words, to one whole unit: "8 seconds", "18 minutes", "2 hours".
 * For sentences; rows of numbers use the short forms ("8s", "18m").
 */
export function formatDurationWords(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  const [count, unit] = seconds < 60
    ? [seconds, 'second']
    : seconds < 3570
      ? [Math.round(seconds / 60), 'minute']
      : [Math.round(seconds / 3600), 'hour']
  return `${count} ${unit}${count === 1 ? '' : 's'}`
}

/**
 * How long something took, in the one style of the app: "0.4s", "8.4s",
 * "23s", "2m 13s", "1h 12m". Tenths stop at ten seconds, where they stop
 * mattering. ``whole`` is for a running clock: full seconds from the start,
 * and no part left out, so the width does not jump.
 */
export function formatDuration(ms: number, { whole = false }: { whole?: boolean } = {}): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (!whole && ms < 9950) return `${(Math.max(1, Math.round(ms / 100)) / 10).toFixed(1)}s`
  const seconds = whole ? Math.floor(ms / 1000) : Math.round(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const pair = (big: number, unit: string, small: number, smallUnit: string) =>
    small || whole ? `${big}${unit} ${small}${smallUnit}` : `${big}${unit}`
  if (hours > 0) return pair(hours, 'h', minutes % 60, 'm')
  if (minutes > 0) return pair(minutes, 'm', seconds % 60, 's')
  return `${seconds}s`
}

/** A duration the server counts in whole seconds: "9s", then the app's one style. */
export function formatWholeSeconds(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  return s < 10 ? `${s}s` : formatDuration(s * 1000)
}

const INTEGER = new Intl.NumberFormat('en-US')

/** "1,500": in English like the rest of the UI, so one screen never mixes "1,500" and "1.500". */
export function formatInt(n: number): string {
  return INTEGER.format(n)
}

/** Human-readable byte size — "523 B", "12.4 KB", "3.1 MB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(/\.0$/, '')} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/, '')} GB`
}


import { isSameDay, isSameYear, subDays, format } from 'date-fns'

// ── Dates (DESIGN.md → Dates) ────────────────────────────────────────────────
//
// One rule set, in English like the rest of the UI, whatever the system
// locale (date-fns formats in en-US unless given another locale):
//   lists:              5m · 3h · 3d · Oct 29
//   details, tooltips:  Today 14:32 · Yesterday 09:01 · Oct 29, 14:32
// The year shows only when it is not this one ("Oct 29, 2024").

/** "Oct 29", or "Oct 29, 2024" for another year. */
export function formatCompactDate(date: Date, now: Date = new Date()): string {
  return isSameYear(date, now) ? format(date, 'MMM d') : format(date, 'MMM d, yyyy')
}

function dayAndTime(date: Date, now: Date, timePattern: string): string {
  const time = format(date, timePattern)
  if (isSameDay(date, now)) return `Today ${time}`
  if (isSameDay(date, subDays(now, 1))) return `Yesterday ${time}`
  return `${formatCompactDate(date, now)}, ${time}`
}

/** "Today 14:32", "Yesterday 09:01", "Oct 29, 14:32", "Oct 29, 2024, 14:32". */
export function formatDateTime(date: Date, now: Date = new Date()): string {
  return dayAndTime(date, now, 'HH:mm')
}

/** ``formatDateTime`` from an ISO string; empty for none or a bad one. */
export function formatRelativeDate(dateStr: string | null, now: Date = new Date()): string {
  if (!dateStr) return ''
  const date = new Date(dateStr)
  if (Number.isNaN(date.getTime())) return ''
  return formatDateTime(date, now)
}

/**
 * Compact age for dense list meta slots: ``now``, ``5m``, ``3h``, ``2d``,
 * then the date past a week (``Oct 29``). Future timestamps (clock skew)
 * read ``now``.
 */
export function formatCompactRelative(dateStr: string | null | undefined, now: Date = new Date()): string {
  if (!dateStr) return ''
  const date = new Date(dateStr)
  const elapsed = now.getTime() - date.getTime()
  if (!Number.isFinite(elapsed)) return ''
  const minutes = Math.floor(elapsed / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return formatCompactDate(date, now)
}

/** ``formatCompactRelative`` for a sentence: "5m ago", "now", "Oct 29". */
export function formatAgo(dateStr: string | null | undefined, now: Date = new Date()): string {
  const age = formatCompactRelative(dateStr, now)
  return /^\d/.test(age) ? `${age} ago` : age
}

/**
 * Compact next-fire time for dense list meta slots: ``HH:mm`` later today,
 * ``EEE HH:mm`` within a week, then the date (``Oct 29``). Past times read
 * ``due``.
 */
export function formatCompactUpcoming(dateStr: string | null | undefined, now: Date = new Date()): string {
  if (!dateStr) return ''
  const date = new Date(dateStr)
  const ahead = date.getTime() - now.getTime()
  if (!Number.isFinite(ahead)) return ''
  if (ahead <= 0) return 'due'
  if (isSameDay(date, now)) return format(date, 'HH:mm')
  if (ahead < 7 * 24 * 60 * 60_000) return format(date, 'EEE HH:mm')
  return formatCompactDate(date, now)
}

// ── IANA timezone helpers ────────────────────────────────────────────────────
//
// The browser's `Intl` API can both render a given UTC instant in any IANA
// zone and tell us the UTC offset of that zone at any instant. We avoid
// pulling in `date-fns-tz` for two small helpers.

type ZoneFormatterKind = 'offset' | 'wallClock' | 'display'

const ZONE_FORMAT_OPTIONS: Record<ZoneFormatterKind, { locale: string; options: Intl.DateTimeFormatOptions }> = {
  offset: {
    locale: 'en-US',
    options: {
      hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    },
  },
  wallClock: {
    locale: 'en-US',
    options: {
      hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    },
  },
  display: {
    locale: 'en-US',
    options: {
      hourCycle: 'h23',
      year: 'numeric', month: 'short', day: 'numeric',
      hour: '2-digit', minute: '2-digit',
    },
  },
}

const zoneFormatters = new Map<string, Intl.DateTimeFormat>()

/** One formatter per (kind, zone). Throws for an unknown zone, never caching it. */
function zoneFormatter(kind: ZoneFormatterKind, timeZone: string): Intl.DateTimeFormat {
  const key = `${kind}\u0000${timeZone}`
  let formatter = zoneFormatters.get(key)
  if (!formatter) {
    const { locale, options } = ZONE_FORMAT_OPTIONS[kind]
    formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone })
    zoneFormatters.set(key, formatter)
  }
  return formatter
}

/**
 * Me get the offset (in minutes, east-of-UTC) that the IANA `timeZone` was
 * at the given UTC instant. e.g. `Asia/Ho_Chi_Minh` → 420 always;
 * `America/New_York` → -300 (EST) or -240 (EDT) depending on the date.
 *
 * Returns 0 (UTC) for unknown zones rather than throwing.
 */
export function getTimezoneOffsetMinutes(timeZone: string, instant: Date): number {
  try {
    const parts = zoneFormatter('offset', timeZone).formatToParts(instant)
    const map: Record<string, string> = {}
    for (const p of parts) if (p.type !== 'literal') map[p.type] = p.value
    const asUTC = Date.UTC(
      Number(map.year), Number(map.month) - 1, Number(map.day),
      Number(map.hour), Number(map.minute), Number(map.second),
    )
    return Math.round((asUTC - instant.getTime()) / 60000)
  } catch {
    return 0
  }
}

/**
 * Me convert a naive local-wall-clock string ("yyyy-MM-dd'T'HH:mm") that
 * the user picked while thinking in `timeZone` into a tz-aware ISO-8601
 * string the backend can store unambiguously.
 *
 * Returns the input unchanged if it's empty or already has an offset/Z.
 */
export function wallClockToISO(local: string, timeZone: string): string {
  if (!local) return local
  // Already aware? Pass through.
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(local)) return local

  // Parse the wall-clock fields directly — do NOT use `new Date(local)`
  // because that would interpret them in the browser's zone.
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(local)
  if (!m) return local
  const [, y, mo, d, h, mi, s = '00'] = m

  // Find the offset of `timeZone` at this wall-clock. We do one round-trip:
  // pretend the wall-clock is UTC, ask what offset the zone has at that
  // instant, then subtract. (DST edges can drift by an hour; one fixup
  // iteration is enough for any IANA zone.)
  const utcGuess = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s)
  const initialOffset = getTimezoneOffsetMinutes(timeZone, new Date(utcGuess))
  const initialInstant = utcGuess - initialOffset * 60_000
  const offset = getTimezoneOffsetMinutes(timeZone, new Date(initialInstant))

  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  const oh = String(Math.floor(abs / 60)).padStart(2, '0')
  const om = String(abs % 60).padStart(2, '0')
  return `${y}-${mo}-${d}T${h}:${mi}:${s}${sign}${oh}:${om}`
}

/**
 * Me convert a tz-aware ISO-8601 string from the API back to a naive
 * wall-clock string ("yyyy-MM-dd'T'HH:mm") in the supplied `timeZone`.
 * Useful for seeding form pickers that expect local-style input.
 */
export function isoToWallClock(iso: string, timeZone: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  try {
    const parts = zoneFormatter('wallClock', timeZone).formatToParts(date)
    const map: Record<string, string> = {}
    for (const p of parts) if (p.type !== 'literal') map[p.type] = p.value
    return `${map.year}-${map.month}-${map.day}T${map.hour}:${map.minute}`
  } catch {
    return ''
  }
}

/**
 * A tz-aware ISO-8601 string as the wall clock in the IANA `timeZone`:
 * "Jul 1, 09:30", with the year when it is not this one ("Dec 31, 2023,
 * 23:30"). Falls back to browser-local rendering if the zone is unknown.
 */
export function formatInTimezone(iso: string | null | undefined, timeZone: string, now: Date = new Date()): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  try {
    const formatter = zoneFormatter('display', timeZone)
    const fields = (instant: Date) => {
      const map: Record<string, string> = {}
      for (const p of formatter.formatToParts(instant)) if (p.type !== 'literal') map[p.type] = p.value
      return map
    }
    const map = fields(date)
    const year = map.year === fields(now).year ? '' : `, ${map.year}`
    return `${map.month} ${map.day}${year}, ${map.hour}:${map.minute}`
  } catch {
    return `${formatCompactDate(date, now)}, ${format(date, 'HH:mm')}`
  }
}

import type { ContentBlock } from '@/api/types'

/**
 * The text blocks that make up a turn's final answer: prose after the turn's
 * last tool call. Earlier text is narration between tool calls. Blank blocks
 * are left out.
 */
export function finalAnswerBlocks(turn: ContentBlock[]): ContentBlock[] {
  let start = 0
  for (let i = turn.length - 1; i >= 0; i--) {
    if (turn[i].type === 'tool') {
      start = i + 1
      break
    }
  }
  return turn.slice(start).filter((block) => block.type === 'text' && block.content.trim().length > 0)
}

/**
 * Extract copyable text from the last agent turn in a flat block list.
 *
 * A turn starts after the last `user` block.
 *
 * If the turn contains a `tool` block, only text blocks *after* the last one
 * count as the response — earlier text is narration the agent wrote before
 * or between tool calls, not the final answer.
 *
 * Returns empty string when there is no assistant text in the last turn.
 */
export function lastTurnText(blocks: ContentBlock[]): string {
  // Find the index of the last user block — everything after it is the last turn
  let startIdx = 0
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].type === 'user') {
      startIdx = i + 1
      break
    }
  }

  return finalAnswerBlocks(blocks.slice(startIdx))
    .map((block) => block.content)
    .join('\n\n')
}
