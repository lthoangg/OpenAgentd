/**
 * ErrorDetails: the raw text behind an error line. Every error line says
 * what failed and what to do next in one plain sentence; the raw text (a
 * service's JSON, a server's message) folds away under Details, for a bug
 * report or for the agent.
 */
import { useState } from 'react'

import { ChevronRight } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Collapsible } from '@/components/ui/collapsible'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { cn } from '@/lib/utils'

/** A "Copy details" text action that says "Copied" for a moment. */
export function CopyDetailsButton({ text, size = 'xs' }: { text: string; size?: 'xs' | 'default' }) {
  const { copied, copy } = useCopyFeedback()
  return (
    <Button type="button" size={size} variant="quiet" onClick={() => void copy(text)}>
      {copied ? 'Copied' : 'Copy details'}
    </Button>
  )
}

export function ErrorDetails({ of, error, copyable = false, className }: {
  /** What the error came from, for the toggle's accessible name. */
  of: string
  error: string | null | undefined
  /** Offers Copy under the text, where no other button copies it. */
  copyable?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  if (!error?.trim()) return null
  return (
    <div className={className}>
      <Button
        type="button"
        variant="quiet"
        size="xs"
        className="-mx-2"
        aria-expanded={open}
        aria-label={`Details of the error from ${of}`}
        onClick={() => setOpen((was) => !was)}
      >
        <ChevronRight size={12} aria-hidden="true" className={cn('size-3 transition-transform duration-(--motion-instant)', open && 'rotate-90')} />
        Details
      </Button>
      <Collapsible open={open}>
        <p className="mt-1 font-mono text-xs break-words whitespace-pre-wrap text-(--color-text) select-text">{error}</p>
        {copyable && <div className="-mx-2"><CopyDetailsButton text={error} /></div>}
      </Collapsible>
    </div>
  )
}
