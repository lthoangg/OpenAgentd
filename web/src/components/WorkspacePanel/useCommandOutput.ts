/**
 * Follows one background command's output for its dock tab. The first read
 * takes the end of the log; each later one asks only for the bytes after
 * the last (``from``). It reads again once a second while the command runs
 * and the tab is on show, at once while a read left output behind (a log
 * longer than one read), and stops when the command has ended and all of
 * its output is in.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { getCommandOutput } from '@/api/client'
import type { CommandOutputResponse } from '@/api/types'
import { appendOutput } from '@/utils/command-output-text'

export const POLL_MS = 1000

export type CommandInfo = Omit<CommandOutputResponse, 'output'>

export interface CommandOutputState {
  /** ``null`` until the first read answers. */
  info: CommandInfo | null
  text: string
  /** Output before ``text`` is not shown: the log was longer than a read, or the tab dropped it. */
  earlierHidden: boolean
  /** The log is gone (an old session, or files cleaned up). */
  logGone: boolean
  /** The session has no such command. */
  missing: boolean
  error: string | null
}

const INITIAL: CommandOutputState = { info: null, text: '', earlierHidden: false, logGone: false, missing: false, error: null }

/** The next state after one read that answered ``res``; ``next`` is where the read after it starts. */
export function applyRead(state: CommandOutputState, res: CommandOutputResponse | null, first: boolean): { state: CommandOutputState; next: number | undefined; more: boolean } {
  if (!res) return { state: { ...state, missing: true, error: null }, next: undefined, more: false }
  const { output, ...info } = res
  if (!output) return { state: { ...state, info, logGone: true, error: null }, next: undefined, more: info.running }
  const restart = first || output.reset
  const added = appendOutput(restart ? '' : state.text, output.text)
  const earlierHidden = (restart ? output.earlier_hidden : state.earlierHidden) || added.dropped
  const more = info.running || output.next < output.size
  return { state: { info, text: added.text, earlierHidden, logGone: false, missing: false, error: null }, next: output.next, more }
}

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

/**
 * The command's state and output; ``active`` false (the tab not on show)
 * pauses the reads. ``refresh`` reads again now (after a Stop).
 */
export function useCommandOutput(sessionId: string, number: number, active: boolean): CommandOutputState & { refresh: () => void } {
  const [state, setState] = useState<CommandOutputState>(INITIAL)
  const stateRef = useRef(state)
  const nextRef = useRef<number | undefined>(undefined)
  const firstRef = useRef(true)
  const [wake, setWake] = useState(0)

  useEffect(() => {
    stateRef.current = INITIAL
    nextRef.current = undefined
    firstRef.current = true
    setState(INITIAL)
  }, [sessionId, number])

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
        const res = await getCommandOutput(sessionId, number, firstRef.current ? undefined : nextRef.current)
        if (cancelled) return
        const step = applyRead(stateRef.current, res, firstRef.current)
        firstRef.current = step.next === undefined
        nextRef.current = step.next
        stateRef.current = step.state
        setState(step.state)
        const behind = !!res?.output && res.output.next < res.output.size
        delay = !step.more ? null : behind ? 0 : POLL_MS
      } catch (err) {
        if (cancelled) return
        const next = { ...stateRef.current, error: err instanceof Error ? err.message : String(err) }
        stateRef.current = next
        setState(next)
      }
      if (delay !== null && !cancelled) timer = setTimeout(read, delay)
    }
    void read()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [active, sessionId, number, wake])

  const refresh = useCallback(() => setWake((n) => n + 1), [])
  return { ...state, refresh }
}
