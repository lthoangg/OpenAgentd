/**
 * Commenting on passages of a rendered document (a plan, a Markdown file):
 * the selection, the comment being written and the ones added, kept in the
 * draft stored under ``draftKey`` (null: nothing to comment on now).
 * ``PassageComments.tsx`` draws them over and under the document.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { useIsMobile } from '@/hooks/use-mobile'
import { useKeyboardOpen } from '@/hooks/use-keyboard-open'
import { useCommentHighlights, usePassageInView } from './PlanComments'
import {
  passageAnchor,
  passageMatch,
  usePlanReviewDraft,
  usePlanSelection,
  writePlanReviewDraft,
  type PassageMatch,
  type PlanReviewDraft,
  type PlanSelection,
} from './plan-comments'

/**
 * How long a touch selection is remembered after iOS collapses it, so a tap
 * on "Comment on selection" still sees it (the tap itself can clear the
 * selection before the click lands).
 */
const SELECTION_HOLD_MS = 400

interface ComposerState {
  quote: string
  match?: PassageMatch
  /** Where the passage ends; null until the document has laid out (a draft restored from storage). */
  anchor: PlanSelection | null
  text: string
}

export type PassageComments = ReturnType<typeof usePassageComments>

export function usePassageComments({ draftKey, bodyRef, scrollRef }: {
  draftKey: string | null
  bodyRef: RefObject<HTMLDivElement | null>
  scrollRef: RefObject<HTMLDivElement | null>
}) {
  // A phone docks the Comment action and the box under the document, where
  // they sit on the soft keyboard.
  const mobile = useIsMobile()
  const keyboardOpen = useKeyboardOpen()
  const commentIdPrefix = useId()
  const draft = usePlanReviewDraft(draftKey)
  // A half-written comment is kept with it: the draft's ``composer`` is its
  // one owner. Only where its passage ends on screen (the anchor, a layout
  // measure) is held here, for the quote it was measured for.
  const [anchored, setAnchored] = useState<{ quote: string; at: PlanSelection } | null>(null)
  const written = draft.composer ?? null
  const composer: ComposerState | null = written
    ? { quote: written.quote, match: written.match, text: written.text, anchor: anchored?.quote === written.quote ? anchored.at : null }
    : null
  const persist = (next: PlanReviewDraft, open: ComposerState | null) => {
    if (!draftKey) return
    writePlanReviewDraft(draftKey, {
      comments: next.comments,
      overall: next.overall,
      composer: open ? { quote: open.quote, match: open.match, text: open.text } : null,
    })
  }
  const changeComposer = (next: ComposerState | null) => {
    setAnchored(next?.anchor ? { quote: next.quote, at: next.anchor } : null)
    persist(draft, next)
  }

  const inputRef = useRef<HTMLTextAreaElement>(null)
  const { selection, clear: clearSelection } = usePlanSelection(bodyRef, draftKey !== null && !composer)
  useCommentHighlights(bodyRef, [...draft.comments, ...(composer ? [composer] : [])])

  // Touch: hold the last selection briefly after it collapses, so the
  // Comment action survives the tap that iOS may use to clear the selection.
  const [heldSelection, setHeldSelection] = useState<PlanSelection | null>(null)
  const pressing = useRef(false)
  useEffect(() => {
    if (!mobile) return
    if (selection) {
      setHeldSelection(selection)
      return
    }
    if (pressing.current) return
    const timer = window.setTimeout(() => setHeldSelection(null), SELECTION_HOLD_MS)
    return () => window.clearTimeout(timer)
  }, [mobile, selection])

  // A comment restored from a draft has no anchor yet: find its passage once
  // the document has laid out (desktop floats the composer under it).
  const composerQuote = composer?.quote ?? null
  const composerMatch = composer?.match?.n
  const composerAnchored = composer?.anchor != null
  useLayoutEffect(() => {
    if (!composerQuote || composerAnchored || mobile || !bodyRef.current) return
    const anchor = passageAnchor(bodyRef.current, composerQuote, composerMatch)
    if (anchor) setAnchored({ quote: composerQuote, at: anchor })
  }, [bodyRef, composerQuote, composerMatch, composerAnchored, mobile])

  usePassageInView(bodyRef, scrollRef, mobile ? composer : null, keyboardOpen)

  const dropSelection = () => {
    window.getSelection()?.removeAllRanges()
    clearSelection()
    setHeldSelection(null)
  }

  const start = (from: PlanSelection | null = selection) => {
    if (!from) return
    const match = bodyRef.current ? passageMatch(bodyRef.current, from.range, from.text) : undefined
    const next = { quote: from.text, match, anchor: from, text: '' }
    dropSelection()
    if (mobile) {
      // Render the docked composer and focus it inside this tap: iOS raises
      // the keyboard only for focus that happens within a user gesture.
      // Focus last: WebKit keeps the box's caret in the page selection, so
      // clearing the selection after focusing would drop focus again.
      flushSync(() => changeComposer(next))
      // No scroll: iOS scrolling the page to the box as the keyboard rises
      // shoved the whole shell (header and tabs) up.
      inputRef.current?.focus({ preventScroll: true })
    } else {
      changeComposer(next)
    }
  }

  /** The draft from now on, with no comment being written. */
  const settle = (next: PlanReviewDraft) => {
    setAnchored(null)
    persist(next, null)
  }

  const add = () => {
    if (!composer?.text.trim()) return
    const id = `${commentIdPrefix}${Date.now().toString(36)}${draft.comments.length}`
    settle({ ...draft, comments: [...draft.comments, { id, quote: composer.quote, match: composer.match, text: composer.text.trim() }] })
  }

  return {
    draft,
    composer,
    /** The comment being written, once it says something. */
    pending: composer?.text.trim() ? [{ quote: composer.quote, match: composer.match, text: composer.text.trim() }] : [],
    selection,
    /** A phone: the selection Comment acts on, a moment longer than the page keeps it. */
    held: heldSelection,
    mobile,
    keyboardOpen,
    inputRef,
    scrollRef,
    start,
    add,
    settle,
    dropSelection,
    write: (text: string) => { if (composer) changeComposer({ ...composer, text }) },
    cancel: () => changeComposer(null),
    remove: (id: string) => persist({ ...draft, comments: draft.comments.filter((c) => c.id !== id) }, composer),
    /** Keep the selection and the hold alive through the tap on Comment. */
    press: (down: boolean) => { pressing.current = down },
  }
}
