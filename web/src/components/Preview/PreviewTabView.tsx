/**
 * PreviewTabView — a web page in the canvas: a local dev server in the
 * Preview tab, or a workspace .html file in a file tab of its own.
 *
 * Frames a preview listener (`/api/preview`) on its own loopback origin (or,
 * when the backend is on another device, the native relay's). The bar drives
 * the page through the inspector script (`preview-protocol.ts`); **Comment**
 * turns on the element picker, and picked elements collect numbered comments
 * that **Send to agent** puts into the composer.
 *
 * The bar is the kind's own: an address to go to for a server
 * (`PreviewToolbar`), the file tab's for a file (`FileBar`), which reloads
 * where it was read when its files change.
 *
 * It stays mounted while another canvas tab is active, so the page, its
 * state, and pending comments survive switching tabs.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, MessageSquare } from 'lucide-react'
import { useToastStore } from '@/stores/useToastStore'
import { type PreviewInfo, type PreviewTarget, addRecentPreviewUrl, openPreview, previewMode, previewTargetKey, recentPreviewUrls } from '@/api/preview'
import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { FileBar } from '../WorkspacePanel/FileBar'
import { statCodingWorkspaceFile } from '@/api/client'
import type { WorkspaceFileInfo } from '@/api/types'
import { Kbd } from '@/components/ui/kbd'
import { EmptyState } from '@/components/ui/empty-state'
import { openExternalUrl } from '@/lib/open-external'
import { cn } from '@/lib/utils'
import { usePlatform } from '@/hooks/use-platform'
import { useIsMobile } from '@/hooks/use-mobile'
import { WORKSPACE_TREE_STALE_MS, workspaceFileListQueryOptions } from '@/queries/workspace-files'
import { DEVICE_PRESETS, type DevicePreset, deviceLabel, devicePreset, fitScale, frameCaption, frameSize } from './devices'
import { chatMentionedPages } from './preview-mentions'
import { RECOVERY_IDLE, isCurrentRecovery, previewRecoveryMachine } from './preview-recovery-state'
import { type ComposerAnchor, PreviewCommentComposer, PreviewCommentList } from './PreviewComments'
import { ErrorsChip } from './ErrorsChip'
import { PreviewConsole } from './PreviewConsole'
import { PreviewPagePicker } from './PreviewPagePicker'
import { PreviewToolbar } from './PreviewToolbar'
import { useElementSize } from './use-element-size'
import type { DesignFeedback } from '@/lib/design-feedback'
import { useShortcut } from '@/lib/keyboard/hooks'
import { formatChord } from '@/lib/keyboard/chord'
import { frameKeymap, useFrameKeys } from '@/lib/keyboard/frames'
import { NEXT_DOCK_TAB_CHORD, PREV_DOCK_TAB_CHORD } from '@/lib/app-shortcuts'
import { useReturnedFeedbackStore } from '@/stores/useReturnedFeedbackStore'
import { usePreviewKeepAliveStore } from '@/stores/usePreviewKeepAliveStore'
import { type PreviewComment, buildDesignFeedback, commentsFromFeedback, consoleErrorsForChat, feedbackMatchesTarget, resolveSourceFile, restoreComments } from './preview-comments'
import {
  NO_PAGE,
  type PreviewPageEvent,
  answeredSince,
  inspectorMissing,
  isPageDown,
  judgedLoad,
  pageAnswers,
  pageLoading,
  previewPageMachine,
} from './preview-page-state'
import {
  type DockCommand,
  type ElementDescriptor,
  type InspectMode,
  type PreviewConsoleEntry,
  commandMessage,
  parsePageMessage,
} from './preview-protocol'

const MAX_CONSOLE_ENTRIES = 300
/** After ``load``, how long a page may take to report ``ready`` before the tools count as missing. */
const READY_GRACE_MS = 800
/** How long a page gets to answer after the app came back, before it is loaded afresh. Generous: a busy page must not lose its state. */
const RECOVER_GRACE_MS = 2500
/** The server may not be reachable the instant the app returns; one more try before saying so. */
const RECOVER_RETRY_MS = 1500
/** A coming back that has not settled by then is given up, so the next one can try. */
const RECOVER_DEADLINE_MS = 20_000
/** The loading bar gives up after this: a link that turned into a download never loads. */
const LOADING_CAP_MS = 20_000
/** Room under a framed page for the line that says its size. */
const FRAME_CAPTION_PX = 20
/** How long the size button says a Responsive page's size after the panel was resized. */
const RESIZE_CAPTION_MS = 1200
/** How long Undo stays on offer after comments were removed, as for a deleted session. */
const COMMENT_UNDO_MS = 10_000

