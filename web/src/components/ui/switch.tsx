/**
 * Switch — pill toggle, no external primitives.
 *
 * Rendered as a single <button role="switch"> (the pill track) so it is
 * keyboard-accessible and its parentElement is always the direct DOM parent —
 * matching the old base-ui Switch behaviour that tests rely on.
 *
 * API is a drop-in for the previous base-ui version:
 *   checked, onCheckedChange, disabled, className
 *
 * Feel (DESIGN.md → Motion): the thumb is an absolutely placed 16px pill. While
 * pressed it stretches to 22px toward the side it will travel to (off: grows
 * rightwards from the left, on: leftwards from the right), as an iOS switch
 * does, and on release it slides to its side on ``ease-spring-soft`` at
 * ``base``. It can be dragged: past 4px of travel the side follows the drag
 * direction and releasing sets that side (``onCheckedChange`` only if it
 * changed). Pulled more than ``THUMB_CANCEL_ZONE_PX`` above or below the
 * track, the press is cancelled: the thumb fades and goes back to its side,
 * and letting go there changes nothing (coming back resumes it). The thumb
 * wears the segmented thumb's hairline edge (``--color-thumb-edge``). A plain
 * click and Space / Enter toggle through ``click``.
 */
import { useRef, useState, type ComponentPropsWithRef, type PointerEvent } from 'react'
import { selectionHapticFeedback } from '@/lib/haptics'
import { THUMB_CANCEL_ZONE_PX } from '@/components/ui/segment-thumb'
import { cn } from '@/lib/utils'

interface SwitchProps extends Omit<ComponentPropsWithRef<'button'>, 'onChange' | 'onClick'> {
  checked?: boolean
  onCheckedChange?: (checked: boolean) => void
}

/** Pointer travel (px) before a press becomes a drag. */
const DRAG_THRESHOLD = 4

