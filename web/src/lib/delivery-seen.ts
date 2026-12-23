/**
 * Routed deep-link delivery ids, run once per page and remembered across
 * reloads.
 *
 * The desktop shell repeats each delivery for up to 20 s while the page
 * mounts, and a reload inside that window (a backend switch) would run the
 * link again: a connect dialog opens twice, a one-time code posts twice.
 * Ids are remembered in sessionStorage as well as in memory. Storage can be
 * blocked, so the in-memory set stays the authority and a failed write only
 * means a reload may run the link again.
 *
 * Each hook that runs a link's part gets its own tracker and storage key:
 * one hook marking an id must not silence the other.
 */

/** Ids kept in memory and in storage; the oldest fall out first. */
const SEEN_LIMIT = 64

/** True the first time an id is seen, false after — including after a reload. */
export function deliveryTracker(storageKey: string): (id: string) => boolean {
  const seen = load(storageKey)
  return (id: string) => {
    if (seen.has(id)) return false
    seen.add(id)
    if (seen.size > SEEN_LIMIT) {
      const oldest = seen.values().next().value
      if (oldest !== undefined) seen.delete(oldest)
    }
    save(storageKey, seen)
    return true
  }
}

function load(storageKey: string): Set<string> {
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(storageKey) ?? '[]')
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [])
  } catch {
    return new Set()
  }
}

function save(storageKey: string, seen: Set<string>): void {
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify([...seen].slice(-SEEN_LIMIT)))
  } catch {
    // Storage unavailable: the in-memory set still covers this page.
  }
}
