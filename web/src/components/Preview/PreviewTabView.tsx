// size-ceiling: 1000 — split the toolbar from the frame and its messages
/**
 * PreviewTabView — the review dock's built-in web preview.
 *
 * Frames a preview listener (`/api/preview`): a local dev server or a
 * workspace HTML file on its own loopback origin (or, when the backend is on
 * another device, the native relay's loopback origin). The toolbar drives the
 * page through the inspector script (`preview-protocol.ts`); **Comment**
 * turns on the element picker, and picked elements collect numbered
 * comments that **Send to agent** puts into the composer.
 *
 * The tab stays mounted while another dock tab is active, so the page, its
 * state, and pending comments survive switching tabs.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  MoreHorizontal,
  MousePointerClick,
  RefreshCw,
  RotateCw,
  Smartphone,
  SquareTerminal,
} from 'lucide-react'
import { useToastStore } from '@/stores/useToastStore'
import { type PreviewInfo, type PreviewTarget, addRecentPreviewFile, addRecentPreviewUrl, openPreview, previewMode, previewTargetKey, recentPreviewUrls } from '@/api/preview'
import { Button, buttonVariants } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Chip } from '@/components/ui/chip'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { EmptyState } from '@/components/ui/empty-state'
import { openExternalUrl } from '@/lib/open-external'
import { cn } from '@/lib/utils'
import { usePlatform } from '@/hooks/use-platform'
import { useIsMobile } from '@/hooks/use-mobile'
import { WORKSPACE_TREE_STALE_MS, workspaceFileListQueryOptions } from '@/queries/workspace-files'
import { DEVICE_PRESETS, type DevicePreset, agentDevicePreset, agentRotated, deviceLabel, devicePreset, fitScale, frameCaption, frameSize } from './devices'
import { PreviewAddress } from './PreviewAddress'
import { chatMentionedPages } from './preview-mentions'
import { RECOVERY_IDLE, isCurrentRecovery, previewRecoveryMachine } from './preview-recovery-state'
import { type ComposerAnchor, PreviewCommentComposer, PreviewCommentList } from './PreviewComments'
import { PreviewConsole } from './PreviewConsole'
import { IconButton } from '@/components/ui/icon-button'
import { useElementSize } from './use-element-size'
import type { DesignFeedback } from '@/lib/design-feedback'
import { useShortcut } from '@/lib/keyboard/hooks'
import { formatChord } from '@/lib/keyboard/chord'
import { frameKeymap, useFrameKeys } from '@/lib/keyboard/frames'
import { vimForwardedChords } from '@/lib/keyboard/vim-key-table'
import { hideVimWriteHint } from '@/lib/keyboard/vim-hint'
import { endVimPrefix } from '@/lib/keyboard/vim-prefix'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { useVimPreviewTarget } from './use-vim-preview-target'
import { NEXT_DOCK_TAB_CHORD, PREV_DOCK_TAB_CHORD } from '@/lib/app-shortcuts'
import { useReturnedFeedbackStore } from '@/stores/useReturnedFeedbackStore'
import { previewListenerKey, usePreviewKeepAliveStore } from '@/stores/usePreviewKeepAliveStore'
import { type PreviewComment, buildDesignFeedback, commentsFromFeedback, feedbackMatchesTarget, resolveSourceFile, restoreComments } from './preview-comments'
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
/** How long the toolbar shows the agent's activity after its last command. */
const AGENT_ACTIVITY_MS = 4000
/** The loading bar gives up after this: a link that turned into a download never loads. */
const LOADING_CAP_MS = 20_000
/** Room under a framed page for the line that says its size. */
const FRAME_CAPTION_PX = 20
/** How long a Responsive page's size stays on screen after the panel was resized. */
const RESIZE_CAPTION_MS = 1200
/** How long Undo stays on offer after comments were removed, as for a deleted session. */
const COMMENT_UNDO_MS = 10_000

export interface PreviewTabViewProps {
  workspace: string
  tabId: string
  target: PreviewTarget
  /** Grows when the tab is asked to show ``target`` again. */
  navKey: number
  /** Tells the dock which preview listener backs this tab. */
  onPreviewId?: (tabId: string, previewId: string) => void
  /** Hands the design comments to the composer as a design feedback chip. */
  onSendComments?: (feedback: DesignFeedback) => void
  /** A URL on another origin was entered: open (or focus) its own tab. */
  onOpenTarget?: (target: PreviewTarget) => void
  /** The tab is the one showing; background tabs ignore shortcuts. */
  active?: boolean
  /** Close this tab: Cmd/Ctrl+W pressed while focus was in the page. */
  onRequestClose?: (tabId: string) => void
}

