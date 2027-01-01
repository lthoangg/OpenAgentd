/**
 * Input — OpenAgentd's own primitive.
 *
 * Design language lifted from the inputs in AppBackendDialog:
 *   --bg-page surface · 1px border hairline · text-xs · natural height ·
 *   focus steps the edge to the muted text tone (3:1+) · no hover border jump
 *
 * No base-ui. Plain <input> only.
 *
 * An input that turns invalid (``aria-invalid`` goes true) shakes once, like
 * an OS field refusing text (``lib/shake``); one that renders invalid does not.
 */
import { useCallback, useEffect, useRef, type ComponentPropsWithRef } from 'react'
import { cn } from '@/lib/utils'
import { shake } from '@/lib/shake'

type InputProps = ComponentPropsWithRef<'input'> & {
  /** Fill the row (default). `false` leaves the width to the caller's class (a
   *  number field's `w-20`): `cn` does not merge, so w-full would fight it. */
  fullWidth?: boolean
  /** A 24px field for a number inside a sentence ("Keep going for [3] turns");
   *  36px on touch. Its own padding and size, so nothing needs overriding. */
  compact?: boolean
}

function Input({ className, ref, fullWidth = true, compact = false, ...props }: InputProps) {
  const inner = useRef<HTMLInputElement | null>(null)
  const setRefs = useCallback((node: HTMLInputElement | null) => {
    inner.current = node
    if (typeof ref === 'function') ref(node)
    else if (ref) ref.current = node
  }, [ref])
  const invalid = props['aria-invalid'] === true || props['aria-invalid'] === 'true'
  const wasInvalid = useRef(invalid)
  useEffect(() => {
    if (invalid && !wasInvalid.current) shake(inner.current)
    wasInvalid.current = invalid
  }, [invalid])
  return (
    <input
      ref={setRefs}
      data-slot="input"
      // iOS: off by default (most inputs are ids/paths/keys). Prose fields opt
      // in with autoCapitalize="sentences" / autoCorrect="on".
      autoCapitalize="off"
      autoCorrect="off"
      className={cn(
        // Layout
        fullWidth && 'w-full',
        'min-w-0 rounded-control border',
        // Surface
        'border-(--color-border) bg-(--bg-page)',
        // Typography
        compact ? 'h-6 px-1.5 py-0 text-meta pointer-coarse:h-9 phone:h-(--phone-row)' : 'h-8 px-3 text-xs phone:h-(--phone-row)',
        'text-(--color-text)',
        // Placeholder
        'placeholder:text-(--color-text-muted)',
        // Interaction
        'outline-none transition-colors focus:outline-none',
        // A clicked field shows focus the composer's way: a stronger edge,
        // no blue glow (the blue ring marks keyboard focus).
        'focus:border-(--color-text-muted)',
        // States
        'disabled:cursor-not-allowed disabled:opacity-50',
        'aria-invalid:border-(--color-error) aria-invalid:ring-2 aria-invalid:ring-(--color-error)/20',
        // File input
        'file:border-0 file:bg-transparent file:text-xs file:text-(--color-text)',
        className,
      )}
      {...props}
    />
  )
}

export { Input }
