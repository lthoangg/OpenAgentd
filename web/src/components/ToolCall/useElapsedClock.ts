import { useEffect, useState } from 'react'

import { formatDuration } from '@/utils/format'
import { subscribeLiveClock } from './liveClock'

/** The time now, read once a second on the shared clock while ``ticking``. */
export function useLiveNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    return subscribeLiveClock(setNow)
  }, [ticking])
  return now
}

/**
 * The time since ``startedAt``, in the app's one style (``2m 13s``), ticking
 * once a second on the shared clock while ``running``; ``null`` otherwise.
 * The subscription ends when the row stops running or unmounts, so a finished
 * row costs no timer.
 */
export function useElapsedClock(startedAt: number | null, running: boolean): string | null {
  const ticking = running && startedAt !== null
  const now = useLiveNow(ticking)
  return ticking ? formatDuration(Math.max(0, now - startedAt), { whole: true }) : null
}
