/**
 * Site pages: pages of the public web that the desktop shell shows in a
 * native view (`lib/browser-view.ts`).
 *
 * One `SitePage` per workspace and site, shared by whatever shows or needs
 * it in this window: the Browser tab, and the hidden copy that keeps a page
 * the agent uses loaded while no tab shows it. It owns the view, and is the
 * link between that view and the server, doing for a site what a framed
 * local page does for itself:
 *
 * - it waits for the agent's commands (`nextSiteCommand`), hands each to the
 *   view, and returns the page's answer;
 * - it passes the page's console output on;
 * - it tells the server where the page is, which is how the server knows
 *   which site a command needs the user's say for.
 *
 * Another window may load the same page (its tab, or its hidden copy). The
 * agent's commands must all reach one of them, so each asks the server to
 * drive the page (`claimSiteDriver`) and only the one that does gets them.
 * A copy out of sight that does not drive has no view at all; a tab that
 * does not keeps showing its page to the user and says so.
 *
 * None of that runs on a timer, so it keeps working while the window is
 * hidden and the engine slows timers down. Everything read from a page is
 * data a site chose.
 */
import { useSyncExternalStore } from 'react'
import {
  PreviewGoneError,
  PreviewTakenError,
  type SiteCommand,
  claimSiteDriver,
  closePreview,
  nextSiteCommand,
  openSitePage,
  releaseSiteDriver,
  reportSiteAddress,
  sendSiteConsole,
  sendSiteResult,
} from '@/api/preview'
import {
  type BrowserViewEvent,
  type ViewFrame,
  browserViewGo,
  browserViewId,
  closeBrowserView,
  dockBrowserView,
  onBrowserViewEvent,
  openBrowserAppLink,
  openBrowserView,
  publicUrl,
  revealBrowserDownload,
  runInBrowserView,
  setBrowserViewFrame,
} from '@/lib/browser-view'
import { type DockCommand, type PageMessage, type PreviewConsoleEntry, PREVIEW_NS, PREVIEW_VERSION, parsePageData } from './preview-protocol'

const MAX_CONSOLE_ENTRIES = 300
/** How long the toolbar shows the agent's activity after its last command. */
const AGENT_ACTIVITY_MS = 4000
/** After a failed request for commands, how long before the next. */
const RETRY_MS = 2000
/** How often a page that does not drive asks again (the page that does may have closed). */
export const RECLAIM_MS = 3000
/**
 * How long a copy out of sight waits before it first asks to drive. The
 * agent's open reaches every window at once; the window that shows the
 * session opens a tab, which should get the page without another window
 * loading a copy first. (An object, so a test can set it to nothing.)
 */
export const siteTiming = { hiddenClaimDelayMs: 1500 }
/** What a tab says while another window's page gets the agent's commands. */
export const TAKEN_NOTICE = 'The agent uses this page in another window. What you do here stays in this window.'
/**
 * How long a page nobody holds stays loaded (out of sight) before its view
 * closes: a tab that closes hands a page the agent still uses to the hidden
 * copy, which mounts a moment later.
 */
export const RELEASE_GRACE_MS = 3000
/**
 * The agent's open of an address reaches a page twice: from the server
 * (`goto`), and from the chat that shows the call. The second one within
 * this long is the same request, not a reload.
 */
const REPEAT_OPEN_MS = 2000
/** The server's command that sends a loaded page to another address of its site. */
const GOTO_ACTION = 'goto'

/** The latest download of a page, for the Browser tab's bar. */
export interface SiteDownload {
  name: string
  /** Where the file is saved, on this computer. */
  path: string
  status: 'downloading' | 'saved' | 'failed'
  size?: number
}

