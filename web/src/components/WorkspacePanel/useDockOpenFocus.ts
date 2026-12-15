/**
 * Where focus lands as the Review panel opens. Covering the chat (overlay)
 * makes the chat inert, which drops its focus onto <body>: the active tab
 * takes it, or the empty panel's first choice: a phone launcher's first row,
 * elsewhere the strip's "+". Opened by the user with nothing in it, that
 * choice takes focus.
 */
import { useEffect, useRef } from 'react'
import { useClaimStrandedFocus } from '@/hooks/use-dock-focus'
import { focusQuietly } from '@/lib/focus/quiet'

/** An empty panel's first choice, once it shows: a phone launcher's first row, or "+". */
function emptyChoice(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-dock-launcher] button')
    ?? (document.querySelector('[data-dock-empty]') ? document.querySelector<HTMLElement>('[data-dock-add]') : null)
}

export function useDockOpenFocus({
  open,
  overlay,
  activeTabId,
  tabButtonRefs,
  tabCount,
  launcherFocusKey,
  onLauncherFocusHandled,
}: {
  open: boolean
  /** The panel covers the chat. */
  overlay: boolean
  activeTabId: string
  tabButtonRefs: React.RefObject<Map<string, HTMLButtonElement>>
  /** Tabs open in the panel. */
  tabCount: number
  /** Grows when the user opens the panel; ``0`` once the shell has been told it was taken up. */
  launcherFocusKey: number
  /** Tells the shell the open was taken up, so a remounted panel does not replay it. */
  onLauncherFocusHandled?: (key: number) => void
}) {
  // Covering the chat makes it inert, which drops its focus onto <body>:
  // take it on the active tab, or the empty panel's first choice.
  const strandedOnPlus = useRef<HTMLElement | null>(null)
  useClaimStrandedFocus(open && overlay, activeTabId, () => {
    const tab = tabButtonRefs.current.get(activeTabId)
    if (tab) return tab
    const choice = emptyChoice()
    strandedOnPlus.current = choice?.hasAttribute('data-dock-add') ? choice : null
    return choice
  })
  // "+" stays as tabs open, so focus it held for an empty panel is not
  // stranded again: hand it on to the tab that opened.
  useEffect(() => {
    const plus = strandedOnPlus.current
    if (!plus || tabCount === 0) return
    strandedOnPlus.current = null
    const tab = tabButtonRefs.current.get(activeTabId)
    if (tab && document.activeElement === plus) focusQuietly(tab)
  }, [tabCount, activeTabId, tabButtonRefs])
  // Opened by the user with nothing in it, what to open is the choice to
  // make: its first choice takes focus, so Return picks. Not when the
  // panel comes back open with the window, nor when it opens on a tab.
  const handledLauncherFocusKeyRef = useRef(0)
  const handledCallback = useRef(onLauncherFocusHandled)
  handledCallback.current = onLauncherFocusHandled
  const tabCountRef = useRef(tabCount)
  tabCountRef.current = tabCount
  useEffect(() => {
    if (!open || !launcherFocusKey || handledLauncherFocusKeyRef.current === launcherFocusKey) return
    let frame = requestAnimationFrame(() => {
      // A second frame: a view request's tab lands in the render after this one.
      frame = requestAnimationFrame(() => {
        // Marked here, not before: a cancelled run (Strict Mode) must not use it up.
        handledLauncherFocusKeyRef.current = launcherFocusKey
        handledCallback.current?.(launcherFocusKey)
        if (tabCountRef.current > 0) return
        const row = emptyChoice()
        if (row && !row.closest('[inert]')) row.focus()
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [open, launcherFocusKey])
}
