/**
 * Popover — zero external primitives.
 *
 * Anchors content below (or above if no space) the trigger via a portal.
 * Positioning uses getBoundingClientRect on open; recalculates on scroll,
 * resize, and when the content itself changes size. Above its trigger it
 * is held by its bottom edge, so content that shrinks or grows (a search
 * narrowing a list) stays on the trigger instead of hanging off it.
 *
 * API (drop-in for the previous base-ui version):
 *   <Popover open? onOpenChange? defaultOpen?>
 *     <PopoverTrigger>…</PopoverTrigger>
 *     <PopoverContent side? align? sideOffset? sheet?>…</PopoverContent>
 *   </Popover>
 *
 * ``sheet`` names the content: on a phone it then opens as a bottom sheet
 * with that title instead of floating (design/phone.md → no floating menus
 * on a phone). The sheet closes itself on a tap outside, a pull down or Back.
 */
import {
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type ReactElement,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { useDeferredUnmount } from '@/components/ui/_use-deferred-unmount'
import { usePresenceMotion } from '@/components/ui/_use-presence-motion'
import { KeyLayerScope, useKeyLayer } from '@/lib/keyboard/hooks'
import { DURATIONS_S } from '@/lib/motion'
import { cn } from '@/lib/utils'
import { useIsPhone } from '@/hooks/use-is-phone'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { getVisibleViewport, onVisibleViewportChange } from '@/lib/visible-viewport'

// ─── Context ────────────────────────────────────────────────────────────────

interface PopoverCtx {
  open: boolean
  setOpen: (v: boolean) => void
  setTriggerEl: (el: HTMLElement | null) => void
  triggerRef: React.RefObject<HTMLElement | null>
  contentId: string
}
const PopoverContext = createContext<PopoverCtx | null>(null)

function usePopover() {
  const ctx = useContext(PopoverContext)
  if (!ctx) throw new Error('Popover sub-components must be inside <Popover>')
  return ctx
}

// ─── Root ───────────────────────────────────────────────────────────────────

interface PopoverProps {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  defaultOpen?: boolean
  children: ReactNode
}

function Popover({ open: controlledOpen, onOpenChange, defaultOpen = false, children }: PopoverProps) {
  const [uncontrolled, setUncontrolled] = useState(defaultOpen)
  const contentId = useId()
  const triggerRef = useRef<HTMLElement | null>(null)
  const setTriggerEl = useCallback((el: HTMLElement | null) => {
    triggerRef.current = el
  }, [])
  const open = controlledOpen ?? uncontrolled
  const setOpen = useCallback((v: boolean) => {
    setUncontrolled(v)
    onOpenChange?.(v)
  }, [onOpenChange])
  return (
    <PopoverContext.Provider value={{ open, setOpen, setTriggerEl, triggerRef, contentId }}>
      {children}
    </PopoverContext.Provider>
  )
}

// ─── Trigger ────────────────────────────────────────────────────────────────

interface PopoverTriggerProps extends ComponentPropsWithRef<'button'> {
  /** Render an arbitrary element as the trigger instead of a <button>. */
  render?: ReactElement
  /** Unused — kept for API compat with previous base-ui version. */
  nativeButton?: boolean
}

function PopoverTrigger({ children, className, render: renderProp, nativeButton: _nb, ref: externalRef, ...props }: PopoverTriggerProps) {
  const { open, setOpen, setTriggerEl } = usePopover()

  const handlers = {
    'data-slot': 'popover-trigger',
    'aria-expanded': open,
    onClick: () => setOpen(!open),
  }

  if (renderProp && isValidElement(renderProp)) {
    return cloneElement(renderProp as ReactElement<Record<string, unknown>>, {
      ...handlers,
      ref: (el: HTMLElement | null) => {
        setTriggerEl(el)
      },
    })
  }

  const setRef = (el: HTMLButtonElement | null) => {
    setTriggerEl(el)
    if (typeof externalRef === 'function') externalRef(el)
    else if (externalRef) (externalRef as React.MutableRefObject<HTMLButtonElement | null>).current = el
  }

  return (
    <button
      ref={setRef}
      type="button"
      className={cn('inline-flex', className)}
      {...handlers}
      {...props}
    >
      {children}
    </button>
  )
}

// ─── Content ────────────────────────────────────────────────────────────────

type Side = 'top' | 'bottom' | 'left' | 'right'
type Align = 'start' | 'center' | 'end'

interface PopoverContentProps extends ComponentPropsWithRef<'div'> {
  side?: Side
  align?: Align
  sideOffset?: number
  alignOffset?: number
  /**
   * Where focus goes on close instead of the trigger (e.g. back to the text
   * box the popover was opened from by a shortcut). `null` falls back to the
   * trigger.
   */
  returnFocus?: () => HTMLElement | null
  /** The phone sheet's title: on a phone the content opens as a bottom sheet. */
  sheet?: string
}

/** ``above``: ``top`` is where the bottom edge goes (the content is lifted
 *  by its own height), so a change of height keeps it on the trigger. */
interface Pos { top: number; left: number; anchorWidth: number; above: boolean }

function computePosition(trigger: DOMRect, content: DOMRect, side: Side, align: Align, sideOffset: number): Pos {
  const gap = sideOffset
  let top: number
  let left: number
  let above = false

  if (side === 'left') {
    left = trigger.left - content.width - gap
    if (left < 0) left = trigger.right + gap
    top = trigger.top
  } else if (side === 'right') {
    left = trigger.right + gap
    if (left + content.width > window.innerWidth) left = trigger.left - content.width - gap
    top = trigger.top
  } else {
    // bottom (default) or top. Flip against the *visible* area: on iOS the
    // soft keyboard covers the bottom without shrinking ``innerHeight``.
    const visible = getVisibleViewport()
    const fromBottom = trigger.bottom + gap
    const fromTop = trigger.top - content.height - gap
    above = side === 'top' ? fromTop >= visible.top : fromBottom + content.height > visible.bottom
    top = above ? trigger.top - gap : fromBottom

    if (align === 'start') left = trigger.left
    else if (align === 'end') left = trigger.right - content.width
    else left = trigger.left + trigger.width / 2 - content.width / 2
    // clamp horizontally
    left = Math.max(8, Math.min(left, window.innerWidth - content.width - 8))
  }

  return { top: top + window.scrollY, left: left + window.scrollX, anchorWidth: trigger.width, above }
}

/** The corner a popover grows from: the side facing its trigger, at the aligned end. */
function originClass(side: Side, align: Align, above: boolean): string {
  if (side === 'left') return 'origin-right'
  if (side === 'right') return 'origin-left'
  // Literal class names, so Tailwind generates them.
  if (above) return align === 'start' ? 'origin-bottom-left' : align === 'end' ? 'origin-bottom-right' : 'origin-bottom'
  return align === 'start' ? 'origin-top-left' : align === 'end' ? 'origin-top-right' : 'origin-top'
}

const samePos = (a: Pos | null, b: Pos) =>
  a !== null && a.top === b.top && a.left === b.left && a.anchorWidth === b.anchorWidth && a.above === b.above

function PopoverContent({
  className,
  children,
  side = 'bottom',
  align = 'center',
  sideOffset = 4,
  returnFocus,
  sheet,
  ...props
}: PopoverContentProps) {
  const { open, setOpen, triggerRef, contentId } = usePopover()
  const asSheet = useIsPhone() && sheet !== undefined
  const returnFocusRef = useRef(returnFocus)
  returnFocusRef.current = returnFocus
  const contentRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<Pos | null>(null)

  // Must be called before any conditional returns (Rules of Hooks)
  // Unmounts when the ``fast`` exit ends.
  const { mounted, closing } = useDeferredUnmount(open, DURATIONS_S.fast * 1000)
  // In at ``base`` on ``ease-out``, out at ``fast``; a reopen mid-exit turns
  // back from where it is (``usePresenceMotion``).
  usePresenceMotion(contentRef, mounted, closing)

  const reposition = useCallback(() => {
    const trigger = triggerRef.current
    const content = contentRef.current
    if (!trigger || !content) return
    const next = computePosition(trigger.getBoundingClientRect(), content.getBoundingClientRect(), side, align, sideOffset)
    setPos((current) => (samePos(current, next) ? current : next))
  }, [triggerRef, side, align, sideOffset])

  // Placed before the frame that shows it (a layout effect, so the update is
  // synchronous): content that focuses a field on the next frame must find
  // it visible, or WebKit drops the focus.
  useLayoutEffect(() => {
    if (!mounted) return
    reposition()
    window.addEventListener('scroll', reposition, { passive: true, capture: true })
    const stopViewport = onVisibleViewportChange(reposition)
    // Content that changes size may no longer fit on its side, or (aligned
    // to the end or centre) may need to move sideways.
    const content = contentRef.current
    const observer = content && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(reposition) : null
    if (content) observer?.observe(content)
    return () => {
      setPos(null)
      window.removeEventListener('scroll', reposition, { capture: true })
      stopViewport()
      observer?.disconnect()
    }
  }, [mounted, reposition])

  // Close on outside click
  useEffect(() => {
    if (!open || asSheet) return
    const handler = (e: MouseEvent) => {
      if (
        contentRef.current?.contains(e.target as Node) ||
        triggerRef.current?.contains(e.target as Node)
      ) return
      setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open, asSheet, setOpen, triggerRef])

  // Escape closes it while it is the top layer (not the dialog around it).
  // Opening it closes the other menus and popovers; what opens inside it
  // (a dropdown, a dialog) keeps it open (``KeyLayerScope`` below).
  const layer = useKeyLayer(open && !asSheet, { kind: 'transient', onClose: () => setOpen(false) })

  // Closing hands focus back to the trigger (or ``returnFocus``) when it was
  // inside the popover (or dropped on <body> as the content unmounted), like
  // a native menu.
  useEffect(() => {
    if (!open) return
    const content = contentRef
    const trigger = triggerRef.current
    return () => {
      const active = document.activeElement
      const inside = active instanceof Node && content.current?.contains(active)
      if (!(inside || active === document.body || active === null)) return
      const target = returnFocusRef.current?.()
      if (target?.isConnected) target.focus({ preventScroll: true })
      else if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [open, triggerRef])

  if (asSheet) {
    return (
      <BottomSheet open={open} onClose={() => setOpen(false)} label={sheet}>
        <div id={contentId} data-slot="popover-content" className="flex flex-col gap-2 px-4 pb-3 text-sm text-(--color-text) [&_[role=option]]:min-h-(--phone-control) [&_[role=option]]:text-sm">
          <p className="pt-1 text-sm font-semibold [overflow-wrap:anywhere]">{sheet}</p>
          {children}
        </div>
      </BottomSheet>
    )
  }

  if (!mounted) return null

  return createPortal(
    <div
      ref={contentRef}
      id={contentId}
      data-slot="popover-content"
      className={cn(
        // The menu layer (ui/menu/context-menu MENU_LAYER_CLASS): above notices.
        'fixed z-70 overscroll-contain',
        // Width, gap, padding, border colour and fill come from
        // ``oa-popover`` (index.css), in the components layer, so a caller's
        // ``p-1``, ``gap-0`` or ``w-64`` wins: two utilities for one
        // property in a class list win by stylesheet order, not by place.
        'oa-popover flex flex-col',
        'rounded-menu border',
        'text-xs text-(--color-text) shadow-(--shadow-depth) outline-none',
        // Grow out of the trigger: the edge that faces it, on the aligned side.
        originClass(side, align, pos?.above ?? side === 'top'),
        className,
      )}
      style={{
        top: pos?.top ?? 0,
        left: pos?.left ?? 0,
        // ``translate``, not ``transform``: the open/close animation sets
        // ``transform`` and would undo the lift while it ran.
        translate: pos?.above ? '0 -100%' : undefined,
        visibility: pos ? 'visible' : 'hidden',
        '--anchor-width': `${pos?.anchorWidth ?? 0}px`,
      } as React.CSSProperties}
      onClick={(e) => e.stopPropagation()}
      // Closing, it plays its exit and is about to unmount: content that
      // focuses a field on its next frame must not take focus from the
      // control Escape just handed it back to.
      inert={!open}
      {...props}
    >
      <KeyLayerScope layer={layer}>{children}</KeyLayerScope>
    </div>,
    document.body,
  )
}

// ─── Semantic sub-parts ──────────────────────────────────────────────────────

function PopoverDescription({ className, ...props }: ComponentPropsWithRef<'p'>) {
  return <p data-slot="popover-description" className={cn('text-(--color-text-2)', className)} {...props} />
}

export { Popover, PopoverContent, PopoverDescription, PopoverTrigger }