/** `1234` → "1.2 KB". */
export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`
  const units = ['KB', 'MB', 'GB']
  let value = size / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

export interface SitePageState {
  /** Where the page is. */
  url: string
  title: string
  loading: boolean
  /** The page's script answered: comments and the agent's actions work. */
  ready: boolean
  /** The view could not be opened or moved. */
  error: string | null
  /** Something the page tried that Preview does not do (a download, a refused address). */
  notice: string | null
  /** The latest download, until dismissed. */
  download: SiteDownload | null
  /** A link of another app the page asked to open, until the user opens or dismisses it. */
  appLink: string | null
  /** The agent's latest command in this page, shown briefly. */
  agentAction: string | null
  console: PreviewConsoleEntry[]
  /** The server's record of this page, once it has one. */
  previewId: string | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** A name for one page of this window, as the server's driver ids go: letters, digits and '-'. */
function newDriverId(): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return random.replace(/[^A-Za-z0-9-]/g, '').slice(0, 64)
}

function sameFrame(a: ViewFrame | null, b: ViewFrame | null): boolean {
  if (a === null || b === null) return a === b
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && (a.zoom ?? 1) === (b.zoom ?? 1) && !a.hidden === !b.hidden
}

/**
 * Where a page out of sight is laid out: at `size` (the device the agent
 * asked for), fitted in the window's top-left corner and drawn smaller when
 * larger than the window, as a tab draws it; with no size, the whole window.
 * Null while the window has no size.
 */
export function outOfSightFrame(size: { width: number; height: number } | null, viewport: { width: number; height: number }): ViewFrame | null {
  if (viewport.width < 1 || viewport.height < 1) return null
  if (!size) return { x: 0, y: 0, width: 1, height: 1, hidden: true }
  // The view takes zooms from 0.1.
  const zoom = Math.max(0.1, Math.min(1, viewport.width / size.width, viewport.height / size.height))
  const fraction = (value: number) => Math.round(Math.min(1, value) * 1e5) / 1e5
  const frame: ViewFrame = { x: 0, y: 0, width: fraction((size.width * zoom) / viewport.width), height: fraction((size.height * zoom) / viewport.height), hidden: true }
  return zoom < 1 ? { ...frame, zoom: Math.round(zoom * 1000) / 1000 } : frame
}

/** A command the view was given and has not answered. */
interface Pending {
  /** The page took it: only then can a navigation be its outcome. */
  accepted: boolean
  /** A navigation started after the page took it. */
  navigating: boolean
}

export class SitePage {
  readonly workspace: string
  readonly origin: string
  readonly viewId: string
  private state: SitePageState
  private readonly listeners = new Set<() => void>()
  private readonly messageListeners = new Set<(message: PageMessage) => void>()
  private holders = 0
  /** How many of the holders are Browser tabs (the rest keep a copy out of sight for the agent). */
  private tabs = 0
  private running: AbortController | null = null
  private stopEvents: (() => void) | null = null
  private releaseTimer: number | null = null
  private agentTimer: number | null = null
  /** The native view exists. */
  private opened = false
  private frame: ViewFrame | null = null
  /** Where the view is laid out while no tab shows it (`layOutOutOfSight`); null leaves it where it was. */
  private outOfSight: ViewFrame | null = null
  private readonly pending = new Map<string, Pending>()
  private reportedUrl = ''
  private doc: string | null = null
  private lastOpen: { url: string; at: number } | null = null
  /** The address `open` sent the view to, until the view answers: a page, a download, a refusal. */
  private opening: string | null = null
  /** How many such answers there have been. */
  private answers = 0
  /** This page's name to the server, among the pages that load the same site. */
  private readonly driver = newDriverId()
  /** The server gives this page the agent's commands. */
  private drives = false
  /** The user just brought this page up: it may take over from another window's tab. */
  private take = false
  /** The view was closed (or never opened) because another window's page drives. */
  private yielded = false
  /** Ends the wait before asking to drive again. */
  private wake: (() => void) | null = null

  constructor(workspace: string, origin: string, startUrl: string) {
    this.workspace = workspace
    this.origin = origin
    this.viewId = browserViewId(workspace, origin)
    this.state = { url: startUrl, title: '', loading: false, ready: false, error: null, notice: null, download: null, appLink: null, agentAction: null, console: [], previewId: null }
  }

  getState = (): SitePageState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Hear what the page's script says beyond the state above (a picked element, a shortcut). */
  onMessage(listener: (message: PageMessage) => void): () => void {
    this.messageListeners.add(listener)
    return () => this.messageListeners.delete(listener)
  }

  private set(patch: Partial<SitePageState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  /**
   * Keep the page alive until the returned function is called. The first
   * holder starts the link to the server; some time after the last one
   * lets go, the view closes. `kind` says who holds it: a Browser tab, or
   * the copy kept out of sight for the agent.
   */
  retain(kind: 'tab' | 'copy' = 'tab'): () => void {
    this.holders += 1
    if (kind === 'tab') this.tabs += 1
    if (this.releaseTimer !== null) {
      window.clearTimeout(this.releaseTimer)
      this.releaseTimer = null
    }
    if (!this.running) this.start()
    let released = false
    return () => {
      if (released) return
      released = true
      this.holders -= 1
      if (kind === 'tab') this.tabs -= 1
      if (this.holders > 0) return
      // Out of sight at once; closed if nobody takes it over.
      this.place(null)
      this.releaseTimer = window.setTimeout(() => this.stop(), RELEASE_GRACE_MS)
    }
  }

  private start(): void {
    this.running = new AbortController()
    this.stopEvents = onBrowserViewEvent(this.viewId, (event) => this.onEvent(event))
    void this.serve(this.running.signal)
  }

  private stop(): void {
    this.releaseTimer = null
    this.running?.abort()
    this.running = null
    this.stopEvents?.()
    this.stopEvents = null
    if (this.agentTimer !== null) window.clearTimeout(this.agentTimer)
    this.agentTimer = null
    if (this.opened) void closeBrowserView(this.viewId).catch(() => {})
    this.opened = false
    this.pending.clear()
    // The server keeps a page the agent still uses; the hidden copy loads it again.
    const previewId = this.state.previewId
    if (previewId) {
      // Before the close: another window's page drives from here on.
      void releaseSiteDriver(previewId, this.driver).then(() => closePreview(previewId, { keepAgentPage: true })).catch(() => {})
    }
    this.drives = false
    this.take = false
    this.yielded = false
    this.doc = null
    this.set({ previewId: null, loading: false, ready: false, agentAction: null })
  }

  /** Show `url`, creating the view on first use. With no `frame` it loads out of sight. */
  async open(url: string, frame: ViewFrame | null): Promise<void> {
    const last = this.lastOpen
    if (this.opened && last && last.url === url && Date.now() - last.at < REPEAT_OPEN_MS) {
      this.place(frame)
      return
    }
    const wasShown = this.frame !== null
    this.frame = frame
    // A copy out of sight loads only once the server says it drives: until
    // then another window may already show this page to the agent.
    if (!frame && !this.drives && !this.opened) {
      this.yielded = true
      this.set({ url, error: null })
      return
    }
    this.lastOpen = { url, at: Date.now() }
    this.opening = null
    const answers = this.answers
    this.set({ url, loading: true, error: null, notice: null })
    try {
      await openBrowserView(this.viewId, url, frame ?? this.outOfSight)
      this.opened = true
      this.yielded = false
      // Only now: what the view said before it was sent was about the page before.
      if (this.answers === answers) this.opening = url
    } catch (err) {
      this.set({ loading: false, error: reason(err) })
    }
    this.shownChanged(wasShown)
  }

  /** Like `open`, but a page that is already loaded stays as it is and is only placed. */
  async ensure(url: string, frame: ViewFrame | null): Promise<void> {
    if (this.opened) this.place(frame)
    else await this.open(url, frame)
  }

  /** Move the view, or hide it with no `frame`. */
  place(frame: ViewFrame | null): void {
    if (sameFrame(frame, this.frame)) return
    const wasShown = this.frame !== null
    // A view given up to another window's page comes back when the user looks at this one.
    if (frame && this.yielded && !this.opened && this.running) {
      void this.open(this.state.url, frame)
      return
    }
    this.frame = frame
    if (this.opened) void setBrowserViewFrame(this.viewId, frame ?? this.outOfSight).catch(() => {})
    this.shownChanged(wasShown)
  }

  /**
   * Where the page is laid out while no tab shows it (`outOfSightFrame`):
   * the copy kept for the agent sets it to the device size the agent asked
   * for, so the agent reads the page at that size.
   */
  layOutOutOfSight(frame: ViewFrame | null): void {
    if (sameFrame(frame, this.outOfSight)) return
    this.outOfSight = frame
    if (frame && this.opened && this.frame === null) void setBrowserViewFrame(this.viewId, frame).catch(() => {})
  }

  /** The page came into the user's sight or left it: the server's rules for who drives depend on it. */
  private shownChanged(wasShown: boolean): void {
    const shown = this.frame !== null
    if (shown === wasShown) return
    const previewId = this.state.previewId
    if (this.drives) {
      if (previewId) void claimSiteDriver(previewId, this.driver, shown, false).catch(() => {})
      return
    }
    if (shown) {
      this.take = true
      this.wake?.()
    }
  }

  go(to: 'back' | 'forward' | 'reload'): void {
    if (!this.opened) return
    void browserViewGo(this.viewId, to).catch((err: unknown) => this.set({ error: reason(err) }))
  }

  /** A dock command for the page's script (comment mode, pins). */
  dock(command: DockCommand): void {
    if (!this.opened) return
    void dockBrowserView(this.viewId, { ...command, ns: PREVIEW_NS, v: PREVIEW_VERSION }).catch(() => {})
  }

  clearConsole(): void {
    this.set({ console: [] })
  }

  /** Show the latest download in Finder. */
  async revealDownload(): Promise<void> {
    const download = this.state.download
    if (!download || download.status !== 'saved') return
    try {
      await revealBrowserDownload(this.viewId, download.path)
    } catch (err) {
      this.set({ notice: reason(err) })
    }
  }

  dismissDownload(): void {
    this.set({ download: null })
  }

  /** Open the link of another app the page asked for: the user clicked Open. */
  async openAppLink(): Promise<void> {
    const link = this.state.appLink
    if (!link) return
    this.set({ appLink: null })
    try {
      await openBrowserAppLink(this.viewId, link)
    } catch (err) {
      this.set({ notice: reason(err) })
    }
  }

  dismissAppLink(): void {
    this.set({ appLink: null })
  }

  /**
   * Add a line of OpenAgentd's own to the page's console, and pass it to the
   * server, where the agent reads it with `browser logs`.
   */
  private note(level: PreviewConsoleEntry['level'], message: string): void {
    const parsed = publicUrl(this.state.url)
    const entry: PreviewConsoleEntry = { level, message: `[OpenAgentd] ${message}`, url: parsed ? `${parsed.pathname}${parsed.search}` : '/', ts: Date.now() }
    this.set({ console: [...this.state.console, entry].slice(-MAX_CONSOLE_ENTRIES) })
    const previewId = this.state.previewId
    if (previewId && this.drives) void sendSiteConsole(previewId, [entry]).catch(() => {})
  }

  // ── The link to the server ───────────────────────────────────────────────

  /** Wait `ms`, less when stopped or woken (`wake`). */
  private pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = () => {
        window.clearTimeout(timer)
        signal.removeEventListener('abort', done)
        if (this.wake === done) this.wake = null
        resolve()
      }
      const timer = window.setTimeout(done, ms)
      signal.addEventListener('abort', done, { once: true })
      this.wake = done
    })
  }

  /** Another window's page drives: a copy out of sight gives up its view, a tab says so. */
  private yieldTo(url: string | null): void {
    this.drives = false
    if (this.frame !== null) {
      if (this.state.notice !== TAKEN_NOTICE) this.set({ notice: TAKEN_NOTICE })
      return
    }
    // Where the agent's page is now: where this copy loads when it takes over.
    const at = url ? publicUrl(url) : null
    if (at && at.origin === this.origin && at.href !== this.state.url) this.set({ url: at.href })
    this.yielded = true
    if (!this.opened) return
    this.opened = false
    void closeBrowserView(this.viewId).catch(() => {})
    this.pending.clear()
    this.doc = null
    this.lastOpen = null
    this.set({ loading: false, ready: false, agentAction: null })
  }

  /** The server gives this page the agent's commands from now on. */
  private drive(): void {
    this.drives = true
    if (this.state.notice === TAKEN_NOTICE) this.set({ notice: null })
    this.reportedUrl = ''
    if (!this.opened && this.yielded) void this.open(this.state.url, this.frame)
    this.report(this.state.url)
  }

  /** Take the agent's commands for this page, one request after another, until stopped. */
  private async serve(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        let previewId = this.state.previewId
        if (!previewId) {
          previewId = (await openSitePage(this.workspace, this.state.url || this.origin)).id
          if (signal.aborted) return
          this.set({ previewId })
          this.drives = false
        }
        if (!this.drives) {
          // A tab in another window may be about to take this page: let it.
          if (this.tabs === 0 && this.frame === null && !this.opened && siteTiming.hiddenClaimDelayMs > 0) {
            await this.pause(siteTiming.hiddenClaimDelayMs, signal)
            if (signal.aborted) return
          }
          const take = this.take
          this.take = false
          const other = await claimSiteDriver(previewId, this.driver, this.frame !== null, take)
          if (signal.aborted) return
          if (other) {
            this.yieldTo(other.url)
            await this.pause(RECLAIM_MS, signal)
            continue
          }
          this.drive()
        }
        const command = await nextSiteCommand(previewId, signal, this.driver)
        if (signal.aborted) return
        if (command) this.run(previewId, command)
      } catch (err) {
        if (signal.aborted) return
        if (err instanceof PreviewGoneError) {
          this.drives = false
          this.set({ previewId: null })
          continue
        }
        if (err instanceof PreviewTakenError) {
          // Asked again at once: this page may still be the one to drive.
          this.drives = false
          continue
        }
        await this.pause(RETRY_MS, signal)
      }
    }
  }

  private run(previewId: string, command: SiteCommand): void {
    if (command.command.action === GOTO_ACTION) {
      void this.goto(previewId, command)
      return
    }
    const state: Pending = { accepted: false, navigating: false }
    this.pending.set(command.id, state)
    runInBrowserView(this.viewId, command).then(
      () => { state.accepted = true },
      (err: unknown) => {
        // The view refused it (the page is on another site, or never loaded).
        if (this.pending.delete(command.id)) void sendSiteResult(previewId, { id: command.id, ok: false, error: reason(err) })
      },
    )
  }

  /** The agent opened another address of this site: go there, where the page is shown now. */
  private async goto(previewId: string, command: SiteCommand): Promise<void> {
    const raw = command.command.url
    const next = typeof raw === 'string' ? publicUrl(raw) : null
    if (!next || next.origin !== this.origin) {
      void sendSiteResult(previewId, { id: command.id, ok: false, error: 'That address is not a page of this site.' })
      return
    }
    await this.open(next.href, this.frame)
    const error = this.state.error
    void sendSiteResult(previewId, error ? { id: command.id, ok: false, error } : { id: command.id, ok: true, result: { text: 'Going there.' } })
  }

  /** Tell the server where the page is, once per address. */
  private report(url: string): void {
    const previewId = this.state.previewId
    if (!previewId || !url || url === this.reportedUrl || !publicUrl(url)) return
    if (!this.drives) return
    this.reportedUrl = url
    void reportSiteAddress(previewId, url, this.driver)
  }

  private noteUrl(url: string): void {
    if (!url) return
    if (url !== this.state.url) this.set({ url })
    this.report(url)
  }

  private answered(): void {
    this.answers += 1
    this.opening = null
  }

  /** The view says where it is. When it is at rest, a page `open` asked for and never got did not load. */
  private onAddress(url: string, loading: boolean | undefined): void {
    this.noteUrl(url)
    if (loading === undefined) return
    if (loading) {
      this.set({ loading: true })
      return
    }
    const wanted = this.opening
    this.opening = null
    if (wanted !== null || !url) {
      const host = publicUrl(wanted ?? this.state.url)?.hostname ?? 'This page'
      this.set({ loading: false, error: `${host} could not be loaded. Check the address and your connection.` })
    } else this.set({ loading: false })
  }

  private onEvent(event: BrowserViewEvent): void {
    switch (event.kind) {
      case 'load':
        this.noteUrl(event.url)
        if (event.phase === 'started') {
          this.answered()
          this.set({ loading: true, ready: false, error: null, notice: null })
          for (const pending of this.pending.values()) if (pending.accepted) pending.navigating = true
        } else {
          this.set({ loading: false })
          // A command whose page left before it could answer: the navigation is the answer.
          const previewId = this.state.previewId
          for (const [id, pending] of this.pending) {
            if (!pending.navigating) continue
            this.pending.delete(id)
            if (previewId) void sendSiteResult(previewId, { id, ok: true, result: { text: `Done. The page went to ${event.url}.` } })
          }
        }
        break
      case 'url':
        this.onAddress(event.url, event.loading)
        break
      case 'title':
        this.set({ title: event.title })
        break
      case 'blocked':
        this.answered()
        this.set({ notice: `This page tried to open ${event.url.slice(0, 120)}, which the Browser tab does not open.` })
        break
      case 'download-refused':
        this.answered()
        this.set({ loading: false, notice: 'This site started too many downloads in a minute, so this one was refused. Try again in a minute.' })
        this.note('warn', `A download of ${event.url.slice(0, 200)} was refused: too many downloads in a minute.`)
        break
      case 'download-started':
        this.answered()
        this.set({ loading: false, download: { name: event.name, path: event.path, status: 'downloading' } })
        this.note('info', `Downloading ${event.name} to ${event.path} …`)
        break
      case 'download-finished': {
        const name = event.name || this.state.download?.name || 'the file'
        const path = event.path || this.state.download?.path || ''
        this.set({ download: { name, path, status: event.ok ? 'saved' : 'failed', size: event.size } })
        if (event.ok) {
          const size = event.size !== undefined ? ` (${formatBytes(event.size)})` : ''
          this.note('info', `Downloaded ${name} to ${path}${size}. The file is on the computer running the OpenAgentd app.`)
        } else this.note('error', `The download of ${name} failed; nothing was saved.`)
        break
      }
      case 'app-link':
        this.answered()
        this.set({ appLink: event.url })
        this.note('info', `The page asked to open ${event.url.slice(0, 200)} in another app. Only the user can open it, from the bar in the Browser tab.`)
        break
      case 'dialog': {
        const answer = event.dialog === 'confirm' ? (event.answer === 'OK' ? 'OK' : 'Cancel') : event.dialog === 'prompt' ? (event.answer === null ? 'Cancel' : JSON.stringify(event.answer)) : 'OK'
        const how = event.shown ? 'answered' : 'answered automatically because the page was out of sight'
        this.note(event.shown ? 'info' : 'warn', `The page showed ${event.dialog}(${JSON.stringify(event.message.slice(0, 300))}), ${how}: ${answer}.`)
        break
      }
      case 'page':
        this.noteUrl(event.url)
        for (const data of event.messages) this.onPageData(data)
        break
    }
  }

  private onPageData(data: unknown): void {
    if (isRecord(data) && data.ns === PREVIEW_NS && data.type === 'agent-reply') {
      const reply = data.reply
      if (!isRecord(reply) || typeof reply.id !== 'string' || !this.pending.delete(reply.id)) return
      const previewId = this.state.previewId
      if (!previewId) return
      void sendSiteResult(previewId, {
        id: reply.id,
        ok: reply.ok === true,
        result: reply.result,
        error: typeof reply.error === 'string' ? reply.error : undefined,
      })
      return
    }
    const message = parsePageData(data)
    if (!message) return
    switch (message.type) {
      case 'ready':
        if (message.doc && message.doc !== this.doc) {
          // A new page, as in a browser's console without "Preserve log".
          const fresh = this.doc !== null
          this.doc = message.doc
          this.set(fresh ? { ready: true, console: [] } : { ready: true })
        } else this.set({ ready: true })
        break
      case 'leaving':
        // The view itself says when it is loading.
        break
      case 'console': {
        this.set({ console: [...this.state.console, ...message.entries].slice(-MAX_CONSOLE_ENTRIES) })
        const previewId = this.state.previewId
        if (previewId && this.drives && message.entries.length) void sendSiteConsole(previewId, message.entries)
        break
      }
      case 'agent':
        this.set({ agentAction: message.action })
        if (this.agentTimer !== null) window.clearTimeout(this.agentTimer)
        this.agentTimer = window.setTimeout(() => {
          this.agentTimer = null
          this.set({ agentAction: null })
        }, AGENT_ACTIVITY_MS)
        break
      case 'location':
      case 'relay-error':
        // The address comes from the view itself; a site has no relay.
        break
      case 'select':
      case 'mode':
      case 'shortcut':
        break
    }
    for (const listener of this.messageListeners) listener(message)
  }
}

const pages = new Map<string, SitePage>()

/** The page of `url`'s site in `workspace` (one per site), or null when `url` is not a public page. */
export function sitePage(workspace: string, url: string): SitePage | null {
  const parsed = publicUrl(url)
  if (!parsed) return null
  const id = browserViewId(workspace, parsed.origin)
  const existing = pages.get(id)
  if (existing) return existing
  // Kept for the life of the window: a page nobody holds has no view and no requests.
  const page = new SitePage(workspace, parsed.origin, parsed.href)
  pages.set(id, page)
  return page
}

export function useSitePageState(page: SitePage): SitePageState {
  return useSyncExternalStore(page.subscribe, page.getState, page.getState)
}
