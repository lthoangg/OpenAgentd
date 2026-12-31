/**
 * QuestionCard — the form the user answers ``ask_human`` with.
 *
 * Pure and props-driven: it owns selection state and the draft cache, and knows
 * nothing about the store, the API, or which shell (dock or sheet) it sits in.
 *
 * Shape of the reply it produces: ``string[][]``, index-matched to the questions
 * that were asked, with an empty entry meaning "skipped". The backend validates
 * against exactly that, so nothing here may reorder or omit a group.
 *
 * Every question offers "Type your own answer". The server sends ``custom`` for
 * older clients only; it no longer lets the model turn free text off.
 *
 * The card has only **Back** and **Next**, and **Send** in Next's place on
 * the last question (a single question has Send alone). Next leaves a question
 * unanswered if nothing was picked, and Send sends what was given: any
 * question left unanswered goes out as skipped (the caption says how many).
 * There is no Dismiss and no Skip button.
 *
 * Keys: 1–9 pick the Nth option of the current question (the last number is
 * "Type your own answer"). Enter takes the primary action (Next, or Send on
 * the last question) once the current question has an answer, and
 * Cmd/Ctrl+Enter does the same from the free-text box. They apply while focus is inside the card and not in a text
 * field. Each option carries its digit as a keycap (hidden on touch).
 * Double-clicking a single-answer option chooses it and goes on, as a list
 * dialog does: to the next question, or Send from the last.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Check } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { ErrorDetails } from '@/components/ui/error-details'
import { KBD_CLASS } from '@/components/ui/kbd'
import { Textarea } from '@/components/ui/textarea'
import { hasFinePointer } from '@/lib/pointer'
import { useNowMs } from '@/hooks/use-now-ms'
import { cn } from '@/lib/utils'
import { InlineMarkdown } from '@/utils/inline-markdown'
import { MarkdownBlock } from '@/utils/markdown'
import type { PendingQuestion, QuestionItem } from '@/api/question-types'
import { callKey, toAnswers } from './unsent-answer'
import {
  readQuestionDraft,
  writeQuestionDraft,
  type QuestionDraft,
} from './draft-cache'
import { NeedFooter } from './NeedFooter'
import { isImeComposing } from '@/lib/keyboard/chord'

const CUSTOM_LABEL = 'Type your own answer'

/**
 * How long a plain question still waits, in words; ``null`` for a card that
 * waits for the person, and past the deadline, where the server closes the
 * question or (after a restart) leaves it open.
 */
function expiryHint(expiresAt: number | undefined, now: number): string | null {
  if (expiresAt === undefined || now >= expiresAt) return null
  const minutes = Math.round((expiresAt - now) / 60_000)
  if (minutes === 0) return 'Expires in less than a minute.'
  return `Expires in about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`
}

/** Cap matching ``MAX_ANSWER_CHARS`` in ``app/api/schemas/agent.py``. */
const MAX_ANSWER_CHARS = 2000

/** A text-entry target keeps its keys: digits and Enter are typing there. */
function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable || target.tagName === 'TEXTAREA') return true
  return target.tagName === 'INPUT' && !/^(radio|checkbox|button|submit|reset)$/.test((target as HTMLInputElement).type)
}

interface QuestionCardProps {
  question: PendingQuestion
  /** Index-matched selected labels per question; empty entry = skipped. */
  onSubmit: (answers: string[][]) => void
  submitting: boolean
  error: string | null
  /** The raw cause of ``error``, behind Details. */
  errorDetail?: string | null
  /** Rendered above the questions — the dock and the sheet frame it differently. */
  className?: string
  /** A quiet action before Back (the composer's Reply in chat). */
  extraAction?: ReactNode
}

