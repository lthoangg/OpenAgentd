/**
 * CopyButton — the one Copy control (design/motion.md → Replacing in place):
 * the copy glyph turns into a green ✓ for a moment, "Copied" is read aloud,
 * and a refused clipboard says so in a toast instead of failing silently.
 *
 * `size="row"` (24px) sits in a code block or tool header, which is already
 * on the keycap wash, so its hover steps one tone along it; `size="toolbar"`
 * (28px) is a quiet icon button in a canvas toolbar or a pane header.
 * `label` names what it copies: "Copy code", "Copy path", "Copy prompt".
 */
import { Check, Copy } from 'lucide-react'

import { IconSwap } from '@/components/ui/swap'
import { IconButton } from '@/components/ui/icon-button'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { cn } from '@/lib/utils'
import { useToastStore } from '@/stores/useToastStore'

/** The row size's look, for a caller that must draw its own button. */
export const COPY_BUTTON_CLASS =
  'flex size-6 shrink-0 items-center justify-center rounded-md text-(--color-text-muted) transition-colors duration-(--motion-instant) hover:bg-(--color-fill-key-hover) hover:text-(--color-text) pointer-coarse:size-9'

interface CopyButtonProps {
  /** What it copies, as an action and a noun: "Copy code", "Copy output". */
  label: string
  /** The text, or a function that builds it when pressed. */
  text: string | (() => string)
  size?: 'row' | 'toolbar'
  className?: string
  disabled?: boolean
}

export function CopyButton({ label, text, size = 'row', className, disabled }: CopyButtonProps) {
  const { copied, copy } = useCopyFeedback()
  const run = async () => {
    const ok = await copy(typeof text === 'function' ? text() : text)
    if (!ok) useToastStore.getState().push({ tone: 'error', title: "Couldn't copy", description: 'The clipboard refused it. Select the text and copy it by hand.' })
  }
  const glyph = (
    <IconSwap swapKey={copied ? 'copied' : 'copy'}>
      {copied ? <Check size={size === 'row' ? 12 : 14} className="text-(--accent-green-text)" aria-hidden /> : <Copy size={size === 'row' ? 12 : 14} aria-hidden />}
    </IconSwap>
  )
  return (
    <>
      {size === 'row' ? (
        // A ``title`` hint (the app's title layer draws it): every code block
        // and tool section has one of these, too many for a tooltip each.
        <button
          type="button"
          aria-label={label}
          title={label}
          disabled={disabled}
          onClick={(event) => {
            event.stopPropagation()
            void run()
          }}
          className={cn(COPY_BUTTON_CLASS, className)}
        >
          {glyph}
        </button>
      ) : (
        <IconButton label={label} disabled={disabled} className={className} onClick={() => { void run() }}>
          {glyph}
        </IconButton>
      )}
      {/* The button keeps its name; the result is announced from here. */}
      <span aria-live="polite" className="sr-only">
        {copied ? 'Copied' : ''}
      </span>
    </>
  )
}
