/**
 * Which previews the agent opened, and which of them a Preview tab already
 * shows.
 *
 * The agent's `preview` tool drives a page through the page's own script, and
 * that script only runs while the page is framed in the app. With the Preview
 * tab closed nothing frames it, so `PreviewKeepAlive` (app root) frames the
 * agent-opened pages out of sight. This store is its input:
 *
 * - `agent`: previews the agent opened, with when it last used them. They
 *   expire after `KEEP_ALIVE_TTL_MS` without use.
 * - `tabs`: previews a mounted `PreviewTabView` shows. A tab and a hidden
 *   frame must not both poll one listener, so a preview with a tab needs no
 *   hidden frame.
 *
 * A preview is the same one when its listener id matches (exact), or, before
 * either side knows the id, when its workspace and listener key match.
 */
import { create } from 'zustand'
import { type AgentPage, type PreviewTarget, previewTargetKey } from '@/api/preview'

/** An agent-opened page nobody used for this long stops being kept alive. */
export const KEEP_ALIVE_TTL_MS = 15 * 60_000

export interface AgentPreview {
  /** `previewListenerKey`: what the backend keys the listener by. */
  key: string
  workspace: string
  target: PreviewTarget
  /** The listener id, once `openPreview` answered. */
  previewId?: string
  lastAgentUseAt: number
  /** Listed by the server (`listAgentPages`); dropped when it stops listing it. */
  fromServer?: boolean
}

export interface ShownPreview {
  key: string
  previewId?: string
}

/**
 * One listener per workspace and target: a url per origin, and one for all
 * of a workspace's files (the same split the backend and the port memory use).
 */
export function previewListenerKey(workspace: string, target: PreviewTarget): string {
  return `${workspace}|${target.kind === 'file' ? 'files' : previewTargetKey(target)}`
}

/** `target` at the screen size `device`, `orientation` up (none: the default size and way up). */
function withDevice(target: PreviewTarget, device: PreviewTarget['device'], orientation: PreviewTarget['orientation']): PreviewTarget {
  const { device: _old, orientation: _oldWay, ...rest } = target
  return { ...rest, ...(device ? { device } : {}), ...(device && orientation ? { orientation } : {}) }
}

interface PreviewKeepAliveState {
  agent: Record<string, AgentPreview>
  /** Mounted `PreviewTabView`s, by a per-instance token. */
  tabs: Record<string, ShownPreview>
  /** Bumped when the server announces a change to its agent pages (`preview_agent_pages`). */
  serverPagesVersion: number
  serverPagesChanged: () => void
  /** The agent opened `target`: keep it alive from now on. */
  registerAgent: (workspace: string, target: PreviewTarget, now?: number) => void
  /** The agent used a page of `workspace` (any action): refreshes its previews. */
  touchAgent: (workspace: string, now?: number) => void
  /** Learns the listener id of an agent-opened preview. */
  setAgentPreviewId: (key: string, previewId: string) => void
  /** Drops an agent-opened preview. */
  forgetKey: (key: string) => void
  /** Drops the agent-opened previews on a listener that was closed. */
  forgetPreviewId: (previewId: string) => void
  /** Drops the previews nobody used since `now - KEEP_ALIVE_TTL_MS`. */
  expire: (now?: number) => void
  /**
   * The server's list of pages the agent wants loaded: each is kept (and
   * refreshed), and one the server listed before but no longer does is dropped.
   */
  adoptServerPages: (pages: AgentPage[], now?: number) => void
  /** A tab mounted (or retargeted) to show the preview under `key`. */
  showTab: (token: string, key: string, previewId?: string) => void
  hideTab: (token: string) => void
  reset: () => void
}

