/**
 * The errors a page logged, under it, opened from their count in the bar.
 * **Send to agent** puts them, with the page's address, into the composer.
 */
import { useLayoutEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { CloseButton } from '@/components/ui/close-button'

/** Within this many pixels of the end, the list counts as showing the newest line. */
const FOLLOW_SLACK_PX = 24

export function PageErrors({ errors, onSend, onClose }: {
  errors: readonly string[]
  /** Hand them to the composer; absent where there is no chat to take them. */
  onSend?: () => void
  onClose: () => void
}) {
  const listRef = useRef<HTMLOListElement>(null)
  // The newest line stays in view until the list is scrolled up to read an earlier one.
  const followRef = useRef(true)
  useLayoutEffect(() => {
    const list = listRef.current
    if (list && followRef.current) list.scrollTop = list.scrollHeight
  }, [errors.length])

  return (
    <section aria-label="Page errors" className="flex max-h-44 shrink-0 flex-col border-t border-(--color-border) bg-(--bg-page)">
      <div className="flex min-h-8 shrink-0 items-center gap-2 py-1 pr-1 pl-3">
        <p className="min-w-0 flex-1 text-xs font-semibold text-(--color-text)">{errors.length} {errors.length === 1 ? 'error' : 'errors'}</p>
        {onSend && (
          <Button type="button" variant="secondary" size="xs" className="pointer-coarse:h-9" onClick={onSend}>
            Send to agent
          </Button>
        )}
        <CloseButton size="icon-xs" className="pointer-coarse:size-9" label="Close errors" tooltip="Close errors" onClick={onClose} />
      </div>
      <ol
        ref={listRef}
        onScroll={(event) => {
          const list = event.currentTarget
          followRef.current = list.scrollHeight - list.scrollTop - list.clientHeight <= FOLLOW_SLACK_PX
        }}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pb-2 font-mono text-meta"
      >
        {errors.map((message, index) => (
          <li key={index} className="border-b border-(--color-border-subtle) py-0.5 break-words whitespace-pre-wrap text-(--color-error)">
            {message}
          </li>
        ))}
      </ol>
    </section>
  )
}
