/**
 * The `ask_human` tool card, rendered inline in the transcript.
 *
 * It sits where the tool call happened rather than floating over the chat: the
 * question is part of the turn's narrative, and answering it later reads back
 * as a normal step. There is no collapse control — a card with an unanswered
 * question in it is the one thing on screen that must not be hidden, and once
 * resolved it is a two-line summary that costs nothing to leave open.
 *
 * Two states, decided by the store rather than by the persisted tool result:
 *
 * 1. **Waiting** — this tool call is the open question. Show the form, or
 *    nothing while the pinned card holds it. The
 *    question opens as soon as it is asked, so the reply's other tool calls
 *    may still be running beside it; an answer given then is used when they
 *    finish.
 * 2. **Resolved** — show what the user chose (or that they dismissed it).
 *
 * The persisted result is only rewritten server-side, so immediately after
 * answering it still reads "waiting for the user". `resolvedQuestions` carries
 * the outcome locally so the card flips straight to state 2.
 *
 * The card owns its own frame and label, because both depend on that state: a
 * resolved question still headed "Needs you · a question" reads as an outstanding
 * request. The frame is fluid — it takes the transcript's width at every
 * breakpoint rather than switching to a separate mobile presentation. It is
 * one thin frame with nothing bordered inside, and no icon before the label.
 */
