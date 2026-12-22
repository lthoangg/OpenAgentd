/**
 * The session's run as this client knows it (``web/src/AGENTS.md`` → State
 * machines), and the one place each agent's status is written.
 *
 * ``sessionRun`` answers "is a turn live here?": an agent is working, the
 * lead waits on the user's answer, or this client just started or resumed a
 * turn (a send, a compact, an answer) and no agent has said so yet. Every
 * "working" flag the UI reads (Stop, Undo, the dots, the composer) is
 * ``isRunLive`` over it. ``rowMarked`` remembers that the sidebar row was
 * already told the session runs: every member of a team reports ``working``,
 * and one patch per turn is enough. ``stop`` is where a Stop stands while
 * the turn runs: none asked, the interrupt in flight, or it failed (the turn
 * still runs, and the Stop button says so). ``since`` is when the turn
 * began (a send, a compact, an injected message, the first frame of text or
 * a tool) or ``null`` while it has produced nothing; ``restart`` is the lead's
 * ``currentBlocks`` length when an answer restarted the turn with no new
 * user message, so "about to respond" is derived (``isAwaitingRestartOutput``)
 * and ends with the run. Both go with the run, so there is no marker on an
 * agent stream to clear.
 *
 * Each agent's own status (``AgentStream.status``) mirrors the backend's
 * member state (``appv3/crates/agent/data/session_states.json``); the server
 * owns that machine, so any status may follow any other. It is written only
 * through ``setAgentStatus`` here, beside the run it feeds.
 */
import { defineMachine } from '@/utils/machine'
import type { AgentStore, AgentStream, SessionStatus } from './types'

/** Where a Stop stands inside a running turn. */
type StopPhase =
  | { kind: 'none' }
  /** The interrupt was sent; the reload that adopts the server's word has not landed. */
  | { kind: 'interrupting' }
  /** The interrupt failed; the turn still runs and Stop may be tried again. */
  | { kind: 'failed'; message: string }

export type SessionRun =
  | { kind: 'idle' }
  | { kind: 'running'; rowMarked: boolean; stop: StopPhase; since: number | null; restart: number | null }

export type RunEvent =
  /** This client started or resumed a turn: a send, a compact, an answer, an injected message. */
  | { type: 'start' }
  /** The agents' statuses changed; ``live`` is whether any agent is still mid-turn. */
  | { type: 'report'; live: boolean }
  /** The server's word on whether the turn runs: a history page. */
  | { type: 'snapshot'; live: boolean }
  /** The turn's start is known (a send, a compact, an injected message, a first frame) or cleared (``null``). */
  | { type: 'mark_turn'; at: number | null }
  /** An answer restarted the turn with no new user message; ``atBlocks`` is the lead's live block count. */
  | { type: 'restart'; atBlocks: number }
  /** The turn failed, or could not start (the send or compact was refused). */
  | { type: 'end' }
  /** The sidebar row was patched to running. */
  | { type: 'row_marked' }
  /** The sidebar row may no longer say running (patched off, or the feed reattached). */
  | { type: 'row_unmarked' }
  /** Stop was asked for. A second one while ``interrupting`` changes nothing. */
  | { type: 'stop_requested' }
  /** The interrupt failed. */
  | { type: 'stop_failed'; message: string }
  /** The interrupt landed and the reload found the turn still running. */
  | { type: 'stop_settled' }
  /** A switch to another session, or a new draft. */
  | { type: 'reset' }

export const RUN_IDLE: SessionRun = { kind: 'idle' }

const NO_STOP: StopPhase = { kind: 'none' }
const running = (rowMarked = false): SessionRun => ({ kind: 'running', rowMarked, stop: NO_STOP, since: null, restart: null })
const toIdle = (): SessionRun => RUN_IDLE

export const runMachine = defineMachine<SessionRun, RunEvent>('session run', {
  idle: {
    start: () => running(),
    report: (s, e) => (e.live ? running() : s),
    snapshot: (s, e) => (e.live ? running() : s),
    // A frame of a turn that already ended, or a send's rollback after it did: nothing runs to mark.
    mark_turn: (s) => s,
    restart: (s) => s,
    // A failure report or a refused send after the turn already ended.
    end: (s) => s,
    // The feed reattached, or a stopped row was patched again: nothing to forget.
    row_unmarked: (s) => s,
    // The turn ended while the interrupt was in flight: there is nothing left to stop.
    stop_failed: (s) => s,
    stop_settled: (s) => s,
    reset: toIdle,
  },
  running: {
    // A new turn is a new chance: a failed Stop no longer applies to it.
    start: (s) => (s.stop.kind === 'failed' ? { ...s, stop: NO_STOP } : s),
    report: (s, e) => (e.live ? s : RUN_IDLE),
    snapshot: (s, e) => (e.live ? s : RUN_IDLE),
    mark_turn: (s, e) => (s.since === e.at ? s : { ...s, since: e.at }),
    restart: (s, e) => ({ ...s, restart: e.atBlocks }),
    end: toIdle,
    row_marked: (s) => ({ ...s, rowMarked: true }),
    row_unmarked: (s) => ({ ...s, rowMarked: false }),
    // A second click while the interrupt is in flight sends nothing: ``canRequestStop`` says so.
    stop_requested: (s) => (s.stop.kind === 'interrupting' ? s : { ...s, stop: { kind: 'interrupting' } }),
    stop_failed: (s, e) => ({ ...s, stop: { kind: 'failed', message: e.message } }),
    stop_settled: (s) => ({ ...s, stop: NO_STOP }),
    reset: toIdle,
  },
})

