/**
 * The approval card: a tool call waits for the user before it runs
 * (``useApprovalStore``). It takes the composer's place, like a question,
 * on every width; "Reply in chat" brings the composer back, and a message
 * sent then closes the card (the call is not run).
 *
 * Everything the call would send is on the card (``approval-content``): the
 * title names the tool, the command or the files follow, then each argument
 * by name. A long one folds, and says so. Why it asked, what the agent says
 * it is for and what Always allow would add sit in one closed Details row.
 *
 * Deny is not red: nothing is lost by it. Allowing is the riskier answer.
 *
 * **Allow once** runs this call. **Always allow** adds the rule the card
 * names, then runs it; it is missing when a plugin asked, since a rule
 * cannot silence a plugin. **Deny…** opens an optional reason, which the
 * agent reads with the denial. Escape does nothing: the card never closes
 * by accident.
 *
 * ⌘↵ is a two-press key here: from anywhere it moves focus to **Allow
 * once** and sends nothing, and only the press made while that button is
 * focused allows. A command the user may not have read never runs by
 * accident, and a replacement approval (keyed by its id) starts over.
 */
import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react'

import { answerApproval, type ApprovalDecision } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { NeedFrame } from '@/components/composer/NeedFrame'
import { HighlightedCode } from '@/components/ToolCall/HighlightedCode'
import { usePlatform } from '@/hooks/use-platform'
import { useIsPhone } from '@/hooks/use-is-phone'
import { ariaChord, formatChord } from '@/lib/keyboard/chord'
import { softHapticFeedback } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import type { ApprovalCard as Card, ApprovalReason } from '@/stores/useApprovalStore'
import { CHOOSING, answerStep } from './approval-answer-state'
import { approvalContent, type ApprovalRow } from './approval-content'

/** Lines of a long command or value shown before "Show all", and about as many characters. */
const FOLDED_LINES = 6
const FOLDED_CHARS = 480
/** The focus hint's id: Allow once points a screen reader at it. */
const ALLOW_HINT_ID = 'approval-allow-once-hint'
/** Longest reason the server takes. */
const MAX_REASON_CHARS = 2000

function reasonText(r: ApprovalReason): string {
  if (r.kind === 'rule') return `your rule ${r.rule}`
  if (r.kind === 'unclear') return 'it runs something your rules can\'t check from its text'
  return r.reason ? `plugin ${r.plugin}: ${r.reason}` : `plugin ${r.plugin}`
}

function isConflict(cause: unknown): boolean {
  return typeof cause === 'object' && cause !== null && (cause as { status?: unknown }).status === 409
}

/** On a phone Allow once takes the width and the other answers share the row under it. */
const SHARED = 'phone:flex-1'

const BLOCK = 'rounded-md bg-(--bg-key) px-3 py-2 font-mono text-code whitespace-pre-wrap [overflow-wrap:anywhere] text-(--color-text)'

function isLong(text: string): boolean {
  return text.length > FOLDED_CHARS || text.split('\n').length > FOLDED_LINES
}

/** A long text cut short while folded, with a mark where it goes on, so a cut never looks like the end. */
function Foldable({ text, fold, children }: { text: string; fold: boolean; children: (text: string) => ReactNode }) {
  if (!fold || !isLong(text)) return <>{children(text)}</>
  const start = text.split('\n').slice(0, FOLDED_LINES).join('\n').slice(0, FOLDED_CHARS)
  return <>{children(start)}<span aria-hidden="true" className="text-(--color-text-muted)"> …</span></>
}

/** One argument, by the name the tool gives it. Words read as words; a list or a patch is code, in a block of its own. */
function Row({ row, fold }: { row: ApprovalRow; fold: boolean }) {
  const block = row.code && row.text.includes('\n')
  const value = <Foldable text={row.text} fold={fold}>{(text) => text}</Foldable>
  return (
    <>
      <dt className={cn('min-w-0 text-(--color-text-muted) [overflow-wrap:anywhere]', block && 'col-span-2')}>{row.name}</dt>
      <dd className={cn('min-w-0', block ? 'col-span-2' : 'whitespace-pre-wrap [overflow-wrap:anywhere] text-(--color-text)', row.code && !block && 'font-mono')}>
        {block ? <pre className={BLOCK}>{value}</pre> : row.text === '' ? <span className="text-(--color-text-muted)">empty</span> : value}
      </dd>
    </>
  )
}

