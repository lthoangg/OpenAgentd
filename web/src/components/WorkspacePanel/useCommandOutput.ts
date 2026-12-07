/**
 * Follows one background command's output for its dock tab. The first read
 * takes the end of the log; each later one asks only for the bytes after
 * the last (``from``). It reads again once a second while the command runs
 * and the tab is on show, at once while a read left output behind (a log
 * longer than one read), and stops when the command has ended and all of
 * its output is in.
 *
 * What the reads have found is one state (``command-output-state``), held
 * in a ref so the read loop folds each answer into the state as it is now;
 * ``shown`` mirrors it for drawing.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { getCommandOutput } from '@/api/client'

import { NO_OUTPUT_YET, commandOutputMachine, outputShown, readAfter, readsMore, type CommandOutputEvent } from './command-output-state'

export type { CommandInfo } from './command-output-state'

export const POLL_MS = 1000

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

/**
 * The command's state and output; ``active`` false (the tab not on show)
 * pauses the reads. ``refresh`` reads again now (after a Stop).
 */
export function useCommandOutput(sessionId: string, number: number, active: boolean) {
  const commandOutput = useRef(NO_OUTPUT_YET)
  const [shown, setShown] = useState(NO_OUTPUT_YET)
  const move = useCallback((event: CommandOutputEvent) => {
    commandOutput.current = commandOutputMachine.transition(commandOutput.current, event)
    setShown(commandOutput.current)
  }, [])
  const [wake, setWake] = useState(0)

  useEffect(() => {
    move({ type: 'reset' })
  }, [sessionId, number, move])

  useEffect(() => {
    if (!active) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const read = async () => {
      if (cancelled) return
      if (pageHidden()) {
        timer = setTimeout(read, POLL_MS)
        return
      }
      let delay: number | null = POLL_MS
      try {
        const res = await getCommandOutput(sessionId, number, readAfter(commandOutput.current))
        if (cancelled) return
        move({ type: 'read', res })
        const behind = !!res?.output && res.output.next < res.output.size
        delay = !readsMore(res) ? null : behind ? 0 : POLL_MS
      } catch (err) {
        if (cancelled) return
        move({ type: 'readFailed', message: err instanceof Error ? err.message : String(err) })
      }
      if (delay !== null && !cancelled) timer = setTimeout(read, delay)
    }
    void read()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [active, sessionId, number, wake, move])

  const refresh = useCallback(() => setWake((n) => n + 1), [])
  return { ...outputShown(shown), refresh }
}
