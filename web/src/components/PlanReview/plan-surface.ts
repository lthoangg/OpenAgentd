/**
 * Where an open plan review shows. The decision (Approve, Keep going, Reply
 * in chat, ⌘↵ / ⌘⇧↵) lives only with the plan, in the Plan tab. While the
 * tab is not on screen, the strip above the chat composer
 * (``PlanWaitingStrip``) names the plan and opens it; the composer stays a
 * composer. The transcript's row is a record: it links to the plan only
 * while neither shows it.
 *
 * ``tabShown`` is set by the chat shell (the dock is open on the Plan tab,
 * on a window wider than a phone's); ``links`` counts the strips mounted.
 * ``planShownPlace`` reads the one answer from both.
 */
import { useEffect } from 'react'
import { create } from 'zustand'

interface PlanSurface {
  tabShown: boolean
  links: number
}

export const usePlanSurface = create<PlanSurface>(() => ({ tabShown: false, links: 0 }))

/** The chat shell says whether the Plan tab is on screen. */
export function usePlanTabShown(shown: boolean): void {
  useEffect(() => {
    usePlanSurface.setState({ tabShown: shown })
    return () => usePlanSurface.setState({ tabShown: false })
  }, [shown])
}

/** A link to the plan (the composer's strip) is on screen while mounted. */
export function usePlanLinkHost(): void {
  useEffect(() => {
    usePlanSurface.setState((s) => ({ links: s.links + 1 }))
    return () => usePlanSurface.setState((s) => ({ links: Math.max(0, s.links - 1) }))
  }, [])
}

/**
 * Where the open review shows: the Plan tab while it is on screen, else a
 * strip that links to it, else nowhere, so the transcript's row links to
 * the plan.
 */
export type PlanShownPlace = 'tab' | 'link' | 'none'

export function planShownPlace(s: PlanSurface): PlanShownPlace {
  if (s.tabShown) return 'tab'
  return s.links > 0 ? 'link' : 'none'
}

/** Test seam. */
export function resetPlanSurface(): void {
  usePlanSurface.setState({ tabShown: false, links: 0 })
}
