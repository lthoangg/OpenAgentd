/**
 * Composer — the message box, docked to the bottom of the chat column.
 *
 * Always open, never dragged: the run deck under the text shows how the next
 * message runs, so it has to stay in view. Above it sits the tray: the
 * jump-to-latest chip, side questions and the undo notice. The tray is inside
 * the measured, docked element, so the transcript always ends above its last
 * row. Messages waiting for the agent are not here: they sit at the bottom of
 * the transcript, faded, under the turn they wait behind. The column is
 * `max-w-reading` at most, the transcript's width, so text and box line up.
 *
 * ``placement="inline"`` is the new-session screen's centered composer. Its
 * first message hands off to the docked composer with a short glide from
 * where it sat (skipped under reduced motion).
 */
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'

import {
  InputComposer,
  type FileRef,
  type InputComposerHandle,
} from '../InputComposer'
import type { SlashCommand, SnippetCommand } from '../InputComposer/commands'
import type { SendDelivery } from '../InputComposer/deliveries'
import type { StopKind } from '@/stores/useAgentStore/run-state'
import { JumpToLatestChip } from '../JumpToLatestChip'
import { RevertNotice } from '../RevertNotice'
import type { ComposerActions } from './PlusMenu'
import { useIsMobile } from '@/hooks/use-mobile'
import { useComposerKeyboardSwipe } from '@/hooks/use-composer-keyboard-swipe'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { DURATIONS_S, EASINGS } from '@/lib/motion'
import { useToggleTween } from '@/hooks/useToggleTween'
import type { AgentCapabilities } from '@/api/types'
import type { DesignFeedback } from '@/lib/design-feedback'
import type { PlanCommentsBlock } from '../PlanReview/plan-comments-block'

/** Where the centered composer sat when the first message was sent. */

/** How long the one leaving the composer's place stays, fading out (``fast``). */
const STAGE_SWAP_MS = DURATIONS_S.fast * 1000
/** The one leaving sits over the one coming, bottoms aligned, out of reach. */
const STAGE_SWAP_OUT = 'pointer-events-none absolute inset-x-0 bottom-0'

export interface ComposerHandoff {
  rect: { left: number; top: number; width: number; height: number }
  /** Its textarea had focus: the docked composer takes it back. */
  focused: boolean
}

export interface ComposerProps {
  /** See ``InputComposerProps.onSubmit``: ``true`` answers a blocked send that was handled. */
  onSubmit: (message: string, files?: File[], mentions?: string[], delivery?: SendDelivery) => void | boolean | Promise<void | boolean>
  onStop?: () => void
  onSlashCommand?: (id: string) => void
  onSnippetCommand?: (id: string) => Promise<string | null> | string | null
  slashCommands?: SlashCommand[]
  snippetCommands?: SnippetCommand[]
  fileRefs?: FileRef[]
  onFileRefsNeeded?: () => void
  isStreaming?: boolean
  /** Where a Stop stands; the Stop button shows it. */
  stopPhase?: StopKind
  disabled?: boolean
  /** Send is off for this reason (the server does not answer); the draft stays. */
  sendBlockedReason?: string | null
  placeholder?: string
  autoFocus?: boolean
  capabilities?: AgentCapabilities
  revertedCount?: number
  revertedMessages?: Array<{ role: string; content: string }>
  /** The undo left the files as they were; the notice says so. */
  revertKeptFiles?: boolean
  onRedo?: () => void
  onRedoAll?: () => void
  historyPrompts?: string[]
  onHistoryRecall?: (prompt: string | null) => void
  onDesignFeedbackRemoved?: (feedback: DesignFeedback) => void
  onPlanCommentsRemoved?: (block: PlanCommentsBlock) => void
  onPlanCommentsChange?: (block: PlanCommentsBlock | null) => void
  onValueChange?: (value: string, mentions: readonly string[]) => void
  /** The run deck's "+" control. */
  renderPlus?: (actions: ComposerActions) => ReactNode
  /** Run deck controls: the model chip (before Send). */
  deck?: ReactNode
  deckEnd?: ReactNode
  /** In the tray above the box: the side-question panel or its chip. */
  aboveComposer?: ReactNode
  /**
   * What the agent needs (a question, a plan, a stopped run) in the box's
   * place (``NeedFrame``). The box stays mounted, hidden, so the draft waits.
   * Its ``key`` tells one need from the next.
   */
  need?: ReactElement | null
  placement?: 'docked' | 'inline'
  /** A new chat with nothing sent yet: a phone, whose new chat is docked, opens the box taller. */
  fresh?: boolean
  /** Inline only: reports where the composer sat, just before each submit. */
  onHandoffCapture?: (snapshot: ComposerHandoff) => void
  /** Docked only, read once at mount: glide in from the new-session composer. */
  enterFrom?: ComposerHandoff | null
}