export function QuestionCard({
  question,
  onSubmit,
  submitting,
  error,
  errorDetail = null,
  className,
  extraAction,
}: QuestionCardProps) {
  const questions = question.questions
  const [draft, setDraft] = useState<QuestionDraft>(() => readQuestionDraft(question.id))

  // Re-seed when the card is reused for a different question (the dock keys on
  // id, but a parent that does not would otherwise show a stale draft).
  const [prevQuestionId, setPrevQuestionId] = useState(question.id)
  if (prevQuestionId !== question.id) {
    setPrevQuestionId(question.id)
    setDraft(readQuestionDraft(question.id))
  }

  const call = callKey(question.sessionId, question.toolCallId)
  useEffect(() => {
    writeQuestionDraft(question.id, { ...draft, call })
  }, [question.id, call, draft])

  const step = Math.min(draft.step, questions.length - 1)
  const current = questions[step]

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isCustomActive = draft.customActive[step] === true

  useEffect(() => {
    if (isCustomActive && textareaRef.current) {
      const el = textareaRef.current
      if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      }
      // Mobile viewports (Tauri mobile app / mobile browser) shrink when the soft
      // keyboard slides up (~300ms). Re-scroll to ensure the placeholder remains visible.
      const timer = setTimeout(() => {
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        }
      }, 300)
      return () => clearTimeout(timer)
    }
  }, [isCustomActive, step])

  const update = useCallback((patch: Partial<QuestionDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }))
  }, [])

  const choose = (index: number, label: string, item: QuestionItem) => {
    setDraft((prev) => {
      const selected = prev.selected[index] ?? []
      if (!item.multiple) {
        return {
          ...prev,
          selected: { ...prev.selected, [index]: [label] },
          // Picking a listed option turns the free-text box off; a single-answer
          // question can only carry one of the two.
          customActive: { ...prev.customActive, [index]: false },
        }
      }
      const next = selected.includes(label)
        ? selected.filter((value) => value !== label)
        : [...selected, label]
      return { ...prev, selected: { ...prev.selected, [index]: next } }
    })
  }

  const chooseCustom = (index: number, item: QuestionItem) => {
    const activating = !draft.customActive[index]
    // Render the box and focus it inside this tap: a touch keyboard opens only
    // for focus within a user gesture, and only when the user asked for it.
    flushSync(() => {
      setDraft((prev) => {
        const active = !prev.customActive[index]
        return {
          ...prev,
          customActive: { ...prev.customActive, [index]: active },
          selected:
            active && !item.multiple
              ? { ...prev.selected, [index]: [] }
              : prev.selected,
        }
      })
    })
    if (activating) textareaRef.current?.focus()
  }

  const answeredCount = useMemo(
    () => toAnswers(questions, draft).filter((group) => group.length > 0).length,
    [questions, draft],
  )
  const unansweredCount = questions.length - answeredCount

  const isLastStep = step === questions.length - 1
  const isFirstStep = step === 0
  const currentAnswered = (toAnswers(questions, draft)[step] ?? []).length > 0

  // Next on every question but the last, Send there; unanswered questions go
  // out as skipped.
  const advance = () => {
    if (submitting) return
    if (!isLastStep) {
      update({ step: step + 1 })
      return
    }
    onSubmit(toAnswers(questions, draft))
  }
  // Enter takes the primary action only once this question has an answer, so
  // a stray key never skips it.
  const canAdvanceByKey = !submitting && currentAnswered

  // A double-click on a single-answer option is that choice plus the default
  // action, as in a list dialog: the next question, or Send from the last.
  const chooseAndContinue = (label: string) => {
    if (submitting) return
    const next: QuestionDraft = {
      ...draft,
      selected: { ...draft.selected, [step]: [label] },
      customActive: { ...draft.customActive, [step]: false },
    }
    if (!isLastStep) {
      setDraft({ ...next, step: step + 1 })
      return
    }
    setDraft(next)
    onSubmit(toAnswers(questions, next))
  }

  const progress =
    questions.length > 1
      ? `${answeredCount} of ${questions.length} answered${unansweredCount > 0 ? ` · ${unansweredCount} will be skipped` : ''}`
      // A user writing their own answer has picked something (audit 4.1).
      : answeredCount === 0 && !isCustomActive
        ? 'Nothing picked: Send skips this question.'
        : null
  const now = useNowMs(question.expiresAt !== undefined, 5_000, question.expiresAt)
  const expiry = expiryHint(question.expiresAt, now)
  const caption = progress || expiry ? (
    <>
      {progress && <span>{progress}</span>}
      {progress && expiry ? ' ' : null}
      {expiry && <span className="whitespace-nowrap">{expiry}</span>}
    </>
  ) : null
  const captionId = `${useId()}-caption`

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || isImeComposing(event.nativeEvent)) return
    // A held key acts once: its repeats would step through the form and send
    // it (on a focused Next or Send too). In a text field they are typing.
    const typing = isTextEntry(event.target) && !event.metaKey && !event.ctrlKey
    if (event.repeat && !typing && /^(Enter|[1-9])$/.test(event.key)) {
      event.preventDefault()
      return
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      if (!canAdvanceByKey) return
      event.preventDefault()
      advance()
      return
    }
    if (event.metaKey || event.ctrlKey || event.altKey || isTextEntry(event.target)) return
    if (/^[1-9]$/.test(event.key)) {
      const index = Number(event.key) - 1
      const option = current.options[index]
      if (option) choose(step, option.label, current)
      else if (index === current.options.length) chooseCustom(step, current)
      else return
      event.preventDefault()
      return
    }
    // Enter on a button or link is that control's own click.
    if (event.key === 'Enter' && canAdvanceByKey && !(event.target as HTMLElement).closest('button, a')) {
      event.preventDefault()
      advance()
    }
  }

  return (
    <div className={cn('flex min-h-0 flex-col', className)} onKeyDown={onKeyDown}>
      {questions.length > 1 && (
        // A stepper through one form, not a tab set: every step submits together
        // and there is no per-step panel. Plain buttons keep the keyboard model
        // the browser already provides — declaring `role="tab"` would promise
        // arrow-key navigation this does not implement.
        <div role="group" aria-label="Questions" className="flex shrink-0 gap-1 overflow-x-auto px-3 pt-1 pb-2">
          {questions.map((item, index) => {
            const answered = (toAnswers(questions, draft)[index] ?? []).length > 0
            return (
              <button
                key={index}
                type="button"
                aria-current={index === step ? 'step' : undefined}
                onClick={() => update({ step: index })}
                className={cn(
                  'flex min-h-6 items-center gap-1.5 rounded-md px-2 py-1 text-meta whitespace-nowrap transition-colors pointer-coarse:min-h-9 pointer-coarse:px-3 phone:min-h-(--phone-control)',
                  index === step
                    ? 'bg-(--bg-key) text-(--color-text)'
                    : 'text-(--color-text-muted) hover:bg-(--color-fill-hover) hover:text-(--color-text)',
                )}
              >
                {answered && <Check size={12} className="text-(--accent-green-text)" />}
                {/* ``header`` is plain text by contract — never markdown. */}
                <span>{item.header || `Question ${index + 1}`}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* The question stays above the choices: typing an answer (the keyboard
          up, the card short) used to scroll it out of sight. A long one
          scrolls on its own, capped so the choices keep room. Full markdown
          (tables, lists, code): a div, since a legend only takes phrasing content. */}
      <div
        id={`${question.id}-q${step}`}
        className="selectable-text max-h-[30dvh] min-w-0 shrink-0 scroll-y overscroll-contain px-3 pt-1 pb-2.5 text-code leading-relaxed text-(--color-text) [overflow-wrap:anywhere]"
      >
        <MarkdownBlock content={current.question} linksAsText />
      </div>

      <div data-question-choices="" className="min-h-0 flex-1 scroll-y overscroll-contain px-3 pb-3">
        <fieldset className="min-w-0 border-0 p-0" aria-labelledby={`${question.id}-q${step}`}>
          <div
            className="flex flex-col gap-1.5"
            role={current.multiple ? 'group' : 'radiogroup'}
          >
            {current.options.map((option, index) => {
              const selected = (draft.selected[step] ?? []).includes(option.label)
              return (
                <OptionRow
                  key={option.label}
                  multiple={current.multiple}
                  checked={selected}
                  onToggle={() => choose(step, option.label, current)}
                  onChooseAndContinue={current.multiple ? undefined : () => chooseAndContinue(option.label)}
                  label={option.label}
                  description={option.description}
                  recommended={option.recommended}
                  shortcut={index < 9 ? index + 1 : null}
                />
              )
            })}

            <OptionRow
              multiple={current.multiple}
              checked={isCustomActive}
              onToggle={() => chooseCustom(step, current)}
              label={CUSTOM_LABEL}
              description={null}
              recommended={false}
              plainLabel
              shortcut={current.options.length < 9 ? current.options.length + 1 : null}
            />
          </div>

          {isCustomActive && (
            <Textarea
              ref={textareaRef}
              // A restored card (reconnect, reopened sheet) must not raise a
              // touch keyboard on its own; ``chooseCustom`` focuses on tap.
              autoFocus={hasFinePointer()}
              value={draft.customText[step] ?? ''}
              maxLength={MAX_ANSWER_CHARS}
              onChange={(event) =>
                update({ customText: { ...draft.customText, [step]: event.target.value } })
              }
              placeholder="Your answer…"
              aria-label="Your answer"
              className="mt-2 min-h-16"
            />
          )}
        </fieldset>
      </div>

      {error && (
        <div className="shrink-0 px-3 pb-2">
          <p role="alert" className="text-xs text-(--color-error)">{error}</p>
          <ErrorDetails of="the answer" error={errorDetail} />
        </div>
      )}

      <NeedFooter hint={caption} hintId={captionId}>
        {extraAction}
        {!isFirstStep && (
          <Button type="button" variant="quiet" size="sm" onClick={() => update({ step: step - 1 })} disabled={submitting}>
            Back
          </Button>
        )}
        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={advance}
          pending={submitting && isLastStep}
          disabled={submitting}
          aria-describedby={caption ? captionId : undefined}
        >
          {isLastStep ? (submitting ? 'Sending…' : 'Send') : 'Next'}
        </Button>
      </NeedFooter>
    </div>
  )
}

/**
 * One selectable option.
 *
 * A real ``input`` carries the role, checked state and keyboard behaviour, so
 * radio/checkbox semantics come from the platform rather than ARIA guesswork;
 * it is visually hidden and the row is the control. The chosen row is filled
 * Bark edge to edge, the others take the keycap fill, and nothing has a border.
 * The recommendation is part of the label text (not a colour or a bare icon) so
 * it reaches the accessible name; the digit keycap is decoration for the
 * 1–9 shortcut on single-choice rows (``aria-keyshortcuts`` names it for
 * assistive tech). Multi-choice rows show the checkbox instead of a keycap;
 * the digit keys still pick them.
 */
function OptionRow({
  multiple,
  checked,
  onToggle,
  onChooseAndContinue,
  label,
  description,
  recommended,
  plainLabel = false,
  shortcut,
}: {
  multiple: boolean
  checked: boolean
  onToggle: () => void
  /** Double-click: choose and go on (next question, or Send). */
  onChooseAndContinue?: () => void
  label: string
  description?: string | null
  recommended?: boolean
  plainLabel?: boolean
  /** The digit that picks this row, or ``null`` past the ninth. */
  shortcut?: number | null
}) {
  shortcut ??= null
  return (
    <label
      data-option-row=""
      onDoubleClick={onChooseAndContinue}
      className={cn(
        'flex cursor-pointer items-start gap-2.5 rounded-control px-2.5 py-2 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-(--focus-ring) pointer-coarse:min-h-9 phone:min-h-12 phone:items-center',
        checked
          ? 'bg-(--color-fill-selected) text-(--color-text-on-selected)'
          : 'bg-(--bg-key) text-(--color-text) hover:bg-(--color-fill-key-hover)',
      )}
    >
      <input
        type={multiple ? 'checkbox' : 'radio'}
        checked={checked}
        onChange={onToggle}
        aria-keyshortcuts={shortcut === null ? undefined : String(shortcut)}
        className="sr-only"
      />
      {shortcut !== null && !multiple && (
        <kbd
          aria-hidden="true"
          className={cn(
            KBD_CLASS,
            'mt-px pointer-coarse:hidden',
            checked ? 'bg-(--color-text-on-selected)/20 text-(--color-text-on-selected)' : 'bg-(--bg-card) text-(--color-text-muted)',
          )}
        >
          {shortcut}
        </kbd>
      )}
      {multiple && (
        // A multi-answer question reads as checkboxes: the fill alone would
        // not say that several can be chosen.
        <span
          aria-hidden="true"
          className={cn(
            'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-xs',
            checked ? 'bg-(--color-text-on-selected)/20' : 'bg-(--bg-card)',
          )}
        >
          {checked && <Check size={12} />}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block text-xs leading-relaxed [overflow-wrap:anywhere]">
          {plainLabel ? label : <InlineMarkdown text={label} variant="code" />}
          {recommended && (
            // A tag, not a status chip: the chip fills would vanish into the
            // keycap-filled row, so it takes the card fill (or a lighter Bark).
            <span
              className={cn(
                'ml-1.5 inline-flex h-4.5 items-center rounded-full px-1.5 align-middle text-meta leading-none whitespace-nowrap',
                checked ? 'bg-(--color-text-on-selected)/20 text-(--color-text-on-selected)' : 'bg-(--bg-card) text-(--color-text-muted)',
              )}
            >
              Recommended
            </span>
          )}
        </span>
        {description && (
          <span
            className={cn(
              'mt-0.5 block text-xs leading-relaxed [overflow-wrap:anywhere]',
              checked ? 'text-(--color-text-on-selected)' : 'text-(--color-text-muted)',
            )}
          >
            <InlineMarkdown text={description} />
          </span>
        )}
      </span>
    </label>
  )
}