export function ApprovalCard({ card, onReply }: { card: Card; onReply: () => void }) {
  const [approvalAnswer, move] = useReducer(answerStep, CHOOSING)
  const [why, setWhy] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [allowFocused, setAllowFocused] = useState(false)
  const allowOnceRef = useRef<HTMLButtonElement>(null)
  const sending = approvalAnswer.kind === 'sending'
  // Two taps in one tick both see the same render: the ref refuses the second.
  const inFlight = useRef(false)

  const send = async (decision: ApprovalDecision) => {
    if (inFlight.current) return
    inFlight.current = true
    softHapticFeedback()
    move({ type: 'send', decision })
    try {
      await answerApproval(card.sessionId, card.approvalId, decision, decision === 'deny' ? why.trim() || undefined : undefined)
      move({ type: 'settled' })
    } catch (cause) {
      move({ type: 'failed', message: isConflict(cause) ? 'Already answered on another device.' : "Couldn't send your answer. Try again." })
    } finally {
      inFlight.current = false
    }
  }

  // ⌘↵ from anywhere moves focus to Allow once and sends nothing; the
  // press that allows is the one made while it is focused. A replacement
  // card cannot inherit the focus: the slot keys the card by approval id,
  // so the next approval is a new card with nothing focused.
  const pressYes = () => {
    const button = allowOnceRef.current
    if (button && document.activeElement === button) void send('allow_once')
    else button?.focus()
  }

  const content = approvalContent(card)
  const long = isLong(content.subject ?? '') || content.rows.some((row) => isLong(row.text))
  const fold = long && !showAll
  const caption = [card.inScript ? 'In a script' : null, card.waiting > 0 ? `${card.waiting} more waiting` : null].filter(Boolean).join(', ')

  // Deny is only sent from its reason field, which stays while it sends.
  const explaining = approvalAnswer.kind === 'explaining' || (approvalAnswer.kind === 'sending' && approvalAnswer.decision === 'deny')
  const choosing = approvalAnswer.kind === 'choosing'
  const { os } = usePlatform()
  const isPhone = useIsPhone()
  // Removing a focused button fires no blur: the actions row swapping (Deny…
  // and Back) unmounts Allow once, so the focus state goes with it, or the
  // hint would outlive the focus.
  useEffect(() => {
    if (explaining) setAllowFocused(false)
  }, [explaining])
  const allowHinted = choosing && allowFocused && !isPhone
  const hint = choosing && approvalAnswer.error ? (
    <span className="text-(--color-error)" role="alert">{approvalAnswer.error}</span>
  ) : allowHinted ? (
    <span id={ALLOW_HINT_ID}>{`${formatChord({ key: 'Enter', mod: true }, os)} again to allow`}</span>
  ) : undefined
  const actions = explaining ? (
    <>
      <Button type="button" variant="quiet" disabled={sending} onClick={() => move({ type: 'back' })}>Back</Button>
      <Button type="button" variant="primary" pending={sending} disabled={sending} onClick={() => void send('deny')}>Deny</Button>
    </>
  ) : (
    <>
      <Button type="button" variant="quiet" disabled={sending} className={SHARED} onClick={onReply}>Reply in chat</Button>
      <Button type="button" variant="secondary" disabled={sending} className={SHARED} onClick={() => move({ type: 'explain' })}>Deny…</Button>
      {card.alwaysRule && (
        <Button type="button" variant="secondary" disabled={sending} className={SHARED} pending={sending && approvalAnswer.decision === 'always_allow'} onClick={() => void send('always_allow')}>
          Always allow
        </Button>
      )}
      <Button type="button" variant="primary" ref={allowOnceRef} className="phone:order-first phone:basis-full" aria-keyshortcuts={ariaChord({ key: 'Enter', mod: true }, os)} aria-describedby={allowHinted ? ALLOW_HINT_ID : undefined} onFocus={() => setAllowFocused(true)} onBlur={() => setAllowFocused(false)} disabled={sending} pending={sending && approvalAnswer.decision === 'allow_once'} onClick={() => void send('allow_once')}>
        Allow once
      </Button>
    </>
  )

  return (
    <NeedFrame
      tone="approval"
      caption={caption || undefined}
      title={content.title}
      label={`Approval needed: ${card.tool}`}
      onYes={choosing ? pressYes : undefined}
      hint={hint}
      actions={actions}
    >
      <div className="flex flex-col gap-2 px-1">
        <div data-approval-content="" className="flex max-h-[40dvh] flex-col gap-2 scroll-y">
          {content.subject !== null && (
            <pre data-approval-subject="" className={BLOCK}>
              <Foldable text={content.subject} fold={fold}>
                {(text) => (card.tool === 'shell' ? <HighlightedCode code={text} language="shell" /> : text)}
              </Foldable>
            </pre>
          )}
          {content.rows.length > 0 && (
            <dl className="grid grid-cols-[fit-content(8rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs">
              {content.rows.map((row) => <Row key={row.name} row={row} fold={fold} />)}
            </dl>
          )}
        </div>
        {fold && (
          <Button type="button" size="inline" variant="link" className="self-start text-xs" onClick={() => setShowAll(true)}>Show all</Button>
        )}
        {(card.reasons.length > 0 || content.description || (card.alwaysRule && !explaining)) && (
          <details className="text-xs">
            <summary className="touch-hit relative w-fit cursor-pointer text-(--color-text-muted)">Details</summary>
            <div className="mt-1 flex flex-col gap-1 text-meta text-(--color-text-muted)">
              {card.reasons.length > 0 && <p>Why: {card.reasons.map(reasonText).join('; ')}</p>}
              {content.description && <p className="[overflow-wrap:anywhere]">The agent says: {content.description}</p>}
              {card.alwaysRule && !explaining && (
                <p className="[overflow-wrap:anywhere]">Always allow adds <code className="font-mono">allow {card.alwaysRule}</code></p>
              )}
            </div>
          </details>
        )}
        {explaining && (
          <label className="flex flex-col gap-1 text-meta text-(--color-text-muted)">
            Tell the agent why (optional)
            <Textarea
              value={why}
              maxLength={MAX_REASON_CHARS}
              disabled={sending}
              autoFocus
              className="min-h-16"
              onChange={(e) => setWhy(e.target.value)}
            />
          </label>
        )}
      </div>
    </NeedFrame>
  )
}
