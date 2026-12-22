/**
 * ⌘↵ gives the main answer (Approve, or Approve and keep going when
 * Settings make it the only one) and ⌘⇧↵ approves and keeps going, bound by the Plan tab's
 * footer: the keys belong to the plan, so they answer only while it is on
 * screen (beside the chat, or a phone's Plan page) and only from inside the
 * tab or from nowhere in particular (``document.body``). Pressed in the chat
 * box or any other field outside the tab, they are left to it: typing a
 * reply never approves. Renders nothing.
 */
import type { RefObject } from 'react'
import { useIsMobile } from '@/hooks/use-mobile'
import { useShortcut } from '@/lib/keyboard/hooks'
import { usePlanSurface } from './plan-surface'
import type { PlanDecision } from './usePlanDecision'

/** Whether a key pressed on ``target`` is meant for the tab in ``within``. */
function pressedForTab(target: EventTarget | null, within: HTMLElement | null): boolean {
  if (!(target instanceof Element) || target === document.body) return true
  return Boolean(within?.contains(target))
}

export function PlanAnswerKeys({ decision, blocked, within }: {
  decision: PlanDecision
  /** Something must be done first (comments to send, edits to save). */
  blocked: boolean
  within: RefObject<HTMLElement | null>
}) {
  const tabShown = usePlanSurface((s) => s.tabShown)
  const mobile = useIsMobile()
  const enabled = tabShown || mobile
  useShortcut({ key: 'Enter', mod: true }, (event) => {
    if (!pressedForTab(event.target, within.current)) return false
    if (blocked || decision.submitting) return
    if (decision.onlyKeepGoing && decision.keepGoingTurnsProblem !== null) return
    decision.approve()
  }, { enabled, ignoreRepeat: true })
  useShortcut({ key: 'Enter', mod: true, shift: true }, (event) => {
    if (!decision.canKeepGoing || !pressedForTab(event.target, within.current)) return false
    if (!blocked && !decision.submitting && decision.keepGoingTurnsProblem === null) decision.approveAs(true)
  }, { enabled, ignoreRepeat: true })
  return null
}
