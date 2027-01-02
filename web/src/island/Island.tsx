import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
// no-restricted-imports exception (.oxlintrc.json): island.html is the
// island window's own entry; it runs only inside the shell.
import { invoke } from '@tauri-apps/api/core'
import { Check, CircleAlert, CircleX, Pause, WifiOff, X } from 'lucide-react'
import { DURATIONS_S } from '@/lib/motion'
import { useShellEvent } from '@/hooks/use-shell-event'
import { ISLAND_SETTINGS_EVENT } from '@/lib/island-setting'
import {
  DEFAULT_ISLAND_SETTINGS,
  FINISH_WORD,
  type Finish,
  type IslandMode,
  type IslandPointer,
  type IslandSession,
  type IslandSettings,
  type IslandStatus,
  type IslandView,
  type NotchGeometry,
  type UnreachableServer,
  compactFinish,
  compactCount,
  compactLabels,
  compactMode,
  countLabel,
  countsLine,
  deferLater,
  finishOf,
  goalProgress,
  islandHitBox,
  islandHeight,
  islandMode,
  islandWidth,
  listOrder,
  primarySessionId,
  rowPlaces,
  rowSignature,
  serverSignature,
  serversWithoutLater,
} from './status'
import { ISLAND_HIDDEN, canvasUp, islandPresenceStep, listPinned, pillOut, wantsPill } from './island-state'

const STATE_COMMAND = 'island_state'
const FIT_COMMAND = 'island_fit'
const OPEN_COMMAND = 'island_open_session'
const DISMISS_COMMAND = 'island_dismiss_session'
const RETRY_COMMAND = 'island_retry'
const FIX_KEY_COMMAND = 'island_fix_key'
const MENU_COMMAND = 'island_context_menu'
const STATUS_EVENT = 'island-status'
const GEOMETRY_EVENT = 'island-geometry'
/** The shell polls the pointer: WebKit gives no hover to a window that can't take focus. */
const POINTER_EVENT = 'island-pointer'
/** Stable empty lists, so effects keyed on them don't rerun every render. */
const NO_SESSIONS: IslandSession[] = []
const NO_SERVERS: UnreachableServer[] = []
/** The canvas shows with the pill still inside the notch; it grows out after this. */
const ENTER_DELAY_MS = 34
/**
 * The canvas stays up this long after the pill starts shrinking back in:
 * as long as that takes (`--motion-base` on the closed pill in island.css).
 */
const EXIT_MS = DURATIONS_S.base * 1000
const NO_HOVER = { inside: false, hit: null }
const MARK_ALL_READ_COMMAND = 'island_mark_all_read'
const MARK_ALL_READ_HIT = 'mark-all-read'
const OPEN_DASHBOARD_COMMAND = 'island_open_dashboard'
const OPEN_DASHBOARD_HIT = 'open-dashboard'
/** A list opened by a click closes once the pointer has been away this long. */
const PINNED_LEAVE_MS = 2500
/** A failed first read of the shell's state is tried again this often, this many times. */
const STATE_RETRY_MS = 1000
const STATE_RETRIES = 5

function openSession(sessionId: string | null) {
  if (sessionId) void invoke(OPEN_COMMAND, { sessionId }).catch(() => {})
}

/**
 * How a finish looks: a check when done (blue for an achieved goal), a
 * cross when it failed or its goal is blocked, a pause for a paused goal.
 */
function FinishMark({ finish }: { finish: Finish }) {
  if (finish === 'failed' || finish === 'blocked') return <CircleX size={13} className="island-mark island-mark--failed" aria-hidden="true" />
  if (finish === 'paused') return <Pause size={13} strokeWidth={2.5} className="island-mark island-mark--paused" aria-hidden="true" />
  return <Check size={13} strokeWidth={3} className={`island-mark island-mark--${finish === 'achieved' ? 'goal' : 'done'}`} aria-hidden="true" />
}

/**
 * The pill's symbol: ! for a question (muted once put off), the finish
 * mark, a crossed-out Wi-Fi, or the spinner. The shapes match the rows and
 * the design's vocabulary (design/desktop.md → Companions).
 */
