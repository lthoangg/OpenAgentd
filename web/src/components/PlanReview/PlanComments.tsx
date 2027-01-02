/**
 * The Plan tab's review comments: the Comment button on a selection, the
 * composer anchored under the passage, the list in the review footer, and the
 * highlights that keep each commented passage marked in the plan.
 */
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { CloseButton } from '@/components/ui/close-button'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { REVIEW_DECK_BUTTON_CLASS, ReviewDeck, ReviewPill, ReviewTextarea } from './ReviewPill'
import {
  PLAN_COMMENT_ACTIVE_HIGHLIGHT,
  PLAN_COMMENT_HIGHLIGHT,
  PLAN_OVERLAY_ATTR,
  findTextRange,
  highlightApi,
  overlayLeft,
  type PlanComment,
  type PlanSelection,
} from './plan-comments'
import { isImeComposing } from '@/lib/keyboard/chord'

/** Longest single comment; the whole review must also fit the answer limit. */
export const PLAN_COMMENT_MAX_CHARS = 2000

/** The words a comment is on, and which of several places with them. */
type Passage = Pick<PlanComment, 'quote' | 'match'>

const overlay = { [PLAN_OVERLAY_ATTR]: '' }
const COMMENT_BUTTON_WIDTH = 96
const COMPOSER_MAX_WIDTH = 320

/** Floating "Comment" button under the end of a plan selection. */
export function CommentButton({ selection, onComment }: { selection: PlanSelection; onComment: () => void }) {
  return (
    <Button
      {...overlay}
      type="button"
      variant="secondary"
      size="xs"
      // Keep the selection: a mousedown on the button would collapse it.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onComment}
      className="shadow-(--shadow-depth) absolute z-10 gap-1"
      style={{ top: selection.top + 6, left: overlayLeft(selection, COMMENT_BUTTON_WIDTH) }}
      aria-label="Comment on selection"
    >
      Comment
    </Button>
  )
}

/**
 * The comment being written. On desktop it floats under the passage it is
 * about; ``docked`` (mobile) renders it in the review footer instead, sitting
 * on the soft keyboard, so the box and its buttons always fit the visible
 * area. The docked composer is focused by the caller inside the tap that
 * opened it (iOS only raises the keyboard for focus within a user gesture).
 */
export function CommentComposer({
  anchor,
  quote,
  text,
  onChange,
  onAdd,
  onCancel,
  scrollRef,
  docked = false,
  textareaRef,
}: {
  /** Where the passage ends; required unless ``docked``. */
  anchor: PlanSelection | null
  quote: string
  text: string
  onChange: (text: string) => void
  onAdd: () => void
  onCancel: () => void
  /** The plan's scroll container, scrolled so the composer is in view. */
  scrollRef: RefObject<HTMLElement | null>
  docked?: boolean
  textareaRef?: RefObject<HTMLTextAreaElement | null>
}) {
  const ref = useRef<HTMLDivElement>(null)
  const width = anchor ? Math.min(COMPOSER_MAX_WIDTH, Math.max(0, anchor.width - 16)) : COMPOSER_MAX_WIDTH

  // Scroll the plan, not its ancestors, so the whole composer is visible.
  useLayoutEffect(() => {
    if (docked) return
    const box = ref.current?.getBoundingClientRect()
    const scroller = scrollRef.current
    if (!box || !scroller) return
    const view = scroller.getBoundingClientRect()
    const overflow = box.bottom + 8 - view.bottom
    if (overflow > 0) scroller.scrollTop += overflow
  }, [scrollRef, docked])

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(event.nativeEvent)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      onCancel()
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && text.trim()) {
      event.preventDefault()
      onAdd()
    }
  }

  if (docked) {
    // The chat composer's shape: the passage, the text, its actions inside.
    return (
      <ReviewPill {...overlay} role="group" aria-label="New comment">
        <p className="mb-2 line-clamp-2 text-xs leading-relaxed text-(--color-text-muted) phone:text-subhead">
          {quote}
        </p>
        <ReviewTextarea
          ref={textareaRef}
          aria-label="Comment"
          placeholder="What should change here?"
          value={text}
          maxLength={PLAN_COMMENT_MAX_CHARS}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          className="max-h-[min(6lh,calc(var(--app-vh,100svh)*0.25))]"
        />
        <ReviewDeck>
          <Button type="button" variant="quiet" className={REVIEW_DECK_BUTTON_CLASS} onClick={onCancel}>
            Cancel
          </Button>
          <span className="min-w-0 flex-1" aria-hidden="true" />
          <Button type="button" variant="primary" className={REVIEW_DECK_BUTTON_CLASS} onClick={onAdd} disabled={!text.trim()}>
            Add comment
          </Button>
        </ReviewDeck>
      </ReviewPill>
    )
  }

  return (
    <div
      {...overlay}
      ref={ref}
      role="group"
      aria-label="New comment"
      className="shadow-(--shadow-depth) absolute z-20 rounded-control border border-(--color-border-subtle) bg-(--bg-card) p-2"
      style={!anchor ? undefined : { top: anchor.top + 6, left: overlayLeft(anchor, width), width }}
    >
      <p className="mb-2 line-clamp-2 text-xs leading-relaxed text-(--color-text-muted)">
        {quote}
      </p>
      <Textarea
        autoFocus
        aria-label="Comment"
        placeholder="What should change here?"
        value={text}
        maxLength={PLAN_COMMENT_MAX_CHARS}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        className="max-h-40 min-h-16 text-xs"
      />
      <div className="mt-2 flex items-center justify-end gap-2">
        <Button type="button" variant="quiet" size="xs" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" variant="primary" size="xs" onClick={onAdd} disabled={!text.trim()}>
          Add comment
        </Button>
      </div>
    </div>
  )
}

