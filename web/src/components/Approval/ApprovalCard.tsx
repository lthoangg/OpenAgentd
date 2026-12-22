/**
 * The approval card: a tool call waits for the user before it runs
 * (``useApprovalStore``). It takes the composer's place, like a question,
 * on every width; "Reply in chat" brings the composer back, and a message
 * sent then closes the card (the call is not run).
 *
 * Why it asked and what Always allow would add sit in one closed Details
 * row, so the card is the call and its answers.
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
import { useEffect, useReducer, useRef, useState } from 'react'

import { answerApproval, type ApprovalDecision } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { NeedFrame } from '@/components/composer/NeedFrame'
import { HighlightedCode } from '@/components/ToolCall/HighlightedCode'
import { usePlatform } from '@/hooks/use-platform'
import { useIsPhone } from '@/hooks/use-is-phone'
import { ariaChord, formatChord } from '@/lib/keyboard/chord'
import { softHapticFeedback } from '@/lib/haptics'
import type { ApprovalCard as Card, ApprovalReason } from '@/stores/useApprovalStore'
import { CHOOSING, answerStep } from './approval-answer-state'

/** Lines of a long subject shown before "Show all". */
const SUBJECT_LINES = 6
/** The focus hint's id: Allow once points a screen reader at it. */
const ALLOW_HINT_ID = 'approval-allow-once-hint'
/** Longest reason the server takes. */
const MAX_REASON_CHARS = 2000

/** "Allow shell command?", "Allow gmail / send_email?", "Allow patch?" */
export function approvalTitle(card: Pick<Card, 'tool' | 'subject'>): string {
  if (card.tool === 'shell') return 'Allow shell command?'
  if (card.tool === 'mcp' && card.subject.includes(' / ')) return `Allow ${card.subject}?`
  return `Allow ${card.tool}?`
}

function reasonText(r: ApprovalReason): string {
  if (r.kind === 'rule') return `your rule ${r.rule}`
  return r.reason ? `plugin ${r.plugin}: ${r.reason}` : `plugin ${r.plugin}`
}

function isConflict(cause: unknown): boolean {
  return typeof cause === 'object' && cause !== null && (cause as { status?: unknown }).status === 409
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

  const lines = card.subject.split('\n')
  const clamped = !showAll && lines.length > SUBJECT_LINES
  const subject = clamped ? lines.slice(0, SUBJECT_LINES).join('\n') : card.subject
  const showArgs = card.tool !== 'shell' && card.tool !== 'patch' && card.arguments !== null && typeof card.arguments === 'object'
  const caption = ['Approval needed', card.inScript ? 'in script' : null, card.waiting > 0 ? `${card.waiting} more waiting` : null].filter(Boolean).join(' · ')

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
      <Button type="button" size="sm" variant="quiet" disabled={sending} onClick={() => move({ type: 'back' })}>Back</Button>
      <Button type="button" size="sm" variant="danger" pending={sending} disabled={sending} onClick={() => void send('deny')}>Deny</Button>
    </>
  ) : (
    <>
      <Button type="button" size="sm" variant="quiet" disabled={sending} onClick={onReply}>Reply in chat</Button>
      <Button type="button" size="sm" variant="danger" disabled={sending} onClick={() => move({ type: 'explain' })}>Deny…</Button>
      {card.alwaysRule && (
        <Button type="button" size="sm" variant="secondary" disabled={sending} pending={sending && approvalAnswer.decision === 'always_allow'} onClick={() => void send('always_allow')}>
          Always allow
        </Button>
      )}
      <Button type="button" size="sm" variant="primary" ref={allowOnceRef} aria-keyshortcuts={ariaChord({ key: 'Enter', mod: true }, os)} aria-describedby={allowHinted ? ALLOW_HINT_ID : undefined} onFocus={() => setAllowFocused(true)} onBlur={() => setAllowFocused(false)} disabled={sending} pending={sending && approvalAnswer.decision === 'allow_once'} onClick={() => void send('allow_once')}>
        Allow once
      </Button>
    </>
  )

  return (
    <NeedFrame
      tone="ask"
      caption={caption}
      title={approvalTitle(card)}
      label={`Approval needed: ${card.tool}`}
      onYes={choosing ? pressYes : undefined}
      hint={hint}
      actions={actions}
    >
      <div className="flex flex-col gap-2 px-1" aria-live="polite">
        {/* A shell command is code, as in the shell row; the other subjects (a server and tool, file operations, a URL) are plain words. */}
        <pre data-approval-subject="" className="max-h-60 scroll-y rounded-md bg-(--bg-key) px-2.5 py-1.5 font-mono text-code whitespace-pre-wrap [overflow-wrap:anywhere] text-(--color-text)">
          {card.tool === 'shell' ? <HighlightedCode code={subject} language="shell" /> : subject}
        </pre>
        {clamped && (
          <Button type="button" size="xs" variant="link" className="self-start" onClick={() => setShowAll(true)}>Show all {lines.length} lines</Button>
        )}
        {showArgs && (
          <details className="text-xs">
            <summary className="cursor-pointer text-(--color-text-2)">Arguments</summary>
            <pre className="mt-1.5 max-h-60 scroll-y rounded-md bg-(--bg-key) px-2.5 py-1.5 font-mono text-code whitespace-pre-wrap [overflow-wrap:anywhere]">
              <HighlightedCode code={JSON.stringify(card.arguments, null, 2)} language="json" />
            </pre>
          </details>
        )}
        {(card.reasons.length > 0 || (card.alwaysRule && !explaining)) && (
          <details className="text-xs">
            <summary className="touch-hit relative cursor-pointer text-(--color-text-2)">Details</summary>
            <div className="mt-1 flex flex-col gap-1 text-meta text-(--color-text-muted)">
              {card.reasons.length > 0 && <p>Why: {card.reasons.map(reasonText).join('; ')}</p>}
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
