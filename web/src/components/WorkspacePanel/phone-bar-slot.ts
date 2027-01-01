/**
 * Where a canvas tab on a phone puts its own actions in the page's navigation
 * bar (``PhoneReviewBar``), beside the "+": the bar's slot element, or null
 * off a phone. A tab portals into it instead of drawing a toolbar row of its
 * own under the bar (the Plan tab's ⋯).
 *
 * ``StripSlot`` is the same for a touch tablet whose canvas covers the chat:
 * the slot stands in the tab strip, before its "+", so a plan, a diff, a file
 * or Changes opens under one row instead of two.
 */
import { createContext, useContext } from 'react'

export const PhoneBarSlot = createContext<HTMLElement | null>(null)
export const StripSlot = createContext<HTMLElement | null>(null)

export function usePhoneBarSlot(): HTMLElement | null {
  return useContext(PhoneBarSlot)
}

export function useStripSlot(): HTMLElement | null {
  return useContext(StripSlot)
}
