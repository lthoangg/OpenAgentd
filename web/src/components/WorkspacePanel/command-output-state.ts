import type { CommandOutputResponse } from '@/api/types'
import { appendOutput } from '@/utils/command-output-text'
import { defineMachine } from '@/utils/machine'

export type CommandInfo = Omit<CommandOutputResponse, 'output'>

/**
 * One background command's output in its tab (``useCommandOutput``).
 *
 * - ``waiting``: no read has answered yet.
 * - ``missing``: the session has no such command (any more); ``info`` is
 *   what the tab knew of it, so its toolbar keeps the name.
 * - ``logGone``: the command is known, its log is not (an old session, or
 *   files cleaned up).
 * - ``following``: ``text`` is the output so far; ``next`` is where the next
 *   read starts. ``earlierHidden`` when output before ``text`` is not shown.
 *
 * ``error`` is the last read's failure, shown while the reads go on; the
 * next answer clears it. A read that answers anything moves from any state:
 * a command can be deleted, its log removed or cut back at any time.
 */
export type CommandOutput =
  | { kind: 'waiting'; error: string | null }
  | { kind: 'missing'; info: CommandInfo | null }
  | { kind: 'logGone'; info: CommandInfo; earlierHidden: boolean; error: string | null }
  | { kind: 'following'; info: CommandInfo; text: string; earlierHidden: boolean; next: number; error: string | null }

export type CommandOutputEvent =
  /** A read answered: ``null`` when the session has no such command. */
  | { type: 'read'; res: CommandOutputResponse | null }
  | { type: 'readFailed'; message: string }
  /** The tab follows another command. */
  | { type: 'reset' }

export const NO_OUTPUT_YET: CommandOutput = { kind: 'waiting', error: null }

function afterRead(state: CommandOutput, res: CommandOutputResponse | null): CommandOutput {
  if (!res) return { kind: 'missing', info: state.kind === 'logGone' || state.kind === 'following' || state.kind === 'missing' ? state.info : null }
  const { output, ...info } = res
  const earlier = state.kind === 'following' || state.kind === 'logGone' ? state.earlierHidden : false
  if (!output) return { kind: 'logGone', info, earlierHidden: earlier, error: null }
  // Only output that follows on from what shows is added; a first read or a log cut back starts over.
  const restart = state.kind !== 'following' || output.reset
  const added = appendOutput(restart ? '' : state.text, output.text)
  const earlierHidden = (restart ? output.earlier_hidden : earlier) || added.dropped
  return { kind: 'following', info, text: added.text, earlierHidden, next: output.next, error: null }
}

const reads = {
  read: (s: CommandOutput, e: { res: CommandOutputResponse | null }) => afterRead(s, e.res),
  reset: () => NO_OUTPUT_YET,
}

export const commandOutputMachine = defineMachine<CommandOutput, CommandOutputEvent>('command output', {
  waiting: { ...reads, readFailed: (_, e) => ({ kind: 'waiting', error: e.message }) },
  // A missing command says so; a failed read changes nothing it shows.
  missing: { ...reads, readFailed: (s) => s },
  logGone: { ...reads, readFailed: (s, e) => ({ ...s, error: e.message }) },
  following: { ...reads, readFailed: (s, e) => ({ ...s, error: e.message }) },
})

/** Where the next read starts: after the output shown, or (``undefined``) from the end of the log. */
export const readAfter = (s: CommandOutput): number | undefined => (s.kind === 'following' ? s.next : undefined)

/** Whether to read again after this answer: the command runs, or output is still behind. */
export function readsMore(res: CommandOutputResponse | null): boolean {
  if (!res) return false
  if (!res.output) return res.running
  return res.running || res.output.next < res.output.size
}

/** What the tab draws from the state. */
export function outputShown(s: CommandOutput): {
  info: CommandInfo | null
  text: string
  earlierHidden: boolean
  logGone: boolean
  missing: boolean
  error: string | null
} {
  switch (s.kind) {
    case 'waiting':
      return { info: null, text: '', earlierHidden: false, logGone: false, missing: false, error: s.error }
    case 'missing':
      return { info: s.info, text: '', earlierHidden: false, logGone: false, missing: true, error: null }
    case 'logGone':
      return { info: s.info, text: '', earlierHidden: s.earlierHidden, logGone: true, missing: false, error: s.error }
    case 'following':
      return { info: s.info, text: s.text, earlierHidden: s.earlierHidden, logGone: false, missing: false, error: s.error }
  }
}