function StateMark({ mode, finish }: { mode: IslandMode; finish: Finish }) {
  if (mode === 'done') return <FinishMark finish={finish} />
  if (mode === 'offline') return <WifiOff size={13} className="island-mark island-mark--paused" aria-hidden="true" />
  if (mode === 'needs_input') return <CircleAlert size={13} className="island-mark island-mark--needs" aria-hidden="true" />
  if (mode === 'deferred') return <CircleAlert size={13} className="island-mark island-mark--paused" aria-hidden="true" />
  return <span className="island-spinner" aria-hidden="true" />
}

/**
 * A row's state, by shape, in the pill's own marks. Waiting and running
 * have no word on screen; a screen reader hears it. A finished row says how
 * it ended beside its title.
 */
function RowMark({ session }: { session: IslandSession }) {
  if (session.state === 'done' || session.state === 'failed') return <FinishMark finish={finishOf(session)} />
  const waiting = session.state === 'needs_input'
  return (
    <span className="island-row-mark">
      <StateMark mode={!waiting ? 'running' : session.deferred ? 'deferred' : 'needs_input'} finish="done" />
      <span className="island-sr">{waiting ? 'Needs you' : 'Running'}</span>
    </span>
  )
}

/** Which control the pointer is over, as `data-hit` keys it (the shell sends positions, not :hover). */
function hitAt(pointer: IslandPointer | null): string | null {
  if (!pointer?.inside || typeof document.elementFromPoint !== 'function') return null
  return document.elementFromPoint(pointer.x, pointer.y)?.closest('[data-hit]')?.getAttribute('data-hit') ?? null
}

interface RowActions {
  hit: string | null
  onMenu: (event: MouseEvent<HTMLElement>, sessionId: string) => void
  onLater: (session: IslandSession) => void
}

/**
 * A row only tells: a click on it opens the session, where the details (and
 * any answer) are. Its × puts a question off until later (it stays listed,
 * quietened) and dismisses a finished row (it is read).
 */
function SessionRow({ session, place, actions }: { session: IslandSession; place: string; actions: RowActions }) {
  const { hit, onMenu, onLater } = actions
  const waiting = session.state === 'needs_input'
  const finished = session.state === 'done' || session.state === 'failed'
  const close = finished ? 'Dismiss' : waiting && !session.deferred ? 'Later' : null
  const finish = finished ? finishOf(session) : null
  const progress = goalProgress(session)
  const hover = (key: string) => (hit === key ? '' : undefined)
  const closeKey = `close:${session.id}`
  return (
    <li className="island-row-item" data-state={finish ?? session.state} onContextMenu={(event) => onMenu(event, session.id)}>
      <button
        type="button"
        className="island-row"
        data-row={session.id}
        data-hit={`row:${session.id}`}
        data-hover={hover(`row:${session.id}`)}
        onClick={() => openSession(session.id)}
      >
        <RowMark session={session} />
        <span className="island-row-title">{session.title}</span>
        <span className="island-row-meta">
          {finish && <span className="island-row-finish" data-finish={finish}>{FINISH_WORD[finish]}</span>}
          {finish && place && ', '}
          {place}
        </span>
        {waiting && session.question && <span className="island-row-question">{session.question}</span>}
        {progress && <span className="island-row-goal">{progress}</span>}
      </button>
      {close && (
        <button
          type="button"
          className="island-later"
          data-hit={closeKey}
          data-hover={hover(closeKey)}
          data-tip={close}
          aria-label={`${close}: ${session.title}`}
          onClick={() => (finished ? void invoke(DISMISS_COMMAND, { sessionId: session.id }).catch(() => {}) : onLater(session))}
        >
          <X size={14} strokeWidth={2.5} aria-hidden="true" />
        </button>
      )}
    </li>
  )
}

/**
 * A server that dropped off: a click on the row tries to reach it again.
 * One that refused the saved access key would refuse it again, so its row
 * opens Settings → Local servers, where the key is fixed.
 */