function originOf(url: string): string | null {
  try {
    return new URL(url.includes('://') ? url : `http://${url}`).origin
  } catch {
    return null
  }
}

/** Latest mtime of the files next to (and below) a previewed HTML file. */
function siblingsSignature(files: { path: string; mtime: number }[] | undefined, path: string): number | null {
  if (!files) return null
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : ''
  let latest = 0
  for (const file of files) {
    if (file.path.startsWith(dir) && file.mtime > latest) latest = file.mtime
  }
  return latest
}

/** Alt+C / ⌥C: toggle Comment picking, whether focus is in the dock or the page. */
const DESIGN_CHORD = { key: 'C', code: 'KeyC', alt: true } as const
/** Chords the page forwards besides the app's own: Comment and ⌃Tab between tabs. */
const PAGE_EXTRA_CHORDS = [DESIGN_CHORD, NEXT_DOCK_TAB_CHORD, PREV_DOCK_TAB_CHORD]

/** The page's forwarder list: the app's chords, plus Backspace and unhandled bare keys while Vim mode is on. */
function pageKeymap(os: Parameters<typeof frameKeymap>[0], vimMode: boolean) {
  return { ...frameKeymap(os, vimMode ? [...PAGE_EXTRA_CHORDS, ...vimForwardedChords()] : PAGE_EXTRA_CHORDS), ...(vimMode ? { vim: true } : {}), bare: vimMode }
}

/** A phone's bar tool: 44px and round, a 20px glyph (forced, or the toolbar size wins). */
const PHONE_TOOL_CLASS = 'size-11! rounded-full! [&_svg]:size-5!'

