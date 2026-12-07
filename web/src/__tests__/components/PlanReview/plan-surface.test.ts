/**
 * Where a plan review answers is decided once (``planAnswerPlace``): the
 * Plan tab while the shell says it is on screen, else a mounted composer
 * card, else nowhere (the transcript row then links to the plan).
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { planAnswerPlace, resetPlanSurface, usePlanSurface } from '@/components/PlanReview/plan-surface'

afterEach(resetPlanSurface)

describe('planAnswerPlace', () => {
  it('is the tab while it shows, the composer card while one is mounted, and none otherwise', () => {
    expect(planAnswerPlace({ tabShown: false, cards: 0 })).toBe('none')
    expect(planAnswerPlace({ tabShown: false, cards: 1 })).toBe('composer')
    expect(planAnswerPlace({ tabShown: true, cards: 0 })).toBe('tab')
    // The tab wins: the composer card stays mounted and shrinks to one line.
    expect(planAnswerPlace({ tabShown: true, cards: 2 })).toBe('tab')
  })

  it('reads the store', () => {
    usePlanSurface.setState({ cards: 1 })
    expect(planAnswerPlace(usePlanSurface.getState())).toBe('composer')
  })
})
