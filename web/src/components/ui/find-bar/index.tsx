/**
 * FindBar — the one find bar (find in the chat, in a file or diff, in the
 * terminal): a small raised card with the field, the "3 of 12" count,
 * any tools of the caller's own (Match case), then Previous, Next and ×.
 * Enter steps forward, Shift+Enter back, Escape closes; every other key goes
 * to `onOtherKey`. The caller owns the search; this owns the look and keys,
 * so the three bars cannot drift.
 *
 * `wide` spans the host (a phone) and reads the field at 16px, so iOS does
 * not zoom the page as it takes focus.
 */
import type { KeyboardEvent, ReactNode, Ref } from 'react'

import { FindBarButtons } from '@/components/ui/find-bar/buttons'
import { cn } from '@/lib/utils'
import { isImeComposing } from '@/lib/keyboard/chord'

export function FindBar({
  label,
  query,
  onQueryChange,
  status,
  onPrevious,
  onNext,
  onClose,
  stepDisabled,
  inputRef,
  onOtherKey,
  tools,
  wide = false,
  className,
}: {
  /** The bar's name and the field's placeholder: "Find in chat". */
  label: string
  query: string
  onQueryChange: (query: string) => void
  /** "3 of 12", "No results", or '' (kept in place, invisible). */
  status: string
  onPrevious: () => void
  onNext: () => void
  onClose: () => void
  /** Nothing to step through (no query, or no match). */
  stepDisabled: boolean
  inputRef?: Ref<HTMLInputElement>
  onOtherKey?: (event: KeyboardEvent<HTMLInputElement>) => void
  /** Tools between the count and the step buttons. */
  tools?: ReactNode
  wide?: boolean
  /** Placement: position, z-index, font. */
  className?: string
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(event.nativeEvent)) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (event.shiftKey) onPrevious()
      else onNext()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    } else {
      onOtherKey?.(event)
    }
  }

  return (
    <div
      role="search"
      aria-label={label}
      data-find-skip=""
      className={cn(
        'flex items-center gap-1 rounded-control border border-(--color-border-subtle) bg-(--bg-card) py-1 pr-1 pl-2 shadow-(--shadow-depth)',
        wide && 'w-full',
        className,
      )}
    >
      <input
        ref={inputRef}
        type="search"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={label}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        className={cn(
          'h-7 min-w-0 bg-transparent text-(--color-text) placeholder-(--color-text-muted) outline-none pointer-coarse:h-9',
          wide ? 'flex-1 text-sm' : 'w-44 text-xs',
        )}
      />
      <span
        role="status"
        className={cn('shrink-0 text-right font-mono text-meta tabular-nums text-(--color-text-muted)', wide ? 'min-w-12' : 'min-w-16', !status && 'invisible')}
      >
        {status}
      </span>
      {tools}
      <FindBarButtons onPrevious={onPrevious} onNext={onNext} onClose={onClose} stepDisabled={stepDisabled} />
    </div>
  )
}