function ServerRow({ server, hit, onRetry, onFixKey, onLater }: {
  server: UnreachableServer
  hit: string | null
  onRetry: () => void
  onFixKey: () => void
  onLater: (server: UnreachableServer) => void
}) {
  const retry = `retry:${server.id}`
  const later = `later:server:${server.id}`
  const rejected = server.reason === 'key_rejected'
  const reason = rejected ? 'Access key rejected' : "Can't reach. Retry"
  return (
    <li className="island-row-item island-row-item--server" data-state="offline">
      <button
        type="button"
        className="island-row"
        data-hit={retry}
        data-hover={hit === retry ? '' : undefined}
        aria-label={rejected ? `Can't reach ${server.name}: ${reason}. Fix in Settings` : `Can't reach ${server.name}. Retry`}
        onClick={rejected ? onFixKey : onRetry}
      >
        <StateMark mode="offline" finish="done" />
        <span className="island-row-title">{server.name}</span>
        <span className="island-row-meta">{reason}</span>
      </button>
      <button
        type="button"
        className="island-later"
        data-hit={later}
        data-hover={hit === later ? '' : undefined}
        data-tip="Later"
        aria-label={`Later: ${server.name}`}
        onClick={() => onLater(server)}
      >
        <X size={14} strokeWidth={2.5} aria-hidden="true" />
      </button>
    </li>
  )
}

