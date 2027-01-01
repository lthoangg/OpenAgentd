/**
 * How long until a reset or an end, in words: the tray, Settings → Model
 * providers and a stopped run's countdown all say it the same way.
 */

/** The time left until `at` (unix seconds) as "2h 5m"; null once it has passed. */
export function timeLeft(at: number, now: number): string | null {
  const remaining = at - now / 1000
  if (remaining <= 0) return null
  const minutes = Math.round(remaining / 60)
  if (minutes < 1) return '<1m'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const remMinutes = minutes % 60
  if (hours < 24) return remMinutes === 0 ? `${hours}h` : `${hours}h ${remMinutes}m`
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  return remHours === 0 ? `${days}d` : `${days}d ${remHours}h`
}

/** "Resets in 2h 5m" for a quota window's reset. */
export function formatResetIn(resetsAt?: number | null, now = Date.now()): string | null {
  if (typeof resetsAt !== 'number') return null
  const left = timeLeft(resetsAt, now)
  return left ? `Resets in ${left}` : 'Resetting now'
}

/**
 * "Ends in 3d" for a usage period's end, in the tray and in Settings: a
 * period ends, only a quota window resets.
 */
export function formatEndsIn(endsAt?: number | null, now = Date.now()): string | null {
  if (typeof endsAt !== 'number') return null
  const left = timeLeft(endsAt, now)
  return left ? `Ends in ${left}` : 'Ending now'
}
