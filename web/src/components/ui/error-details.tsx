/**
 * ErrorDetails: the raw text behind an error line. Every error line says
 * what failed and what to do next in one plain sentence; the raw text (a
 * service's JSON, a server's message) folds away under Details, for a bug
 * report or for the agent.
 */
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Collapsible } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'

export function ErrorDetails({ of, error, className }: {
  /** What the error came from, for the toggle's accessible name. */
  of: string
  error: string | null | undefined
  className?: string
}) {
  const [open, setOpen] = useState(false)
  if (!error?.trim()) return null
  return (
    <div className={className}>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto px-0!"
        aria-expanded={open}
        aria-label={`Details of the error from ${of}`}
        onClick={() => setOpen((was) => !was)}
      >
        {open ? 'Hide details' : 'Details'}
      </Button>
      <Collapsible open={open}>
        <p className={cn('mt-1 font-mono text-xs break-words text-(--color-text-2) select-text')}>{error}</p>
      </Collapsible>
    </div>
  )
}
