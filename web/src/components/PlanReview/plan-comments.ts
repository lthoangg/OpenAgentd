/**
 * Comments on the session plan during a review.
 *
 * Selecting plan text in the Plan tab offers Comment; each comment keeps the
 * passage it is about, which stays highlighted in the plan. Reply in chat
 * moves every comment to the chat composer, and the message carries them in
 * this Markdown form (inside a ``<plan-comments>`` block, see
 * ``plan-comments-block.ts``):
 *
 *     **Comment 1**
 *     > the passage
 *
 *     what to change
 *
 *     **Overall**
 *     anything else
 *
 * The ``**Overall**`` part is only in answers from before Reply in chat. The
 * Plan-mode prompt asks the agent to address comments on quoted parts of
 * the plan (`> …`). The transcript card parses an older answer back to show
 * the comments rather than a flattened quote.
 */
import { useCallback, useEffect, useState, useSyncExternalStore, type RefObject } from 'react'
import { createPersistedDraftMap } from '@/lib/composer/persisted-drafts'

export interface PlanComment {
  id: string
  /** The selected plan text, as selected. */
  quote: string
  /** Which one, when the same words are in several places. */
  match?: PassageMatch
  text: string
}

export interface ParsedPlanReview {
  comments: { quote: string; text: string }[]
  overall: string
}

/** How to comment, while nothing else needs saying. */
export const COMMENT_HINT = 'Select text to comment'

/** Longest passage quoted back to the agent; it has the full plan. */
const QUOTE_MAX = 300
const COMMENT_HEADING = /^\*\*Comment \d+\*\*$/
const OVERALL_HEADING = '**Overall**'

function tidy(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim()
}

