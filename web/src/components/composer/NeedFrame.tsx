/**
 * The composer turned into what the agent needs (gallery page 2): a question,
 * a plan to approve, or an error that stopped the run takes the composer's
 * place, in the composer's shape. One line says what it needs, the choices
 * follow, and the keys are shown. Plan's amber marks a plan, Error's red a
 * stopped run; a question keeps the composer's own edge on a wide screen and
 * is orange on a phone, where needs-you is orange (design/phone.md). An
 * approval keeps the plain edge everywhere: its question is its title.
 *
 * ⌘↵ says the plain yes (``onYes``: answer, approve, retry) and ⌘⇧↵ the
 * stronger one (``onKeepGoing``: approve and keep going). They are bound
 * only while this frame stands in for the composer, so in a chat with the
 * composer showing ⌘↵ stays Stop and send.
 */
import type { ReactNode } from 'react'
import { useShortcut } from '@/lib/keyboard/hooks'
import { cn } from '@/lib/utils'

export type NeedTone = 'ask' | 'approval' | 'plan' | 'error'

const EDGE: Record<NeedTone, string> = {
  ask: 'border-(--color-border) phone:border-(--accent-orange-text)',
  approval: 'border-(--color-border)',
  plan: 'border-(--accent-orange-text)',
  error: 'border-(--color-error)',
}

export function NeedFrame({ tone, caption, label, title, children, hint, actions, onYes, onKeepGoing, bleed = false, className }: {
  tone: NeedTone
  /** Small line above the title: what kind of need it is. */
  caption?: ReactNode
  /** The group's name when no caption names it (a frame of one line). */
  label?: string
  title?: ReactNode
  children?: ReactNode
  /** Under the body, left: the keys, or a reassurance. */
  hint?: ReactNode
  actions?: ReactNode
  onYes?: () => void
  onKeepGoing?: () => void
  /** The body brings its own side padding (the question card). */
  bleed?: boolean
  className?: string
}) {
  // A held key repeats keydowns; the binding counts one hold as one press.
  useShortcut({ key: 'Enter', mod: true }, () => onYes?.(), { enabled: Boolean(onYes), ignoreRepeat: true })
  useShortcut({ key: 'Enter', mod: true, shift: true }, () => onKeepGoing?.(), { enabled: Boolean(onKeepGoing), ignoreRepeat: true })
  return (
    <div
      role="group"
      // Takes the message box's focus as the frame replaces it (``Composer``).
      tabIndex={-1}
      aria-label={label ?? (typeof caption === 'string' ? caption : undefined)}
      data-composer-need={tone}
      className={cn(
        'flex flex-col gap-2 rounded-(--radius-composer) border bg-(--bg-page) pt-3 outline-none dark:bg-(--bg-card)',
        bleed ? 'px-0' : 'px-3 pb-2',
        EDGE[tone],
        className,
      )}
    >
      {(caption || title) && (
        <div className={bleed ? 'px-4' : 'px-1'}>
          {caption && <div className="mb-0.5 text-meta text-(--color-text-muted)">{caption}</div>}
          {title && <div className="text-sm leading-snug font-semibold text-(--color-text) [overflow-wrap:anywhere]">{title}</div>}
        </div>
      )}
      {children}
      {(hint || actions) && (
        <div className="flex flex-wrap items-center justify-end gap-2 px-0.5">
          {hint && <span className="mr-auto basis-full pl-1 text-meta text-(--color-text-muted) sm:basis-auto">{hint}</span>}
          {actions}
        </div>
      )}
    </div>
  )
}