export const usePreviewKeepAliveStore = create<PreviewKeepAliveState>((set) => ({
  agent: {},
  tabs: {},
  serverPagesVersion: 0,
  serverPagesChanged: () => set((state) => ({ serverPagesVersion: state.serverPagesVersion + 1 })),
  registerAgent: (workspace, target, now = Date.now()) =>
    set((state) => {
      const key = previewListenerKey(workspace, target)
      const prev = state.agent[key]
      return { agent: { ...state.agent, [key]: { ...prev, key, workspace, target, lastAgentUseAt: now } } }
    }),
  touchAgent: (workspace, now = Date.now()) =>
    set((state) => {
      let changed = false
      const agent: Record<string, AgentPreview> = {}
      for (const [key, entry] of Object.entries(state.agent)) {
        if (entry.workspace === workspace) {
          agent[key] = { ...entry, lastAgentUseAt: now }
          changed = true
        } else agent[key] = entry
      }
      return changed ? { agent } : state
    }),
  setAgentPreviewId: (key, previewId) =>
    set((state) => {
      const entry = state.agent[key]
      if (!entry || entry.previewId === previewId) return state
      return { agent: { ...state.agent, [key]: { ...entry, previewId } } }
    }),
  forgetKey: (key) =>
    set((state) => {
      if (!(key in state.agent)) return state
      const { [key]: _gone, ...agent } = state.agent
      return { agent }
    }),
  forgetPreviewId: (previewId) =>
    set((state) => {
      const agent = Object.fromEntries(Object.entries(state.agent).filter(([, entry]) => entry.previewId !== previewId))
      return Object.keys(agent).length === Object.keys(state.agent).length ? state : { agent }
    }),
  expire: (now = Date.now()) =>
    set((state) => {
      const agent = Object.fromEntries(Object.entries(state.agent).filter(([, entry]) => now - entry.lastAgentUseAt < KEEP_ALIVE_TTL_MS))
      return Object.keys(agent).length === Object.keys(state.agent).length ? state : { agent }
    }),
  adoptServerPages: (pages, now = Date.now()) =>
    set((state) => {
      // An entry this window registered for the same listener keeps its key
      // (and frame), even when its workspace is spelled differently.
      const keyFor = (page: AgentPage) =>
        Object.values(state.agent).find((entry) => entry.previewId === page.previewId)?.key ?? previewListenerKey(page.workspace, page.target)
      const listed = new Map(pages.map((page) => [keyFor(page), page]))
      const agent: Record<string, AgentPreview> = {}
      for (const [key, entry] of Object.entries(state.agent)) {
        if (entry.fromServer && !listed.has(key)) continue
        agent[key] = entry
      }
      for (const [key, page] of listed) {
        const prev = agent[key]
        // A target the window already frames keeps its frame (same key), at the size the agent last asked for.
        const target = prev ? withDevice(prev.target, page.target.device, page.target.orientation) : page.target
        agent[key] = { ...prev, key, workspace: prev?.workspace ?? page.workspace, target, previewId: page.previewId, lastAgentUseAt: now, fromServer: true }
      }
      return { agent }
    }),
  showTab: (token, key, previewId) =>
    set((state) => {
      const prev = state.tabs[token]
      if (prev && prev.key === key && prev.previewId === previewId) return state
      const tabs = { ...state.tabs, [token]: { key, previewId } }
      // The tab learned the listener id first: remember it for the agent's
      // entry, so closing the listener later can find it.
      const entry = state.agent[key]
      if (previewId && entry && !entry.previewId) {
        return { tabs, agent: { ...state.agent, [key]: { ...entry, previewId } } }
      }
      return { tabs }
    }),
  hideTab: (token) =>
    set((state) => {
      if (!(token in state.tabs)) return state
      const { [token]: _gone, ...tabs } = state.tabs
      return { tabs }
    }),
  reset: () => set({ agent: {}, tabs: {}, serverPagesVersion: 0 }),
}))

/** True when a mounted Preview tab shows the same listener as `entry`. */
export function isShownInTab(tabs: Record<string, ShownPreview>, entry: Pick<AgentPreview, 'key' | 'previewId'>): boolean {
  for (const tab of Object.values(tabs)) {
    if (entry.previewId && tab.previewId) {
      if (entry.previewId === tab.previewId) return true
    } else if (tab.key === entry.key) return true
  }
  return false
}
