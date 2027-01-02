/**
 * PreviewKeepAlive — frames the agent's preview pages out of sight.
 *
 * The `preview` tool drives a page through its injected script, which runs
 * only while something loads the page. The agent's pages are its own: a
 * Preview tab on the same address has another one. This component, mounted
 * once at the app root, keeps one hidden frame for each page the server
 * lists as the agent's (`listAgentPages`, re-read on `preview_agent_pages`
 * and every minute), whether or not its session is on screen.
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
 * With several windows, only the one holding a Web Lock frames the pages, so
 * one page polls a listener; a window in front takes it from one out of
 * sight (`keep-alive-lock`).
 *
 * In the desktop app on its own server none of this runs: the shell loads
 * the agent's pages in windows macOS never pauses
 * (`desktop/src-tauri/src/agent_pages.rs`), while an app window here is
 * paused whenever it is minimized or on another Space.
 *
 * A server from before the agent had its own pages lists one the Preview tab
 * may show too (`shared`): that tab's page answers the agent there, so it
 * gets no second copy.
 */
import { useEffect, useState } from 'react'
import { apiBaseUrl } from '@/api/base-url'
import { type AgentPage, listAgentPages, previewMode } from '@/api/preview'
import { useIsMobile } from '@/hooks/use-mobile'
import { useQuery } from '@tanstack/react-query'
import { getAppBackendStatus, isBuiltInServer } from '@/lib/app-backend'
import { isDesktopShell } from '@/lib/desktop-shell'
import { queryClient } from '@/lib/query-client'
import { queryKeys } from '@/queries/keys'
import { usePreviewKeepAliveStore } from '@/stores/usePreviewKeepAliveStore'
import { agentFrameSize } from './devices'
import { holdKeepAliveLock } from './keep-alive-lock'

/** How often the server's agent pages are re-read: an unused page lapses there, and a relay may have moved. */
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

/** The server's agent pages, kept up to date while `active` (none otherwise). */
function useServerAgentPages(active: boolean): AgentPage[] {
  const version = usePreviewKeepAliveStore((s) => s.serverPagesVersion)
  const [pages, setPages] = useState<AgentPage[]>([])
  useEffect(() => {
    if (!active) return
    let cancelled = false
    const sync = () =>
      void listAgentPages()
        .then((next) => {
          if (!cancelled) setPages(next)
        })
        .catch(() => {})
    sync()
    const timer = window.setInterval(sync, SERVER_PAGES_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [active, version])
  return active ? pages : []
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

function HiddenPreviewFrame({ page }: { page: AgentPage }) {
  const { target } = page
  // Only the first address: the agent's later opens move the loaded page themselves.
  const [src] = useState(page.src)
  return (
    <iframe
      title={`Background page of ${target.kind === 'url' ? target.url : target.path}`}
      src={src}
      aria-hidden="true"
      tabIndex={-1}
      // Same sandbox as the Preview tab: the page's own origin, no top navigation.
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
      data-preview-keep-alive={page.previewId}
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
  return isBuiltInServer(status.data) ? null : <WindowPreviewKeepAlive />
}

/** A browser, or a desktop window on a saved server: this window frames the agent's pages. */
function WindowPreviewKeepAlive() {
  const phone = useIsMobile()
  const usable = !phone && previewMode() !== 'unavailable'
  const holder = useKeepAliveLock(usable)
  const pages = useServerAgentPages(usable && holder)
  const shown = usePreviewKeepAliveStore((s) => s.shown)
  const hidden = pages.filter((page) => !page.shared || !Object.values(shown).includes(page.previewId))
  // On before the first frame is: a page can take the focus as it is added.
  useFocusGuard(usable && holder)
  // A page that stopped answering, or whose listener moved (the relay restarted), is a new frame.
  return hidden.map((page) => <HiddenPreviewFrame key={`${page.previewId}|${new URL(page.src).origin}|${page.load}`} page={page} />)
}
