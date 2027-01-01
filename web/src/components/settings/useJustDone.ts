/**
 * A word a button says for a moment once its work is done ("Saved",
 * "Reloaded"), where the work shows: no toast over the page just saved.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

/** Long enough to read beside the button. */
export const JUST_DONE_MS = 2000

export function useJustDone(): [done: boolean, markDone: () => void] {
  const [done, setDone] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const markDone = useCallback(() => {
    window.clearTimeout(timer.current)
    setDone(true)
    timer.current = window.setTimeout(() => setDone(false), JUST_DONE_MS)
  }, [])
  return [done, markDone]
}