export interface PreviewTabViewProps {
  workspace: string
  tabId: string
  target: PreviewTarget
  /** A file target's file, as it is on disk now. */
  file?: WorkspaceFileInfo
  /** Show the source of the page on screen (a file's Page / Source). */
  onShowSource?: (path: string) => void
  /** Grows when the tab is asked to show ``target`` again. */
  navKey: number
  /** Tells the dock which preview listener backs this tab. */
  onPreviewId?: (tabId: string, previewId: string) => void
  /** The page reported its ``<title>`` (empty when it has none). */
  onPageTitle?: (tabId: string, title: string, path: string) => void
  /** Hands the design comments to the composer as a design feedback chip. */
  onSendComments?: (feedback: DesignFeedback) => void
  /** Hands text (the console's errors) to the composer. */
  onSendText?: (text: string) => void
  /** An address on another origin, or a workspace file, was entered. */
  onOpenTarget?: (target: PreviewTarget) => void
  /** The tab is the one showing; background tabs ignore shortcuts. */
  active?: boolean
  /** Close this tab: Cmd/Ctrl+W pressed while focus was in the page. */
  onRequestClose?: (tabId: string) => void
}

const fileName = (path: string) => path.split('/').pop() || path

function originOf(url: string): string | null {
  try {
    return new URL(url.includes('://') ? url : `http://${url}`).origin
  } catch {
    return null
  }
}

/** What a page is made of: a change to any other file beside it leaves it as it is. */
const PAGE_ASSET = /\.(?:html?|css|m?js|json|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp4|webm|mp3|wav|csv|txt|xml|wasm)$/i

/** Latest mtime of an HTML file and the page files next to (and below) it. */
function siblingsSignature(files: { path: string; mtime: number }[] | undefined, path: string, mtime: number): number | null {
  if (!files) return null
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : ''
  let latest = mtime
  for (const file of files) {
    if (file.mtime > latest && file.path.startsWith(dir) && PAGE_ASSET.test(file.path)) latest = file.mtime
  }
  return latest
}

