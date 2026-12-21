/**
 * Vim mode's motion keys in a scrollable viewer or dock view: the key gate
 * presses ArrowDown, ArrowUp, Home or End into the focused scroller, and it
 * steps three text lines through the shared scroll helper, clamped at both
 * ends. With the mode off the browser's own scroll keys stay in charge.
 */
import type { KeyboardEvent } from 'react'
import { isEditableTarget } from '@/lib/keyboard/is-editable-target'
import { scrollByLines, VIM_SCROLL_LINES } from '@/lib/keyboard/scroll-step'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'

export function handleViewerScrollKey(event: KeyboardEvent<HTMLElement>): void {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
  if (event.shiftKey) return
  const key = event.key
  if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return
  if (!useDisplayPrefsStore.getState().vimMode) return
  // A field inside the rendered content keeps its arrow keys.
  if (isEditableTarget(event.target, false)) return
  const el = event.currentTarget
  if (key === 'Home') {
    el.scrollTop = 0
  } else if (key === 'End') {
    el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight)
  } else {
    scrollByLines(el, (key === 'ArrowDown' ? 1 : -1) * VIM_SCROLL_LINES)
  }
  event.preventDefault()
}
