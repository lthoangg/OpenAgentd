/**
 * PreviewKeepAlive — frames the agent's preview pages out of sight.
 *
 * The `preview` tool drives a page through its injected script, which runs
 * only while the page is framed directly in the app. With the Preview tab
 * closed (or never opened, `previewOpen: 'click'`) nothing frames it and
 * every page action fails. This component, mounted once at the app root,
 * keeps one hidden frame for each page the agent opened that no
 * `PreviewTabView` shows. Opening the tab unmounts the hidden copy, so only
 * one page polls a listener.
 *
 * The frame is laid out for real at full size, transparent, with a single
 * pixel column left on screen: the script skips hidden elements
 * (`display:none`, `visibility:hidden`) and reads a viewport size, and
 * WebKit (the desktop app) throttles the timers of a frame wholly outside
 * the viewport about 40×, which made every action crawl. It needs no
 * messages from the app: it polls its listener on its own, and the messages
 * it sends to the app go unanswered and unread.
 *
 * An agent `fill` focuses a field in the page, which would move the user's
 * keyboard focus into an invisible frame mid-typing; focus that lands on a
 * hidden frame goes straight back to where it was.
 *
 * Which pages: the ones the server lists as the agent's (`listAgentPages`,
 * re-read on `preview_agent_pages` and every minute), so a page stays
 * driveable while its session is not on screen, plus the ones this window
 * saw the agent open. With several windows, only the one holding a Web Lock
 * frames them, so one page polls a listener; a window in front takes it
 * from one out of sight (`keep-alive-lock`).
 *
 * In the desktop app on its own server none of this runs: the shell loads
 * the agent's pages in windows macOS never pauses
 * (`desktop/src-tauri/src/agent_pages.rs`), while an app window here is
 * paused whenever it is minimized or on another Space. The window only
 * tells the shell which pages its Preview tabs show while it is in sight,
 * since those tabs answer the agent and two pages must not poll one
 * listener (`ShellShownPages`).
 */
import { useEffect, useRef, useState } from 'react'
import { apiBaseUrl } from '@/api/base-url'
import { listAgentPages, openPreview, previewMode } from '@/api/preview'
import { useIsMobile } from '@/hooks/use-mobile'
import { useQuery } from '@tanstack/react-query'
import { getAppBackendStatus, isBuiltInServer } from '@/lib/app-backend'
import { isDesktopShell } from '@/lib/desktop-shell'
import { queryClient } from '@/lib/query-client'
import { queryKeys } from '@/queries/keys'
import {
  type AgentPreview,
  isShownInTab,
  usePreviewKeepAliveStore,
} from '@/stores/usePreviewKeepAliveStore'
import { agentFrameSize } from './devices'
import { holdKeepAliveLock } from './keep-alive-lock'

/** How often unused previews are dropped. */
const EXPIRE_CHECK_MS = 30_000
/** How often a hidden page's listener is ensured (it may have been closed or moved). */
const REENSURE_MS = 60_000
/** A tab that unmounts is often closing; give its listener's close time to drop the entry. */
const START_DELAY_MS = 1500
/** How often the server's agent pages are re-read (they expire there too). */
const SERVER_PAGES_MS = 60_000

const HIDDEN_FRAME_STYLE = {
  position: 'fixed',
  left: -1279,
  top: 0,
  width: 1280,
  height: 800,
  border: 0,
  opacity: 0,
  pointerEvents: 'none',
} as const

/** The hidden frame's style: the size (and way up) the agent asked the page to be laid out at, else a real desktop size. */
export function hiddenFrameStyle(device: string | undefined, orientation?: string) {
  const size = agentFrameSize(device, orientation)
  if (!size) return HIDDEN_FRAME_STYLE
  return { ...HIDDEN_FRAME_STYLE, left: 1 - size.width, width: size.width, height: size.height }
}

const HIDDEN_FRAME_SELECTOR = 'iframe[data-preview-keep-alive]'