/** True while a turn is live in this session: Stop applies and Undo waits. */
export function isRunLive(run: SessionRun): boolean {
  return run.kind === 'running'
}

export type StopKind = StopPhase['kind']

/** Where the Stop stands: ``none`` while nothing runs. */
export function stopPhase(run: SessionRun): StopKind {
  return run.kind === 'running' ? run.stop.kind : 'none'
}

/** When the live turn began, or ``null``: nothing runs, or it has produced nothing yet. */
export function runSince(run: SessionRun): number | null {
  return run.kind === 'running' ? run.since : null
}

/**
 * An answered question restarted the lead's turn and it has produced
 * nothing yet, so the UI shows "about to respond" dots.
 *
 * Derived, never stored. Content arriving grows the lead's ``currentBlocks``
 * past the mark taken at the restart, so this falls false by itself. The
 * lead's ``status`` carries the rest: only a ``working`` lead can still be
 * about to respond, so a turn that failed or parked on another question
 * stops matching whether or not an event said so. The run carries the mark
 * and drops it when the run ends, which also covers a client that missed the
 * whole resumed turn and learns the outcome from a history fetch.
 */
export function isAwaitingRestartOutput(state: Pick<AgentStore, 'sessionRun' | 'leadName' | 'agentStreams'>): boolean {
  const run = state.sessionRun
  if (run.kind !== 'running' || run.restart === null) return false
  const lead = state.leadName ? state.agentStreams[state.leadName] : undefined
  return lead?.status === 'working' && lead.currentBlocks.length <= run.restart
}

/** A Stop may be sent: a turn runs and no interrupt is already in flight. */
export function canRequestStop(run: SessionRun): boolean {
  return run.kind === 'running' && run.stop.kind !== 'interrupting'
}

/** A session run for a store seed: live (since when, if known) or idle. */
export function runOf(live: boolean, since: number | null = null): SessionRun {
  return live ? { kind: 'running', rowMarked: false, stop: NO_STOP, since, restart: null } : RUN_IDLE
}

/** The name the lead has until the store learns the real one (the first send, a history page). */
export const DEFAULT_LEAD = 'openagentd'

/**
 * The lead is mid-turn: a run is live *and* the lead's own mirrored status
 * says ``working``. The one meaning of "the lead is working", for the run
 * bar, for a send picking its steer branch, and anything else asking. A
 * status alone is not enough (a run that ended can leave it stale); the run
 * alone is not enough (a member may be working, or the lead may wait on an
 * answer).
 */
export function isLeadWorking(state: Pick<AgentStore, 'sessionRun' | 'leadName' | 'agentStreams'>): boolean {
  return isRunLive(state.sessionRun) && state.agentStreams[state.leadName || DEFAULT_LEAD]?.status === 'working'
}

type RunDraft = Pick<AgentStore, 'sessionRun' | 'sessionId' | 'cacheInvalidations'>

/**
 * Apply ``event`` to the run. A turn that ends (the run leaves ``running``
 * for any reason but a switch away) queues ``turn_ended``, so what a turn may
 * change that no other event names is read again in one place rather than by
 * each hook remembering the last run.
 */
export function applyRun(
  draft: Pick<AgentStore, 'sessionRun'> & Partial<Pick<AgentStore, 'cacheInvalidations' | '_workspace'>>,
  event: RunEvent,
): void {
  const wasLive = isRunLive(draft.sessionRun)
  draft.sessionRun = runMachine.transition(draft.sessionRun, event)
  if (wasLive && !isRunLive(draft.sessionRun) && event.type !== 'reset') {
    draft.cacheInvalidations?.push({ kind: 'turn_ended', workspace: draft._workspace ?? null })
  }
}

/** Tell the sidebar row the session runs, once per turn. Only while a turn is live. */
export function markRowRunning(draft: RunDraft): void {
  const run = draft.sessionRun
  if (!draft.sessionId || run.kind !== 'running' || run.rowMarked) return
  applyRun(draft, { type: 'row_marked' })
  draft.cacheInvalidations.push({ kind: 'session_running', sessionId: draft.sessionId, running: true })
}

/**
 * Tell the sidebar row the session runs AND waits on a tool approval: the
 * row keeps its needs-input mark, which a plain running patch (markRowRunning,
 * or a replayed ``agent_status: working``) would clear. Sent when the session
 * stream opens the card; the mark comes back with the global
 * ``session_activity`` (``working``) when the last approval resolves.
 */
