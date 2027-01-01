/**
 * A session's state on the Dashboard, as a mark that does not need colour
 * to be read: a turning arc while it works, a filled dot in a soft halo when
 * it needs you, a dashed ring while it waits on a command or its agents, a
 * check once it is done (a cross if it failed, as in the notch). Each has a
 * name for assistive tech. `still` stops the arc where it stands for no
 * session (the legend's "0 working").
 */
import { Check, CircleX } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { DashboardState } from './model'

export const STATE_LABEL: Record<DashboardState, string> = {
  working: 'Working',
  needs_input: 'Needs you',
  waiting: 'Waiting',
  done: 'Done',
}

export function StatusRing({ state, failed = false, still = false, size = 'md', className }: { state: DashboardState; failed?: boolean; still?: boolean; size?: 'sm' | 'md'; className?: string }) {
  const box = size === 'sm' ? 'size-3' : 'size-5'
  return (
    <span role="img" aria-label={failed ? 'Failed' : STATE_LABEL[state]} data-dashboard-ring={state} className={cn('relative inline-flex shrink-0 items-center justify-center rounded-full', box, className)}>
      {state === 'working' && (
        <span className={cn('absolute inset-0 rounded-full border-2 border-(--bg-key) border-t-(--color-text-2)', !still && 'animate-spin')} />
      )}
      {state === 'needs_input' && (
        <>
          <span className="absolute inset-0 rounded-full bg-(--color-warning-subtle)" />
          <span className={cn('relative rounded-full bg-(--accent-orange-text)', size === 'sm' ? 'size-1.5' : 'size-2')} />
        </>
      )}
      {state === 'waiting' && (
        <>
          <span className="absolute inset-0 rounded-full border-[1.5px] border-dashed border-(--color-text-muted)" />
          <span className={cn('relative rounded-full bg-(--color-text-muted)', size === 'sm' ? 'size-1' : 'size-1.5')} />
        </>
      )}
      {state === 'done' && (failed
        ? <CircleX aria-hidden="true" className={cn('text-(--color-error)', size === 'sm' ? 'size-3' : 'size-3.5')} />
        : <Check aria-hidden="true" className={cn('text-(--accent-green-text)', size === 'sm' ? 'size-3' : 'size-3.5')} />)}
    </span>
  )
}
