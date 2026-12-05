/**
 * How an agent started with ``team`` reads: a word first (Running, Done,
 * Failed, Needs you), a tone second, both from the shared vocabulary
 * (``lib/status``). The state is its link's (``TeamMember.status``,
 * ``appv3_agent::delegation::state``) and whether a turn runs in it now;
 * rows saved before the ``team`` merge keep their own words (``completed``,
 * ``waiting_lead``…), which map here too.
 */
import { STATUS, type StatusView } from '@/lib/status'

export interface TeamStatusView extends StatusView {
  /** Still going: the chip spins and the row runs an elapsed timer. */
  running: boolean
  /** Waiting on an answer: the dot shows, but no clock runs. */
  waiting: boolean
}

const RUNNING: TeamStatusView = { ...STATUS.running, running: true, waiting: false }
const DONE: TeamStatusView = { ...STATUS.done, running: false, waiting: false }
const FAILED: TeamStatusView = { ...STATUS.failed, running: false, waiting: false }
const NEEDS_YOU: TeamStatusView = { ...STATUS.needsYou, running: false, waiting: true }
const STOPPED: TeamStatusView = { ...STATUS.stopped, running: false, waiting: false }
const STALLED: TeamStatusView = { label: 'Stalled', tone: 'warning', running: false, waiting: true }
const HANDED_OFF: TeamStatusView = { label: 'Handed off', tone: 'neutral', running: false, waiting: false }

const BY_STATE: Record<string, TeamStatusView> = {
  // The link's states.
  working: RUNNING,
  stalled: STALLED,
  notified: FAILED,
  answered: DONE,
  stopped: STOPPED,
  handed_off: HANDED_OFF,
  // Words from before the merge, and from session rows.
  running: RUNNING,
  spawned: RUNNING,
  completed: DONE,
  done: DONE,
  error: FAILED,
  failed: FAILED,
  waiting_lead: NEEDS_YOU,
  waiting_input: NEEDS_YOU,
  idle: { ...STATUS.idle, running: false, waiting: false },
  sent: { label: 'Sent', tone: 'neutral', running: false, waiting: false },
}

/**
 * The view for a state, or ``null`` when there is none to show. An agent
 * with an open question needs an answer whatever its state says, and one
 * whose turn runs reads Running (a person may chat in a session that already
 * answered or failed). An unknown state keeps its own word.
 */
export function teamStatusView(status: string | null | undefined, opts: { running?: boolean; needsInput?: boolean } = {}): TeamStatusView | null {
  if (opts.needsInput) return NEEDS_YOU
  if (opts.running) return RUNNING
  const state = status?.trim()
  if (!state) return null
  return BY_STATE[state] ?? { label: state, tone: 'neutral', running: false, waiting: false }
}

/** ``mm:ss`` (``h:mm:ss`` past the hour) for a live elapsed timer. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000))
  const seconds = total % 60
  const minutes = Math.floor(total / 60) % 60
  const hours = Math.floor(total / 3600)
  const ss = String(seconds).padStart(2, '0')
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`
  return `${String(minutes).padStart(2, '0')}:${ss}`
}

/** An ISO timestamp from the API as epoch ms, or ``null`` when it is not one. */
export function parseStartedAt(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}