function Switch({
  checked = false,
  onCheckedChange,
  disabled,
  className,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  ...props
}: SwitchProps) {
  const [pressed, setPressed] = useState(false)
  // The side a drag points at (null while it is a plain press).
  const [dragSide, setDragSide] = useState<boolean | null>(null)
  // The pointer is in the cancel zone: letting go changes nothing.
  const [cancelled, setCancelled] = useState(false)
  const gesture = useRef({ startX: 0, moved: false, side: false, cancelled: false, suppressClick: false })

  const toggle = (next: boolean) => {
    if (next === checked) return
    selectionHapticFeedback()
    onCheckedChange?.(next)
  }
  const endPress = () => {
    setPressed(false)
    setDragSide(null)
    setCancelled(false)
  }

  // The side the thumb sits on (or heads to) right now; back home while cancelled.
  const side = cancelled ? checked : dragSide ?? checked

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-slot="switch"
      data-checked={checked || undefined}
      data-pressed={pressed || undefined}
      data-cancel={cancelled || undefined}
      data-disabled={disabled || undefined}
      disabled={disabled}
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        onPointerDown?.(event)
        if (disabled || event.button !== 0) return
        gesture.current = { startX: event.clientX, moved: false, side: checked, cancelled: false, suppressClick: false }
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId)
        } catch {
          // A synthetic or already-gone pointer: the press still works without capture.
        }
        setPressed(true)
      }}
      onPointerMove={(event: PointerEvent<HTMLButtonElement>) => {
        onPointerMove?.(event)
        if (!pressed) return
        const rect = event.currentTarget.getBoundingClientRect()
        const off = rect.height > 0 && (event.clientY < rect.top - THUMB_CANCEL_ZONE_PX || event.clientY > rect.bottom + THUMB_CANCEL_ZONE_PX)
        if (off !== gesture.current.cancelled) {
          gesture.current.cancelled = off
          setCancelled(off)
        }
        if (off) return
        const dx = event.clientX - gesture.current.startX
        if (!gesture.current.moved && Math.abs(dx) <= DRAG_THRESHOLD) return
        gesture.current.moved = true
        if (dx === 0) return
        const next = dx > 0
        gesture.current.side = next
        setDragSide(next)
      }}
      onPointerUp={(event: PointerEvent<HTMLButtonElement>) => {
        onPointerUp?.(event)
        if (!pressed) return
        const { moved, side: target, cancelled: wasCancelled } = gesture.current
        if (wasCancelled) {
          // Let go in the cancel zone: nothing changes, and the click that follows is not a toggle.
          gesture.current.suppressClick = true
        } else if (moved) {
          // A drag decides by where it ended; the click that follows it is not a toggle.
          gesture.current.suppressClick = true
          if (!disabled) toggle(target)
        }
        endPress()
      }}
      onPointerCancel={(event: PointerEvent<HTMLButtonElement>) => {
        onPointerCancel?.(event)
        endPress()
      }}
      // A press always ends with its click, or by losing the pointer: either
      // way the thumb lets go, even when a pointerup never reached it.
      onLostPointerCapture={endPress}
      onClick={(event) => {
        endPress()
        // ``detail`` is 0 for a keyboard-made click, which always toggles.
        if (gesture.current.suppressClick && event.detail !== 0) {
          gesture.current.suppressClick = false
          return
        }
        if (disabled) return
        toggle(!checked)
      }}
      className={cn(
        // Track — a solid pill with no border, like an OS switch; a phone
        // draws it at the iOS 51×31 (px tokens in index.css: iOS fixes it).
        'relative inline-flex h-5.5 w-10 shrink-0 phone:h-switch-phone-h phone:w-switch-phone-w',
        'rounded-full',
        // A horizontal drag moves the thumb; vertical pans still scroll the page.
        'touch-pan-y',
        // Off: the strong border tone as a fill in both themes (the hairline
        // tone left it at 1.5:1 on a paper card, the thumb lost in it); it
        // steps up under the OS "Increase contrast". On: the warm accent
        // (Bark on paper, cream on dark), like a checked box.
        checked ? 'bg-(--switch-on)' : 'bg-(--color-border-strong)',
        // Transitions: the track's colour crossfades while the thumb slides
        'transition-colors duration-(--motion-base) ease-(--ease-in-out)',
        // Touch: a 44px hit area around the 40×22 track (51×31 on a phone), without moving the layout.
        "pointer-coarse:before:absolute pointer-coarse:before:-inset-x-0.5 pointer-coarse:before:-inset-y-2.75 pointer-coarse:before:content-['']",
        'phone:before:-inset-y-switch-phone-hit',
        // Focus: the app's one outline (index.css → keyboard outline).
        'outline-none',
        // Disabled
        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
        className,
      )}
      {...props}
    >
      {/* Thumb: absolute, so it can grow from the edge it leaves. */}
      <span
        aria-hidden="true"
        className={cn(
          // On, the thumb takes the ink that sits on the accent: white on
          // Bark, near-black on cream.
          // A hairline edge, as the segmented thumb has, under the depth shadow.
          'absolute top-0.75 left-0.75 block h-4 rounded-full shadow-(--shadow-switch-thumb)',
          // Faded while a press is in the cancel zone.
          cancelled && 'opacity-55',
          'phone:top-switch-phone-pad phone:left-switch-phone-pad phone:h-switch-phone-thumb',
          checked ? 'bg-(--color-text-on-accent)' : 'bg-(--color-surface) dark:bg-(--color-text)',
          // A slight spring at the end of its travel, like an OS switch. The
          // press stretch animates ``width``: the one layout property we
          // allow (design-lint ``layout-transition``), as it is a 16px dot
          // inside a fixed-size track, so nothing around it re-lays out.
          'transition-[translate,width,opacity] duration-(--motion-base) ease-(--ease-spring-soft)',
          // 40px track − 6px padding: the right edge rests at 34px, so a 22px
          // thumb sits at 12px and a 16px one at 18px. A phone's 51px track −
          // 4px: a 33px thumb sits at 14px and a 27px one at 20px.
          pressed ? 'w-5.5 phone:w-switch-phone-thumb-pressed' : 'w-4 phone:w-switch-phone-thumb',
          side ? (pressed ? 'translate-x-3 phone:translate-x-switch-phone-travel-pressed' : 'translate-x-4.5 phone:translate-x-switch-phone-travel') : 'translate-x-0',
        )}
      />
    </button>
  )
}

export { Switch }
