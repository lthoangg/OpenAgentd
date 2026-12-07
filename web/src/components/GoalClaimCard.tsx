/**
 * The ``update_goal`` call as a goal-check card, in the transcript's card
 * family (plan reviews, questions): a caps "Goal check" strip with the
 * outcome chip, then what the check made of the claim, then the evidence
 * the agent claimed. A met goal is not a card: one "Goal met" line ends
 * the goal chat, its evidence open under it.
 *
 * Colour carries the outcome only, on the chip: blue while checking or once
 * achieved, orange for "not yet", red for blocked. The evidence starts open
 * on an achieved goal, since it is what the user judges, and closed while
 * the agent keeps working. One thin frame, nothing bordered inside; what the
 * check says and the reasons are content, so they read at 12px (meta size is
 * for the chip and the evidence toggle).
 */
import { memo, useId, useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Chip, type ChipTone } from '@/components/ui/chip'
import { InlineCodeText } from '@/components/InlineCodeText'
import { Collapsible } from '@/components/ui/collapsible'
import { parseGoalClaim, type GoalClaim } from '@/lib/goal'
import { cn } from '@/lib/utils'
import { useIsPhone } from '@/hooks/use-is-phone'
import { TRANSCRIPT_CARD } from '@/components/ui/panel-tokens'

function Evidence({ items, label, defaultOpen }: { items: string[]; label: string; defaultOpen: boolean }) {
  // Follows the outcome (opens when a live claim is accepted) until the user
  // toggles it; from then on it stays the way they left it.
  const [toggled, setToggled] = useState<boolean | null>(null)
  const open = toggled ?? defaultOpen
  const listId = useId()
  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => setToggled(!open)}
        aria-expanded={open}
        aria-controls={listId}
        className={cn('inline-flex items-center gap-1 rounded-xs py-0.5 text-meta text-(--color-text-muted) transition-colors duration-(--motion-instant) hover:text-(--color-text) focus-visible:outline-2 focus-visible:outline-(--focus-ring) pointer-coarse:min-h-9')}
      >
        <ChevronRight
          size={12}
          aria-hidden
          className={cn('shrink-0 transition-transform duration-(--motion-fast) ease-(--ease-out)', open && 'rotate-90')}
        />
        {`${label} · ${items.length}`}
      </button>
      <Collapsible open={open}>
        <ul id={listId} className="mt-1 list-disc space-y-0.5 pl-5 text-xs leading-relaxed text-(--color-text-2) marker:text-(--color-text-subtle) selectable-text">
          {items.map((item, i) => <li key={i} className="break-words"><InlineCodeText text={item} /></li>)}
        </ul>
      </Collapsible>
    </div>
  )
}

type CardKind = Exclude<GoalClaim['kind'], 'other'>

/**
 * One card frame for every outcome (DESIGN.md → Cards in the transcript): a caps
 * "Goal check" strip with the outcome as a chip on its right. Colour sits
 * on the chip only; the frame stays neutral.
 */
const OUTCOME: Record<CardKind, { label: string; tone: ChipTone; dot?: boolean }> = {
  checking: { label: 'checking…', tone: 'info', dot: true },
  rejected: { label: 'not yet', tone: 'warning' },
  unchecked: { label: 'check failed', tone: 'neutral' },
  achieved: { label: 'achieved', tone: 'info' },
  blocked: { label: 'blocked', tone: 'error' },
}

