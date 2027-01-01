/**
 * Tooltip — zero external primitives.
 *
 * Composes as:
 *   <Tooltip>
 *     <TooltipTrigger>…trigger…</TooltipTrigger>
 *     <TooltipContent>…label…</TooltipContent>
 *   </Tooltip>
 *
 * TooltipTrigger also accepts a `render` prop (a bare element) for cases
 * where the trigger is a non-interactive element that cannot receive an
 * `asChild`-style clone — matching the previous base-ui API.
 *
 * Positioning: content is portaled to `document.body` and positioned with
 * `position: fixed` from the trigger's `getBoundingClientRect()` — so it
 * always renders above every other surface (dialogs, sheets, scrollable
 * panes with `overflow: hidden`) instead of being clipped by an ancestor's
 * overflow or stacking context. It sits above the trigger by default
 * (side="top") and flips to the opposite side, then clamps within the
 * viewport, whenever there isn't room. A small CSS triangle arrow points
 * toward the trigger.
 *
 * Accessibility: trigger gets aria-describedby pointing at the content.
 *
 * Timing follows native tooltips: hover opens after ``OPEN_DELAY_MS``; for
 * ``WARM_MS`` after one closes the next opens at once, so sweeping along a
 * toolbar reads each label without waiting again. A press, a key or a
 * scroll closes it. A button that appears under a resting pointer (a dialog
 * closed with Escape, the sidebar brought back with its key) opens nothing
 * until the pointer moves. Focus opens it only for keyboard focus
 * (``:focus-visible``), never after a click. Touch shows none. A hint that
 * only repeats what its trigger shows in full never opens.
 */
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useState,
  useRef,
  useLayoutEffect,
  cloneElement,
  isValidElement,
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
  type ReactElement,
  type ComponentPropsWithRef,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { cn } from '@/lib/utils'
import { useDeferredUnmount } from '@/components/ui/_use-deferred-unmount'
import { usePresenceMotion, type PresencePose } from '@/components/ui/_use-presence-motion'
import { useIsMobile } from '@/hooks/use-mobile'
import { DURATIONS_S } from '@/lib/motion'
import { repeatsVisibleText } from '@/lib/text/repeats-visible-text'

export const OPEN_DELAY_MS = 500
export const WARM_MS = 300

// Shared by every tooltip: when the last one closed, and whether one is open.
let lastClosedAt = Number.NEGATIVE_INFINITY
let openCount = 0

// Where the pointer is, and where it was at the last key or press if it has
// not moved since.
type Point = { screenX: number; screenY: number }
let pointerAt: Point | null = null
let restingAt: Point | null = null
const isSamePoint = (a: Point, b: Point | null) => b !== null && a.screenX === b.screenX && a.screenY === b.screenY

if (typeof window !== 'undefined') {
  const rest = () => { restingAt = pointerAt }
  window.addEventListener('pointermove', ({ screenX, screenY }) => {
    pointerAt = { screenX, screenY }
    if (!isSamePoint(pointerAt, restingAt)) restingAt = null
  }, { capture: true, passive: true })
  window.addEventListener('keydown', rest, true)
  window.addEventListener('pointerdown', rest, true)
}

/**
 * Whether the pointer has not moved since the last key or press, so an
 * "enter" at ``point`` means the page changed under it, not that the user
 * reached for the element.
 */
export function isPointerResting(point: Point): boolean {
  return isSamePoint(point, restingAt)
}

export function _resetTooltipTimingForTests(): void {
  lastClosedAt = Number.NEGATIVE_INFINITY
  openCount = 0
  pointerAt = null
  restingAt = null
}

/** Whether a hint opens at once: one is open, or one closed within ``WARM_MS``. */
export function isTooltipWarm(): boolean {
  return openCount > 0 || performance.now() - lastClosedAt < WARM_MS
}

/** Shared timing for every hint, including the ``title`` layer (ui/title-tooltip). */
export function noteTooltipOpened(): void {
  openCount += 1
}

export function noteTooltipClosed(): void {
  openCount = Math.max(0, openCount - 1)
  lastClosedAt = performance.now()
}

function isWarm(): boolean {
  return isTooltipWarm()
}

export function isKeyboardFocus(el: Element): boolean {
  // Focus a script handed over quietly (lib/focus/quiet.ts) is not the
  // user's keyboard moving, so it opens no hint.
  if (el.hasAttribute('data-quiet-focus')) return false
  try {
    return el.matches(':focus-visible')
  } catch {
    return false
  }
}

