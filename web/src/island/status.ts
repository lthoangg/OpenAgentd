/**
 * The island's data, as the desktop shell sends it (desktop/src-tauri/src/island.rs),
 * and the pure decisions about what to draw.
 */

/** `done` and `failed` are finished sessions not opened yet (unread). */
type SessionState = 'running' | 'needs_input' | 'done' | 'failed'

/**
 * A session's goal: how far it has got while it works, and on a finished
 * row what became of it (as the turn's notification says).
 */
export type IslandGoal =
  | { status: 'active'; turn: number; maxTurns: number }
  | { status: 'achieved' | 'paused' | 'blocked' }

export interface IslandSession {
  id: string
  title: string
  /** Folder name of the session's workspace. */
  workspace: string | null
  state: SessionState
  /** What the agent asked, while it waits on the user. */
  question: string | null
  /** The open question's id; present once the shell has read it from the server. */
  questionId?: string | null
  /** The server's name, when the sessions come from more than one server. */
  server?: string | null
  /** Absent from older shells. */
  goal?: IslandGoal | null
  /** On a finished row: which finish it is (each one is new). Absent from older shells. */
  finishedSeq?: number | null
  /**
   * The island's own: a waiting session whose question was put off with
   * "Later". It still waits, so it stays listed, but no longer calls for
   * attention until a new question comes (see {@link deferLater}).
   */
  deferred?: boolean
}

/** A followed server the shell can't talk to. */
export interface UnreachableServer {
  id: string
  name: string
  /** `unreachable`, or `key_rejected` when it refused the saved access key. */
  reason: 'unreachable' | 'key_rejected'
}

export interface IslandStatus {
  /** Bumped on every change. */
  seq: number
  /** Waiting-on-the-user sessions first. */
  sessions: IslandSession[]
  /** Finished sessions not opened yet, newest first. */
  unread: IslandSession[]
  /** Servers that dropped off; absent from older shells. */
  unreachable?: UnreachableServer[]
  /** Finished sessions past the ones in `unread` ("+N more"); absent from older shells. */
  moreUnread?: number
}

export interface NotchGeometry {
  hasNotch: boolean
  width: number
  height: number
}

/** Settings → Desktop → Agent status in the notch (stored by the shell). */
export interface IslandSettings {
  enabled: boolean
  showWhenFrontmost: boolean
  showFinished: boolean
  /** Open the list when the pointer rests on the pill; off: it opens on a click. */
  expandOnHover: boolean
}

export const DEFAULT_ISLAND_SETTINGS: IslandSettings = {
  enabled: true,
  showWhenFrontmost: true,
  showFinished: true,
  expandOnHover: true,
}

export interface IslandView {
  status: IslandStatus
  geometry: NotchGeometry
  settings: IslandSettings
}

/** The pointer over the canvas, in CSS pixels, from the shell's polling. */
export interface IslandPointer {
  inside: boolean
  x: number
  y: number
}

/**
 * `deferred`: only questions put off with "Later" are left; the pill keeps a
 * quiet mark for them.
 */
export type IslandMode = 'hidden' | 'running' | 'needs_input' | 'done' | 'deferred' | 'offline' | 'expanded'

/** A session that waits on the user and has not been put off. */
const waitsNow = (s: IslandSession): boolean => s.state === 'needs_input' && !s.deferred
/** A question put off with "Later", still waiting. */
const isDeferred = (s: IslandSession): boolean => s.state === 'needs_input' && s.deferred === true

/**
 * Each of the compact pill's two wings, either side of the notch: the state's
 * symbol on the left, the number of sessions it stands for on the right. The
 * symbol's shape tells the state (a dot, a spinner, a check, an alert, a
 * crossed-out Wi-Fi), never its colour alone; the words stay for screen
 * readers and in the list a click (or hover, if chosen) opens. Equal wings
 * keep the pill centred on the notch, so it opens out evenly.
 */
export const WING_WIDTH = 36
/** What the pill shrinks into on a screen without a notch. */
export const PLAIN_HIDDEN_WIDTH = 40
/** Width of the pill on a screen without a notch: the same two wings, side by side. */
export const PLAIN_WIDTH = 2 * WING_WIDTH
export const EXPANDED_WIDTH = 400
/** Room on each side of the notch for the open pill's count and Dashboard. */
export const OPEN_WING_WIDTH = 120
/** Concave corners where the pill meets the top of the screen (island.css --island-ear). */
export const EAR_WIDTH = 8
/** The canvas the pill lives in (CANVAS_* in island.rs). */
export const CANVAS_WIDTH = 460
export const CANVAS_HEIGHT = 380

/**
 * What the pill shows when it is not expanded. Attention first: a session
 * waiting on you, then finished work you have not read (even while others
 * still run), then running work, then questions put off for later.
 */
