/**
 * Where an open plan review shows is decided once (``planShownPlace``): the
 * Plan tab while the shell says it is on screen (the decision is there),
 * else a mounted strip that links to it, else nowhere (the transcript row
 * then links to the plan).
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { planShownPlace, resetPlanSurface, usePlanSurface } from '@/components/PlanReview/plan-surface'

afterEach(resetPlanSurface)

describe('planShownPlace', () => {
  it('is the tab while it shows, a link while a strip is mounted, and none otherwise', () => {
    expect(planShownPlace({ tabShown: false, links: 0 })).toBe('none')
    expect(planShownPlace({ tabShown: false, links: 1 })).toBe('link')
    expect(planShownPlace({ tabShown: true, links: 0 })).toBe('tab')
    expect(planShownPlace({ tabShown: true, links: 2 })).toBe('tab')
  })

  it('reads the store', () => {
    usePlanSurface.setState({ links: 1 })
    expect(planShownPlace(usePlanSurface.getState())).toBe('link')
  })
})
