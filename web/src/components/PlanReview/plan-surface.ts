/**
 * Where a plan review answers (one place at a time). The decision is drawn
 * once: the Plan tab's footer while the tab is on screen beside the chat,
 * otherwise the composer's card (``ComposerPlanReview``), which then offers
 * **Open plan**. While the tab answers, the composer keeps one line naming
 * it, and ⌘↵ / ⌘⇧↵ still answer from anywhere. The transcript's row is a
 * record: it links to the plan only while neither place shows it.
 *
 * ``tabShown`` is set by the chat shell (the dock is open on the Plan tab,
 * on a window wider than a phone's); ``cards`` counts the composer cards
 * mounted. ``planAnswerPlace`` reads the one answer from both.
 */
import { useEffect } from 'react'
import { create } from 'zustand'

interface PlanSurface {
  tabShown: boolean
  cards: number
}

export const usePlanSurface = create<PlanSurface>(() => ({ tabShown: false, cards: 0 }))

/** The chat shell says whether the Plan tab is on screen. */
export function usePlanTabShown(shown: boolean): void {
  useEffect(() => {
    usePlanSurface.setState({ tabShown: shown })
    return () => usePlanSurface.setState({ tabShown: false })
  }, [shown])
}

/** A composer card stands for the review while mounted. */
export function usePlanCardHost(): void {
  useEffect(() => {
    usePlanSurface.setState((s) => ({ cards: s.cards + 1 }))
    return () => usePlanSurface.setState((s) => ({ cards: Math.max(0, s.cards - 1) }))
  }, [])
}

/**
 * Where the review answers: the Plan tab while it is on screen (a mounted
 * composer card then shrinks to one line), else a composer card, else
 * nowhere on screen, so the transcript's row links to the plan.
 */
export type PlanAnswerPlace = 'tab' | 'composer' | 'none'

export function planAnswerPlace(s: PlanSurface): PlanAnswerPlace {
  if (s.tabShown) return 'tab'
  return s.cards > 0 ? 'composer' : 'none'
}

/** Test seam. */
export function resetPlanSurface(): void {
  usePlanSurface.setState({ tabShown: false, cards: 0 })
}
