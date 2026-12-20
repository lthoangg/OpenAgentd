/**
 * TerminalSteerPad — what a held finger steering the cursor sees
 * (``use-terminal-touch.ts``): a small pad of four arrows in the terminal's
 * top corner, the one last sent in ink. It is feedback only, never touched,
 * so screen readers skip it; the arrows themselves move the shell's cursor.
 */
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react'

import { cn } from '@/lib/utils'
import type { SteerDirection } from './terminal-touch-steer'

const ARROWS = [
  { direction: 'up', Icon: ArrowUp, cell: 'col-start-2 row-start-1' },
  { direction: 'left', Icon: ArrowLeft, cell: 'col-start-1 row-start-2' },
  { direction: 'right', Icon: ArrowRight, cell: 'col-start-3 row-start-2' },
  { direction: 'down', Icon: ArrowDown, cell: 'col-start-2 row-start-3' },
] as const

export function TerminalSteerPad({ direction }: { direction: SteerDirection }) {
  return (
    <div
      aria-hidden="true"
      data-testid="terminal-steer-pad"
      data-direction={direction}
      className="pointer-events-none absolute right-2 top-2 z-20 grid size-16 grid-cols-3 grid-rows-3 rounded-surface bg-(--bg-card) shadow-(--shadow-depth)"
    >
      {ARROWS.map(({ direction: d, Icon, cell }) => (
        <Icon key={d} className={cn('size-3.5 place-self-center', cell, d === direction ? 'text-(--color-text)' : 'text-(--color-text-subtle)')} />
      ))}
    </div>
  )
}
