/**
 * One status vocabulary (DESIGN.md → Status). A state reads with the same
 * word and the same tone on every surface: the sidebar, Scheduled tasks,
 * subagents, MCP servers, providers, Usage.
 *
 * Colour is kept for what needs a look: Needs you is orange, Failed is red,
 * and green means healthy (Ready, Connected). A finished state (Done,
 * Stopped, Paused) is quiet text, and a live one (Running, Starting…) spins.
 */
/** A chip's meaning tone; `components/ui/chip` draws it. */
export type ChipTone = 'neutral' | 'info' | 'success' | 'warning' | 'error'

export interface StatusView {
  label: string
  tone: ChipTone
  /** Live: the chip shows a spinner instead of a dot. */
  spinner?: true
}

export const STATUS = {
  needsYou: { label: 'Needs you', tone: 'warning' },
  needsSignIn: { label: 'Needs sign-in', tone: 'warning' },
  needsApproval: { label: 'Needs approval', tone: 'warning' },
  running: { label: 'Running', tone: 'info', spinner: true },
  starting: { label: 'Starting…', tone: 'info', spinner: true },
  done: { label: 'Done', tone: 'neutral' },
  stopped: { label: 'Stopped', tone: 'neutral' },
  paused: { label: 'Paused', tone: 'neutral' },
  scheduled: { label: 'Scheduled', tone: 'neutral' },
  idle: { label: 'Idle', tone: 'neutral' },
  inUse: { label: 'In use', tone: 'neutral' },
  next: { label: 'Next', tone: 'neutral' },
  off: { label: 'Off', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'error' },
  error: { label: 'Error', tone: 'error' },
  ready: { label: 'Ready', tone: 'success' },
  connected: { label: 'Connected', tone: 'success' },
  // Whether a computer answers: one set of words for the sidebar foot, the
  // phone's server page, Devices and the tray (it once read Online,
  // Unreachable, Not answering and Can't reach in four places).
  connecting: { label: 'Connecting…', tone: 'info', spinner: true },
  unreachable: { label: "Can't reach", tone: 'error' },
} as const satisfies Record<string, StatusView>

/**
 * A plan waiting for its review, in the same words on the transcript row,
 * the composer's strip, the Plan tab and what a screen reader hears:
 * "Needs you · plan rev 2".
 */
export function planReviewLabel(revision: number | null | undefined): string {
  return revision != null ? `${STATUS.needsYou.label} · plan rev ${revision}` : `${STATUS.needsYou.label} · plan to review`
}