export function markRowWaiting(draft: RunDraft): void {
  if (!draft.sessionId) return
  let run = draft.sessionRun
  if (run.kind !== 'running') {
    applyRun(draft, { type: 'snapshot', live: true })
    run = draft.sessionRun
  }
  // Marked here too, so a later running patch of this turn (another member's
  // status, a reattach) does not clear the mark the approval just earned.
  if (run.kind === 'running' && !run.rowMarked) applyRun(draft, { type: 'row_marked' })
  draft.cacheInvalidations.push({ kind: 'session_running', sessionId: draft.sessionId, running: true, needsInput: true })
}

/** Tell the sidebar row the session no longer runs. */
export function markRowStopped(draft: RunDraft, sessionId: string | null = draft.sessionId): void {
  applyRun(draft, { type: 'row_unmarked' })
  if (sessionId) draft.cacheInvalidations.push({ kind: 'session_running', sessionId, running: false })
}

/**
 * Statuses that mean "this agent's turn has not ended yet". A lead suspended
 * on ``ask_human`` emits no tokens but must still read as live, or the UI
 * would look finished with a question card still on screen.
 */
const LIVE_STATUSES: ReadonlySet<SessionStatus> = new Set(['working', 'waiting_input'])

export function isLiveStatus(status: SessionStatus): boolean {
  return LIVE_STATUSES.has(status)
}

/** True when any agent in the map is still mid-turn. */
function anyAgentLive(streams: Record<string, AgentStream>): boolean {
  return Object.values(streams).some((s) => isLiveStatus(s.status))
}

/**
 * The one writer of an agent's status, and of the error that comes with it:
 * ``error`` takes the message it stopped on (null when none was said), and
 * any other status clears it, so a later failure never shows an earlier one.
 */
export function setAgentStatus(stream: AgentStream, status: Exclude<SessionStatus, 'error'>): void
export function setAgentStatus(stream: AgentStream, status: 'error', error: string | null): void
export function setAgentStatus(stream: AgentStream, status: SessionStatus, error: string | null = null): void {
  stream.status = status
  stream.lastError = status === 'error' ? error : null
}

/** Re-read the run from the agents after their statuses changed. */
export function reportAgents(draft: Pick<AgentStore, 'sessionRun' | 'agentStreams'>): void {
  applyRun(draft, { type: 'report', live: anyAgentLive(draft.agentStreams) })
}

/** What a history page says about the run, against what this client showed. */
export interface SnapshotInput {
  /** The server says the lead's turn runs (``history.lead.running``). */
  leadRunning: boolean
  /** A question is open after this page (restored or live). */
  awaitingAnswer: boolean
  /** A tool approval is open after this page (the history page's
   *  ``approval_open``; the stream replays an open card only after this
   *  verdict). */
  approvalOpen: boolean
  /** The lead's live stream holds content newer than the page, so it stays. */
  leadKeepsLive: boolean
  /** This client showed a live turn when the page was read. */
  believedRunning: boolean
  /** The lead's status before the page lands. */
  leadStatus: SessionStatus
}

export interface SnapshotVerdict {
  /** The run event to apply, or ``null`` to keep the run as live frames left it. */
  run: RunEvent | null
  /** The lead's status after the page, or ``null`` to keep it. */
  leadStatus: Exclude<SessionStatus, 'error'> | null
  /** Patch the sidebar row: it runs, it stopped, or leave it. */
  row: 'running' | 'stopped' | null
}

/**
 * The run after a history page lands (``loadSession``), decided from what
 * the page says and what this client showed when it was read, never from
 * the flags the page is about to correct.
 *
 * - Live content newer than the page outranks it: the run and the lead's
 *   status stay as the live frames left them, except that a lead the client
 *   still showed running reads as working when the server agrees (the page
 *   may have just committed the bubble that showed the send was pending).
 * - Otherwise the page decides. A durable open question keeps the turn live
 *   and the lead waiting, even when the stream store forgot the turn after a
 *   daemon restart.
 * - A waiting approval leaves the row alone like an open question does (a
 *   running patch would clear the row's needs-input mark), but it does not
 *   park the lead: a waiting call does not pause the turn.
 * - A member does not keep the run live: it works in a session of its own,
 *   so this session has no turn to show or stop while only a member works.
 * - The sidebar row follows: marked running when the turn runs, cleared when
 *   the client believed it ran and the page says it ended. A session waiting
 *   on an answer or an approval is left alone, or the patch would clear its
 *   needs-input mark.
 */
export function reconcileSnapshot(input: SnapshotInput): SnapshotVerdict {
  const { leadRunning, awaitingAnswer, approvalOpen, leadKeepsLive, believedRunning, leadStatus } = input
  const row: SnapshotVerdict['row'] = awaitingAnswer || approvalOpen
    ? null
    : leadRunning
      ? 'running'
      : !leadKeepsLive && believedRunning ? 'stopped' : null
  if (leadKeepsLive) {
    const resumes = leadRunning && !awaitingAnswer && believedRunning && leadStatus === 'idle'
    return { run: null, leadStatus: resumes ? 'working' : null, row }
  }
  return {
    run: { type: 'snapshot', live: leadRunning || awaitingAnswer },
    leadStatus: awaitingAnswer ? 'waiting_input' : leadRunning ? 'working' : 'idle',
    row,
  }
}