/** The hint's look, shared with the ``title`` layer. A raised dark chip in
 * both themes (a cream block glowed brighter than the words in dark mode). */
export const TOOLTIP_CONTENT_CLASS = 'pointer-events-none fixed z-9999 w-max max-w-xs rounded-md border border-(--color-border-subtle) dark:border-(--color-border) px-2 py-1 text-meta bg-(--bg-card) dark:bg-(--bg-key) text-(--color-text) shadow-(--shadow-depth)'

/**
 * A hint with its key, as the rulebook writes it: ``Name (⌘X)``, then any
 * note (``Show canvas (⌘D) · 3 changed files``). Spell ``keys`` with
 * ``formatChord`` / ``shortcutLabel``, never by hand.
 */
export function withShortcut(text: string, keys?: string | null, note?: string | null): string {
  const named = keys ? `${text} (${keys})` : text
  return note ? `${named} · ${note}` : named
}

// ─── Context ────────────────────────────────────────────────────────────────

interface TooltipCtx {
  id: string
  open: boolean
  /** Hover: after the delay, or at once while warm; nothing under a resting pointer. */
  hover: (event: MouseEvent) => void
  /** The pointer moved over the trigger: starts the hover if it has not yet. */
  move: (event: MouseEvent) => void
  /** Keyboard focus: at once. */
  show: () => void
  hide: () => void
  leave: () => void
  anchorRef: RefObject<HTMLSpanElement | null>
  /** The content, where it is plain text. */
  textRef: RefObject<string | null>
  isMobile: boolean
}
const TooltipContext = createContext<TooltipCtx | null>(null)

function useTooltip() {
  const ctx = useContext(TooltipContext)
  if (!ctx) throw new Error('Tooltip components must be used inside <Tooltip>')
  return ctx
}

// ─── Root ───────────────────────────────────────────────────────────────────

function Tooltip({ children, className }: { children: ReactNode; className?: string }) {
  const id = useId()
  const isMobile = useIsMobile()
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLSpanElement>(null)
  const textRef = useRef<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Removes the press and key listeners a pending hover armed. */
  const disarmRef = useRef<(() => void) | null>(null)
  const openRef = useRef(false)
  /** The pointer reached the trigger by moving; false while it rests there. */
  const reachedRef = useRef(false)

  const clearTimer = () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current)
    timerRef.current = null
    disarmRef.current?.()
    disarmRef.current = null
  }
  const show = () => {
    clearTimer()
    if (openRef.current) return
    if (anchorRef.current && textRef.current && repeatsVisibleText(anchorRef.current, textRef.current)) return
    openRef.current = true
    openCount += 1
    setOpen(true)
  }
  const hide = () => {
    clearTimer()
    if (!openRef.current) return
    openRef.current = false
    openCount -= 1
    lastClosedAt = performance.now()
    setOpen(false)
  }
  const hover = (event: MouseEvent) => {
    if (isPointerResting(event)) return
    reachedRef.current = true
    if (openRef.current || timerRef.current !== null) return
    if (isWarm()) {
      show()
      return
    }
    timerRef.current = setTimeout(show, OPEN_DELAY_MS)
    // A press or a key during the delay cancels the hint, as native ones do:
    // a right-click's menu is already up when the delay runs out.
    window.addEventListener('pointerdown', clearTimer, true)
    window.addEventListener('keydown', clearTimer, true)
    disarmRef.current = () => {
      window.removeEventListener('pointerdown', clearTimer, true)
      window.removeEventListener('keydown', clearTimer, true)
    }
  }
  // Also the first sign of a hover React missed: it sends no "enter" when what
  // covered the trigger (search, a dialog) was removed.
  const move = (event: MouseEvent) => {
    if (!reachedRef.current) hover(event)
  }
  const leave = () => {
    reachedRef.current = false
    hide()
  }
  const hideRef = useRef(hide)
  hideRef.current = hide

  // A press, a key or a scroll anywhere ends the hint, as native ones do.
  useEffect(() => {
    if (!open) return
    const close = () => hideRef.current()
    window.addEventListener('pointerdown', close, true)
    window.addEventListener('keydown', close, true)
    window.addEventListener('scroll', close, { capture: true, passive: true })
    return () => {
      window.removeEventListener('pointerdown', close, true)
      window.removeEventListener('keydown', close, true)
      window.removeEventListener('scroll', close, { capture: true })
    }
  }, [open])
  useEffect(() => () => {
    clearTimeout(timerRef.current ?? undefined)
    disarmRef.current?.()
    if (openRef.current) {
      openRef.current = false
      openCount -= 1
      lastClosedAt = performance.now()
    }
  }, [])

  return (
    <TooltipContext.Provider value={{ id, open, hover, move, leave, show, hide, anchorRef, textRef, isMobile }}>
      {/* `min-w-0` is a no-op unless this span is itself a flex/grid item —
       * when it is (e.g. a truncated session title inside a flex row), it lets
       * the wrapper shrink instead of forcing the row wider than its parent.
       * `className` lets callers mirror the original element's flex sizing
       * (`min-w-0`, `flex-1`, `shrink-0`, `truncate`, …) onto this wrapper so
       * wrapping a non-button trigger in a Tooltip doesn't change how it
       * participates in the surrounding layout. */}
       <span ref={anchorRef} className={cn('inline-flex min-w-0', className)}>{children}</span>
     </TooltipContext.Provider>
  )
}

