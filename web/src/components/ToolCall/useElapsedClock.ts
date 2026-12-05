import { useEffect, useState } from 'react'

import { subscribeLiveClock } from './liveClock'
import { formatClock } from './teamStatus'

/**
 * ``mm:ss`` since ``startedAt``, ticking once a second on the shared clock
 * while ``running``; ``null`` otherwise. The subscription ends when the row
 * stops running or unmounts, so a finished row costs no timer.
 */
export function useElapsedClock(startedAt: number | null, running: boolean): string | null {
  const [now, setNow] = useState(() => Date.now())
  const ticking = running && startedAt !== null
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    return subscribeLiveClock(setNow)
  }, [ticking])
  return ticking ? formatClock(now - startedAt) : null
}
