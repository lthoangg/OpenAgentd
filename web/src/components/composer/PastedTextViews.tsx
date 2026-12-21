/**
 * Long pastes (lib/composer/pasted-text): the composer's chips, with a peek to read,
 * edit or put the text back in the box, and the card a sent message shows
 * instead of the raw block. A desktop peek is a popover over the chip; a
 * phone's is a bottom sheet.
 */
import { useId, useState } from 'react'
import { ChevronRight, ClipboardPaste } from 'lucide-react'

import { BottomSheet } from '@/components/ui/bottom-sheet'
import { Button } from '@/components/ui/button'
import { Collapsible } from '@/components/ui/collapsible'
import { CopyButton } from '@/components/ui/copy-button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RemoveBadge } from '@/components/ui/remove-badge'
import { useIsMobile } from '@/hooks/use-mobile'
import { pastedTextFirstLine, pastedTextSummary, type PastedText } from '@/lib/composer/pasted-text'
import { cn } from '@/lib/utils'
import { formatBytes } from '@/utils/format'

const size = (paste: PastedText) => formatBytes(new TextEncoder().encode(paste.text).length)

/** What the peek may do to its paste. */
interface PeekActions {
  onChange: (text: string) => void
  onPutBack: () => void
}

function Peek({ paste, onChange, onPutBack, onDone, touch }: PeekActions & { paste: PastedText; onDone: () => void; touch: boolean }) {
  const labelId = useId()
  return (
    <div className="flex min-w-0 flex-col gap-2" data-pasted-text-peek="">
      <div className="flex min-w-0 items-center gap-2">
        <p id={labelId} className="min-w-0 flex-1 truncate text-xs text-(--color-text-muted)">
          <span className="font-semibold text-(--color-text)">Pasted text</span> · {pastedTextSummary(paste).replace('Pasted text · ', '')}
          {/* A phone's row is narrow: its buttons keep the room. */}
          <span className="phone:hidden"> · {size(paste)}</span>
        </p>
        <Button type="button" size={touch ? 'default' : 'xs'} variant="quiet" onClick={onPutBack}>Put in the box</Button>
        <Button type="button" size={touch ? 'default' : 'xs'} onClick={onDone}>Done</Button>
      </div>
      <textarea
        aria-labelledby={labelId}
        value={paste.text}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        className={cn(
          'block w-full resize-none rounded-control bg-(--bg-page) px-2.5 py-2 font-mono text-meta leading-relaxed text-(--color-text-2) outline-none',
          touch ? 'h-[50dvh]' : 'h-64',
        )}
      />
    </div>
  )
}

function Chip({ paste, onRemove, ...actions }: PeekActions & { paste: PastedText; onRemove: () => void }) {
  const isMobile = useIsMobile()
  const [open, setOpen] = useState(false)
  const close = () => {
    setOpen(false)
    // An emptied paste is no paste.
    if (!paste.text.trim()) onRemove()
  }
  const chip = (
    <button
      type="button"
      aria-label={`${pastedTextSummary(paste)}. Open`}
      className="flex max-w-72 items-center gap-2 rounded-control bg-(--bg-key) px-2.5 py-1.5 text-left text-xs text-(--color-text) transition-colors duration-(--motion-instant) hover:bg-(--color-fill-hover)"
      onClick={isMobile ? () => setOpen(true) : undefined}
    >
      <ClipboardPaste size={14} className="shrink-0 text-(--color-text-muted)" aria-hidden="true" />
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate">{pastedTextSummary(paste)}</span>
        <span className="truncate font-mono text-meta text-(--color-text-subtle)">{pastedTextFirstLine(paste)}</span>
      </span>
    </button>
  )
  const peek = (
    <Peek
      paste={paste}
      onChange={actions.onChange}
      onPutBack={() => { setOpen(false); actions.onPutBack() }}
      onDone={close}
      touch={isMobile}
    />
  )
  return (
    <li className="group relative inline-block shrink-0">
      {isMobile ? (
        <>
          {chip}
          <BottomSheet open={open} onClose={close} label="Pasted text" title="Pasted text">
            <div className="px-3 pb-3">{peek}</div>
          </BottomSheet>
        </>
      ) : (
        <Popover open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
          <PopoverTrigger render={chip} />
          <PopoverContent side="top" align="start" sideOffset={8} role="dialog" aria-label="Pasted text" className="w-[min(36rem,calc(100vw-1rem))] p-2.5">
            {peek}
          </PopoverContent>
        </Popover>
      )}
      <RemoveBadge label="Remove pasted text" onRemove={onRemove} />
    </li>
  )
}

/** The composer's chips, one per long paste. */
export function PastedTextStrip({ items, below = false, onChange, onRemove, onPutBack }: {
  items: readonly PastedText[]
  below?: boolean
  onChange: (index: number, text: string) => void
  onRemove: (index: number) => void
  onPutBack: (index: number) => void
}) {
  return (
    <div className={cn(below ? 'mt-3' : 'mb-3', '-mx-2 -my-2')}>
      <div className="overflow-x-auto px-2 py-2">
        <ul aria-label="Pasted text" className="flex w-max flex-nowrap items-center gap-2">
          {items.map((paste, index) => (
            <Chip
              key={index}
              paste={paste}
              onChange={(text) => onChange(index, text)}
              onRemove={() => onRemove(index)}
              onPutBack={() => onPutBack(index)}
            />
          ))}
        </ul>
      </div>
    </div>
  )
}

/**
 * The cards opened in this tab, by `openKey`. The transcript remounts a
 * bubble when its message id changes from the optimistic one to the
 * server's, which on a slow link comes after the person tapped the card;
 * kept here, the card stays open through it.
 */
const openCards = new Set<string>()

/** A sent paste, as the user sees it in the chat: closed to its size, opened in place. */
export function PastedTextCard({ paste, openKey }: { paste: PastedText; openKey?: string }) {
  const [open, setOpen] = useState(() => openKey !== undefined && openCards.has(openKey))
  const toggle = () => {
    if (openKey !== undefined) {
      if (open) openCards.delete(openKey)
      else openCards.add(openKey)
    }
    setOpen(!open)
  }
  const bodyId = useId()
  return (
    <section
      aria-label={pastedTextSummary(paste)}
      data-pasted-text-card=""
      className="w-full min-w-0 overflow-hidden rounded-control border border-(--color-border-subtle) bg-(--bg-card) text-left text-xs text-(--color-text)"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={toggle}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left transition-colors duration-(--motion-instant) hover:bg-(--color-fill-hover)"
      >
        <ClipboardPaste size={12} className="shrink-0 text-(--color-text-muted)" aria-hidden="true" />
        <span className="shrink-0">{pastedTextSummary(paste)}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-meta text-(--color-text-subtle)">{open ? size(paste) : pastedTextFirstLine(paste)}</span>
        <ChevronRight size={12} aria-hidden="true" className={cn('shrink-0 text-(--color-text-muted) transition-transform duration-(--motion-fast)', open && 'rotate-90')} />
      </button>
      <Collapsible open={open}>
        <div id={bodyId} className="border-t border-(--color-border-subtle)">
          <pre className="max-h-50 overflow-auto px-3 py-2 font-mono text-meta leading-relaxed whitespace-pre text-(--color-text-2)">{paste.text}</pre>
          <div className="flex justify-end border-t border-(--color-border-subtle) px-1.5 py-1">
            <CopyButton label="Copy pasted text" text={paste.text} />
          </div>
        </div>
      </Collapsible>
    </section>
  )
}