// ─── Trigger ────────────────────────────────────────────────────────────────

interface TooltipTriggerProps extends ComponentPropsWithRef<'span'> {
  /** Pass a bare element to use as trigger instead of children wrapper. */
  render?: ReactElement
}

function TooltipTrigger({ render: renderProp, children, className, ...props }: TooltipTriggerProps) {
  const { id, hover, move, leave, show, hide, isMobile } = useTooltip()
  const handlers = isMobile
    ? { 'aria-describedby': id }
    : {
        onMouseEnter: hover,
        onMouseMove: move,
        onMouseLeave: leave,
        onFocus: (event: FocusEvent<HTMLElement>) => {
          if (isKeyboardFocus(event.target)) show()
        },
        onBlur: hide,
        'aria-describedby': id,
      }

  if (renderProp && isValidElement(renderProp)) {
    // Wrap in a span so hover events work even when the rendered element is
    // a disabled <button> (disabled buttons suppress mouse events in browsers).
    return (
      <span className={cn('inline-flex min-w-0', className)} {...handlers}>
        {cloneElement(renderProp as ReactElement<Record<string, unknown>>, {
          'aria-describedby': id,
        })}
      </span>
    )
  }

  return (
    <span
      className={cn('inline-flex', className)}
      {...handlers}
      {...props}
    >
      {children}
    </span>
  )
}

// ─── Content ────────────────────────────────────────────────────────────────

type Side = 'top' | 'bottom' | 'left' | 'right'

interface TooltipContentProps extends ComponentPropsWithRef<'div'> {
  side?: Side
  sideOffset?: number
}

/** The pose a tooltip enters from: a touch smaller, 4px nearer its anchor. */
const TOOLTIP_FROM: Record<Side, PresencePose> = {
  top: { opacity: 0, scale: 0.95, y: 4 },
  bottom: { opacity: 0, scale: 0.95, y: -4 },
  left: { opacity: 0, scale: 0.95, x: 4 },
  right: { opacity: 0, scale: 0.95, x: -4 },
}

/** Minimum gap kept between the tooltip box and the viewport edge. */
const VIEWPORT_MARGIN = 8

