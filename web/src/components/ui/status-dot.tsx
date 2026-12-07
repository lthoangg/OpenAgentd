/**
 * StatusDot — whether a computer answers, as a dot and the shared word
 * (lib/status: Connected, Connecting…, Can't reach). Green when it answers,
 * red when it does not, and a breathing quiet dot while it is checked
 * (design/motion.md → a dot, mark or skeleton breathes). The word is always
 * there for assistive tech; `showLabel` shows it too.
 */
import { STATUS } from '@/lib/status'
import { cn } from '@/lib/utils'

export type Reachability = 'connected' | 'connecting' | 'unreachable'

const DOT: Record<Reachability, string> = {
  connected: 'bg-(--accent-green-text)',
  connecting: 'oa-breathe bg-(--color-text-subtle)',
  unreachable: 'bg-(--color-error)',
}

/** The shared word for a reachability. */
export function reachabilityLabel(state: Reachability): string {
  return STATUS[state].label
}

export function StatusDot({ state, showLabel = false, className }: { state: Reachability; showLabel?: boolean; className?: string }) {
  return (
    <span data-status-dot={state} className={cn('inline-flex min-w-0 items-center gap-1.5', className)}>
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', DOT[state])} />
      <span className={showLabel ? 'truncate' : 'sr-only'}>{reachabilityLabel(state)}</span>
    </span>
  )
}