/** The comments so far, in the review footer. */
export function CommentList({
  of = 'plan',
  comments,
  onShow,
  onRemove,
}: {
  /** What the comments are on. */
  of?: 'plan' | 'file'
  comments: readonly PlanComment[]
  onShow: (comment: PlanComment) => void
  onRemove: (comment: PlanComment) => void
}) {
  return (
    <ul aria-label={`Comments on the ${of}`} className="max-h-36 space-y-1 scroll-y overscroll-contain">
      {comments.map((comment, index) => (
        <li key={comment.id} className="flex items-start gap-1 rounded-control bg-(--bg-key) py-1 pr-1 pl-2">
          <div className="min-w-0 flex-1">
            <Tooltip className="w-full">
              <TooltipTrigger
                className="w-full"
                render={
                  <button
                    type="button"
                    onClick={() => onShow(comment)}
                    className="block w-full truncate text-left text-xs leading-relaxed text-(--color-text-muted) hover:text-(--color-text) pointer-coarse:min-h-9"
                  >
                    {comment.quote}
                  </button>
                }
              />
              <TooltipContent side="top">{`Show in the ${of}`}</TooltipContent>
            </Tooltip>
            <p className="mt-0.5 line-clamp-3 text-xs leading-relaxed break-words whitespace-pre-wrap text-(--color-text)">
              {comment.text}
            </p>
          </div>
          <CloseButton size="icon-xs" label={`Remove comment ${index + 1}`} tooltip="Remove comment" onClick={() => onRemove(comment)} />
        </li>
      ))}
    </ul>
  )
}

/**
 * Mark every commented passage in the plan. Recomputed when the rendered
 * plan changes (Markdown can re-render code blocks after the first paint).
 * Browsers without the CSS Custom Highlight API simply show no marks.
 */
export function useCommentHighlights(bodyRef: RefObject<HTMLElement | null>, passages: readonly Passage[]) {
  const key = JSON.stringify(passages.map(({ quote, match }) => [quote, match?.n]))
  useEffect(() => {
    const api = highlightApi()
    const body = bodyRef.current
    if (!api || !body) return
    const list = JSON.parse(key) as [string, number | undefined][]
    let frame = 0
    const paint = () => {
      frame = 0
      const ranges = list.map(([quote, n]) => findTextRange(body, quote, n ?? undefined)).filter((range): range is Range => range !== null)
      if (ranges.length) api.registry.set(PLAN_COMMENT_HIGHLIGHT, api.create(ranges))
      else api.registry.delete(PLAN_COMMENT_HIGHLIGHT)
    }
    paint()
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(paint)
    })
    observer.observe(body, { childList: true, subtree: true, characterData: true })
    return () => {
      observer.disconnect()
      if (frame) cancelAnimationFrame(frame)
      api.registry.delete(PLAN_COMMENT_HIGHLIGHT)
    }
  }, [bodyRef, key])
}

/**
 * Scroll the plan to a commented passage and flash it. Returns false when the
 * plan no longer contains the passage.
 */
export function showPassage(body: HTMLElement | null, scroller: HTMLElement | null, { quote, match }: Passage, reducedMotion: boolean): boolean {
  const range = body ? findTextRange(body, quote, match?.n) : null
  if (!range || !scroller) return false
  const rect = range.getBoundingClientRect()
  const view = scroller.getBoundingClientRect()
  scroller.scrollTo({ top: scroller.scrollTop + rect.top - view.top - view.height / 3, behavior: reducedMotion ? 'auto' : 'smooth' })
  const api = highlightApi()
  if (api) {
    api.registry.set(PLAN_COMMENT_ACTIVE_HIGHLIGHT, api.create([range]))
    window.setTimeout(() => api.registry.delete(PLAN_COMMENT_ACTIVE_HIGHLIGHT), 1500)
  }
  return true
}

/**
 * A phone: keep the ``passage`` being commented on in view above
 * the docked composer, again once the keyboard has resized the plan. Its
 * flash goes with the box: once the comment is added, sent or dropped, the
 * passage keeps only the comment's own mark, or none.
 */
export function usePassageInView(
  bodyRef: RefObject<HTMLElement | null>,
  scrollRef: RefObject<HTMLElement | null>,
  passage: Passage | null,
  keyboardOpen: boolean,
) {
  const quote = passage?.quote ?? null
  const n = passage?.match?.n
  useEffect(() => {
    if (!quote) return
    const frame = requestAnimationFrame(() => {
      showPassage(bodyRef.current, scrollRef.current, { quote, match: n === undefined ? undefined : { n, of: n } }, true)
    })
    return () => cancelAnimationFrame(frame)
  }, [bodyRef, scrollRef, quote, n, keyboardOpen])
  useEffect(() => {
    if (!quote) return
    return () => highlightApi()?.registry.delete(PLAN_COMMENT_ACTIVE_HIGHLIGHT)
  }, [quote])
}