export function PreviewTabView({ workspace, tabId, target, navKey, onPreviewId, onSendComments, onOpenTarget, active = true, onRequestClose }: PreviewTabViewProps) {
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
  // The agent asked for this page at a screen size: show it at that size, that way up.
  useEffect(() => {
    const asked = agentDevicePreset(target.device)
    if (!asked) return
    setDeviceId(asked.id)
    setRotated(agentRotated(target.device, target.orientation))
  }, [target.device, target.orientation, navKey])
  const [consoleEntries, setConsoleEntries] = useState<PreviewConsoleEntry[]>([])
  const [consoleOpen, setConsoleOpen] = useState(false)
  const [comments, setComments] = useState<PreviewComment[]>([])
  const [draft, setDraft] = useState<{ element: ElementDescriptor; anchor: ComposerAnchor } | null>(null)
  // The agent's latest command in this page, shown briefly in the toolbar.
  const [agentAction, setAgentAction] = useState<string | null>(null)
  const agentTimerRef = useRef<number | null>(null)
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
  const vimMode = useDisplayPrefsStore((s) => s.vimMode)
  const vimLeader = useDisplayPrefsStore((s) => s.vimLeader)
  const vimModeRef = useRef(vimMode)
  vimModeRef.current = vimMode
  // The tab's Refresh, for Vim mode's r when the page is not answering.
  const reloadRef = useRef<() => void>(() => {})
  const stageRef = useRef<HTMLDivElement>(null)
  const frameBoxRef = useRef<HTMLDivElement>(null)
  const nextCommentRef = useRef(1)
  const stage = useElementSize(stageRef)

  const preset = devicePreset(deviceId)
  const size = frameSize(preset, rotated)
  const scale = fitScale(size, { width: stage.width - 16, height: stage.height - 16 - FRAME_CAPTION_PX })
  const scaleRef = useRef(scale)
  scaleRef.current = scale
  // In Responsive the page is as wide as the panel: say its size for a moment while that changes.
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

  // Tell the keep-alive that this tab shows the preview, so no hidden copy
  // polls the same listener. The listener id sharpens the match once known.
  const shownToken = useId()
  const listenerKey = previewListenerKey(workspace, target)
  const shownId = info?.id
  useEffect(() => {
    if (!available) return
    usePreviewKeepAliveStore.getState().showTab(shownToken, listenerKey, shownId)
  }, [available, shownToken, listenerKey, shownId])
  // The agent opened this page at a screen size since the tab opened (the
  // server's list says so, before its call ends): follow it.
  const agentTarget = usePreviewKeepAliveStore((s) => Object.values(s.agent).find((e) => (shownId !== undefined && e.previewId === shownId) || e.key === listenerKey)?.target)
  const agentDevice = agentTarget?.device
  const agentOrientation = agentTarget?.orientation
  useEffect(() => {
    const asked = agentDevicePreset(agentDevice)
    if (!asked) return
    setDeviceId(asked.id)
    setRotated(agentRotated(agentDevice, agentOrientation))
  }, [agentDevice, agentOrientation])
  useEffect(() => () => usePreviewKeepAliveStore.getState().hideTab(shownToken), [shownToken])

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
          setPath(message.path)
          if (message.doc && message.doc !== docRef.current) {
            // A new page, as in a browser's console without "Preserve log".
            if (docRef.current !== null) setConsoleEntries([])
            docRef.current = message.doc
          }
          const win = frameRef.current?.contentWindow
          win?.postMessage(commandMessage({ type: 'set-mode', mode: modeRef.current }), origin)
          win?.postMessage(commandMessage({ type: 'pins', pins: commentsRef.current.map((c) => ({ n: c.n, selector: c.element.selector })) }), origin)
          win?.postMessage(commandMessage({ type: 'keymap', keymap: pageKeymap(osRef.current, vimModeRef.current) }), origin)
          break
        }
        case 'location':
          setPath(message.path)
          break
        case 'leaving':
          movePage({ type: 'leaving' })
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
        case 'end':
          if (activeRef.current) { endVimPrefix(); hideVimWriteHint() }
          break
        case 'relay-error':
          // The relay's page, in place of the previewed one. Say why here;
          // Retry (or the app coming back) opens the preview again.
          movePage({ type: 'relayError' })
          setError(message.message)
          break
        case 'agent':
          setAgentAction(message.action)
          if (agentTimerRef.current !== null) window.clearTimeout(agentTimerRef.current)
          agentTimerRef.current = window.setTimeout(() => {
            agentTimerRef.current = null
            setAgentAction(null)
          }, AGENT_ACTIVITY_MS)
          break
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [info, workspace, tabId, movePage])

  useEffect(() => () => {
    if (agentTimerRef.current !== null) window.clearTimeout(agentTimerRef.current)
  }, [])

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
  // Vim mode's j/k/r reach the page under the same editable guard.
  useVimPreviewTarget({
    active: active && available,
    scrollByLines: (lines) => { if (pageAnswers(framePage.current)) post({ type: 'scroll', lines }) },
    scrollToEdge: (to) => { if (pageAnswers(framePage.current)) post({ type: 'scroll', to }) },
    reload: () => { if (pageAnswers(framePage.current)) post({ type: 'reload' }); else void reloadRef.current() },
  })

  useEffect(() => {
    if (pageAnswers(framePage.current)) post({ type: 'keymap', keymap: pageKeymap(osRef.current, vimMode) })
  }, [vimMode, vimLeader, post])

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
    () => (target.kind === 'file' ? siblingsSignature(files.data?.files, target.path) : null),
    [files.data?.files, target],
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
  const targetOrigin = target.kind === 'url' ? info?.target ?? originOf(target.url) : null
  const displayUrl = target.kind === 'url' ? `${targetOrigin ?? ''}${path}` : path
  const pageUrl = target.kind === 'url' ? `${targetOrigin ?? ''}${path}` : info ? `${info.origin}${path}` : null

  const navigateTo = (nextPath: string) => {
    if (pageAnswers(framePage.current)) post({ type: 'navigate', path: nextPath })
    else if (info) newFrame(`${info.origin}${nextPath}`)
  }

  /**
   * A workspace file typed in a dev-server tab opens in its own tab, once
   * the server confirms it is a file. A full path that is not one is still
   * a path on the dev server.
   */
  const openWorkspaceFile = async (path: string, fallback?: string) => {
    const next: PreviewTarget = { kind: 'file', path }
    try {
      await openPreview(workspace, next)
    } catch (err) {
      if (fallback) {
        navigateTo(fallback)
        return
      }
      const message = err instanceof Error ? err.message : String(err)
      const host = targetOrigin ? targetOrigin.replace(/^[a-z]+:\/\//i, '') : null
      setAddressError(host ? `${message} Start with / for a page on ${host}.` : message)
      return
    }
    setAddressError(null)
    onOpenTarget?.(next)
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
        // A file tab's server is the workspace: its other files open in place.
        if (target.kind === 'file') {
          navigateTo(`/${input.path}`)
          addRecentPreviewFile(workspace, input.path)
        } else void openWorkspaceFile(input.path, input.fallback)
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
  reloadRef.current = reload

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
      filePath: target.kind === 'file' ? target.path : null,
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
  const consoleLabel = errorCount ? `Console (${errorCount} errors)` : 'Console'
  const designLabel = designDisabled
    ? 'Comment (unavailable on this page)'
    : phone
      ? mode === 'inspect' ? 'Stop commenting' : 'Comment on an element'
      : mode === 'inspect' ? `Stop commenting (Esc or ${designShortcut})` : `Comment on an element (${designShortcut})`
  // While picking, a click no longer follows a link: say so, with the way out.
  const commentingLine = mode === 'inspect' && (
    <div role="status" className={cn('flex min-h-8 shrink-0 items-center gap-2 border-(--color-border-subtle) bg-(--bg-key) px-3 py-1 text-xs text-(--color-text-2)', phone ? 'order-last border-t' : 'border-b')}>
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

  // A phone's bottom bar: thumb-sized 44px round tools with 20px glyphs.
  const phoneTool = phone ? PHONE_TOOL_CLASS : undefined

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col overflow-clip">
      {/* A phone's bar is last on screen (order-last); the line sits just above it. */}
      {phone && commentingLine}
      {/* 40px (44px on touch): the address field is 32px (36px on touch), taller than the 28px tool buttons. */}
      {/* A phone puts the bar at the bottom, in thumb reach, as Safari does (mockup J7). */}
      <div
        data-preview-toolbar={phone ? 'bottom' : 'top'}
        className={cn(
          // @container: the size label and the agent's name give way by the panel's width, not the window's.
          '@container flex min-h-10 shrink-0 items-center gap-0.5 border-(--color-border-subtle) bg-(--bg-page) px-1 py-1',
          // Safari's bottom bar: the address as a full-width pill on top, the
          // tools spread under it in thumb reach.
          phone ? 'order-last flex-wrap justify-around gap-y-1 border-t px-2 pt-2 pb-[max(0.25rem,env(safe-area-inset-bottom))]' : 'border-b',
        )}
      >
        <IconButton className={phoneTool} label="Back" onClick={() => post({ type: 'history', dir: -1 })} disabled={!ready || pageDown} disabledReason={navReason('back')}>
          <ArrowLeft size={14} aria-hidden="true" />
        </IconButton>
        <IconButton className={phoneTool} label="Forward" onClick={() => post({ type: 'history', dir: 1 })} disabled={!ready || pageDown} disabledReason={navReason('forward')}>
          <ArrowRight size={14} aria-hidden="true" />
        </IconButton>
        <IconButton className={phoneTool} label="Refresh" onClick={() => void reload()}>
          <RefreshCw size={14} aria-hidden="true" />
        </IconButton>
        <PreviewAddress
          url={displayUrl}
          workspace={workspace}
          phone={phone}
          loading={loading && !pageDown}
          recent={() => recentPreviewUrls(workspace)}
          mentioned={() => chatMentionedPages(workspace)}
          onSubmit={submitUrl}
          onEdit={() => setAddressError(null)}
        />
        {agentAction && (
          <Chip role="status" title={`The agent is using this page (${agentAction})`}>
            Agent
            <span className="sr-only"> is using this page: {agentAction}</span>
          </Chip>
        )}
        <Dropdown
          aria-label="Device size"
          value={deviceId}
          onValueChange={(value) => setDeviceId(devicePreset(value).id)}
          align="end"
          dense
          // rounded-md: a 28px control's corner, not the form trigger's.
          // dense: 28px on touch too, so it fits the 32px toolbar.
          // A phone's button is plain like the tools beside it, and takes the
          // pressed keycap fill while a fixed size is chosen: the page is then
          // not at the phone's own width.
          className={phone ? cn('h-11! shrink-0 gap-1 rounded-full! px-3 text-meta [&_svg]:size-5', !size && 'bg-transparent! text-(--color-text-muted)!') : 'h-7 shrink-0 gap-1 rounded-md px-1.5 text-meta'}
          trigger={null}
          // The icon always; the size's name once the panel has room for it.
          renderValue={() => (
            <span className="flex items-center gap-1">
              <Smartphone size={12} aria-hidden="true" />
              <span className="hidden @lg:inline">{preset.label}</span>
            </span>
          )}
        >
          {DEVICE_PRESETS.map((p) => (
            <DropdownItem key={p.id} value={p.id}>
              {p.width ? `${p.label} · ${p.width}×${p.height}` : p.label}
            </DropdownItem>
          ))}
        </Dropdown>
        {phone && size && (
          <IconButton className={phoneTool} label={rotated ? 'Rotate back' : 'Rotate'} onClick={() => setRotated((r) => !r)}>
            <RotateCw size={14} aria-hidden="true" />
          </IconButton>
        )}
        {phone && (
          <IconButton className={phoneTool} label={designLabel} onClick={() => toggleDesignRef.current()} disabled={designDisabled} pressed={mode === 'inspect'}>
            <MousePointerClick size={14} aria-hidden="true" />
          </IconButton>
        )}
        {phone ? (
          // Phones: the rarer tools share one menu, so the address keeps room.
          <Dropdown
            aria-label="More preview actions"
            align="end"
            dense
            trigger={
              <span className="relative flex items-center">
                <MoreHorizontal size={14} aria-hidden="true" />
                {errorCount > 0 && (
                  <span data-console-errors="" aria-hidden="true" className="absolute -top-2 -right-2.5 min-w-4 rounded-full bg-(--color-error) px-1 text-center text-meta leading-4 font-semibold text-(--color-text-on-accent)">
                    {errorCount > 99 ? '99+' : errorCount}
                  </span>
                )}
              </span>
            }
            // overflow-visible: the trigger's label truncates, which would cut the error count.
            className={cn(buttonVariants({ variant: 'quiet', size: 'icon-dense' }), PHONE_TOOL_CLASS, 'p-0! [&>span]:justify-center [&>span]:overflow-visible [&>svg]:hidden')}
            panelClassName="w-56"
          >
            {[
              <DropdownItem key="console" onSelect={() => setConsoleOpen((o) => !o)}>{consoleOpen ? 'Hide console' : consoleLabel}</DropdownItem>,
              <DropdownItem key="open" disabled={openDisabled} onSelect={() => pageUrl && void openExternalUrl(pageUrl)}>{openLabel}</DropdownItem>,
            ].filter(Boolean)}
          </Dropdown>
        ) : null}
        {!phone && size && (
          <IconButton className={phoneTool} label="Rotate" onClick={() => setRotated((r) => !r)} pressed={rotated}>
            <RotateCw size={14} aria-hidden="true" />
          </IconButton>
        )}
        {!phone && (
        <IconButton className={phoneTool} label={consoleLabel} onClick={() => setConsoleOpen((o) => !o)} pressed={consoleOpen}>
          <span className="relative">
            <SquareTerminal size={14} aria-hidden="true" />
            {errorCount > 0 && (
              <span className="absolute -top-1.5 -right-2 min-w-3.5 rounded-full bg-(--color-error) px-0.5 text-center text-meta leading-3.5 font-semibold text-(--color-text-on-accent)">
                {errorCount > 99 ? '99+' : errorCount}
              </span>
            )}
          </span>
        </IconButton>
        )}
        {!phone && (
        <IconButton
          className={phoneTool}
          label={designLabel}
          onClick={() => toggleDesignRef.current()}
          disabled={designDisabled}
          pressed={mode === 'inspect'}
        >
          <MousePointerClick size={14} aria-hidden="true" />
        </IconButton>
        )}
        {/* A relayed page lives on this app's relay, which another browser cannot use. */}
        {!phone && (
        <IconButton
          className={phoneTool}
          label={openLabel}
          onClick={() => pageUrl && void openExternalUrl(pageUrl)}
          disabled={openDisabled}
          disabledReason={reach === 'relay' ? undefined : 'No page loaded yet'}
        >
          <ExternalLink size={14} aria-hidden="true" />
        </IconButton>
        )}
      </div>
      {!phone && commentingLine}
      {(error || addressError || scriptMissing) && (
        <div role={error || addressError ? 'alert' : 'status'} className={cn('flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-meta', error || addressError ? 'border-(--color-error)/25 bg-(--color-error-subtle) text-(--color-error)' : 'border-(--color-border-subtle) bg-(--bg-key) text-(--color-text-muted)')}>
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
            {src && (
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
        {!size && resized && !pageDown && (
          <p role="status" className="pointer-events-none absolute inset-x-0 bottom-2 mx-auto w-fit rounded-full bg-(--bg-card) px-2 py-0.5 font-mono text-meta text-(--color-text-2) shadow-(--shadow-depth)">
            {frameCaption(stage, 1)}
          </p>
        )}
        {pageDown && (
          // The proxy's own page keeps retrying underneath; this says the same in the app's colours.
          <div className="absolute inset-0 bg-(--bg-sidebar)">
            <EmptyState
              title={downTitle}
              body="Start the dev server; this tab retries every 2 seconds. Or type a workspace file path, like docs/index.html, in the address bar."
            />
          </div>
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
        <PreviewConsole entries={consoleEntries} onClear={() => setConsoleEntries([])} onClose={() => setConsoleOpen(false)} />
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
