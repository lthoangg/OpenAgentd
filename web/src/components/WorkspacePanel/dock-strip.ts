/**
 * The canvas's one tab strip, as pure state transitions (design/redesign.md
 * → Stage layout: "Today's dock as one tab strip").
 *
 * Editor style: one reusable *preview* tab (italic) that the next file or
 * diff opened from a list replaces, until it is kept (double-click, Keep
 * open, an edit, a move). The strip lists its views (Git, Plan, Result…)
 * before its documents. Closing the open tab shows the tab used before it,
 * else its right neighbour; that history (``recent``) lasts for the session
 * only, and so does the list of closed tabs ⌘⇧T reopens (``closed``).
 * Terminals are tabs like any other.
 *
 * ``useDockTabs`` holds this state; ``serializeDockStrip`` /
 * ``restoreDockStrip`` carry it across sessions. A save from the split panes
 * of before (and from the two-group panel before them) comes back as one
 * strip, its panes' tabs in their order on screen.
 */
import type { PreviewTarget } from '@/api/preview'
import { BROWSER_TAB_ID, type DockTab, fileTabId, isViewTab, pageFile, RESULT_TAB, terminalTabId, viewTab } from './dock-tabs'

export interface DockStrip {
  /** Every open tab, in strip order within its kind (``stripTabs`` reads views first). */
  tabs: DockTab[]
  /** The tab on show; ``''`` shows the launcher. */
  active: string
  /** The reusable preview tab. */
  preview: string | null
  /** Tab ids, the latest shown first: which tab a close goes back to. Not saved. */
  recent?: string[]
  /** Closes ⌘⇧T can undo, the latest last. Not saved. */
  closed?: ClosedBatch[]
}

/** One close (a tab, or a menu's Close Others / to the Right / All): undone as one. */
interface ClosedBatch {
  /** Each tab with its place in ``tabs``, in strip order. */
  tabs: { tab: DockTab; index: number }[]
  /** The one that was on show, if it was among them. */
  active?: string
}

/** Enough history for any strip; older entries drop off. */
const RECENT_LIMIT = 50
/** Closes remembered for ⌘⇧T. */
const CLOSED_LIMIT = 20

export const EMPTY_DOCK_STRIP: DockStrip = { tabs: [], active: '', preview: null }

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** The tabs in strip order: views first, then documents. */
export function stripTabs(state: DockStrip): DockTab[] {
  return [...state.tabs.filter(isViewTab), ...state.tabs.filter((tab) => !isViewTab(tab))]
}

/** Show ``id`` and note it as the latest used. */
function reveal(state: DockStrip, id: string): DockStrip {
  const recent = state.recent?.[0] === id ? state.recent : [id, ...(state.recent ?? []).filter((item) => item !== id)].slice(0, RECENT_LIMIT)
  return { ...state, active: id, recent }
}

export interface OpenTabOptions {
  /** Open as the preview tab, replacing the current one. */
  preview?: boolean
}

/**
 * Open ``tab``: an open one is updated in place and shown; a new one replaces
 * the preview tab (``preview``) or goes right after the active tab.
 */
export function openTab(state: DockStrip, tab: DockTab, { preview = false }: OpenTabOptions = {}): DockStrip {
  if (state.tabs.some((item) => item.id === tab.id)) {
    const tabs = state.tabs.map((item) => (item.id === tab.id ? tab : item))
    return reveal({ ...state, tabs, preview: !preview && state.preview === tab.id ? null : state.preview }, tab.id)
  }
  const replacing = preview && state.preview && state.tabs.some((item) => item.id === state.preview) ? state.preview : null
  let tabs: DockTab[]
  if (replacing) {
    tabs = state.tabs.map((item) => (item.id === replacing ? tab : item))
  } else {
    const after = state.tabs.findIndex((item) => item.id === state.active)
    tabs = after < 0 ? [...state.tabs, tab] : [...state.tabs.slice(0, after + 1), tab, ...state.tabs.slice(after + 1)]
  }
  const recent = replacing ? state.recent?.filter((item) => item !== replacing) : state.recent
  return reveal({ ...state, tabs, recent, preview: preview ? tab.id : state.preview }, tab.id)
}

/** Keep the preview tab: the next preview opens beside it. */
export function keepTab(state: DockStrip, id: string): DockStrip {
  return state.preview === id ? { ...state, preview: null } : state
}

export function activateTab(state: DockStrip, id: string): DockStrip {
  return state.tabs.some((tab) => tab.id === id) ? reveal(state, id) : state
}

/**
 * The tab shown when ``id`` closes: the latest used of the tabs that stay,
 * else its right neighbour, else its left.
 */
function heirTab(state: DockStrip, id: string, closing: ReadonlySet<string>): string {
  const order = stripTabs(state).map((tab) => tab.id)
  const used = state.recent?.find((item) => item !== id && !closing.has(item) && order.includes(item))
  if (used) return used
  const index = order.indexOf(id)
  const right = order.slice(index + 1).find((item) => !closing.has(item))
  const left = order.slice(0, Math.max(0, index)).reverse().find((item) => !closing.has(item))
  return right ?? left ?? ''
}