/** A passage as it is quoted: blank lines collapsed, long ones cut. */
export function quoteExcerpt(quote: string): string {
  const text = tidy(quote).replace(/\n{2,}/g, '\n')
  return text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX - 1).trimEnd()}…` : text
}

/** The review answer: numbered comments on quoted passages, then the rest. */
export function formatPlanReview(comments: readonly { quote: string; text: string }[], overall: string): string {
  const rest = tidy(overall)
  const parts = comments
    .filter((comment) => tidy(comment.text))
    .map((comment, index) => {
      const quote = quoteExcerpt(comment.quote).split('\n').map((line) => `> ${line}`).join('\n')
      return `**Comment ${index + 1}**\n${quote}\n\n${tidy(comment.text)}`
    })
  if (parts.length === 0) return rest
  if (rest) parts.push(`${OVERALL_HEADING}\n${rest}`)
  return parts.join('\n\n')
}

/**
 * The comments in a review answer. Also reads the earlier free-text form,
 * where each comment followed its `> passage` in one box.
 */
export function parsePlanReview(text: string): ParsedPlanReview {
  const lines = tidy(text).split('\n')
  const structured = lines.some((line) => COMMENT_HEADING.test(line.trim()))
  const comments: { quote: string[]; text: string[] }[] = []
  const overall: string[] = []
  let current: { quote: string[]; text: string[] } | null = null
  let inOverall = false
  for (const line of lines) {
    const trimmed = line.trim()
    if (structured && COMMENT_HEADING.test(trimmed)) {
      current = { quote: [], text: [] }
      comments.push(current)
      inOverall = false
      continue
    }
    if (structured && trimmed === OVERALL_HEADING) {
      current = null
      inOverall = true
      continue
    }
    const quoteLine = trimmed.startsWith('>')
    if (!structured && quoteLine && (!current || current.text.some(Boolean))) {
      // Earlier form: a new quote run starts the next comment.
      current = { quote: [], text: [] }
      comments.push(current)
    }
    if (current && quoteLine && !current.text.some(Boolean)) {
      current.quote.push(trimmed.replace(/^>\s?/, ''))
      continue
    }
    if (current && !inOverall) current.text.push(line)
    else overall.push(line)
  }
  return {
    comments: comments
      .map((comment) => ({ quote: comment.quote.join('\n').trim(), text: comment.text.join('\n').trim() }))
      .filter((comment) => comment.quote || comment.text),
    overall: overall.join('\n').trim(),
  }
}

/** Plan overlays (the Comment button, the composer) are not plan text. */
export const PLAN_OVERLAY_ATTR = 'data-plan-overlay'

/** Which of several places with the same words a passage is: the ``n``th ``of`` them, from 1. */
export interface PassageMatch {
  n: number
  of: number
}

/** Each character under `root` that is not whitespace, and where it is. */
function visibleText(root: Node): { text: string; at: [Text, number][] } {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest(`[${PLAN_OVERLAY_ATTR}]`) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  })
  const chars: string[] = []
  const at: [Text, number][] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const data = (node as Text).data
    for (let i = 0; i < data.length; i++) {
      const ch = data[i]
      if (ch === undefined || /\s/.test(ch)) continue
      chars.push(ch)
      at.push([node as Text, i])
    }
  }
  return { text: chars.join(''), at }
}

const squeeze = (quote: string) => quote.replace(/\s+/g, '')

function occurrences(text: string, needle: string): number[] {
  const starts: number[] = []
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) starts.push(i)
  return starts
}

/**
 * The `n`th place `quote` occurs in the text under `root` (the last, when
 * there are fewer), ignoring whitespace: a selection across blocks reads back
 * with line breaks the text nodes do not have. `null` when it is not there.
 */
export function findTextRange(root: Node, quote: string, n = 1): Range | null {
  const needle = squeeze(quote)
  if (!needle || typeof document === 'undefined') return null
  const { text, at } = visibleText(root)
  const starts = occurrences(text, needle)
  const start = starts[Math.min(n, starts.length) - 1]
  if (start === undefined) return null
  const first = at[start]
  const last = at[start + needle.length - 1]
  if (!first || !last) return null
  const range = document.createRange()
  range.setStart(first[0], first[1])
  range.setEnd(last[0], last[1] + 1)
  return range
}

/** Which place with the words `quote` the selected `range` is; undefined when there is only one. */
export function passageMatch(root: Node, range: Range, quote: string): PassageMatch | undefined {
  const needle = squeeze(quote)
  if (!needle) return undefined
  const { text, at } = visibleText(root)
  const starts = occurrences(text, needle)
  if (starts.length < 2) return undefined
  // The last one that does not start after the selection's end.
  const before = starts.filter((start) => {
    const [node, offset] = at[start] ?? []
    return node !== undefined && range.comparePoint(node, offset ?? 0) <= 0
  }).length
  return { n: Math.max(1, before), of: starts.length }
}

export interface PlanSelection {
  text: string
  /** The selection itself, which outlives its highlight on screen. */
  range: Range
  /** Bottom edge and end of the selection's last line, relative to `body`. */
  top: number
  left: number
  /** `body`'s width, to keep overlays inside it. */
  width: number
}

/**
 * The text selected inside `body` and where it ends. Follows
 * `selectionchange`, so pointer drags, keyboard selection and touch selection
 * handles all update it.
 */
export function usePlanSelection(bodyRef: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [selection, setSelection] = useState<PlanSelection | null>(null)
  const update = useCallback(() => {
    const body = bodyRef.current
    const sel = window.getSelection()
    if (!body || !sel || sel.isCollapsed || sel.rangeCount === 0) return setSelection(null)
    const range = sel.getRangeAt(0)
    const text = sel.toString().trim()
    if (!text || !body.contains(range.commonAncestorContainer)) return setSelection(null)
    if (range.commonAncestorContainer.parentElement?.closest(`[${PLAN_OVERLAY_ATTR}]`)) return setSelection(null)
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0)
    const end = rects[rects.length - 1] ?? range.getBoundingClientRect()
    const box = body.getBoundingClientRect()
    const next = { text, range: range.cloneRange(), top: Math.max(0, end.bottom - box.top), left: Math.max(0, end.right - box.left), width: box.width }
    setSelection((prev) =>
      prev && prev.text === next.text && prev.top === next.top && prev.left === next.left && prev.width === next.width ? prev : next,
    )
  }, [bodyRef])
  useEffect(() => {
    if (!enabled) return
    document.addEventListener('selectionchange', update)
    return () => document.removeEventListener('selectionchange', update)
  }, [enabled, update])
  return { selection: enabled ? selection : null, clear: () => setSelection(null) }
}

/** Where an overlay of `overlayWidth` sits under a selection, kept inside the body. */
export function overlayLeft(selection: Pick<PlanSelection, 'left' | 'width'>, overlayWidth: number, margin = 8): number {
  const max = Math.max(margin, selection.width - overlayWidth - margin)
  return Math.min(Math.max(margin, selection.left - overlayWidth / 2), max)
}

/**
 * Where a passage ends inside `body`, in the shape of a selection, so a
 * comment restored from a draft can anchor its composer again. `null` when
 * the plan no longer contains the passage.
 */
export function passageAnchor(body: HTMLElement, quote: string, n?: number): PlanSelection | null {
  const range = findTextRange(body, quote, n)
  if (!range) return null
  const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0)
  const end = rects[rects.length - 1] ?? range.getBoundingClientRect()
  const box = body.getBoundingClientRect()
  return { text: quote, range, top: Math.max(0, end.bottom - box.top), left: Math.max(0, end.right - box.left), width: box.width }
}

/** The comment being written, kept with the review so leaving mid-comment loses nothing. */
interface PlanCommentDraft {
  quote: string
  match?: PassageMatch
  text: string
}

export interface PlanReviewDraft {
  comments: PlanComment[]
  /** Feedback from the former feedback box; only drafts saved before it went hold any. */
  overall: string
  composer?: PlanCommentDraft | null
}

/**
 * Review drafts by question id, so comments survive the Plan tab unmounting
 * (switching dock tabs, closing the mobile sheet) and a reload or crash.
 */
const MAX_DRAFTS = 20
const MAX_FILE_DRAFTS = 100
const planDrafts = createPersistedDraftMap<PlanReviewDraft>({ storageKey: 'oa.drafts.planReview.v1', max: MAX_DRAFTS })
/** Files' comments apart, so many of them never push a plan's out. */
const fileDrafts = createPersistedDraftMap<PlanReviewDraft>({ storageKey: 'oa.drafts.fileComments.v1', max: MAX_FILE_DRAFTS })
/** What the draft id of a file's comments starts with (``file-comments``). */
export const FILE_DRAFT_PREFIX = 'file:'
const draftsOf = (id: string) => (id.startsWith(FILE_DRAFT_PREFIX) ? fileDrafts : planDrafts)

/**
 * The Plan tab and the transcript card edit one review at the same time, so a
 * draft change is announced: each re-renders from the same record instead of
 * keeping a copy that goes stale.
 */
const draftListeners = new Set<() => void>()

function draftsChanged(): void {
  for (const listener of draftListeners) listener()
}

function subscribeReviewDrafts(listener: () => void): () => void {
  draftListeners.add(listener)
  return () => {
    draftListeners.delete(listener)
  }
}

/** What a review with nothing written holds (one object, so snapshots stay equal). */
const EMPTY_PLAN_REVIEW_DRAFT: PlanReviewDraft = { comments: [], overall: '' }

/** The stored draft, or the shared empty one; safe as a ``useSyncExternalStore`` snapshot. */
export function snapshotPlanReviewDraft(questionId: string | null): PlanReviewDraft {
  return (questionId && draftsOf(questionId).get(questionId)) || EMPTY_PLAN_REVIEW_DRAFT
}

/** The review's draft, live: it follows edits made in the Plan tab or on the card. */
export function usePlanReviewDraft(questionId: string | null): PlanReviewDraft {
  return useSyncExternalStore(
    subscribeReviewDrafts,
    () => snapshotPlanReviewDraft(questionId),
    () => EMPTY_PLAN_REVIEW_DRAFT,
  )
}

export function readPlanReviewDraft(questionId: string | null): PlanReviewDraft {
  return (questionId && draftsOf(questionId).get(questionId)) || { comments: [], overall: '' }
}

export function writePlanReviewDraft(questionId: string, draft: PlanReviewDraft): void {
  if (draft.comments.length === 0 && !draft.overall && !draft.composer) {
    draftsOf(questionId).delete(questionId)
    draftsChanged()
    return
  }
  draftsOf(questionId).set(questionId, draft)
  draftsChanged()
}

export function forgetPlanReviewDraft(questionId: string): void {
  draftsOf(questionId).delete(questionId)
  draftsChanged()
}

/** Test seam. */
export function clearPlanReviewDrafts(): void {
  planDrafts.clear()
  fileDrafts.clear()
  draftsChanged()
}

/** CSS Custom Highlight names; styled in `index.css`. */
export const PLAN_COMMENT_HIGHLIGHT = 'plan-comment'
export const PLAN_COMMENT_ACTIVE_HIGHLIGHT = 'plan-comment-active'

export { highlightApi } from '@/utils/css-highlights'
