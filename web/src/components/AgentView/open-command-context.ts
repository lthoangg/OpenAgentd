/**
 * Opens a background command's output in the dock, for the transcript that
 * started it. The transcript provides it with its own session bound, and
 * only where a dock can show the tab (a workspace is open); rows read
 * ``null`` elsewhere and offer nothing to click.
 */
import { createContext, useContext } from 'react'

export type OpenCommand = (number: number, title: string) => void

export const OpenCommandContext = createContext<OpenCommand | null>(null)

export function useOpenCommand(): OpenCommand | null {
  return useContext(OpenCommandContext)
}

/**
 * The transcript's background commands still running: each number with when
 * it started (Unix milliseconds, `null` when unknown). A row that started one
 * reads it to keep looking busy, with a clock, until the command exits.
 */
export type RunningCommands = ReadonlyMap<number, number | null>

const NONE: RunningCommands = new Map()

export const RunningCommandsContext = createContext<RunningCommands>(NONE)

/** When command ``number`` started, if it still runs; ``undefined`` once it has ended. */
export function useRunningCommand(number: number | null): number | null | undefined {
  const running = useContext(RunningCommandsContext)
  return number === null ? undefined : running.get(number)
}