/**
 * Close ``ids``. A terminal is not remembered for ⌘⇧T: closing it ends its
 * shell, so there is nothing to reopen.
 */
export function closeTabs(state: DockStrip, ids: readonly string[]): DockStrip {
  const closing = new Set(ids)
  if (closing.size === 0 || !state.tabs.some((tab) => closing.has(tab.id))) return state
  const batch: ClosedBatch = {
    tabs: state.tabs.flatMap((tab, index) => (closing.has(tab.id) && tab.type !== 'terminal' ? [{ tab, index }] : [])),
  }
  if (batch.tabs.some((item) => item.tab.id === state.active)) batch.active = state.active
  const closed = batch.tabs.length > 0 ? [...(state.closed ?? []), batch].slice(-CLOSED_LIMIT) : state.closed
  return {
    tabs: state.tabs.filter((tab) => !closing.has(tab.id)),
    active: closing.has(state.active) ? heirTab(state, state.active, closing) : state.active,
    preview: state.preview && closing.has(state.preview) ? null : state.preview,
    ...(state.recent ? { recent: state.recent.filter((item) => !closing.has(item)) } : {}),
    ...(closed ? { closed } : {}),
  }
}

/**
 * Reopen the latest close (⌘⇧T): its tabs come back where they were, kept
 * (not previews), and the one that was on show is shown again. A close whose
 * tabs are all open again is skipped. ``state`` itself when nothing is left.
 */
export function reopenClosedTab(state: DockStrip): DockStrip {
  const closed = [...(state.closed ?? [])]
  while (closed.length > 0) {
    const batch = closed.pop()!
    const open = new Set(state.tabs.map((tab) => tab.id))
    const missing = batch.tabs.filter((item) => !open.has(item.tab.id))
    if (missing.length === 0) continue
    const tabs = [...state.tabs]
    for (const { tab, index } of missing) tabs.splice(Math.min(index, tabs.length), 0, tab)
    const shown = missing.find((item) => item.tab.id === batch.active)?.tab.id ?? missing[0].tab.id
    return reveal({ ...state, tabs, closed }, shown)
  }
  return state.closed?.length ? { ...state, closed } : state
}

/**
 * Move a tab to ``toIndex`` of the strip (drag, ⌥⇧←/→). Views stay before
 * documents, so the index is kept within the tab's own kind.
 */
export function moveWithinStrip(state: DockStrip, id: string, toIndex: number): DockStrip {
  const order = stripTabs(state)
  const from = order.findIndex((tab) => tab.id === id)
  if (from < 0) return state
  const views = order.filter(isViewTab).length
  const [min, max] = isViewTab(order[from]) ? [0, views - 1] : [views, order.length - 1]
  const to = clamp(toIndex, min, max)
  if (to === from) return state
  const [moved] = order.splice(from, 1)
  order.splice(to, 0, moved)
  return { ...state, tabs: order }
}

export interface TerminalInfo {
  id: string
  title: string
}

/**
 * Keep terminal tabs in step with the workspace's shells without moving
 * them: ended ones drop out, renamed ones update, new ones join the end
 * (shown only if nothing was, and then ``preferredId``, the shell that was
 * in front before a reload, wins over the first).
 */
export function syncTerminalTabs(state: DockStrip, terminals: readonly TerminalInfo[], preferredId?: string): DockStrip {
  const live = new Map(terminals.map((meta) => [meta.id, meta]))
  let changed = false
  const gone: string[] = []
  const tabs = state.tabs.map((tab) => {
    if (tab.type !== 'terminal') return tab
    const meta = live.get(tab.termId)
    if (!meta) {
      gone.push(tab.id)
      return tab
    }
    if (meta.title !== tab.title) {
      changed = true
      return { ...tab, title: meta.title }
    }
    return tab
  })
  const present = new Set(tabs.map((tab) => (tab.type === 'terminal' ? tab.termId : null)))
  const added: DockTab[] = terminals
    .filter((meta) => !present.has(meta.id))
    .map((meta) => ({ id: terminalTabId(meta.id), type: 'terminal', title: meta.title, termId: meta.id }))
  if (!changed && added.length === 0 && gone.length === 0) return state
  let next: DockStrip = { ...state, tabs: [...tabs, ...added] }
  if (added.length > 0 && !state.active) {
    next = { ...next, active: (added.find((tab) => tab.type === 'terminal' && tab.termId === preferredId) ?? added[0]).id }
  }
  return gone.length > 0 ? closeTabs(next, gone) : next
}

// ── Persistence ─────────────────────────────────────────────────────────────

export interface SavedDockStrip {
  v: 3
  tabs: DockTab[]
  active: string
  preview: string | null
}

/**
 * What a session remembers. Uploads are not saved. Terminals are, by id:
 * still running, they come back where they were; ended, the sync drops them.
 */
export function serializeDockStrip(state: DockStrip): SavedDockStrip {
  const kept = closeTabs(state, state.tabs.filter((tab) => tab.type === 'attachment').map((tab) => tab.id))
  return {
    v: 3,
    tabs: stripTabs(kept).map((tab) => (tab.type === 'preview' ? { ...tab, navKey: 0 } : tab)),
    active: kept.active,
    preview: kept.preview,
  }
}

