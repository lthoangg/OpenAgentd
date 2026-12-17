import { act, screen } from '@testing-library/react'
import { OPEN_DELAY_MS } from '@/components/ui/tooltip'
import { useSkippableTimers } from '@/__tests__/fake-timers'

/**
 * Hover with ``hover``, then read the hint it opens, without waiting out the
 * hover delay on the wall clock: under a parallel run a real 500 ms timer can
 * lag past ``findByRole``'s timeout. Works for ``ui/tooltip`` and the
 * ``title`` layer (ui/title-tooltip), which share ``OPEN_DELAY_MS``.
 */
export async function hoverForTooltip(hover: () => unknown): Promise<HTMLElement> {
  const timers = useSkippableTimers({ atLeast: OPEN_DELAY_MS })
  try {
    await hover()
    act(() => timers.skip(OPEN_DELAY_MS))
  } finally {
    timers.restore()
  }
  return screen.findByRole('tooltip')
}
