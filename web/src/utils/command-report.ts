/**
 * A background `shell` command's end report: a user row from `shell` whose
 * `extra.command_exit` says which command ended and how. The row's text is
 * what the agent reads (the outcome, the command, a caption, then the last
 * lines of output); the transcript draws it from `command_exit` instead.
 * A check-in on a command the session waits for (`extra.command_running`)
 * is laid out the same way and drawn as one that is still running.
 */
import { formatWholeSeconds } from '@/utils/format'

export interface CommandExit {
  number: number
  command: string
  description: string
  /**
   * It ended by itself, ran into the limit older versions had, or the user
   * stopped it; `running` for a check-in, which has no end yet.
   */
  end: 'exited' | 'timed_out' | 'stopped_by_user' | 'running'
  succeeded: boolean
  /** `null` when a signal ended it or it never exited by itself. */
  exitCode: number | null
  ranSeconds: number
  /** Lines of output in all, and how many of the last ones the report quotes. */
  lines: number
  shownLines: number
  logPath: string
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

/**
 * A message `shell` sent the session about its background commands: an end
 * report, or the note that a restart cut some off. Unlike a subagent's
 * report, it need not start a turn (nobody waits for a server).
 */
export function isShellNote(block: { type: string; extra?: Record<string, unknown> | null }): boolean {
  return block.type === 'user' && block.extra?.from_agent === 'shell'
}

/**
 * How a background command ended, when the row is its end report, or that
 * it still runs (`end: 'running'`), when the row is a check-in.
 */
export function commandExit(extra: unknown): CommandExit | null {
  const running = record(record(extra)?.command_running)
  const raw = running ?? record(record(extra)?.command_exit)
  if (!raw || typeof raw.number !== 'number') return null
  return {
    number: raw.number,
    command: text(raw.command),
    description: text(raw.description),
    end: running ? 'running' : raw.end === 'timed_out' || raw.end === 'stopped_by_user' ? raw.end : 'exited',
    succeeded: raw.succeeded === true,
    exitCode: typeof raw.exit_code === 'number' ? raw.exit_code : null,
    ranSeconds: count(raw.ran_seconds),
    lines: count(raw.lines),
    shownLines: count(raw.shown_lines),
    logPath: text(raw.log_path),
  }
}

/** The end of a sentence that starts with the command's name: "failed with exit code 3 after 8s". */
export function commandOutcome(exit: CommandExit): { text: string; failed: boolean } {
  const ran = formatWholeSeconds(exit.ranSeconds)
  const code = exit.exitCode === null || exit.exitCode === 0 ? '' : ` with exit code ${exit.exitCode}`
  if (exit.end === 'running') return { text: `is still running after ${ran}`, failed: false }
  if (exit.end === 'stopped_by_user') return { text: `was stopped after ${ran}`, failed: false }
  if (exit.end === 'timed_out') return { text: `timed out after ${ran}`, failed: true }
  if (exit.succeeded) return { text: `finished${code} in ${ran}`, failed: false }
  return { text: `failed${code} after ${ran}`, failed: true }
}

/** The quoted output: the report after its outcome, command and caption lines. */
export function commandOutput(content: string): string {
  return content.split('\n').slice(3).join('\n')
}