export function Island() {
  const [status, setStatus] = useState<IslandStatus | null>(null)
  const [geometry, setGeometry] = useState<NotchGeometry | null>(null)
  const [settings, setSettings] = useState<IslandSettings>(DEFAULT_ISLAND_SETTINGS)
  /**
   * Whether the pointer is over the pill, and over which control: the shell
   * sends a reading up to 25 times a second, and only a change of these
   * renders again.
   */
  const [hover, setHover] = useState<{ inside: boolean; hit: string | null }>(NO_HOVER)
  const [menuStatus, setMenuStatus] = useState<IslandStatus | null>(null)
  const [listHeight, setListHeight] = useState(0)
  /** The pill's way in and out of the notch, and a list a click opened (island-state). */
  const [presence, send] = useReducer(islandPresenceStep, ISLAND_HIDDEN)
  const pinned = listPinned(presence)
  /** Questions and servers put off with "Later", by row id → what they looked like (see `rowSignature`). */
  const [later, setLater] = useState<ReadonlyMap<string, string>>(() => new Map())
  const listRef = useRef<HTMLUListElement>(null)
  /** The last snapshot seen; an older one arriving late is dropped. */
  const seenSeq = useRef<number | null>(null)

  const onMenu = useCallback((event: MouseEvent<HTMLElement>, sessionId: string | null) => {
    event.preventDefault()
    if (!sessionId || menuStatus || !status) return
    setMenuStatus(status)
    void invoke(MENU_COMMAND, { sessionId, x: event.clientX, y: event.clientY })
      .catch((error: unknown) => console.error('island: context menu failed', error))
      .finally(() => setMenuStatus(null))
  }, [menuStatus, status])

  const receive = useCallback((next: IslandStatus) => {
    const previous = seenSeq.current
    if (previous !== null && next.seq <= previous) return
    seenSeq.current = next.seq
    setStatus(next)
  }, [])

  useShellEvent<IslandStatus>(STATUS_EVENT, receive)
  useShellEvent<NotchGeometry>(GEOMETRY_EVENT, setGeometry)
  useShellEvent<IslandSettings>(ISLAND_SETTINGS_EVENT, setSettings)
  const onPointer = useCallback((pointer: IslandPointer) => {
    const inside = pointer?.inside ?? false
    const hit = hitAt(pointer)
    setHover((current) => (current.inside === inside && current.hit === hit ? current : { inside, hit }))
  }, [])
  useShellEvent<IslandPointer>(POINTER_EVENT, onPointer)

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = (retriesLeft: number) => {
      void invoke<IslandView>(STATE_COMMAND).then((view) => {
        if (cancelled) return
        setGeometry(view.geometry)
        setSettings(view.settings)
        if (seenSeq.current === null) {
          seenSeq.current = view.status.seq
          setStatus(view.status)
        }
      }).catch(() => {
        // Without it the notch has no size and stays empty: ask again.
        if (!cancelled && retriesLeft > 0) timer = setTimeout(() => read(retriesLeft - 1), STATE_RETRY_MS)
      })
    }
    read(STATE_RETRIES)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [])

  // Live updates still arrive, but cannot shrink the pill under a native menu.
  const displayedStatus = menuStatus ?? status
  const allSessions = displayedStatus?.sessions ?? NO_SESSIONS
  const allUnread = displayedStatus?.unread ?? NO_SESSIONS
  const allServers = displayedStatus?.unreachable ?? NO_SERVERS
  const moreUnread = displayedStatus?.moreUnread ?? 0
  // What is on show: a question put off for later stays listed, quietened,
  // until a new one comes; a server put off stays away until it drops again.
  const sessions = useMemo(() => deferLater(allSessions, later), [allSessions, later])
  const unread = allUnread
  const servers = useMemo(() => serversWithoutLater(allServers, later), [allServers, later])
  const hovered = menuStatus !== null || hover.inside
  const mode = islandMode(sessions, unread, hovered, settings, pinned, servers)
  const wantVisible = mode !== 'hidden'
  // What it shows decides whether the pill is wanted; the move happens in
  // this render, so the canvas is never asked to hide on the way to shrinking.
  if (wantVisible !== wantsPill(presence)) send({ type: wantVisible ? 'show' : 'hide' })

  // The list a click opened closes again once the pointer has been away a while.
  useEffect(() => {
    if (!pinned || hovered) return
    const timer = setTimeout(() => send({ type: 'unpin' }), PINNED_LEAVE_MS)
    return () => clearTimeout(timer)
  }, [pinned, hovered])

  // Rows that came back (changed) or went away leave nothing behind.
  useEffect(() => {
    if (later.size === 0) return
    const live = new Map<string, string>()
    for (const row of allSessions) live.set(row.id, rowSignature(row))
    for (const server of allServers) live.set(`server:${server.id}`, serverSignature(server))
    const kept = [...later].filter(([key, signature]) => live.get(key) === signature)
    if (kept.length !== later.size) setLater(new Map(kept))
  }, [later, allSessions, allServers])

  // Grow out of the notch once the canvas is up; shrink back in, then let
  // the canvas go.
  useEffect(() => {
    if (presence.kind !== 'entering' && presence.kind !== 'closing') return
    const timer = presence.kind === 'entering'
      ? setTimeout(() => send({ type: 'entered' }), ENTER_DELAY_MS)
      : setTimeout(() => send({ type: 'exited' }), EXIT_MS)
    return () => clearTimeout(timer)
  }, [presence.kind])

  // What the pill shows while it shrinks away: the last thing it showed.
  const shown = useRef<{ mode: IslandMode; lead: string; detail: string; count: number; finish: Finish }>({
    mode: 'hidden', lead: '', detail: '', count: 0, finish: 'done',
  })
  if (wantVisible) {
    shown.current = {
      mode: compactMode(sessions, unread, servers),
      ...compactLabels(sessions, unread, servers, moreUnread),
      count: compactCount(sessions, unread, servers, moreUnread),
      finish: compactFinish(unread, moreUnread),
    }
  }
  const { mode: barMode, lead, detail, count, finish } = shown.current

  useLayoutEffect(() => {
    if (mode !== 'expanded' || !listRef.current) return
    setListHeight(listRef.current.scrollHeight)
  }, [mode, sessions, unread, servers, moreUnread])

  const open = pillOut(presence)
  const sizeMode: IslandMode = open ? mode : 'hidden'
  const width = geometry ? islandWidth(sizeMode, geometry) : 0
  const height = geometry ? islandHeight(sizeMode, geometry, listHeight) : 0
  const visible = canvasUp(presence)

  // Tell the shell where the pill is (its click and hover area) and whether
  // the canvas should be up. The pill is always centred on the notch.
  useLayoutEffect(() => {
    if (!geometry) return
    const hit = islandHitBox(width)
    void invoke(FIT_COMMAND, { width: hit.width, height, visible, shift: hit.shift }).catch(() => {})
  }, [geometry, width, height, visible])

  const hit = hover.hit

  const putOff = useCallback((key: string, signature: string) => {
    setLater((current) => new Map(current).set(key, signature))
  }, [setLater])

  const rowActions: RowActions = {
    hit,
    onMenu,
    onLater: (session) => putOff(session.id, rowSignature(session)),
  }

  if (!geometry) return null

  const style = {
    '--pill-width': `${width}px`,
    '--pill-height': `${height}px`,
    '--notch-width': `${geometry.hasNotch ? geometry.width : 0}px`,
    '--notch-height': `${geometry.height}px`,
  } as CSSProperties
  const counts = countsLine(sessions, unread, moreUnread)
  const primary = primarySessionId(sessions, unread)
  const ordered = listOrder(sessions, unread)
  const places = rowPlaces(ordered)
  // A click opens the list; with hover on, the list is already open and a
  // click on the bar goes to the session it names. Opened by a click, the
  // bar closes it again.
  const onBar = () => {
    if (mode !== 'expanded' && !settings.expandOnHover) send({ type: 'pin' })
    else if (pinned) send({ type: 'unpin' })
    else openSession(primary)
  }
  const barAction = mode === 'expanded' ? (pinned ? 'Close the list' : 'Open in OpenAgentd') : 'Show the list'
  const label = `${lead ? `${lead}: ` : ''}${detail}. ${barAction}`

  return (
    <div className="island-canvas" onContextMenu={(event) => event.preventDefault()}>
      <div
        className="island"
        data-mode={mode}
        data-open={open ? 'true' : 'false'}
        data-notch={geometry.hasNotch ? 'true' : 'false'}
        style={style}
      >
        <span className="island-ear island-ear--left" aria-hidden="true" />
        <div className="island-body">
          <button type="button" className="island-bar" onClick={onBar} onContextMenu={(event) => onMenu(event, primary)} aria-label={wantVisible ? label : 'No active sessions'} aria-expanded={mode === 'expanded'} tabIndex={wantVisible ? 0 : -1}>
            <span className="island-lead" role="status" aria-live="polite">
              {/* Gone with the canvas: a spinner left mounted spins on in a hidden window. */}
              {barMode !== 'hidden' && visible && (
                <span key={barMode} className="island-swap island-lead-inner">
                  <StateMark mode={barMode} finish={finish} />
                  {/* The mark alone on screen; the open list has the words. A screen reader hears the change. */}
                  <span className="island-sr">{lead || (barMode === 'running' ? 'Running' : '')}</span>
                </span>
              )}
            </span>
            <span className="island-notch" aria-hidden="true" />
            {/* What the pill names (one title, or a count) is in its label: open, the list names every row. */}
            {/* The right wing: how many sessions the symbol stands for, one included. */}
            <span key={`${barMode}:${count}`} className="island-swap island-trail" aria-hidden="true">
              {barMode !== 'hidden' && count > 0 ? countLabel(count) : null}
            </span>
          </button>
          {/* Over the bar, either side of the notch; the bar under it still takes the click. */}
          {mode === 'expanded' && (
            <div className="island-head">
              <span className="island-counts">
                {/* Beside a notch there is room for the most urgent count alone. */}
                <span aria-hidden="true">{geometry.hasNotch ? counts.split(', ')[0] : counts}</span>
                <span className="island-sr">{counts}</span>
              </span>
              <button
                type="button"
                className="island-action"
                data-hit={OPEN_DASHBOARD_HIT}
                data-hover={hit === OPEN_DASHBOARD_HIT ? '' : undefined}
                aria-label="Open Dashboard"
                onClick={() => void invoke(OPEN_DASHBOARD_COMMAND).catch(() => {})}
              >
                Dashboard
              </button>
            </div>
          )}
          {mode === 'expanded' && (
            <ul ref={listRef} className="island-list" aria-label="Sessions">
              {ordered.map((session, i) => <SessionRow key={session.id} session={session} place={places[i]} actions={rowActions} />)}
              {servers.map((server) => (
                <ServerRow
                  key={server.id}
                  server={server}
                  hit={hit}
                  onRetry={() => void invoke(RETRY_COMMAND, { server: server.id }).catch(() => {})}
                  onFixKey={() => void invoke(FIX_KEY_COMMAND).catch(() => {})}
                  onLater={(item) => putOff(`server:${item.id}`, serverSignature(item))}
                />
              ))}
              {(unread.length > 1 || moreUnread > 0) && (
                <li className="island-foot">
                  {/* Finished rows past the few on show: reading these brings them up. */}
                  {moreUnread > 0 && <span>+{moreUnread} more</span>}
                  <button
                    type="button"
                    className="island-action"
                    data-hit={MARK_ALL_READ_HIT}
                    data-hover={hit === MARK_ALL_READ_HIT ? '' : undefined}
                    onClick={() => void invoke(MARK_ALL_READ_COMMAND).catch(() => {})}
                  >
                    Mark all read
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
        <span className="island-ear island-ear--right" aria-hidden="true" />
      </div>
    </div>
  )
}