import { useCallback, useLayoutEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'

import { useAgentStore } from '@/stores/useAgentStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'
import { EXPIRED_RESULT_PREFIX, openQuestion } from '@/stores/useAgentStore/question-state'
import { pinsQuestion } from '@/stores/question-surface-state'
import { useQuestionSurfaceStore } from '@/stores/useQuestionSurfaceStore'
import type { AgentStoreState, ResolvedQuestion } from '@/stores/useAgentStore'
import type { ContentBlock } from '@/api/types'
import type { QuestionItem } from '@/api/question-types'
import { QuestionCard } from './QuestionCard'
import { useQuestionResolver } from './useQuestionResolver'
import { watchQuestionDrafts } from './draft-cache'
import { callKey, offersAnswer, useUnsentAnswer } from './unsent-answer'
import { TRANSCRIPT_CARD } from '@/components/ui/panel-tokens'
import { Button } from '@/components/ui/button'
import { NeedFrame } from '@/components/composer/NeedFrame'
import { useIsPhone } from '@/hooks/use-is-phone'
import { cn } from '@/lib/utils'
import { isPlanSubmission, isUserGated, submittedPlanRevision } from '@/utils/tool-names'

/** Mirrors ``question_service.PLACEHOLDER_RESULT``. */
const PLACEHOLDER_PREFIX = 'Waiting for the user to answer'

/**
 * Registers a mounted ``PinnedQuestion`` host with the question surface
 * (``stores/question-surface-state.ts``), which decides who hosts the form.
 * A lead session's composer always holds one (only a lead may ask the user);
 * the transcript card hands its form over only while one is there, so a view
 * without a composer still answers in place. Registered in a layout effect: a
 * card that mounts in the same commit swaps to its note before paint.
 */
function useRegisterPinHost(): void {
  const move = useQuestionSurfaceStore((state) => state.move)
  useLayoutEffect(() => {
    move({ type: 'hostMounted' })
    return () => move({ type: 'hostUnmounted' })
  }, [move])
}

/** The ``tool_call_id`` of the question open in this session, or ``null``. */
function selectOpenQuestionCallId(state: AgentStoreState): string | null {
  const question = openQuestion(state)
  return question !== null && state.sessionId !== null && question.sessionId === state.sessionId
    ? question.toolCallId
    : null
}

/** A persisted result that closes nothing yet: none, or the server's placeholder. */
function isUnsettledResult(result: string | undefined): boolean {
  const text = (result ?? '').trim()
  return !text || text.startsWith(PLACEHOLDER_PREFIX)
}

/**
 * Whether ``toolCallId`` belongs to the turn that is running now. A call from
 * an earlier turn cannot still be about to ask: the loop only starts a new
 * turn once the previous question is closed (answered, dismissed, superseded).
 */
function selectInLiveTurn(state: AgentStoreState, toolCallId: string | undefined): boolean {
  if (!toolCallId || !isRunLive(state.sessionRun)) return false
  return Object.values(state.agentStreams).some((stream) =>
    stream.currentBlocks.some((block) => block.toolCallId === toolCallId),
  )
}

/**
 * ``|``-joined ids of the running turn's calls among ``among`` (a stable
 * selector value): it changes only when one of those calls comes or goes.
 */
function selectLiveCallIdsAmong(state: AgentStoreState, among: ReadonlySet<string>): string {
  if (among.size === 0 || !isRunLive(state.sessionRun)) return ''
  const ids: string[] = []
  for (const stream of Object.values(state.agentStreams)) {
    for (const block of stream.currentBlocks) if (block.toolCallId && among.has(block.toolCallId)) ids.push(block.toolCallId)
  }
  return ids.join('|')
}

/**
 * Whether a call that asks the user to confirm a change (``confirm_change``)
 * shows this card: while its question is open, after it was answered here,
 * or while its row still holds the server's placeholder. Otherwise the call
 * never opened a card (refused, deferred) or has settled with the outcome as
 * its result, and stays an ordinary tool row.
 */
export function useShowsConfirmationCard(enabled: boolean, toolCallId: string | undefined, result: string | undefined): boolean {
  const ownsCard = useAgentStore((state) =>
    enabled && !!toolCallId && (selectOpenQuestionCallId(state) === toolCallId || !!state.resolvedQuestions[toolCallId]),
  )
  return enabled && (ownsCard || (!!result?.trim() && isUnsettledResult(result)))
}

/**
 * Whether a user-gated block (``ask_human``, plan review, confirmation) still
 * waits on the user: it holds the open question, or it belongs to the running
 * turn and nothing has closed it yet (an ``ask_human`` opens at once, beside
 * the reply's other tool calls; a plan review or confirmation opens after
 * them). Reader mode keeps such a card out of the work fold and folds it once
 * it settles. A call from an earlier turn is never waiting — that turn could
 * not have ended with it open. A closed card that gives the user's unsent
 * answer back (``unsent-answer.ts``) stays out of the fold too, until it is
 * used: folded away, the offer would go unseen. A plan sent for review holds
 * no open question: it waits while its turn is the last (``isTrailingTurn``),
 * since the user's decision is always a newer message.
 *
 * ``blocks``: the turn asking. Its user-gated calls are the only ones asked
 * about, so it follows only whether those are in the running turn (a steer
 * can leave one in the turn before the last); a tool call opening as the
 * reply streams re-renders no turn through here.
 */
export function useQuestionAwaitsUser(blocks: readonly ContentBlock[], isTrailingTurn: boolean): (block: ContentBlock) => boolean {
  const openCallId = useAgentStore(selectOpenQuestionCallId)
  const resolvedQuestions = useAgentStore((state) => state.resolvedQuestions)
  const sessionId = useAgentStore((state) => state.sessionId)
  const gatedIds = useMemo(() => {
    const ids = new Set<string>()
    for (const block of blocks) if (block.toolCallId && isUserGated(block)) ids.add(block.toolCallId)
    return ids
  }, [blocks])
  // ``|``-joined, so the snapshot is a stable value.
  const offeringIds = useSyncExternalStore(watchQuestionDrafts, () => {
    if (!sessionId || gatedIds.size === 0) return ''
    const offers = (block: ContentBlock) =>
      block.toolCallId !== undefined && gatedIds.has(block.toolCallId) &&
      offersAnswer(callKey(sessionId, block.toolCallId), resolvedQuestions[block.toolCallId]?.reason ?? reasonOf(block.toolResult))
    return blocks.filter(offers).map((block) => block.toolCallId).join('|')
  })
  const liveCallIds = useAgentStore((state) => selectLiveCallIdsAmong(state, gatedIds))
  return useCallback(
    (block: ContentBlock) => {
      const id = block.toolCallId
      if (openCallId !== null && id === openCallId) return true
      if (id && offeringIds.split('|').includes(id)) return true
      if (submittedPlanRevision(block.toolResult) !== null) return true
      if (isTrailingTurn && isPlanSubmission(block.toolName, block.toolArgs) && isUnsettledResult(block.toolResult)) return true
      const inLiveTurn = !!id && liveCallIds.split('|').includes(id)
      return inLiveTurn && !resolvedQuestions[id] && isUnsettledResult(block.toolResult)
    },
    [isTrailingTurn, openCallId, resolvedQuestions, liveCallIds, offeringIds],
  )
}

/**
 * Recovers the reason from the persisted sentence, which is all a cold load
 * has. Mirrors the non-answer entries of ``question_service._RESOLUTION_TEXT``;
 * plus the agent loop's refusal sentences (``ASK_BUDGET_EXHAUSTED`` /
 * ``ASK_MERGED_INTO_PRIMARY`` in ``agent_loop/core.py``), which are written
 * straight onto the tool row without a question ever opening; plus the loop's
 * failure endings, which also never open a question: an ``Error: …`` result
 * (argument validation runs before the tool body, and hook-chain failures are
 * stringified the same way), the tool's own no-call-id refusal, and the
 * synthetic stub ``heal_orphaned_tool_calls`` writes when a restart killed the
 * turn between persisting the call and asking. An unrecognised sentence still
 * resolves, just without a specific reason.
 */
const RESOLUTION_PREFIXES: readonly (readonly [string, string])[] = [
  ['Question(s) being dismissed', 'dismissed'],
  ['Superseded', 'superseded'],
  [EXPIRED_RESULT_PREFIX, 'expired'],
  ['This question is no longer relevant', 'expired'],
  ['You already used your one interruption', 'refused'],
  ['Merged into your other ask_human call', 'merged'],
  ['Merged into your other ask_user call', 'merged'],
  ['Error:', 'failed'],
  ['Your question could not be delivered', 'failed'],
  ['Tool execution was interrupted before a result could be recorded', 'interrupted'],
]

/** The reason a persisted result gives for closing without an answer, or ``null``. */
function reasonOf(result: string | undefined): string | null {
  const text = (result ?? '').trim()
  return RESOLUTION_PREFIXES.find(([prefix]) => text.startsWith(prefix))?.[1] ?? null
}

const REASON_LABEL: Record<string, string> = {
  dismissed: 'Dismissed',
  superseded: 'Superseded by your next message',
  expired: 'Expired without a reply',
  resolved_elsewhere: 'Already resolved from another window or device',
  refused: 'Not asked: the agent already used its one question for this turn',
  merged: 'Merged into the other question card',
  failed: 'Not asked: the question failed to send, so the agent continued without it',
  interrupted: 'Not asked: interrupted before the question went out',
  unrecorded: 'No answer recorded',
}

export function AskUser({
  toolCallId,
  args,
  result,
}: {
  toolCallId?: string
  /** Raw tool-call arguments — the only record of what was asked once a
   *  question closes without an answer and the store has been reloaded. */
  args?: string
  result?: string
}) {
  const pendingQuestion = useAgentStore(openQuestion)
  const openCallId = useAgentStore(selectOpenQuestionCallId)
  const resolved = useAgentStore((state) =>
    toolCallId ? state.resolvedQuestions[toolCallId] : undefined,
  )
  const inLiveTurn = useAgentStore((state) => selectInLiveTurn(state, toolCallId))
  const pinHosted = useQuestionSurfaceStore((state) => pinsQuestion(state.questionSurface))

  const isOpen = pendingQuestion !== null && openCallId === toolCallId
  // It is answered in the card pinned above the composer (PinnedQuestion).
  // Phone or desktop, it waits for a host to be mounted.
  const pinned = isOpen && pinHosted
  const { submitting, error, errorDetail, answer } = useQuestionResolver(isOpen && !pinned ? pendingQuestion : null)

  if (!isOpen) {
    const { waiting, body } = describeResolution(toolCallId, resolved, result, args, inLiveTurn)
    return <QuestionShell waiting={waiting}>{body}</QuestionShell>
  }
  // The pinned card right below is the one to answer; a second card here
  // would only point at it.
  if (pinned) return null

  return (
    <QuestionShell waiting open>
      <QuestionCard
        key={pendingQuestion.id}
        question={pendingQuestion}
        submitting={submitting}
        error={error}
        errorDetail={errorDetail}
        onSubmit={answer}
      />
    </QuestionShell>
  )
}

/**
 * The open question in the composer's place (gallery page 2): today's
 * question card in the composer's shape, Back and Next through several
 * questions, Send on the last, keys 1 to 9. Its number keys and ⌘↵ answer it
 * once focus is in it; ⌘↵ from elsewhere moves focus into it. ``onReply``
 * (Reply in chat) brings the composer back, and the transcript card takes
 * the form over while this is gone.
 */
export function PinnedQuestion({ onReply }: { onReply?: () => void } = {}) {
  useRegisterPinHost()
  const isPhone = useIsPhone()
  const pendingQuestion = useAgentStore(openQuestion)
  const openCallId = useAgentStore(selectOpenQuestionCallId)
  const show = pendingQuestion !== null && openCallId !== null
  const { submitting, error, errorDetail, answer } = useQuestionResolver(show ? pendingQuestion : null)
  if (!show) return null
  const focusIn = () => document.querySelector<HTMLElement>('[data-question-pinned] input, [data-question-pinned] button')?.focus()
  const reply = onReply ? <Button type="button" variant="quiet" onClick={onReply}>Reply in chat</Button> : null
  return (
    <div data-question-pinned="">
      <NeedFrame
        tone="ask"
        caption="Question"
        onYes={focusIn}
        bleed
        // A desktop window keeps more of the transcript above it. Only the
        // card's body scrolls, so its footer (Send, Save) stays in view.
        className={cn('overflow-hidden', isPhone ? 'max-h-[55dvh]' : 'max-h-[45vh]')}
      >
        <QuestionCard
          key={pendingQuestion.id}
          question={pendingQuestion}
          submitting={submitting}
          error={error}
          errorDetail={errorDetail}
          onSubmit={answer}
          extraAction={reply}
          className="flex-1"
        />
      </NeedFrame>
    </div>
  )
}

/** The card frame. Fluid width — no separate mobile presentation. */
function QuestionShell({
  waiting,
  open = false,
  children,
}: {
  waiting: boolean
  /** Still answerable here; the transcript's timeline marks it. */
  open?: boolean
  children: ReactNode
}) {
  return (
    <div data-question-waiting={open ? '' : undefined} className={cn('tool-row-enter my-2', TRANSCRIPT_CARD)}>
      <div className="flex items-center gap-2 px-3 pt-2 pb-1 text-xs text-(--color-text-muted)">
        {waiting ? 'Needs you · a question' : 'Your input'}
      </div>
      {children}
    </div>
  )
}

/**
 * What the user decided, and whether the card is still asking.
 *
 * Prefers the structured outcome recorded when the question resolved; falls
 * back to parsing the persisted sentence, which is all a cold load has.
 */
function describeResolution(
  toolCallId: string | undefined,
  resolved: ResolvedQuestion | undefined,
  result: string | undefined,
  args: string | undefined,
  /** The call belongs to the running turn, so its question may yet open. */
  inLiveTurn: boolean,
): { waiting: boolean; body: ReactNode } {
  if (resolved) {
    if (resolved.answers === null) {
      return {
        waiting: false,
        body: <ClosedQuestions toolCallId={toolCallId} reason={resolved.reason} questions={resolved.questions} />,
      }
    }
    return {
      waiting: false,
      body: (
        <AnswerList
          pairs={resolved.questions.map((item, index) => ({
            question: item.question,
            answer: (resolved.answers?.[index] ?? []).join(', '),
          }))}
        />
      ),
    }
  }

  // The row still holds the placeholder (or nothing) and no question is open
  // here. Only an open question asks for input. A call in the running turn is
  // about to open one (the loop asks before it runs the reply's other tool
  // calls, so this lasts a moment), and says so without claiming the user's
  // attention. Any other call closed
  // in a way that left no outcome here (an open question would be in the
  // store: a load or reattach restores it), so say so instead of waiting.
  if (isUnsettledResult(result)) {
    if (inLiveTurn) return { waiting: false, body: <QuestionNote text="Asking…" /> }
    return { waiting: false, body: <ClosedQuestions toolCallId={toolCallId} reason="unrecorded" questions={parseAskedQuestions(args)} /> }
  }

  const text = (result ?? '').trim()
  const pairs = [...text.matchAll(/"([^"]*)"="([^"]*)"/g)].map(([, question, answer]) => ({
    question,
    answer,
  }))
  if (pairs.length > 0) return { waiting: false, body: <AnswerList pairs={pairs} /> }

  // No answer pairs: it closed without one. The sentence carries the reason but
  // not the questions, so those come back from the call arguments.
  const reason = reasonOf(text)
  return {
    waiting: false,
    body: <ClosedQuestions toolCallId={toolCallId} reason={reason} questions={parseAskedQuestions(args)} />,
  }
}

/** Recover the asked questions from the raw tool-call arguments. */
function parseAskedQuestions(args: string | undefined): QuestionItem[] {
  if (!args) return []
  try {
    const parsed: unknown = JSON.parse(args)
    const questions = (parsed as { questions?: unknown })?.questions
    return Array.isArray(questions) ? (questions as QuestionItem[]) : []
  } catch {
    // Truncated or streaming-partial arguments: the reason alone still renders.
    return []
  }
}

/**
 * A question that ended without an answer.
 *
 * Minimised on purpose: the outcome plus what was asked, and nothing else. The
 * options are no longer actionable, so showing them would only invite a click.
 * An answer the user had not sent yet is offered back.
 */
function ClosedQuestions({
  toolCallId,
  reason,
  questions,
}: {
  toolCallId: string | undefined
  reason: string | null
  questions: QuestionItem[]
}) {
  const unsent = useUnsentAnswer(toolCallId, reason, questions)
  const label = (reason && REASON_LABEL[reason]) ?? 'Closed without an answer'
  return (
    <div className="flex flex-col gap-1 px-3 pt-1 pb-2">
      <span className="text-xs leading-relaxed text-(--color-text-muted)">
        {unsent.moved ? `${label}. Your answer was moved to the message box.` : label}
      </span>
      {questions.map((item, index) => (
        <span
          key={index}
          className="truncate text-xs leading-relaxed text-(--color-text-muted)"
        >
          {item.question}
        </span>
      ))}
      {unsent.use && (
        <Button type="button" className="mt-1 self-start" onClick={unsent.use}>Use my answer</Button>
      )}
    </div>
  )
}

function AnswerList({ pairs }: { pairs: { question: string; answer: string }[] }) {
  return (
    <div className="flex flex-col gap-2 px-3 pt-1 pb-2">
      {pairs.map(({ question, answer }, index) => (
        <div key={index} className="flex flex-col gap-0.5">
          <span className="text-xs leading-relaxed text-(--color-text-muted) [overflow-wrap:anywhere]">
            {question}
          </span>
          {answer && answer !== 'Unanswered' ? (
            <span className="text-xs leading-relaxed break-words text-(--color-text) [overflow-wrap:anywhere]">
              {answer}
            </span>
          ) : (
            <span className="text-xs leading-relaxed text-(--color-text-muted)">
              Skipped
            </span>
          )}
        </div>
      ))}
    </div>
  )
}

function QuestionNote({ text }: { text: string }) {
  return (
    <p className="px-3 pt-1 pb-2 text-xs leading-relaxed text-(--color-text-muted)">
      {text}
    </p>
  )
}