function isTab(value: unknown): value is DockTab {
  return typeof value === 'object' && value !== null && typeof (value as DockTab).id === 'string' && typeof (value as DockTab).type === 'string'
}

const isId = (value: unknown): value is string => typeof value === 'string'

/** The panes of a split-panes layout, in their order on screen. */
function layoutPanes(node: unknown): string[] {
  if (typeof node !== 'object' || node === null) return []
  const value = node as { pane?: unknown; children?: unknown }
  if (isId(value.pane)) return [value.pane]
  return Array.isArray(value.children) ? value.children.flatMap(layoutPanes) : []
}

/**
 * The strip from tab ids in order, keeping only tabs that exist, each once.
 * A save from when every page had a Preview tab of its own keeps one: the
 * page on show, else the last. A workspace page saved in a Preview tab
 * (through v4.10) comes back as its file tab.
 */
function stripFrom(tabs: readonly DockTab[], order: readonly string[], active: unknown, preview: unknown): DockStrip {
  const byId = new Map(tabs.map((tab) => [tab.id, tab]))
  const seen = new Set<string>()
  const picked: DockTab[] = []
  for (const id of order) {
    const tab = byId.get(id)
    if (!tab || seen.has(id)) continue
    seen.add(id)
    picked.push(tab)
  }
  const moved = new Map<unknown, string>()
  for (const tab of picked) {
    const target = tab.type === 'preview' ? tab.target as PreviewTarget : null
    if (target?.kind === 'file') moved.set(tab.id, fileTabId(target.path))
  }
  const pages = picked.filter((tab) => tab.type === 'preview' && !moved.has(tab.id))
  const page = pages.find((tab) => tab.id === active) ?? pages[pages.length - 1]
  const kept = picked.flatMap((tab): DockTab[] => {
    if (tab.type !== 'preview') return [tab]
    const target = tab.target as PreviewTarget
    if (target.kind !== 'file') return tab === page ? [{ ...tab, id: BROWSER_TAB_ID }] : []
    const file = pageFile(target.path)
    const id = fileTabId(file.path)
    if (seen.has(id)) return []
    seen.add(id)
    return [{ id, type: 'file', title: file.name, file }]
  })
  const renamed = (id: unknown) => moved.get(id) ?? (page && id === page.id ? BROWSER_TAB_ID : id)
  const shown = renamed(active)
  const reusable = renamed(preview)
  return {
    tabs: kept,
    // A terminal can stay active: it is adopted again if it still runs.
    active: isId(shown) && !pages.some((tab) => tab !== page && tab.id === shown) ? shown : '',
    preview: isId(reusable) && kept.some((tab) => tab.id === reusable) ? reusable : null,
  }
}

/** A saved state, or ``null`` when it is missing or unreadable. */
export function restoreDockStrip(saved: unknown): DockStrip | null {
  if (typeof saved !== 'object' || saved === null) return null
  const value = saved as Record<string, unknown>
  if (!Array.isArray(value.tabs) || !value.tabs.every(isTab)) return null
  // A view tab takes today's name, not the one saved with it (the one Git
  // tab of before is Changes); the Goal tab of before is the Result tab, and
  // the Tasks tab of before is gone.
  const tabs = (value.tabs as DockTab[])
    .filter((tab) => (tab.type as string) !== 'tasks')
    .map((tab) => (isViewTab(tab) ? viewTab(tab.type) : (tab.type as string) === 'goal' ? RESULT_TAB : tab))
  if (value.v === 3) return stripFrom(tabs, tabs.map((tab) => tab.id), value.active, value.preview)
  if (value.v === 2) {
    // Split panes: every pane's tabs in layout order; the focused pane's
    // tab on show, and its preview.
    const panes = (typeof value.panes === 'object' && value.panes !== null ? value.panes : {}) as Record<string, { tabs?: unknown; active?: unknown; preview?: unknown }>
    const order = layoutPanes(value.layout).filter((pane) => panes[pane])
    const focused = isId(value.focused) && order.includes(value.focused) ? panes[value.focused] : panes[order[0]]
    const ids = order.flatMap((pane) => (Array.isArray(panes[pane].tabs) ? (panes[pane].tabs as unknown[]).filter(isId) : []))
    return stripFrom(tabs, ids, focused?.active, focused?.preview)
  }
  // The two-group panel (``active`` and ``preview`` per group): upper, then lower.
  const active = Array.isArray(value.active) ? value.active : []
  const preview = Array.isArray(value.preview) ? value.preview : []
  const lower = new Set(value.split === true && Array.isArray(value.lower) ? value.lower.filter(isId) : [])
  const group = value.focused === 1 && lower.size > 0 ? 1 : 0
  const ids = [...tabs.filter((tab) => !lower.has(tab.id)), ...tabs.filter((tab) => lower.has(tab.id))].map((tab) => tab.id)
  return stripFrom(tabs, ids, active[group] ?? active[0], preview[group])
}