/** The workspace file behind a path of the files' listener; null for none yet. */
function servedFile(path: string): string | null {
  const rel = path.split(/[?#]/)[0].replace(/^\/+/, '')
  if (!rel) return path === '/' ? null : 'index.html'
  try {
    return decodeURIComponent(rel.endsWith('/') ? `${rel}index.html` : rel)
  } catch {
    return rel
  }
}

/** Alt+C / ⌥C: toggle Comment picking, whether focus is in the dock or the page. */
const DESIGN_CHORD = { key: 'C', code: 'KeyC', alt: true } as const
/** Chords the page forwards besides the app's own: Comment and ⌃Tab between tabs. */
const PAGE_EXTRA_CHORDS = [DESIGN_CHORD, NEXT_DOCK_TAB_CHORD, PREV_DOCK_TAB_CHORD]

export function PreviewTabView({ workspace, tabId, target, file, onShowSource, navKey, onPreviewId, onPageTitle, onSendComments, onSendText, onOpenTarget, active = true, onRequestClose }: PreviewTabViewProps) {
  const reach = previewMode()
  const available = reach !== 'unavailable'
  const { os } = usePlatform()
  const phone = useIsMobile()
  const designShortcut = formatChord(DESIGN_CHORD, os)
  const [info, setInfo] = useState<PreviewInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  // What was typed in the address bar cannot be shown: nothing to retry, editing clears it.
  const [addressError, setAddressError] = useState<string | null>(null)
  const [src, setSrc] = useState<string | null>(null)
  const [frameKey, setFrameKey] = useState(0)
  const [path, setPath] = useState('/')
  // The page in the frame (``preview-page-state``): whether its script
  // answers and whether a page is on its way. It sits in a ref so a message
  // handler or the coming-back check reads it as it is now; ``pageView``
  // mirrors it for drawing.
  const framePage = useRef(NO_PAGE)
  const [pageView, setPageView] = useState(NO_PAGE)
  const movePage = useCallback((event: PreviewPageEvent) => {
    framePage.current = previewPageMachine.transition(framePage.current, event)
    setPageView(framePage.current)
  }, [])
  const ready = pageAnswers(pageView)
  const pageDown = isPageDown(pageView)
  const scriptMissing = inspectorMissing(pageView)
  const loading = pageLoading(pageView)
  const judging = judgedLoad(pageView)
  // A new frame element (on ``url``, or the same address): it loads afresh.
  const newFrame = useCallback((url?: string) => {
    if (url !== undefined) setSrc(url)
    setFrameKey((k) => k + 1)
    movePage({ type: 'frameStarted' })
  }, [movePage])
  const [mode, setMode] = useState<InspectMode>('browse')
  const [deviceId, setDeviceId] = useState<DevicePreset['id']>('responsive')
  const [rotated, setRotated] = useState(false)
  const [consoleEntries, setConsoleEntries] = useState<PreviewConsoleEntry[]>([])
  const [consoleOpen, setConsoleOpen] = useState(false)
  // The page scrolled down: a phone's bar shrinks to one line until it scrolls up or is tapped.
  const [slim, setSlim] = useState(false)
  const [comments, setComments] = useState<PreviewComment[]>([])
  const [draft, setDraft] = useState<{ element: ElementDescriptor; anchor: ComposerAnchor } | null>(null)
  // Latest Comment toggle, for the shortcut listeners below.
  const toggleDesignRef = useRef<() => void>(() => {})
  const activeRef = useRef(active)
  activeRef.current = active
  // Workspace-relative file paths, to place React 19 sources (``/src/…``).
  const filePathsRef = useRef<string[]>([])
  const frameRef = useRef<HTMLIFrameElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  // The document that last reported ``ready``; a new one starts the console afresh.
  const docRef = useRef<string | null>(null)
  const osRef = useRef(os)
  osRef.current = os
  const stageRef = useRef<HTMLDivElement>(null)
  const frameBoxRef = useRef<HTMLDivElement>(null)
  const nextCommentRef = useRef(1)
  const stage = useElementSize(stageRef)

  const preset = devicePreset(deviceId)
  const size = frameSize(preset, rotated)
  const scale = fitScale(size, { width: stage.width - 16, height: stage.height - 16 - FRAME_CAPTION_PX })
  const scaleRef = useRef(scale)
  scaleRef.current = scale
  // In Responsive the page is as wide as the panel: the size button says its size for a moment while that changes.
  const [resized, setResized] = useState(false)
  const measuredRef = useRef(false)
  useEffect(() => {
    if (stage.width <= 0 || stage.height <= 0) return
    // The first measurement is not a resize.
    if (!measuredRef.current) {
      measuredRef.current = true
      return
    }
    setResized(true)
    const timer = window.setTimeout(() => setResized(false), RESIZE_CAPTION_MS)
    return () => window.clearTimeout(timer)
  }, [stage.width, stage.height])
  const modeRef = useRef(mode)
  modeRef.current = mode
  const commentsRef = useRef(comments)
  commentsRef.current = comments
  // Callers pass fresh closures; loading must only follow the target itself.
  const targetRef = useRef(target)
  targetRef.current = target
  const onPreviewIdRef = useRef(onPreviewId)
  onPreviewIdRef.current = onPreviewId
  const onPageTitleRef = useRef(onPageTitle)
  onPageTitleRef.current = onPageTitle
  const onRequestCloseRef = useRef(onRequestClose)
  onRequestCloseRef.current = onRequestClose
  // The origin the frame was last loaded from: a relay that restarted on
  // another port (the app was suspended) needs a fresh load, not a message.
  const frameOriginRef = useRef<string | null>(null)
  const pathRef = useRef(path)
  pathRef.current = path
  const frameKeyRef = useRef(frameKey)
  frameKeyRef.current = frameKey
  // One coming back at a time (preview-recovery-state), given up at its deadline.
  const previewRecovery = useRef(RECOVERY_IDLE)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const targetKey = `${previewTargetKey(target)}|${target.kind === 'url' ? target.url : target.path}`

  // A server whose agent shares this page needs no hidden copy of it meanwhile.
  const shownToken = useId()
  const shownId = info?.id
  useEffect(() => {
    if (!shownId) return
    const { setShown } = usePreviewKeepAliveStore.getState()
    setShown(shownToken, shownId)
    return () => setShown(shownToken, null)
  }, [shownToken, shownId])

  const post = useCallback((command: DockCommand) => {
    if (!info) return
    frameRef.current?.contentWindow?.postMessage(commandMessage(command), info.origin)
  }, [info])

  // Loading the target, Refresh and coming back each ensure the listener.
  // Only the newest ask may land: an older one that answers last (a slow
  // start for the target the tab had before) would put that page back.
  const listenerAsks = useRef(0)
  /** The listener for the tab's target; null when a newer ask went out meanwhile, failed or not. */
  const ensureListener = useCallback(async (): Promise<PreviewInfo | null> => {
    const asked = ++listenerAsks.current
    try {
      const next = await openPreview(workspace, targetRef.current)
      return asked === listenerAsks.current ? next : null
    } catch (err) {
      if (asked !== listenerAsks.current) return null
      throw err
    }
  }, [workspace])

  // Start (or reuse) the listener; a later request for the same tab navigates it.
  const load = useCallback(async (navigate: boolean) => {
    setError(null)
    try {
      const next = await ensureListener()
      if (!next) return
      setInfo(next)
      onPreviewIdRef.current?.(tabId, next.id)
      const url = `${next.origin}${next.path}`
      if (navigate && pageAnswers(framePage.current) && frameOriginRef.current === next.origin) {
        frameRef.current?.contentWindow?.postMessage(commandMessage({ type: 'navigate', path: next.path }), next.origin)
      } else {
        frameOriginRef.current = next.origin
        setPath(next.path)
        newFrame(url)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [ensureListener, tabId, newFrame])

  const loadedNavKeyRef = useRef<number | null>(null)
  useEffect(() => {
    if (!available) return
    const navigate = loadedNavKeyRef.current !== null
    loadedNavKeyRef.current = navKey
    void load(navigate)
    // targetKey: a new target for this tab (read through targetRef) reloads it.
  }, [available, load, navKey, targetKey])

  // ── Page messages ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!info) return
    const origin = info.origin
    const onMessage = (event: MessageEvent) => {
      const message = parsePageMessage(event, origin, frameRef.current?.contentWindow)
      if (!message) return
      switch (message.type) {
        case 'ready': {
          movePage({ type: 'ready', down: message.status === 'down', at: performance.now() })
          setSlim(false)
          setPath(message.path)
          // The server's "nothing running" page is not the page's own name.
          if (message.status !== 'down') onPageTitleRef.current?.(tabId, message.title, message.path)
          if (message.doc && message.doc !== docRef.current) {
            // A new page, as in a browser's console without "Preserve log".
            if (docRef.current !== null) setConsoleEntries([])
            docRef.current = message.doc
          }
          const win = frameRef.current?.contentWindow
          win?.postMessage(commandMessage({ type: 'set-mode', mode: modeRef.current }), origin)
          win?.postMessage(commandMessage({ type: 'pins', pins: commentsRef.current.map((c) => ({ n: c.n, selector: c.element.selector })) }), origin)
          win?.postMessage(commandMessage({ type: 'keymap', keymap: frameKeymap(osRef.current, PAGE_EXTRA_CHORDS) }), origin)
          break
        }
        case 'location':
          setPath(message.path)
          if (!isPageDown(framePage.current)) onPageTitleRef.current?.(tabId, message.title, message.path)
          break
        case 'leaving':
          movePage({ type: 'leaving' })
          break
        case 'scroll':
          setSlim(message.dir === 'down')
          break
        case 'select': {
          if (modeRef.current !== 'inspect') break
          const stageBox = stageRef.current?.getBoundingClientRect()
          const frameBox = frameBoxRef.current?.getBoundingClientRect()
          const s = scaleRef.current
          const rect = message.element.rect
          const left = (frameBox?.left ?? 0) - (stageBox?.left ?? 0) + rect.x * s
          const top = (frameBox?.top ?? 0) - (stageBox?.top ?? 0) + (rect.y + rect.height) * s + 6
          const source = message.element.source
          const file = source?.file ? resolveSourceFile(source.file, workspace, filePathsRef.current) : null
          const element = file && source ? { ...message.element, source: { ...source, file } } : message.element
          setDraft({ element, anchor: { top, left } })
          break
        }
        case 'console':
          setConsoleEntries((prev) => [...prev, ...message.entries].slice(-MAX_CONSOLE_ENTRIES))
          break
        case 'mode':
          setMode(message.mode)
          if (message.mode === 'browse') setDraft(null)
          break
        case 'shortcut':
          if (!activeRef.current) break
          if (message.name === 'close-tab') onRequestCloseRef.current?.(tabId)
          else toggleDesignRef.current()
          break
        case 'relay-error':
          // The relay's page, in place of the previewed one. Say why here;
          // Retry (or the app coming back) opens the preview again.
          movePage({ type: 'relayError' })
          setError(message.message)
          break
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [info, workspace, tabId, movePage])

  // ── Coming back ──────────────────────────────────────────────────────────
  // While the app was in the background (a phone suspends it, a laptop
  // sleeps) the listener may have closed for being idle and the relay may
  // have lost its port. Ensure both again. A page that still answers is left
  // as it is, with its form input and scroll position; its own connections
  // (hot reload, the agent's poll) reconnect through the listener. Only a
  // frame on a stale address, or one that no longer answers, loads afresh.
  const recover = useCallback(async () => {
    if (frameOriginRef.current === null || !previewRecoveryMachine.can(previewRecovery.current, { type: 'begin' })) return
    previewRecovery.current = previewRecoveryMachine.transition(previewRecovery.current, { type: 'begin' })
    const attempt = previewRecovery.current.kind === 'recovering' ? previewRecovery.current.attempt : 0
    const deadline = window.setTimeout(() => {
      previewRecovery.current = previewRecoveryMachine.transition(previewRecovery.current, { type: 'expired', attempt })
    }, RECOVER_DEADLINE_MS)
    /** Still mounted, and this try was not given up meanwhile. */
    const live = () => mountedRef.current && isCurrentRecovery(previewRecovery.current, attempt)
    const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))
    const loadAfresh = (origin: string) => {
      frameOriginRef.current = origin
      newFrame(`${origin}${pathRef.current}`)
    }
    try {
      let next: PreviewInfo | null
      try {
        next = await ensureListener()
      } catch {
        await wait(RECOVER_RETRY_MS)
        if (!live()) return
        next = await ensureListener()
      }
      if (!live() || !next) return
      setInfo(next)
      onPreviewIdRef.current?.(tabId, next.id)
      setError(null)
      if (next.origin !== frameOriginRef.current || framePage.current.kind === 'relayError') {
        loadAfresh(next.origin)
        return
      }
      // A page that never answered (no preview script) cannot be judged.
      if (!pageAnswers(framePage.current)) return
      const shown = frameKeyRef.current
      const askedAt = performance.now()
      frameRef.current?.contentWindow?.postMessage(commandMessage({ type: 'hello' }), next.origin)
      await wait(RECOVER_GRACE_MS)
      // Not when the person reloaded or navigated the frame meanwhile.
      if (!live() || frameKeyRef.current !== shown || frameOriginRef.current !== next.origin) return
      if (!answeredSince(framePage.current, askedAt)) loadAfresh(next.origin)
    } catch (err) {
      if (live()) setError(err instanceof Error ? err.message : String(err))
    } finally {
      window.clearTimeout(deadline)
      previewRecovery.current = previewRecoveryMachine.transition(previewRecovery.current, { type: 'finished', attempt })
    }
  }, [ensureListener, tabId, newFrame])

  useEffect(() => {
    if (!available) return
    const onVisible = () => {
      if (document.visibilityState === 'visible') void recover()
    }
    const onOnline = () => void recover()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onOnline)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onOnline)
    }
  }, [available, recover])
  // The loading bar gives up at its cap (a link that turned into a download never loads).
  useEffect(() => {
    if (!loading) return
    const timer = window.setTimeout(() => movePage({ type: 'loadCapped' }), LOADING_CAP_MS)
    return () => window.clearTimeout(timer)
  }, [loading, movePage])
  // A loaded page has a grace period to answer ``hello`` before it counts as
  // having no script. Keyed to the load it judges: a newer load, or an
  // answer, ends this one's timer.
  useEffect(() => {
    if (judging === null) return
    const timer = window.setTimeout(() => movePage({ type: 'noAnswer', loadedAt: judging }), READY_GRACE_MS)
    return () => window.clearTimeout(timer)
  }, [judging, movePage])

  // Feedback taken back out of the composer returns to this tab's list.
  const returned = useReturnedFeedbackStore((s) => s.items)
  useEffect(() => {
    if (!returned.length) return
    const taken = useReturnedFeedbackStore.getState().take((item) => item.workspace === workspace && feedbackMatchesTarget(item.feedback, targetRef.current))
    if (!taken.length) return
    const back = taken.flatMap((item) => commentsFromFeedback(item.feedback)).map((c) => {
      const n = nextCommentRef.current++
      return { id: `c${n}`, n, element: c.element, text: c.text }
    })
    setComments((prev) => [...prev, ...back])
  }, [returned, workspace, targetKey])

  // Alt+C toggles picking while this tab shows (not while typing in a field);
  // the page forwards it when focused.
  useShortcut(DESIGN_CHORD, () => { toggleDesignRef.current() }, { enabled: active && available })
  // Esc stops picking from anywhere in this tab (the page handles its own Esc).
  useShortcut({ key: 'Escape' }, () => { setMode('browse') }, { enabled: active && mode === 'inspect' && !draft, within: () => rootRef.current })
  // Keys the page forwards (per the keymap sent on `ready`) replay here.
  useFrameKeys(frameRef, { origin: info?.origin ?? null, enabled: Boolean(info) })

  useEffect(() => {
    post({ type: 'set-mode', mode })
  }, [mode, post])

  useEffect(() => {
    post({ type: 'pins', pins: comments.map((c) => ({ n: c.n, selector: c.element.selector })) })
  }, [comments, post])

  const onFrameLoad = () => {
    // A page with the inspector answers ``hello`` with ``ready`` (its first
    // ``ready`` came before ``load``); the grace effect above judges it.
    movePage({ type: 'frameLoaded', at: performance.now() })
    post({ type: 'hello' })
  }

  // ── Live reload for workspace files ──────────────────────────────────────
  const files = useQuery({
    ...workspaceFileListQueryOptions(workspace),
    // File previews reload on changes; every preview resolves sources with it.
    enabled: available,
    staleTime: WORKSPACE_TREE_STALE_MS,
  })
  filePathsRef.current = useMemo(() => files.data?.files.map((f) => f.path) ?? [], [files.data?.files])
  const signature = useMemo(
    () => (target.kind === 'file' ? siblingsSignature(files.data?.files, target.path, file?.mtime ?? 0) : null),
    [files.data?.files, target, file?.mtime],
  )
  const lastSignatureRef = useRef<number | null>(null)
  useEffect(() => {
    if (signature === null) return
    const previous = lastSignatureRef.current
    lastSignatureRef.current = signature
    if (previous === null || previous === signature) return
    const timer = window.setTimeout(() => {
      if (pageAnswers(framePage.current)) post({ type: 'reload' })
      else newFrame()
    }, 300)
    return () => window.clearTimeout(timer)
  }, [signature, post, newFrame])

  // ── Toolbar actions ──────────────────────────────────────────────────────
  // The file on screen: a link may have led to another page of the workspace.
  const pagePath = target.kind === 'file' ? servedFile(path) ?? target.path : null
  const targetOrigin = target.kind === 'url' ? info?.target ?? originOf(target.url) : null
  const displayUrl = target.kind === 'url' ? `${targetOrigin ?? ''}${path}` : path
  const pageUrl = target.kind === 'url' ? `${targetOrigin ?? ''}${path}` : info ? `${info.origin}${path}` : null

  const navigateTo = (nextPath: string) => {
    if (pageAnswers(framePage.current)) post({ type: 'navigate', path: nextPath })
    else if (info) newFrame(`${info.origin}${nextPath}`)
  }

  /**
   * A workspace file typed in the address bar opens in a tab of its own, once
   * the server confirms it is a file. A full path that is not one is still
   * a path on the dev server.
   */
  const openWorkspaceFile = async (path: string, fallback?: string) => {
    const found = await statCodingWorkspaceFile(workspace, path).catch(() => null)
    if (found) onOpenTarget?.({ kind: 'file', path: found.path })
    else if (fallback) navigateTo(fallback)
    else {
      const host = targetOrigin ? targetOrigin.replace(/^[a-z]+:\/\//i, '') : null
      setAddressError(`'${path}' is not a file in the workspace.${host ? ` Start with / for a page on ${host}.` : ''}`)
    }
  }

  const submitUrl = (raw: string) => {
    setAddressError(null)
    void import('./preview-address').then(({ parseAddress, siteUnavailableMessage }) => {
      const input = parseAddress(raw, workspace)
      if (!input) return
      switch (input.kind) {
      case 'page':
        navigateTo(input.path)
        // A page typed on the tab's own server is an address to offer again.
        if (target.kind === 'url' && targetOrigin) addRecentPreviewUrl(workspace, `${targetOrigin}${input.path}`)
        return
      case 'invalid':
        setAddressError(input.message)
        return
      case 'site':
        // Local only: a public site is not shown here.
        setAddressError(siteUnavailableMessage(input.url))
        return
      case 'file':
        void openWorkspaceFile(input.path, input.fallback)
        return
      case 'url':
        try {
          const u = new URL(input.url.includes('://') ? input.url : `http://${input.url}`)
          if (target.kind === 'url' && u.origin === targetOrigin) {
            navigateTo(`${u.pathname}${u.search}${u.hash}`)
            addRecentPreviewUrl(workspace, u.href)
          } else onOpenTarget?.({ kind: 'url', url: input.url })
        } catch {
          setAddressError(`Invalid URL: ${input.url}`)
        }
      }
    })
  }

  const reload = async () => {
    // Re-ensure first: an idle listener may have been closed.
    try {
      const next = await ensureListener()
      if (!next) return
      setInfo(next)
      if (pageAnswers(framePage.current) && next.origin === info?.origin) post({ type: 'reload' })
      else {
        frameOriginRef.current = next.origin
        newFrame(`${next.origin}${path}`)
      }
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const addComment = (text: string) => {
    if (!draft || !text) return
    const n = nextCommentRef.current++
    setComments((prev) => [...prev, { id: `c${n}`, n, element: draft.element, text }])
    setDraft(null)
  }

  // Removing comments answers with Undo rather than asking first.
  const offerUndo = (title: string, removed: PreviewComment[]) => {
    useToastStore.getState().push({
      tone: 'info',
      title,
      action: {
        label: 'Undo',
        onAction: () => {
          const next = restoreComments(commentsRef.current, removed)
          nextCommentRef.current = Math.max(...next.map((c) => c.n)) + 1
          setComments(next)
        },
      },
    }, COMMENT_UNDO_MS)
  }

  const removeComment = (id: string) => {
    const removed = comments.find((c) => c.id === id)
    if (!removed) return
    setComments((prev) => prev.filter((c) => c.id !== id))
    offerUndo(`Removed comment ${removed.n}`, [removed])
  }

  const clearComments = () => {
    const removed = comments
    setComments([])
    nextCommentRef.current = 1
    offerUndo(`Cleared ${removed.length} ${removed.length === 1 ? 'comment' : 'comments'}`, removed)
  }

  const sendComments = () => {
    if (!comments.length) return
    const device = deviceLabel(preset, size, { width: stage.width, height: stage.height })
    onSendComments?.(buildDesignFeedback({
      comments,
      workspace,
      origin: target.kind === 'url' ? targetOrigin : null,
      filePath: pagePath,
      device,
    }))
    setComments([])
    nextCommentRef.current = 1
    setMode('browse')
    setDraft(null)
  }

  const errorCount = consoleEntries.filter((e) => e.level === 'error').length
  const designDisabled = !ready || pageDown
  const targetHost = targetOrigin ? targetOrigin.replace(/^[a-z]+:\/\//i, '') : null
  const downTitle = `Nothing is running on ${targetHost ?? 'this address'} yet`
  const consoleLabel = errorCount ? `Console (${errorCount} ${errorCount === 1 ? 'error' : 'errors'})` : 'Console'
  const designLabel = designDisabled
    ? 'Comment (unavailable on this page)'
    : phone
      ? mode === 'inspect' ? 'Stop commenting' : 'Comment on an element'
      : mode === 'inspect' ? `Stop commenting (Esc or ${designShortcut})` : `Comment on an element (${designShortcut})`
  // While picking, a click no longer follows a link: say so, with the way out.
  const commentingLine = mode === 'inspect' && (
    <div role="status" className={cn('flex min-h-8 shrink-0 items-center gap-2 border-(--color-border-subtle) bg-(--bg-key) px-3 py-1 text-xs text-(--color-text)', phone ? 'order-last border-t' : 'border-b')}>
      <p className="min-w-0 flex-1 truncate">{phone ? 'Tap an element to comment' : 'Click an element to comment'}</p>
      {!phone && <span aria-hidden="true" className="contents"><Kbd tone="card">Esc</Kbd></span>}
      <Button type="button" size="xs" variant="secondary" className="shrink-0 pointer-coarse:h-9" onClick={() => setMode('browse')}>
        Done
      </Button>
    </div>
  )
  const openLabel = reach === 'relay' ? 'Open in your browser (not available from this device)' : 'Open in your browser'
  const openDisabled = !pageUrl || reach === 'relay'
  // Back and Forward need the page's own script; say which thing is missing.
  const navReason = (dir: 'back' | 'forward') => pageDown
    ? `Can't go ${dir}: ${downTitle.charAt(0).toLowerCase()}${downTitle.slice(1)}`
    : scriptMissing
      ? `Can't go ${dir} on this page: it did not load the OpenAgentd page script`
      : `Can't go ${dir} yet: the page is still loading`
  const errorsChip = errorCount > 0 && <ErrorsChip count={errorCount} onOpen={() => setConsoleOpen(true)} />
  // A link in a file's page opens in the same tab: the way back to the file.
  const backFromPage = target.kind === 'file' && pagePath !== target.path && (
    <IconButton label="Back" className={phone ? 'size-11! rounded-full!' : undefined} disabled={!ready} onClick={() => post({ type: 'history', dir: -1 })}>
      <ArrowLeft aria-hidden="true" />
    </IconButton>
  )
  toggleDesignRef.current = () => {
    if (designDisabled) return
    setMode((m) => (m === 'inspect' ? 'browse' : 'inspect'))
  }

  if (!available) {
    return (
      <EmptyState
        title="The Preview tab isn't available here"
        body="The Preview tab runs next to the OpenAgentd server. Open it in the OpenAgentd app, or in a browser on the computer that runs the server."
      />
    )
  }

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col overflow-clip">
      {/* A phone's bar is last on screen (order-last); the line sits just above it. */}
      {phone && commentingLine}
      {/* A phone puts the bar at the bottom, in thumb reach, as Safari does (mockup J7). */}
      {pagePath !== null ? <>
        <FileBar
          workspace={workspace}
          file={{ ...(file ?? { size: 0, mtime: 0, mime: 'text/html' }), ...(pagePath === file?.path ? {} : { size: 0 }), path: pagePath, name: fileName(pagePath) }}
          mobile={phone}
          view={{ value: 'rendered', rendered: 'Page', onChange: (view) => { if (view === 'source') onShowSource?.(pagePath) } }}
          leading={!phone && backFromPage}
          // A phone has these at the foot of the page, in thumb reach.
          status={!phone && errorsChip}
          comment={!phone && (
            <Button type="button" variant={mode === 'inspect' ? 'secondary' : 'quiet'} size="xs" className="pointer-coarse:h-9" aria-label={designLabel} title={designLabel} aria-pressed={mode === 'inspect'} disabled={designDisabled} onClick={() => toggleDesignRef.current()}>
              <MessageSquare aria-hidden="true" />
              Comment
            </Button>
          )}
          menuItems={[
            ...DEVICE_PRESETS.map((p) => ({ id: p.id, label: p.label, detail: p.width ? `${p.width} × ${p.height}` : undefined, role: 'radio' as const, checked: deviceId === p.id, run: () => setDeviceId(p.id) })),
            { id: 'open-external', label: openLabel, separatorBefore: true, disabled: openDisabled, run: () => { if (pageUrl) void openExternalUrl(pageUrl) } },
          ]}
          onRefresh={() => void reload()}
        />
        {phone && (
          <div data-page-tools="" className="order-last flex min-h-11 shrink-0 items-center justify-center gap-2 border-t border-(--color-border-subtle) bg-(--bg-page) px-2 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom))]">
            {backFromPage}
            <Button type="button" variant="quiet" aria-label={designLabel} aria-pressed={mode === 'inspect'} disabled={designDisabled} onClick={() => toggleDesignRef.current()} className={cn('h-11! gap-2 rounded-full! px-4 [&_svg]:size-5!', mode === 'inspect' && 'bg-(--bg-key) text-(--color-text)')}>
              <MessageSquare aria-hidden="true" />
              Comment
            </Button>
            {errorsChip}
          </div>
        )}
      </> : <PreviewToolbar
        phone={phone}
        url={displayUrl}
        loading={loading && !pageDown}
        canNavigate={ready && !pageDown}
        navReason={navReason}
        onHistory={(dir) => post({ type: 'history', dir })}
        onReload={() => void reload()}
        errorCount={errorCount}
        onShowErrors={() => setConsoleOpen(true)}
        recent={() => recentPreviewUrls(workspace)}
        mentioned={() => chatMentionedPages(workspace)}
        onSubmit={submitUrl}
        onEdit={() => setAddressError(null)}
        deviceId={deviceId}
        onDevice={setDeviceId}
        fixedSize={Boolean(size)}
        // A phone's panel resizes with its keyboard, not to try a width: no caption there.
        resizingCaption={!phone && !size && resized ? frameCaption(stage, 1) : null}
        rotated={rotated}
        onRotate={() => setRotated((r) => !r)}
        commentLabel={designLabel}
        commentDisabled={designDisabled}
        commenting={mode === 'inspect'}
        onComment={() => toggleDesignRef.current()}
        consoleOpen={consoleOpen}
        consoleLabel={consoleLabel}
        onToggleConsole={() => setConsoleOpen((o) => !o)}
        openLabel={openLabel}
        openDisabled={openDisabled}
        openDisabledReason={reach === 'relay' ? undefined : 'No page loaded yet'}
        onOpen={() => pageUrl && void openExternalUrl(pageUrl)}
        slim={slim && mode !== 'inspect' && !consoleOpen}
        onExpand={() => setSlim(false)}
      />}
      {!phone && commentingLine}
      {(error || addressError || scriptMissing) && (
        <div role={error || addressError ? 'alert' : 'status'} className={cn('flex shrink-0 items-center gap-2 border-b px-3 py-2 text-meta', error || addressError ? 'border-(--color-error)/25 bg-(--color-error-subtle) text-(--color-error)' : 'border-(--color-border-subtle) bg-(--bg-key) text-(--color-text-muted)')}>
          <p className="min-w-0 flex-1 break-words">
            {addressError ?? error ?? 'Comment tools and the console are unavailable on this page: it did not load the OpenAgentd page script (a strict Content-Security-Policy can block it).'}
          </p>
          {error && !addressError && (
            <Button type="button" size="xs" variant="secondary" onClick={() => void reload()}>
              Retry
            </Button>
          )}
        </div>
      )}
      {/* overflow-clip, not hidden: the page's scrollIntoView and a focus
          inside the frame cannot scroll these boxes, so the frame never
          drifts off the screen. */}
      <div ref={stageRef} className="relative min-h-0 flex-1 overflow-clip bg-(--bg-sidebar)">
        <div className={cn('flex h-full w-full overflow-clip', size ? 'flex-col items-center justify-start p-2' : 'justify-center')}>
          <div
            ref={frameBoxRef}
            // White, a browser's default page, behind pages that set no background.
            className={cn('relative shrink-0 overflow-clip bg-white', size ? 'rounded-control border border-(--color-border-subtle) shadow-sm' : 'h-full w-full')}
            style={size ? { width: size.width * scale, height: size.height * scale } : undefined}
          >
            {src && !(pageDown && !active) && (
              <iframe
                key={frameKey}
                ref={frameRef}
                title={`Preview page of ${target.kind === 'url' ? target.url : target.path}`}
                src={src}
                onLoad={onFrameLoad}
                // Own origin (allow-same-origin keeps the page's storage);
                // no top navigation, so the page cannot replace the app.
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
                className="block border-0 bg-white"
                style={size ? { width: size.width, height: size.height, transform: `scale(${scale})`, transformOrigin: '0 0' } : { width: '100%', height: '100%' }}
              />
            )}
          </div>
          {size && (
            <p data-frame-caption="" className="flex shrink-0 items-end font-mono text-meta text-(--color-text-muted)" style={{ height: FRAME_CAPTION_PX }}>
              {frameCaption(size, scale)}
            </p>
          )}
        </div>
        {(pageDown || (error && !ready)) && (
          // The proxy's own page keeps retrying underneath (unloaded while the tab is out of sight); this says the same in the app's colours, with pages to open instead.
          <PreviewPagePicker downHost={pageDown ? targetHost : null} onAskAgent={pageDown && onSendText ? () => onSendText(`Start the dev server for ${targetHost ?? displayUrl} and open it in the Preview tab.`) : undefined}
            workspace={workspace}
            current={displayUrl}
            title={pageDown ? downTitle : "This page couldn't be opened"}
            body={pageDown ? 'Start the dev server; this tab retries every 2 seconds.' : 'Check the address, or open another page.'}
            onPick={submitUrl}
          />
        )}
        {draft && (
          <PreviewCommentComposer
            key={`${draft.element.selector}-${draft.anchor.top}-${draft.anchor.left}`}
            element={draft.element}
            anchor={draft.anchor}
            bounds={stage}
            onAdd={addComment}
            onCancel={() => setDraft(null)}
          />
        )}
      </div>
      {consoleOpen && (
        <PreviewConsole
          entries={consoleEntries}
          onSend={onSendText && (() => onSendText(consoleErrorsForChat(consoleEntries.filter((e) => e.level === 'error').map((e) => e.message), target.kind === 'file' ? path.replace(/^\//, '') : displayUrl)))}
          onClear={() => setConsoleEntries([])}
          onClose={() => setConsoleOpen(false)}
        />
      )}
      {comments.length > 0 && (
        <PreviewCommentList
          comments={comments}
          phone={phone}
          onRemove={removeComment}
          onEdit={(id, text) => setComments((prev) => prev.map((c) => (c.id === id ? { ...c, text } : c)))}
          onClear={clearComments}
          onSend={sendComments}
          onShow={(n) => post({ type: 'show-pin', n })}
        />
      )}
    </div>
  )
}
