/**
 * ToastStack — renders all toasts from ``useToastStore`` at the head of the
 * ``FloatingNotices`` column: top right under the app header, full width on
 * phones, so they never cover the header's controls. The newest toast sits
 * nearest the top edge. Handles its own mount/unmount animations; each item
 * owns its auto-dismiss timer (see ToastItem) so it can pause on hover/focus.
 *
 * Motion: it drops in from above on the app's ease-out (--motion-base) and
 * leaves the way it came, back up. A swipe right or up dismisses it too;
 * the toast then leaves from wherever the finger let go of it. At the
 * bottom edge (a phone, see ``FloatingNotices``) all of it is mirrored: the
 * stack reads bottom-up, a toast rises in, and a swipe down dismisses it.
 */
import { AnimatePresence, m, useMotionValue, useTransform } from 'framer-motion'
import { DURATIONS_S, EASINGS } from '@/lib/motion'
import { CheckCircle2, AlertCircle, Info } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { CloseButton } from '@/components/ui/close-button'
import { useToastStore, type Toast } from '@/stores/useToastStore'
import { useReducedMotion } from '@/hooks/useReducedMotion'

const TONE_STYLES: Record<
  Toast['tone'],
  { icon: React.ComponentType<{ size?: number; className?: string }>; iconClass: string }
> = {
  success: {
    icon: CheckCircle2,
    iconClass: 'text-(--accent-green-text)',
  },
  error: {
    icon: AlertCircle,
    iconClass: 'text-(--color-error)',
  },
  info: {
    icon: Info,
    iconClass: 'text-(--color-text-muted)',
  },
}

// Threshold (px) past which a drag is treated as a dismiss gesture
const SWIPE_THRESHOLD = 60

const ENTER = { type: 'tween', duration: DURATIONS_S.base, ease: EASINGS.out } as const
const LEAVE = { type: 'tween', duration: DURATIONS_S.fast, ease: EASINGS.inOut } as const

type Edge = 'top' | 'bottom'

interface ToastItemProps {
  t: Toast
  dismiss: (id: string) => void
  edge: Edge
  /** AnimatePresence's ``popLayout`` measures the leaving toast through it. */
  ref?: React.Ref<HTMLDivElement>
}

function ToastItem({ t, dismiss, edge, ref }: ToastItemProps) {
  // Toward the screen edge the stack hangs from: where a toast comes from and goes back to.
  const away = edge === 'top' ? -12 : 12
  const { icon: Icon, iconClass } = TONE_STYLES[t.tone]
  const prefersReducedMotion = useReducedMotion()

  // Auto-dismiss timer lives here (not the store) so it can pause while the
  // pointer or keyboard focus is on the toast — otherwise a toast the user is
  // reading vanishes mid-sentence. Remaining time is preserved across pauses.
  // A null duration (every error) never runs out: it stays until closed.
  const [paused, setPaused] = useState(false)
  const remainingRef = useRef(t.durationMs === undefined ? 4500 : t.durationMs)
  useEffect(() => {
    const remaining = remainingRef.current
    if (paused || remaining === null || remaining <= 0) return
    const startedAt = Date.now()
    const timer = setTimeout(() => dismiss(t.id), remaining)
    return () => {
      clearTimeout(timer)
      remainingRef.current = Math.max(0, remaining - (Date.now() - startedAt))
    }
  }, [paused, dismiss, t.id])

  const x = useMotionValue(0)
  const y = useMotionValue(0)
  // Fade out as the user drags away
  const opacity = useTransform([x, y], ([latestX, latestY]: number[]) => {
    const dist = Math.max(Math.abs(latestX), Math.abs(latestY))
    return Math.max(0, 1 - dist / (SWIPE_THRESHOLD * 1.5))
  })

  function handleDragEnd() {
    const dx = x.get()
    const dy = y.get()
    // Dismiss on a swipe right, or toward the edge it hangs from
    if (dx > SWIPE_THRESHOLD || (edge === 'top' ? dy < -SWIPE_THRESHOLD : dy > SWIPE_THRESHOLD)) {
      dismiss(t.id)
    }
  }

  // Two layers: the outer one enters, leaves and reflows (its opacity is
  // the variants'); the inner one follows the finger and fades with the
  // drag. On one element the drag's derived opacity overrode the variants,
  // so a toast popped in and out without its fade.
  return (
    <m.div
      ref={ref}
      layout
      variants={{
        enter: prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: away, scale: 0.96, transition: ENTER },
        visible: prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1, transition: ENTER },
        // The entrance in reverse.
        exit: prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: away, scale: 0.96, transition: LEAVE },
      }}
      initial="enter"
      animate="visible"
      exit="exit"
      className="pointer-events-auto"
    >
    <m.div
      style={{ x, y, opacity }}
      drag
      dragConstraints={edge === 'top' ? { left: 0, right: 200, top: -200, bottom: 0 } : { left: 0, right: 200, top: 0, bottom: 200 }}
      dragElastic={edge === 'top' ? { left: 0.05, right: 0.4, top: 0.4, bottom: 0.05 } : { left: 0.05, right: 0.4, top: 0.05, bottom: 0.4 }}
      dragMomentum={false}
      onDragEnd={handleDragEnd}
      whileDrag={{ cursor: 'grabbing' }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
      data-swipe-ignore
      className="pointer-events-auto flex cursor-grab items-start gap-3 rounded-menu border border-(--color-border-subtle) bg-(--bg-card) p-3 shadow-(--shadow-depth) select-none"
      // Errors must interrupt assistive tech (WCAG 4.1.3 Status Messages);
      // success/info stay polite so they don't preempt the user.
      role={t.tone === 'error' ? 'alert' : 'status'}
      aria-live={t.tone === 'error' ? 'assertive' : 'polite'}
    >
      <Icon size={16} className={`mt-0.5 shrink-0 ${iconClass}`} />
      <div className="min-w-0 flex-1">
        <p className="text-sm text-(--color-text)">{t.title}</p>
        {t.description && (
          <p className="mt-0.5 text-xs text-(--color-text-muted)">{t.description}</p>
        )}
      </div>
      {t.action && (
        <Button
          type="button"
          size="sm"
          onClick={() => {
            t.action?.onAction()
            dismiss(t.id)
          }}
          className="-my-1 md:h-7"
        >
          {t.action.label}
        </Button>
      )}
      {/* No Esc tooltip: Esc does not dismiss a toast, and swipe does. */}
      <CloseButton size="icon-xs" label="Close" tooltip={null} className="-my-1" onClick={() => dismiss(t.id)} />
    </m.div>
    </m.div>
  )
}

// Stable selector — `dismiss` is a function defined once on the store so
// this always returns the same reference and never triggers a re-render.
const dismissSelector = (s: ReturnType<typeof useToastStore.getState>) => s.dismiss

export function ToastStack({ edge = 'top' }: { edge?: Edge }) {
  const toasts = useToastStore((s) => s.toasts)
  const dismiss = useToastStore(dismissSelector)

  return (
    <div data-toast-stack="" className={`pointer-events-none relative flex w-full gap-2 sm:max-w-sm ${edge === 'top' ? 'flex-col' : 'flex-col-reverse'}`}>
      {/* popLayout: the toasts that stay close the gap while one leaves,
          not after its exit has finished. */}
      <AnimatePresence initial={false} mode="popLayout">
        {/* The store appends; the column reads newest first, from its edge. */}
        {[...toasts].reverse().map((t) => (
          <ToastItem key={t.id} t={t} dismiss={dismiss} edge={edge} />
        ))}
      </AnimatePresence>
    </div>
  )
}