/** The glide's curve: DESIGN.md ``slow`` (route changes) on the entrance ease-out. */
const GLIDE_EASING = `cubic-bezier(${EASINGS.out.join(', ')})`

export const Composer = memo(forwardRef<InputComposerHandle, ComposerProps>(function Composer({
  aboveComposer,
  need = null,
  placement = 'docked',
  fresh = placement === 'inline',
  onHandoffCapture,
  enterFrom = null,
  ...inputProps
}, ref) {
  const isMobile = useIsMobile()
  const reducedMotion = useReducedMotion()
  const rootRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<InputComposerHandle | null>(null)
  useImperativeHandle(ref, () => ({
    focus: (options) => innerRef.current?.focus(options),
    setValue: (text, options) => innerRef.current?.setValue(text, options),
    appendValue: (text, options) => innerRef.current?.appendValue(text, options),
    addDesignFeedback: (feedback) => innerRef.current?.addDesignFeedback(feedback),
    addPlanComments: (block) => innerRef.current?.addPlanComments(block),
    insertText: (text) => innerRef.current?.insertText(text),
    setFiles: (files) => innerRef.current?.setFiles(files),
    addFiles: (files) => innerRef.current?.addFiles(files),
    restoreLastSubmission: () => innerRef.current?.restoreLastSubmission(),
    isEmpty: () => innerRef.current?.isEmpty() ?? false,
  }), [])

  const onSubmitRef = useRef(inputProps.onSubmit)
  useEffect(() => { onSubmitRef.current = inputProps.onSubmit })
  const onHandoffCaptureRef = useRef(onHandoffCapture)
  useEffect(() => { onHandoffCaptureRef.current = onHandoffCapture })
  // Inline: measure before the message goes out, because the send ends the
  // draft and unmounts this composer in the same render.
  const handleSubmit = useCallback((message: string, files?: File[], mentions?: string[], delivery?: SendDelivery) => {
    const node = rootRef.current
    const capture = onHandoffCaptureRef.current
    if (node && capture) {
      const r = node.getBoundingClientRect()
      capture({
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
        focused: document.activeElement instanceof Node && node.contains(document.activeElement),
      })
    }
    onSubmitRef.current(message, files, mentions, delivery)
  }, [])

  // The hand-off: start where the centered composer was and settle here.
  // Measured before the first paint, so no frame shows the box landed early.
  // Read once at mount: a later prop never moves a box already on screen.
  const mountRef = useRef({ from: enterFrom, docked: placement === 'docked', still: reducedMotion || isMobile })
  useLayoutEffect(() => {
    const { from, docked, still } = mountRef.current
    const node = rootRef.current
    if (!from || !node || !docked) return
    if (from.focused) innerRef.current?.focus({ expand: false })
    if (still || typeof node.animate !== 'function') return
    const to = node.getBoundingClientRect()
    if (to.width <= 0) return
    const dx = Math.round(from.rect.left + from.rect.width / 2 - (to.left + to.width / 2))
    const dy = Math.round(from.rect.top + from.rect.height - to.bottom)
    node.animate(
      [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
      { duration: DURATIONS_S.slow * 1000, easing: GLIDE_EASING },
    )
  }, [])

  // Paste anywhere that is not a text field goes into the message, so a
  // screenshot or a log can be dropped in without clicking the box first.
  useEffect(() => {
    if (isMobile || placement !== 'docked') return
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable ||
        target?.closest?.('[role="dialog"], [data-review-dock]')
      ) return
      const cd = e.clipboardData
      if (!cd) return
      const files = Array.from(cd.items).filter((item) => item.kind === 'file').map((item) => item.getAsFile()).filter((f): f is File => f !== null)
      const text = files.length > 0 ? '' : cd.getData('text/plain')
      if (files.length === 0 && !text) return
      e.preventDefault()
      if (files.length > 0) innerRef.current?.addFiles(files)
      else innerRef.current?.appendValue(text)
      innerRef.current?.focus()
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [isMobile, placement])

  // Publish the docked composer's height on the workbench center as
  // ``--composer-h``: a Review panel overlaying a narrow chat stops there.
  const dockedRef = useRef<HTMLDivElement>(null)
  const docked = !(placement === 'inline' && !isMobile)
  useLayoutEffect(() => {
    const node = dockedRef.current
    const center = node?.closest<HTMLElement>('[data-workbench-center]')
    if (!node || !center || !docked) return
    // Only on a real change: every element in the center (the transcript)
    // inherits it, and a width-only resize (a panel sliding) changes nothing.
    const publish = () => {
      const height = `${Math.round(node.getBoundingClientRect().height)}px`
      if (center.style.getPropertyValue('--composer-h') !== height) center.style.setProperty('--composer-h', height)
    }
    publish()
    if (typeof ResizeObserver === 'undefined') return () => center.style.removeProperty('--composer-h')
    const observer = new ResizeObserver(publish)
    observer.observe(node)
    return () => {
      observer.disconnect()
      center.style.removeProperty('--composer-h')
    }
  }, [docked])

  // Phones: swipe up on the box for the keyboard, down to put it away.
  useComposerKeyboardSwipe(dockedRef, {
    enabled: isMobile && docked && !inputProps.disabled,
    focus: () => innerRef.current?.focus(),
  })

  const tray = (
    // ``contents``: no box of its own; it only marks where the swipe stops.
    <div data-composer-tray="" className="contents">
      <JumpToLatestChip />
      {aboveComposer}
      <RevertNotice count={inputProps.revertedCount ?? 0} messages={inputProps.revertedMessages ?? []} keptFiles={inputProps.revertKeptFiles} onRedo={inputProps.onRedo} onRedoAll={inputProps.onRedoAll} />
    </div>
  )

  const input = (
    <InputComposer
      ref={innerRef}
      floating
      filesBelow={placement === 'inline' && !isMobile}
      suggestionsBelow={placement === 'inline' && !isMobile}
      minLines={isMobile ? (fresh ? 3 : 2) : placement === 'inline' ? 4 : 1}
      {...inputProps}
      onSubmit={handleSubmit}
    />
  )
  // One tree either way: the box stays the same element while a need comes
  // and goes, so its draft and plan comments survive (``display: contents``
  // keeps the wrapper out of the layout while the box shows).
  // The need and the box crossfade into each other's place at fast
  // (``data-stage-swap``): the one coming fades in, in the flow; the one
  // going stays a moment over it (out of the flow and out of reach), fading
  // out, with its last words. Never the box on its first show.
  const [needSeen, setNeedSeen] = useState(false)
  if (need && !needSeen) setNeedSeen(true)
  const lastNeed = useRef(need)
  if (need) lastNeed.current = need
  const swapping = useToggleTween(Boolean(need), STAGE_SWAP_MS)
  const leavingNeed = !need && swapping ? lastNeed.current : null
  const boxLeaving = Boolean(need) && swapping
  // The keyboard goes with the place: a need takes the focus the box had (on
  // the frame, never a button, so a key being typed answers nothing), the
  // next need takes it from the last, and the box gets it back at the end.
  // Not on a phone, where focusing the box would raise the keyboard.
  const stageRef = useRef<HTMLDivElement>(null)
  const needFocused = useRef(false)
  // By key: the element is new on every render, and focus moves only when
  // the need itself changes.
  const needKey = need ? need.key ?? '' : null
  useLayoutEffect(() => {
    const active = document.activeElement
    // An answered need, or a button it disabled, leaves the focus on the page.
    const lost = needFocused.current && (active === null || active === document.body)
    const inside = active !== null && stageRef.current?.contains(active)
    const frame = stageRef.current?.querySelector<HTMLElement>('[data-stage-swap="in"] [data-composer-need]')
    if (needKey !== null) {
      if (lost || (inside && active.closest('[data-composer-box]'))) frame?.focus({ preventScroll: true })
      return
    }
    const wasFocused = needFocused.current
    needFocused.current = false
    if (wasFocused && (lost || inside) && !isMobile) innerRef.current?.focus({ expand: false })
  }, [needKey, isMobile])
  const composer = (
    <div
      ref={stageRef}
      className="contents"
      onFocus={(e) => { needFocused.current = e.target.closest('[data-composer-box]') === null }}
    >
      {need
        ? <div data-stage-swap="in" className="contents">{need}</div>
        : leavingNeed
          ? <div data-stage-swap="out" inert aria-hidden className={STAGE_SWAP_OUT}>{leavingNeed}</div>
          : null}
      <div
        data-composer-box=""
        data-stage-swap={boxLeaving ? 'out' : !need && needSeen ? 'in' : undefined}
        hidden={need && !boxLeaving ? true : undefined}
        inert={boxLeaving || undefined}
        className={boxLeaving ? STAGE_SWAP_OUT : need ? undefined : 'contents'}
      >
        {input}
      </div>
    </div>
  )

  if (placement === 'inline' && !isMobile) {
    return (
      <div ref={rootRef} data-testid="inline-inputbar-container" data-focus-region="composer" className="relative mx-auto w-full max-w-160">
        {aboveComposer}
        {composer}
      </div>
    )
  }

  return (
    // In the column's flow, so the transcript ends where the box begins and
    // nothing is ever hidden under it. Phones clear the home indicator; the
    // shell itself rides up with the soft keyboard (``useMobileViewportGuards``).
    <div
      ref={dockedRef}
      data-testid="docked-composer"
      data-composer-dock=""
      data-focus-region="composer"
      className={isMobile ? 'relative shrink-0 bg-(--bg-page) px-2 pb-safe pt-2' : 'relative shrink-0 bg-(--bg-page) px-3 pb-3 pt-1 sm:px-4'}
    >
      <div ref={rootRef} className="relative mx-auto w-full max-w-reading">
        {tray}
        {composer}
      </div>
    </div>
  )
}))
