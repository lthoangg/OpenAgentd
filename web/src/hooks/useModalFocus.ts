import { useEffect, useRef } from 'react'

import { lastInputWasPointer } from '@/lib/focus/modality'
import { focusQuietly } from '@/lib/focus/quiet'
import { isEditableTarget } from '@/lib/keyboard/is-editable-target'
import { useKeyLayer } from '@/lib/keyboard/hooks'
import { isTopLayer, type LayerKind } from '@/lib/keyboard/layers'

export interface ModalLayerOptions {
  /** ``dialog`` (default) blocks every app shortcut; ``overlay`` lets switchers through. */
  kind?: Extract<LayerKind, 'dialog' | 'overlay'>
  /** ``false`` keeps switchers out, e.g. Settings with unsaved changes. */
  allowSwitch?: () => boolean
}

/**
 * Focus trap + Escape for modal surfaces.
 *
 * `initialFocus` overrides where focus lands on open. Without it, focus goes to
 * the first focusable element in DOM order, which for a panel with a header is
 * the close button — technically correct, practically useless, since the user
 * then has to Tab past it to reach the content they opened the panel for.
 *
 * Focus moves with ``preventScroll``: on iOS, focusing a fixed sheet while the
 * keyboard is up (a ``/btw`` sent from the composer) otherwise scrolls the
 * whole page up to bring it above the keyboard, and the chat jumps.
 *
 * A modal a tap or a click opened takes focus without the keyboard ring, and
 * hands it back to its trigger the same way (``lib/focus/modality``): WebKit
 * draws the ring for any script focus, so a sheet showed one along its top
 * edge and the chip that opened it wore one after it closed. Opened or closed
 * from the keyboard, the ring shows.
 *
 * The modal is a layer on the keyboard stack (``lib/keyboard``): Escape goes
 * to whichever layer opened last, and app shortcuts behind it are blocked.
 *
 * On a touch screen focus in a text field raises the soft keyboard, so the
 * modal hands focus back to one only when the keyboard was up as it opened:
 * closing "+" or Side questions, or Cancel on "Discard changes?", raised a
 * keyboard the user had put away.
 */
export function useModalFocus(
  open: boolean,
  onClose?: () => void,
  initialFocus?: React.RefObject<HTMLElement | null>,
  layer: ModalLayerOptions = {},
): { readonly current: number | null } {
  // Keep a ref so the keydown handler always calls the latest onClose without
  // needing to be re-registered every time the parent re-renders with a new
  // callback reference. Without this, the listener briefly vanishes during
  // the teardown+re-add window, dropping any Escape press that lands there.
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose })

  // Same reasoning: read the target at focus time, not at registration time.
  const initialFocusRef = useRef(initialFocus)
  useEffect(() => { initialFocusRef.current = initialFocus })

  const dialogRef = useRef<HTMLElement | null>(null)
  const layerId = useKeyLayer(open, {
    kind: layer.kind ?? 'dialog',
    onClose: () => onCloseRef.current?.(),
    allowSwitch: layer.allowSwitch,
    element: () => dialogRef.current,
  })

  useEffect(() => {
    if (!open) return
    const previousActive = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    const keyboardWasUp = document.documentElement.hasAttribute('data-keyboard-open')
    const touch = window.matchMedia?.('(pointer: coarse)').matches === true
    const giveBack = previousActive !== null && (keyboardWasUp || !touch || !isEditableTarget(previousActive))
    const dialogs = document.querySelectorAll<HTMLElement>('[data-modal-focus="true"]')
    const dialog = dialogs[dialogs.length - 1] ?? null
    dialogRef.current = dialog
    const isVisible = (el: HTMLElement) => el.getClientRects().length > 0
    const focus = (el: HTMLElement) => {
      if (lastInputWasPointer()) focusQuietly(el)
      else el.focus({ preventScroll: true })
    }
    const focusFirst = () => {
      const preferred = initialFocusRef.current?.current
      if (preferred && preferred.isConnected && isVisible(preferred)) {
        focus(preferred)
        return
      }
      const target = Array.from(dialog?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) ?? []).find((el) => el.tabIndex >= 0 && isVisible(el))
      if (target) focus(target)
    }
    const id = requestAnimationFrame(focusFirst)

    // Escape is routed by the keyboard dispatcher to the top layer.
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || !dialog || !isTopLayer(layerId.current)) return
      // Only what Tab reaches: a roving group (segmented control, radio list)
      // keeps its other options at tabindex="-1", and wrapping at one of
      // those let focus walk out of the modal into the page behind.
      const reachable = (root: ParentNode) => Array.from(root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter((el) => !el.hasAttribute('disabled') && el.tabIndex >= 0 && isVisible(el))
      const own = reachable(dialog)
      if (own.length === 0) return
      // An open task card sits above the modal and works beside it: Tab goes
      // on from the modal's last control into the card, and back round.
      const card = Array.from(document.querySelectorAll<HTMLElement>('[data-task-card]')).find((el) => !dialog.contains(el))
      const beside = card ? reachable(card) : []
      const ring = [...own, ...beside]
      const at = document.activeElement
      const edges = event.shiftKey ? [own[0], beside[0], card] : [own.at(-1), beside.at(-1)]
      if (!at || !edges.includes(at as HTMLElement)) return
      const from = at === card ? own.length : ring.indexOf(at as HTMLElement)
      event.preventDefault()
      ring.at((from + (event.shiftKey ? -1 : 1)) % ring.length)?.focus()
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      cancelAnimationFrame(id)
      document.removeEventListener('keydown', handleKeyDown)
      if (dialogRef.current === dialog) dialogRef.current = null
      if (giveBack && previousActive?.isConnected) focus(previousActive)
    }
  }, [open, layerId]) // onClose intentionally omitted — read via ref above

  // For shortcuts the modal owns (``useShortcut(chord, fn, { layer })``).
  return layerId
}