export const GoalClaimCard = memo(function GoalClaimCard({ args, result, done, animatesIn = false }: {
  args?: string
  result?: string
  done?: boolean
  /** Mounted while the claim was live: slide in like a new tool row. */
  animatesIn?: boolean
}) {
  const claim = useMemo(() => parseGoalClaim(args, result, Boolean(done)), [args, result, done])
  const isPhone = useIsPhone()

  // A reply the card cannot read (no goal, bad arguments) stays a plain tool row.
  if (claim.kind === 'other') {
    return (
      <p className="my-2 py-1 font-mono text-xs text-(--color-text-muted)">
        <span className="font-medium text-(--color-text)">Goal check</span> {claim.text.split('\n')[0]}
      </p>
    )
  }

  // A met goal ends the chat with one line, not a card (gallery page 1);
  // the evidence stays behind its toggle.
  if (claim.kind === 'achieved') {
    return (
      <section aria-label="Goal met" data-goal-claim="achieved" data-goal-met="" className={cn('my-3 flex min-w-0 flex-col gap-1', animatesIn && 'tool-row-enter')}>
        <p className="text-sm text-(--color-text-2) selectable-text">
          <span className="font-semibold text-(--accent-green-text)">Goal met</span>
          {claim.reason && <span className="text-(--color-text-muted)">{' · '}<InlineCodeText text={claim.reason} /></span>}
        </p>
        {/* Open: the evidence is what the user judges. */}
        {claim.evidence.length > 0 && <Evidence items={claim.evidence} label="Evidence" defaultOpen />}
      </section>
    )
  }

  const outcome = OUTCOME[claim.kind]
  const outcomeLabel = claim.kind === 'rejected' && claim.paused ? 'not met' : outcome.label

  if (isPhone) {
    return (
      <PhoneGoalRow
        kind={claim.kind}
        outcomeLabel={outcomeLabel}
        tone={outcome.tone}
        dot={outcome.dot}
        reason={claim.kind !== 'checking' ? claim.reason : undefined}
        evidence={claim.kind !== 'blocked' ? claim.evidence : []}
        animatesIn={animatesIn}
      />
    )
  }

  return (
    <section
      aria-label={`Goal check: ${outcomeLabel}`}
      data-goal-claim={claim.kind}
      className={cn('my-2', TRANSCRIPT_CARD, animatesIn && 'tool-row-enter')}
    >
      <div className="flex items-center justify-between gap-2 px-3 pt-2 pb-1">
        <span className="text-xs font-medium text-(--color-text-muted)">Goal check</span>
        <Chip tone={outcome.tone} dot={outcome.dot} role={claim.kind === 'checking' ? 'status' : undefined}>{outcomeLabel}</Chip>
      </div>
      <div className="flex min-w-0 flex-col gap-1.5 px-3 pt-1 pb-2.5">
        {claim.kind === 'checking' && (
          <span className="text-xs leading-relaxed text-(--color-text-muted)">A separate check is reviewing the claim.</span>
        )}
        {claim.kind === 'rejected' && (
          <span className="text-xs leading-relaxed text-(--color-text-muted)">
            {claim.paused ? 'Goal paused until you resume it.' : 'The agent keeps working.'}
          </span>
        )}
        {claim.kind === 'unchecked' && (
          <span className="text-xs leading-relaxed text-(--color-text-muted)">
            {claim.paused ? 'The check could not run. Goal paused until you resume it.' : 'The check could not run. The agent can claim again.'}
          </span>
        )}
        {claim.kind !== 'checking' && claim.reason && (
          <p className="text-xs leading-relaxed break-words text-(--color-text) selectable-text"><InlineCodeText text={claim.reason} /></p>
        )}
        {claim.kind === 'blocked' && (
          <span className="text-xs leading-relaxed text-(--color-text-muted)">Goal paused until you resume it.</span>
        )}
        {claim.kind !== 'blocked' && claim.evidence.length > 0 && (
          <Evidence items={claim.evidence} label="Evidence" defaultOpen={false} />
        )}
      </div>
    </section>
  )
})

/**
 * A phone folds the goal check into one row, "Goal · achieved ›" (mockup
 * J4 4.2); a tap opens what the check said and the evidence as 44pt rows.
 */
function PhoneGoalRow({ kind, outcomeLabel, tone, dot, reason, evidence, animatesIn }: {
  kind: CardKind
  outcomeLabel: string
  tone: ChipTone
  dot?: boolean
  reason?: string
  evidence: string[]
  animatesIn: boolean
}) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  const hasBody = Boolean(reason) || evidence.length > 0
  return (
    <section aria-label={`Goal check: ${outcomeLabel}`} data-goal-claim={kind} data-goal-row="" className={cn('my-2', TRANSCRIPT_CARD, animatesIn && 'tool-row-enter')}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        disabled={!hasBody}
        aria-expanded={hasBody ? open : undefined}
        aria-controls={hasBody ? bodyId : undefined}
        className="flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm text-(--color-text)"
      >
        <span className="font-medium">Goal</span>
        <span className="text-(--color-text-muted)">·</span>
        <Chip tone={tone} dot={dot} role={kind === 'checking' ? 'status' : undefined}>{outcomeLabel}</Chip>
        <span className="flex-1" />
        {hasBody && (
          <ChevronRight size={14} aria-hidden className={cn('shrink-0 text-(--color-text-muted) transition-transform duration-(--motion-fast) ease-(--ease-out)', open && 'rotate-90')} />
        )}
      </button>
      {hasBody && (
        <Collapsible open={open}>
          <div id={bodyId} className="flex flex-col px-3 pb-2">
            {reason && <p className="py-1 text-sm leading-relaxed break-words text-(--color-text) selectable-text"><InlineCodeText text={reason} /></p>}
            {evidence.length > 0 && (
              <>
                <span aria-hidden className={cn('text-xs font-medium text-(--color-text-muted)', reason ? 'pt-2 pb-1' : 'pb-1')}>{`Evidence · ${evidence.length}`}</span>
                <ul data-evidence-list="phone" aria-label="Evidence" className="divide-y divide-(--color-border) text-sm text-(--color-text-2) selectable-text">
                  {/* The row is a flex box only to centre a one-line row in its
                    * 44pt; the text and its code spans share one block, or each
                    * would become a column of its own. */}
                  {evidence.map((item, i) => (
                    <li key={i} className="flex min-h-11 items-center py-2">
                      <span className="min-w-0 flex-1 leading-relaxed break-words"><InlineCodeText text={item} /></span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </Collapsible>
      )}
    </section>
  )
}