export function compactMode(
  sessions: readonly IslandSession[],
  unread: readonly IslandSession[],
  unreachable: readonly UnreachableServer[] = [],
): Exclude<IslandMode, 'expanded'> {
  if (sessions.some(waitsNow)) return 'needs_input'
  if (unread.length > 0) return 'done'
  if (sessions.some((s) => s.state === 'running')) return 'running'
  if (sessions.some(isDeferred)) return 'deferred'
  return unreachable.length > 0 ? 'offline' : 'hidden'
}

/**
 * What the island draws. The list opens on hover only when that is chosen
 * (`settings.expandOnHover`); otherwise on a click (`pinned`).
 */
export function islandMode(
  sessions: readonly IslandSession[],
  unread: readonly IslandSession[],
  hovered: boolean,
  settings: IslandSettings,
  pinned = false,
  unreachable: readonly UnreachableServer[] = [],
): IslandMode {
  const mode = compactMode(sessions, unread, unreachable)
  return mode !== 'hidden' && (pinned || (hovered && settings.expandOnHover)) ? 'expanded' : mode
}

/** The pill's width. `hidden` is the size it shrinks into: the notch itself. */
export function islandWidth(mode: IslandMode, geometry: NotchGeometry): number {
  const { hasNotch, width } = geometry
  if (mode === 'hidden') return hasNotch ? width : PLAIN_HIDDEN_WIDTH
  if (mode === 'expanded') return Math.min(Math.max(hasNotch ? width + 2 * OPEN_WING_WIDTH : width, EXPANDED_WIDTH), CANVAS_WIDTH - 2 * EAR_WIDTH)
  return hasNotch ? width + 2 * WING_WIDTH : PLAIN_WIDTH
}

/**
 * The pill's click and hover area for the shell: the pill and its two
 * corners. The pill is always centred on the notch (or the screen), so it
 * has no sideways shift.
 */
export function islandHitBox(width: number): { width: number; shift: number } {
  return { width: width + 2 * EAR_WIDTH, shift: 0 }
}

/**
 * The number in the compact pill's right wing, in {@link compactMode}'s
 * order. Finished sessions count those behind "+N more" (`moreUnread`) too.
 */
export function compactCount(
  sessions: readonly IslandSession[],
  unread: readonly IslandSession[],
  unreachable: readonly UnreachableServer[] = [],
  moreUnread = 0,
): number {
  const waiting = sessions.filter(waitsNow).length
  if (waiting > 0) return waiting
  if (unread.length > 0) return unread.length + moreUnread
  const running = sessions.filter((s) => s.state === 'running').length
  if (running > 0) return running
  const deferred = sessions.filter(isDeferred).length
  return deferred > 0 ? deferred : unreachable.length
}

/** The right wing's number, kept to what fits: "99+" past 99. */
export function countLabel(count: number): string {
  return count > 99 ? '99+' : String(count)
}

/** The pill's height: the notch's, or that plus the session list when expanded. Without a notch the list's first line is the bar's own. */
export function islandHeight(mode: IslandMode, geometry: NotchGeometry, listHeight: number): number {
  if (mode !== 'expanded') return geometry.height
  return Math.min(geometry.height + listHeight, CANVAS_HEIGHT)
}

/**
 * How a finished row ended, as its notification says: a failed turn first
 * (the shell's `Finish::of` reads it the same way), then what became of a
 * goal its last turn worked on, else plain done.
 */
export type Finish = 'failed' | 'blocked' | 'paused' | 'achieved' | 'done'

/** The words for each {@link Finish}: the notification's, on the pill and on the row alike. */
export const FINISH_WORD: Record<Finish, string> = {
  failed: 'Failed',
  blocked: 'Goal blocked',
  paused: 'Goal paused',
  achieved: 'Goal achieved',
  done: 'Done',
}

export function finishOf(session: IslandSession): Finish {
  if (session.state === 'failed') return 'failed'
  const goal = session.goal?.status
  return goal && goal !== 'active' ? goal : 'done'
}

/** A finish that went wrong: it takes the alert mark. */
const wentWrong = (finish: Finish): boolean => finish === 'failed' || finish === 'blocked'

/**
 * What the pill's mark says about the finished rows: one row's own finish;
 * of several, a failure, else a blocked goal, else done. A failure among
 * finishes is never hidden behind a check.
 */
export function compactFinish(unread: readonly IslandSession[], moreUnread = 0): Finish {
  if (unread.length === 1 && moreUnread === 0) return finishOf(unread[0])
  const finishes = unread.map(finishOf)
  if (finishes.includes('failed')) return 'failed'
  return finishes.includes('blocked') ? 'blocked' : 'done'
}

/** "Goal 7/50" while a goal works; null otherwise (a finished row says what became of it). */
export function goalProgress(session: IslandSession): string | null {
  const goal = session.goal
  return goal?.status === 'active' ? `Goal ${goal.turn}/${goal.maxTurns}` : null
}

const sessionCount = (n: number) => (n === 1 ? '1 session' : `${n} sessions`)