/** Keeps the store's agent pages in step with the server's list while `active`. */
function useServerAgentPages(active: boolean) {
  const version = usePreviewKeepAliveStore((s) => s.serverPagesVersion)
  useEffect(() => {
    if (!active) return
    let cancelled = false
    const sync = () =>
      void listAgentPages()
        .then((pages) => {
          if (!cancelled) usePreviewKeepAliveStore.getState().adoptServerPages(pages)
        })
        .catch(() => {})
    sync()
    const timer = window.setInterval(sync, SERVER_PAGES_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [active, version])
}

/**
 * True in the one window (per server) that frames hidden pages: it holds a
 * Web Lock until it closes, or until a window in front takes it while this
 * one is out of sight. Without Web Locks every window frames them.
 */
function useKeepAliveLock(active: boolean): boolean {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  const [held, setHeld] = useState(!locks)
  useEffect(() => {
    if (!active || !locks) return
    return holdKeepAliveLock(`oa-preview-keep-alive:${apiBaseUrl()}`, { locks, storage: window.localStorage, doc: document, win: window }, setHeld)
  }, [active, locks])
  return held
}

/** Keeps keyboard focus out of the hidden frames: it returns to the last element the user had. */
function useFocusGuard(active: boolean) {
  useEffect(() => {
    if (!active) return
    let last: HTMLElement | null = document.activeElement instanceof HTMLElement && !document.activeElement.matches(HIDDEN_FRAME_SELECTOR) ? document.activeElement : null
    const restore = () => {
      const current = document.activeElement
      if (!(current instanceof HTMLElement) || !current.matches(HIDDEN_FRAME_SELECTOR)) return
      if (last?.isConnected) last.focus({ preventScroll: true })
      else current.blur()
    }
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target
      if (target instanceof HTMLElement && target.matches(HIDDEN_FRAME_SELECTOR)) restore()
      else if (target instanceof HTMLElement) last = target
    }
    // Focus moving into a frame's document blurs the window; the frame
    // element is `activeElement` only after that event, hence the delay.
    const onWindowBlur = () => window.setTimeout(restore, 0)
    document.addEventListener('focusin', onFocusIn, true)
    window.addEventListener('blur', onWindowBlur)
    return () => {
      document.removeEventListener('focusin', onFocusIn, true)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [active])
}

function HiddenPreviewFrame({ entry }: { entry: AgentPreview }) {
  const { key, workspace, target } = entry
  const [src, setSrc] = useState<string | null>(null)
  // A new agent open of the same listener keeps the frame; the effect reads the latest target.
  const targetRef = useRef(target)
  targetRef.current = target

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    let first = true
    let origin: string | null = null
    const store = usePreviewKeepAliveStore.getState
    const ensure = async () => {
      try {
        const info = await openPreview(workspace, targetRef.current)
        if (cancelled) return
        store().setAgentPreviewId(key, info.id)
        if (info.origin !== origin) {
          origin = info.origin
          setSrc(`${info.origin}${info.path}`)
        }
      } catch {
        // The page cannot be shown (file gone, listener refused): stop keeping it.
        if (!cancelled && first) store().forgetKey(key)
      }
      first = false
      if (!cancelled) timer = window.setTimeout(() => void ensure(), REENSURE_MS)
    }
    timer = window.setTimeout(() => void ensure(), START_DELAY_MS)
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [key, workspace])

  if (!src) return null
  return (
    <iframe
      title={`Background page of ${target.kind === 'url' ? target.url : target.path}`}
      src={src}
      aria-hidden="true"
      tabIndex={-1}
      // Same sandbox as the Preview tab: the page's own origin, no top navigation.
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
      data-preview-keep-alive={key}
      style={hiddenFrameStyle(target.device, target.orientation)}
    />
  )
}

export function PreviewKeepAlive() {
  return isDesktopShell() ? <DesktopPreviewKeepAlive /> : <WindowPreviewKeepAlive />
}

/** The desktop app: the shell loads the pages on its own server; this window does on a saved one. */
function DesktopPreviewKeepAlive() {
  // `useBackendStatusQuery`'s query, on the app's client by name: this is
  // mounted beside the router, outside its QueryClientProvider (and that
  // hook's module would pull the whole API client into the first bundle).
  const status = useQuery({ queryKey: queryKeys.backendStatus(), queryFn: getAppBackendStatus, staleTime: 10_000 }, queryClient)
  // Until the window knows its server, it frames nothing: a frame opened and
  // dropped a moment later would reload the agent's page for nothing.
  if (status.isPending) return null
  return isBuiltInServer(status.data) ? <ShellShownPages /> : <WindowPreviewKeepAlive />
}

/** Whether this window's document is in sight (not minimized, not on another Space). */
function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(() => !document.hidden)
  useEffect(() => {
    const update = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return visible
}

async function reportShownPages(previewIds: string[]): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('agent_pages_shown', { previewIds })
  } catch {
    // An older shell without the command: its own copies decide.
  }
}

/**
 * Tells the shell which agent pages this window's Preview tabs show while
 * it is in sight (none while hidden: a paused tab answers nothing), so the
 * shell keeps no second copy of them.
 */
function ShellShownPages() {
  const tabs = usePreviewKeepAliveStore((s) => s.tabs)
  const visible = useDocumentVisible()
  const shown = visible ? [...new Set(Object.values(tabs).flatMap((tab) => (tab.previewId ? [tab.previewId] : [])))].sort() : []
  const key = shown.join('\n')
  useEffect(() => {
    void reportShownPages(key ? key.split('\n') : [])
  }, [key])
  useEffect(() => () => void reportShownPages([]), [])
  return null
}

/** A browser, or a desktop window on a saved server: this window frames the agent's pages. */
function WindowPreviewKeepAlive() {
  const phone = useIsMobile()
  const usable = !phone && previewMode() !== 'unavailable'
  const agent = usePreviewKeepAliveStore((s) => s.agent)
  const tabs = usePreviewKeepAliveStore((s) => s.tabs)
  const hasEntries = Object.keys(agent).length > 0
  const holder = useKeepAliveLock(usable)
  useServerAgentPages(usable && holder)

  useEffect(() => {
    if (!hasEntries) return
    const timer = window.setInterval(() => usePreviewKeepAliveStore.getState().expire(), EXPIRE_CHECK_MS)
    return () => window.clearInterval(timer)
  }, [hasEntries])

  const hidden = holder && usable ? Object.values(agent).filter((entry) => !isShownInTab(tabs, entry)) : []
  useFocusGuard(hidden.length > 0)
  if (hidden.length === 0) return null
  return (
    <>
      {hidden.map((entry) => <HiddenPreviewFrame key={entry.key} entry={entry} />)}
    </>
  )
}
