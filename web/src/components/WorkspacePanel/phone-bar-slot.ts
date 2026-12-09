/**
 * Where a canvas tab on a phone puts its own actions in the page's navigation
 * bar (``PhoneReviewBar``), beside the "+": the bar's slot element, or null
 * off a phone. A tab portals into it instead of drawing a toolbar row of its
 * own under the bar (the Plan tab's ⋯).
 */
import { createContext, useContext } from 'react'

export const PhoneBarSlot = createContext<HTMLElement | null>(null)

export function usePhoneBarSlot(): HTMLElement | null {
  return useContext(PhoneBarSlot)
}
