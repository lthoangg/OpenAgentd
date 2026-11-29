/**
 * What the terminal registry keeps across reloads, in localStorage: tab
 * titles by backend session id, and each workspace's tab order and active
 * shell. Every read tolerates missing or malformed storage; every write
 * tolerates storage being full or unavailable (both are niceties).
 */

/** localStorage: `{ [backendSessionId]: { title, workspace } }` for renamed tabs. */
export const TERMINAL_TITLES_KEY = 'oad:terminal-titles'
/** localStorage: `{ [workspace]: { order: backendId[], active?: backendId } }`. */
export const TERMINAL_LAYOUT_KEY = 'oad:terminal-layout'

// ── Persisted titles ────────────────────────────────────────────────────────

export type StoredTitles = Record<string, { title: string; workspace: string }>

export function readTitles(): StoredTitles {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(TERMINAL_TITLES_KEY) ?? '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as StoredTitles) : {}
  } catch {
    return {}
  }
}

function writeTitles(titles: StoredTitles): void {
  try {
    localStorage.setItem(TERMINAL_TITLES_KEY, JSON.stringify(titles))
  } catch {
    // storage full or unavailable: titles are a nicety
  }
}

export function persistTitle(backendId: string, workspace: string, title: string): void {
  writeTitles({ ...readTitles(), [backendId]: { title, workspace } })
}

export function forgetTitle(backendId: string): void {
  const titles = readTitles()
  if (!(backendId in titles)) return
  delete titles[backendId]
  writeTitles(titles)
}

/** Drop this workspace's titles for sessions the server no longer has. */
export function pruneTitles(workspace: string, alive: ReadonlySet<string>): void {
  const titles = readTitles()
  let changed = false
  for (const [backendId, entry] of Object.entries(titles)) {
    if (entry?.workspace === workspace && !alive.has(backendId)) {
      delete titles[backendId]
      changed = true
    }
  }
  if (changed) writeTitles(titles)
}

// ── Persisted tab order and active shell ────────────────────────────────────

export interface StoredLayout {
  order: string[]
  active?: string
}

export function readLayouts(): Record<string, StoredLayout> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(TERMINAL_LAYOUT_KEY) ?? '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const layouts: Record<string, StoredLayout> = {}
    for (const [workspace, raw] of Object.entries(parsed as Record<string, Partial<StoredLayout> | null>)) {
      if (!raw || typeof raw !== 'object') continue
      const order = Array.isArray(raw.order) ? raw.order.filter((id): id is string => typeof id === 'string') : []
      layouts[workspace] = { order, ...(typeof raw.active === 'string' ? { active: raw.active } : {}) }
    }
    return layouts
  } catch {
    return {}
  }
}

/** Merge changes into a workspace's saved layout (written only when it differs). */
export function patchLayout(workspace: string, changes: Partial<StoredLayout>, createIfMissing = true): void {
  const layouts = readLayouts()
  const current = layouts[workspace]
  if (!current && !createIfMissing) return
  const next: StoredLayout = {
    order: changes.order ?? current?.order ?? [],
    active: 'active' in changes ? changes.active : current?.active,
  }
  if (next.active === undefined) delete next.active
  if (JSON.stringify(next) === JSON.stringify(current)) return
  try {
    localStorage.setItem(TERMINAL_LAYOUT_KEY, JSON.stringify({ ...layouts, [workspace]: next }))
  } catch {
    // storage full or unavailable: the layout is a nicety
  }
}