/**
 * The short labels of the pill, in {@link compactMode}'s order. One
 * vocabulary on every surface: Needs you / Done / Failed / Can't reach.
 * Running work has no word (its spinner says it), only a goal's progress.
 * Of several finishes, a failure leads and says how many of them failed.
 */
export function compactLabels(
  sessions: readonly IslandSession[],
  unread: readonly IslandSession[],
  unreachable: readonly UnreachableServer[] = [],
  moreUnread = 0,
): { lead: string; detail: string } {
  const waiting = sessions.filter(waitsNow)
  if (waiting.length > 0) {
    return { lead: 'Needs you', detail: waiting.length === 1 ? waiting[0].title : `${waiting.length} sessions` }
  }
  if (unread.length > 0) {
    const total = unread.length + moreUnread
    const finish = compactFinish(unread, moreUnread)
    if (total === 1) return { lead: FINISH_WORD[finish], detail: unread[0].title }
    if (!wentWrong(finish)) return { lead: FINISH_WORD.done, detail: sessionCount(total) }
    const wrong = unread.filter((s) => finishOf(s) === finish).length
    return { lead: FINISH_WORD[finish], detail: wrong === total ? sessionCount(total) : `${wrong} of ${sessionCount(total)}` }
  }
  // Running work says no word: the spinner and the count say it.
  const running = sessions.filter((s) => s.state === 'running')
  if (running.length > 0) {
    if (running.length === 1) return { lead: goalProgress(running[0]) ?? '', detail: running[0].title }
    return { lead: '', detail: `${running.length} sessions` }
  }
  const deferred = sessions.filter(isDeferred)
  if (deferred.length > 0) {
    return { lead: 'Needs you', detail: deferred.length === 1 ? deferred[0].title : `${deferred.length} sessions` }
  }
  if (unreachable.length > 0) {
    return { lead: "Can't reach", detail: unreachable.length === 1 ? unreachable[0].name : `${unreachable.length} servers` }
  }
  return { lead: '', detail: '' }
}

/** The session a click on the pill itself opens: the one its labels name first. */
export function primarySessionId(sessions: readonly IslandSession[], unread: readonly IslandSession[]): string | null {
  const waiting = sessions.find(waitsNow)
  const running = sessions.find((s) => s.state === 'running')
  return waiting?.id ?? unread[0]?.id ?? running?.id ?? sessions.find(isDeferred)?.id ?? null
}

/**
 * The expanded list: waiting sessions, then the questions put off for
 * later (they still wait), then unread finished ones, then running ones.
 */
export function listOrder(sessions: readonly IslandSession[], unread: readonly IslandSession[]): IslandSession[] {
  const waiting = sessions.filter(waitsNow)
  const deferred = sessions.filter(isDeferred)
  const running = sessions.filter((s) => s.state === 'running')
  return [...waiting, ...deferred, ...unread, ...running]
}

/** The open list's first line: "1 needs you, 2 working, 1 done". */
export function countsLine(sessions: readonly IslandSession[], unread: readonly IslandSession[], moreUnread = 0): string {
  const wrong = unread.filter((s) => wentWrong(finishOf(s))).length
  const counts: [number, string, string][] = [
    [sessions.filter((s) => s.state === 'needs_input').length, 'needs you', 'need you'],
    [sessions.filter((s) => s.state === 'running').length, 'working', 'working'],
    [wrong, 'failed', 'failed'],
    [unread.length - wrong + moreUnread, 'done', 'done'],
  ]
  return counts.filter(([n]) => n > 0).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(', ')
}

/** Where each row runs, naming only what tells the rows apart: nothing when all share one workspace. */
export function rowPlaces(rows: readonly IslandSession[]): string[] {
  const differ = (key: 'server' | 'workspace') => new Set(rows.map((row) => row[key] ?? null)).size > 1
  const server = differ('server')
  const workspace = differ('workspace')
  return rows.map((row) => [server && row.server, workspace && row.workspace].filter(Boolean).join(', '))
}

/**
 * What "Later" remembers about a waiting row: it calls for attention again
 * when this changes (a new question, the turn moving on), not before.
 */
export function rowSignature(session: IslandSession): string {
  return [session.state, session.questionId ?? ''].join('|')
}

/** What "Later" remembers about an unreachable server: it comes back after it recovers and drops again. */
export function serverSignature(server: UnreachableServer): string {
  return `${server.id}|${server.reason}`
}

/**
 * `sessions` with the waiting ones put off until later, and not changed
 * since, marked `deferred`: a question is never dropped, only quietened.
 */
export function deferLater(sessions: readonly IslandSession[], later: ReadonlyMap<string, string>): IslandSession[] {
  return sessions.map((s) => (s.state === 'needs_input' && later.get(s.id) === rowSignature(s) ? { ...s, deferred: true } : s))
}

/** The unreachable servers not put off until later. */
export function serversWithoutLater(servers: readonly UnreachableServer[], later: ReadonlyMap<string, string>): UnreachableServer[] {
  return servers.filter((server) => later.get(`server:${server.id}`) !== serverSignature(server))
}