function TooltipContent({ className, side = 'top', sideOffset = 8, children, ...props }: TooltipContentProps) {
  const { id, open, anchorRef, textRef, isMobile } = useTooltip()
  useEffect(() => { textRef.current = typeof children === 'string' ? children : null })
  // Deferred unmount so the close animation plays before removal
  const { mounted, closing } = useDeferredUnmount(open, DURATIONS_S.fast * 1000)
  const contentRef = useRef<HTMLDivElement>(null)
  // `placement` is the side actually used after flip-to-fit; `coords` is
  // null until the first measurement lands (avoids painting at `top-left: 0`
  // for a frame — the box stays `invisible` until then).
  const [placement, setPlacement] = useState<Side>(side)
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null)
  // Fades in at ``fast`` from 4px toward its anchor, out at ``fast``;
  // interruptible, so a tooltip that reopens mid-exit doesn't flash.
  usePresenceMotion(contentRef, mounted, closing, { from: TOOLTIP_FROM[placement], enter: DURATIONS_S.fast })

  useLayoutEffect(() => {
    if (!mounted) {
      setCoords(null)
      return
    }

    function reposition() {
      const anchor = anchorRef.current
      const content = contentRef.current
      if (!anchor || !content) return

      const anchorRect = anchor.getBoundingClientRect()
      const contentRect = content.getBoundingClientRect()
      const vw = window.innerWidth
      const vh = window.innerHeight

      // Flip to the opposite side when the preferred side doesn't have room.
      let next: Side = side
      if (side === 'top' && anchorRect.top - contentRect.height - sideOffset < VIEWPORT_MARGIN) {
        next = 'bottom'
      } else if (side === 'bottom' && anchorRect.bottom + contentRect.height + sideOffset > vh - VIEWPORT_MARGIN) {
        next = 'top'
      } else if (side === 'left' && anchorRect.left - contentRect.width - sideOffset < VIEWPORT_MARGIN) {
        next = 'right'
      } else if (side === 'right' && anchorRect.right + contentRect.width + sideOffset > vw - VIEWPORT_MARGIN) {
        next = 'left'
      }

      let top: number
      let left: number
      if (next === 'top') {
        top = anchorRect.top - contentRect.height - sideOffset
        left = anchorRect.left + anchorRect.width / 2 - contentRect.width / 2
      } else if (next === 'bottom') {
        top = anchorRect.bottom + sideOffset
        left = anchorRect.left + anchorRect.width / 2 - contentRect.width / 2
      } else if (next === 'left') {
        top = anchorRect.top + anchorRect.height / 2 - contentRect.height / 2
        left = anchorRect.left - contentRect.width - sideOffset
      } else {
        top = anchorRect.top + anchorRect.height / 2 - contentRect.height / 2
        left = anchorRect.right + sideOffset
      }

      // Clamp so the box never spills past the viewport edge even when the
      // trigger itself sits flush against one (e.g. the last row of a
      // scrollable list, or a button in the corner of the window).
      left = Math.min(Math.max(left, VIEWPORT_MARGIN), Math.max(VIEWPORT_MARGIN, vw - contentRect.width - VIEWPORT_MARGIN))
      top = Math.min(Math.max(top, VIEWPORT_MARGIN), Math.max(VIEWPORT_MARGIN, vh - contentRect.height - VIEWPORT_MARGIN))

      setPlacement(next)
      setCoords({ top, left })
    }

    reposition()
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, { passive: true, capture: true })
    return () => {
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, { capture: true })
    }
  }, [mounted, side, sideOffset, anchorRef])

  if (!mounted || isMobile) return null

  // Animation classes per side (post-flip)
  // Arrow: a 5×5 rotated square positioned at the edge facing the trigger
  // (its two outward sides carry the box's hairline).
  const arrowClass = {
    top: '-bottom-1 left-1/2 -translate-x-1/2 border-r border-b',
    bottom: '-top-1 left-1/2 -translate-x-1/2 border-t border-l',
    left: '-right-1 top-1/2 -translate-y-1/2 border-t border-r',
    right: '-left-1 top-1/2 -translate-y-1/2 border-b border-l',
  }[placement]

  return createPortal(
    <div
      ref={contentRef}
      id={id}
      role="tooltip"
      data-slot="tooltip-content"
      className={cn(
        'pointer-events-none fixed z-9999 w-max max-w-xs',
        'rounded-md px-2 py-1 text-meta',
        'border border-(--color-border-subtle) dark:border-(--color-border)',
        'bg-(--bg-card) dark:bg-(--bg-key) text-(--color-text)',
        'shadow-(--shadow-depth)',
        // Hide (not unmount) until the first measurement lands, so the box
        // never flashes at (0, 0) before `reposition()` places it.
        !coords && 'invisible',
        className,
      )}
      style={{ top: coords?.top ?? 0, left: coords?.left ?? 0 }}
      {...props}
    >
      {children}
      {/* CSS arrow triangle */}
      <span
        aria-hidden="true"
        className={cn(
          'absolute size-1.75 rotate-45 border-(--color-border-subtle) dark:border-(--color-border) bg-(--bg-card) dark:bg-(--bg-key)',
          arrowClass,
        )}
      />
    </div>,
    document.body,
  )
}

export { Tooltip, TooltipTrigger, TooltipContent }
