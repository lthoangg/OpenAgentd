import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, memo } from 'react'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { Check, ChevronDown, ChevronRight, ChevronUp, Copy, Pencil } from 'lucide-react'
import { ActionSheet, type ActionSheetItem } from '@/components/ui/action-sheet'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useLongPress } from '@/hooks/use-long-press'
import { mediumHapticFeedback } from '@/lib/haptics'
import { MarkdownBlock } from '@/utils/markdown'

import type { FileLightboxItem, FileLightboxItemType } from '../FileLightbox'
import { FileLightbox } from '../LazyFileLightbox'
import { FileTypeIcon } from '../FileTypeIcon'
import { FileRefContext, MarkdownLink } from '../FileRefLink'
import { findCommittedMentions } from '../InputComposer/mentions'
import { lazySurface } from '@/lib/lazy-surface'
import { splitPlanComments } from '../PlanReview/plan-comments-block'
import { splitDesignFeedback } from '@/lib/design-feedback'
import { splitPastedText } from '@/lib/composer/pasted-text'
import { resolveApiUrl } from '@/api/client'
import { formatMessageTime, formatFullDateTime } from '@/utils/format'
import { ModelName } from '@/components/ui/model-name'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { Collapsible } from '@/components/ui/collapsible'
import type { MessageAttachment } from '@/api/types'
import { Chip, chipClass } from '@/components/ui/chip'
import { cn } from '@/lib/utils'
import { PINNED_HEADER, useStickyFold } from '@/hooks/transcript-scroll/useStickyFold'
import { useImageBox } from '@/lib/image-size'
import { DURATIONS_S, EASINGS, cssEasing } from '@/lib/motion'
import { replyLabel, type ReplyFrom, type SentFrom } from '@/utils/workspace-messages'
import { TurnActionButton } from './TurnActionButton'
import { MiddleCut } from '@/components/ui/text/middle-cut'

// Loaded with the first message that holds a long paste.
const PastedTextCard = lazySurface(() => import('../composer/PastedTextViews'), 'PastedTextCard')
// Likewise the cards for Preview comments and plan comments.
const DesignFeedbackCard = lazySurface(() => import('../DesignFeedbackViews'), 'DesignFeedbackCard')
const PlanCommentsCard = lazySurface(() => import('../PlanReview/PlanCommentsViews'), 'PlanCommentsCard')

/**
 * A phone's Edit and Copy sit side by side at 28px: each keeps a 44px target
 * by reaching away from the other (see the prompt's row below).
 */
const EDIT_HIT_CLASS = 'phone:before:-left-4! phone:before:right-0!'
const COPY_HIT_CLASS = 'phone:before:left-0! phone:before:-right-4!'

/** Matches http:// and https:// URLs (greedy, stops at whitespace or common trailing punctuation). */
const URL_RE = /https?:\/\/[^\s<>"')\]]+/g
/** Sentence punctuation after a URL stays text, as in agent replies. */
const TRAILING_PUNCTUATION = /[.,!?;:]+$/

const LINK_CLASS = 'text-(--color-text) underline [text-decoration-color:var(--color-border-strong)] [text-decoration-thickness:1px] underline-offset-[3px] transition-colors duration-(--motion-instant) hover:[text-decoration-color:currentColor] focus-visible:outline-offset-2 rounded-control break-all'

/**
 * Split a plain string into text and URL segments and render URLs as links.
 * They are the agent's links (`MarkdownLink`): a local page opens in Preview,
 * a public one in a browser tab, with the same Open/Copy link menu.
 */
function renderUrlSegments(text: string, keyPrefix: string): React.ReactNode[] {
  const out: React.ReactNode[] = []
  let last = 0
  let match: RegExpExecArray | null
  URL_RE.lastIndex = 0
  while ((match = URL_RE.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index))
    const url = match[0].replace(TRAILING_PUNCTUATION, '')
    out.push(
      <MarkdownLink key={`${keyPrefix}-${match.index}`} href={url} className={LINK_CLASS}>
        {url}
      </MarkdownLink>
    )
    last = match.index + url.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/**
 * Long prompts fold to their first lines. Lines are the ones on screen, not
 * newlines: the same prompt wraps to more lines when the chat is narrow (the
 * sidebar or the dock open), so the bubble measures itself and re-checks on
 * every width change. A prompt folds only when that hides a few lines; folding
 * one stray line costs more than it saves.
 */
const USER_COLLAPSED_LINES = 6
const USER_COLLAPSE_AFTER_LINES = 8
/** Collapsed height. The bubble text is `leading-relaxed` (1.625). */
const USER_COLLAPSED_MAX_HEIGHT = `${USER_COLLAPSED_LINES * 1.625}em`
/** Before layout (first render, no-layout tests): a rough wrap estimate. */
const ESTIMATE_CHARS_PER_LINE = 80
/** Narrower than any real bubble: a hidden or collapsed chat column, not a layout. */
const MIN_MEASURABLE_WIDTH = 120

/** The most lines `text` can wrap to in the narrowest bubble (6 wide glyphs a line). */
function maxWrappedLines(text: string): number {
  return text.split('\n').reduce((count, line) => count + Math.max(1, Math.ceil(line.length / 6)), 0)
}

function estimateWrappedLines(text: string): number {
  return text.split('\n').reduce((count, line) => count + Math.max(1, Math.ceil(line.length / ESTIMATE_CHARS_PER_LINE)), 0)
}

/**
 * Rendered line count of `ref`'s text, kept current as its width changes.
 * `null` until layout can be read. `scrollHeight` is the full text even while
 * a max-height clips it.
 */
function useRenderedLines(ref: React.RefObject<HTMLElement | null>, text: string): number | null {
  const [lines, setLines] = useState<number | null>(null)
  const mayFold = maxWrappedLines(text) > USER_COLLAPSE_AFTER_LINES
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !mayFold) return
    const measure = () => {
      const lineHeight = parseFloat(getComputedStyle(el).lineHeight)
      // A zero-width column wraps one character per line; keep the last
      // reading (or the estimate) until the bubble is laid out for real.
      if (!lineHeight || !el.scrollHeight || el.clientWidth < MIN_MEASURABLE_WIDTH) return
      setLines(Math.round(el.scrollHeight / lineHeight))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref, text, mayFold])
  return mayFold ? lines : null
}

/** Opens a session in any workspace (the sender or the replier of a workspace message). */
export type OpenSessionHandler = (sessionId: string, workspace: string) => void

const SOURCE_CHIP_CLASS =
  'inline-flex min-h-6 max-w-full items-center gap-1 rounded-xs px-2 text-meta text-(--color-text-muted) pointer-coarse:min-h-9'

/**
 * The chip above a prompt another session wrote: plain text, or, with
 * ``onOpen``, a button that opens the sender's session.
 */
function SourceChip({ label, title, ariaLabel, onOpen, dataAttr }: {
  label: React.ReactNode
  title: string
  ariaLabel: string
  onOpen?: () => void
  dataAttr: 'data-sent-from' | 'data-from-lead'
}) {
  const marker = { [dataAttr]: true }
  if (!onOpen) {
    return <span className={SOURCE_CHIP_CLASS} title={title} {...marker}>{label}</span>
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(SOURCE_CHIP_CLASS, 'transition-colors hover:bg-(--color-fill-hover) hover:text-(--color-text)')}
      title={title}
      aria-label={ariaLabel}
      {...marker}
    >
      {label}
    </button>
  )
}

/** "From <workspace> · <session>" above a prompt another workspace's agent sent. */
function SentFromChip({ source, onOpenSession }: { source: SentFrom; onOpenSession?: OpenSessionHandler }) {
  const label = (
    <>
      <span className="shrink-0">From</span>
      {/* Either part truncates, so a long workspace name stays in the chip. */}
      <span className="min-w-0 max-w-[60%] shrink-0 truncate font-mono phone:font-sans font-semibold text-(--color-text)">{source.workspaceName}</span>
      {source.sessionTitle && <span className="min-w-0 truncate">· {source.sessionTitle}</span>}
    </>
  )
  return (
    <SourceChip
      label={label}
      title={`Sent by the agent in ${source.workspace || source.workspaceName}${source.reply ? '; its final answer goes back there' : ''}`}
      ariaLabel={`Open the sending session in ${source.workspaceName}`}
      onOpen={onOpenSession ? () => onOpenSession(source.sessionId, source.workspace) : undefined}
      dataAttr="data-sent-from"
    />
  )
}

/** "From the parent agent" above a message the parent sent this session (old sessions). */
function FromLeadChip({ sessionId, onOpenSession }: { sessionId: string; onOpenSession?: OpenSessionHandler }) {
  return (
    <SourceChip
      label={<span className="shrink-0">From the parent agent</span>}
      title="Sent by the parent agent"
      ariaLabel="Open the parent agent"
      // The lead runs in this subagent's own workspace, so there is none to switch to.
      onOpen={onOpenSession ? () => onOpenSession(sessionId, '') : undefined}
      dataAttr="data-from-lead"
    />
  )
}

/** "Skill · <name>" above a prompt that ran a skill. */
function SkillChip({ name }: { name: string }) {
  return (
    <span className={SOURCE_CHIP_CLASS} title={`Ran the ${name} skill: it was loaded for the agent with this message`} data-skill-run="">
      <span className="shrink-0">Skill</span>
      <span className="min-w-0 truncate font-mono phone:font-sans font-semibold text-(--color-text)">{name.replace('/', ':')}</span>
    </span>
  )
}

/**
 * Render user prose with ``@mention`` tokens syntax-highlighted.
 *
 * Matches the InputComposer's overlay convention so a message looks the same
 * after send as it did while composing:
 *   - folders (token ends in ``/``)      → ``--accent-orange-text``
 *   - files (everything else, default)   → ``--color-text`` (ink)
 *
 * The slash heuristic is what the picker inserts; using it (rather than
 * resolving against ``fileRefs``) keeps highlighting stable for old
 * messages whose referenced paths may since have been renamed/removed.
 * ``findCommittedMentions`` without refs falls back to syntax-only range
 * detection — same code path the overlay relies on.
 */
function renderMentionSegments(content: string, onMentionFileOpen?: (path: string) => void, mentions?: string[]): React.ReactNode[] {
  const ranges = findCommittedMentions(content, null, undefined, mentions)
  if (ranges.length === 0) return renderUrlSegments(content, 'url')
  const out: React.ReactNode[] = []
  let cursor = 0
  for (const r of ranges) {
    if (r.start > cursor) out.push(...renderUrlSegments(content.slice(cursor, r.start), `pre-${cursor}`))
    const token = content.slice(r.start, r.end)
    const isFolder = token.endsWith('/')
    const path = token.slice(1)
    out.push(onMentionFileOpen && !isFolder ? (
      <button
        key={r.start}
        type="button"
        data-mention-kind="file"
        onClick={() => onMentionFileOpen(path)}
        className="inline rounded-control text-(--color-text) underline decoration-(--color-border-strong) underline-offset-2 hover:decoration-current"
      >
        {token}
      </button>
    ) : (
      <span
        key={r.start}
        data-mention-kind={isFolder ? 'directory' : 'file'}
        className={
          isFolder ? 'text-(--accent-orange-text)' : 'text-(--color-text)'
        }
      >
        {token}
      </span>
    ))
    cursor = r.end
  }
  if (cursor < content.length) out.push(...renderUrlSegments(content.slice(cursor), `post-${cursor}`))
  return out
}

// ── AttachmentStrip ───────────────────────────────────────────────────────────

function attItemType(att: MessageAttachment): FileLightboxItemType {
  const mime = att.media_type ?? ''
  if (att.category === 'image' || mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  if (mime === 'application/pdf') return 'pdf'
  if (att.category === 'text' || mime.startsWith('text/')) return 'text'
  return 'file'
}

function AttachmentStrip({ attachments }: { attachments: MessageAttachment[] }) {
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const openAttachment = useContext(FileRefContext)?.openAttachment

  const items: FileLightboxItem[] = useMemo(
    () => attachments.map((att, i) => ({
      type: attItemType(att),
      src: resolveApiUrl(att.url) || att.url || '',
      name: att.filename || att.original_name || `Attachment ${i + 1}`,
    })),
    [attachments],
  )

  // Reset lightbox if attachments shrink (e.g. optimistic update rollback)
  useEffect(() => {
    if (lightboxIndex !== null && lightboxIndex >= items.length) {
      setLightboxIndex(null)
    }
  }, [items.length, lightboxIndex])

  // With a dock, a saved upload opens as a tab beside the chat. An optimistic
  // blob URL (still sending) is revoked soon, so it stays in the lightbox.
  const open = (idx: number) => {
    const item = items[idx]
    if (openAttachment && item?.src && !item.src.startsWith('blob:')) openAttachment(item)
    else setLightboxIndex(idx)
  }

  return (
    <>
      <div className="flex max-w-full flex-wrap justify-end gap-2">
        {items.map((item, idx) => (
          <AttachmentThumb
            key={item.src || idx}
            item={item}
            onOpen={() => open(idx)}
          />
        ))}
      </div>

      <FileLightbox
        items={items}
        index={lightboxIndex ?? 0}
        isOpen={lightboxIndex !== null}
        onClose={() => setLightboxIndex(null)}
      />
    </>
  )
}

function AttachmentThumb({ item, onOpen }: { item: FileLightboxItem; onOpen: () => void }) {
  const [imgError, setImgError] = useState(false)
  const box = useImageBox(item.type === 'image' ? item.src : undefined)

  if (item.type === 'image') {
    return (
      <button
        type="button"
        onClick={onOpen}
        className="overflow-hidden rounded-control"
        aria-label={`Preview ${item.name}`}
      >
        {imgError
          ? <div className="flex h-30 w-30 items-center justify-center rounded-control border border-(--color-border-subtle) bg-(--bg-card) text-xs text-(--color-text-muted)">Couldn't load</div>
          : (
            <img
              src={item.src}
              alt={item.name}
              width={box.width}
              height={box.height}
              data-pending={box.pending ? '' : undefined}
              onLoad={box.onLoad}
              onError={() => setImgError(true)}
              // Held at the failed tile's 120px until the first load, so the
              // bubble does not grow from 0px under the reader.
              className={cn('h-auto max-h-50 max-w-50 rounded-control object-cover', box.pending && 'min-h-30 min-w-30 bg-(--bg-key)')}
            />
          )
        }
      </button>
    )
  }

  // All non-image types: icon chip that opens the lightbox
  return (
    <button
      type="button"
      onClick={onOpen}
      title={item.name}
      className="flex max-w-full min-w-0 items-center gap-2 rounded-control bg-(--bg-key) px-3 py-2 text-xs text-(--color-text) transition-colors hover:bg-(--color-fill-key-hover)"
    >
      <span className="shrink-0 text-(--color-text-muted)">
        <FileTypeIcon name={item.name} size={16} />
      </span>
      <MiddleCut text={item.name} />
    </button>
  )
}

/** A prompt younger than this when it mounts was just sent. */
const FRESH_BUBBLE_MS = 2000

export const UserBubble = memo(function UserBubble({ content, timestamp, attachments, onEdit, onRevert, onRevertMessages, editLocked = false, modelId, thinkingLevel, onMentionFileOpen, mentions, fromAgent, sentFrom, fromLeadSessionId, replyFrom, onOpenSession, skill, unconfirmed = false }: {
  content: string
  timestamp?: Date
  attachments?: MessageAttachment[]
  /** Rewind to just before this prompt and put it back in the composer. */
  onEdit?: () => void
  /** Rewind to just before this prompt, leaving the composer as it is (Redo brings it back). */
  onRevert?: () => void
  /** Undo to here, keeping the workspace files as they are. */
  onRevertMessages?: () => void
  /** A turn is running, so the prompt cannot be rewound yet: Edit shows disabled, with the reason. */
  editLocked?: boolean
  /** The model and thinking level this prompt ran with. */
  modelId?: string | null
  thinkingLevel?: string | null
  onMentionFileOpen?: (path: string) => void
  mentions?: string[]
  fromAgent?: string | null
  /** Another workspace's agent sent this prompt. */
  sentFrom?: SentFrom | null
  /** The main agent sent this prompt to a subagent: its session. ``content`` arrives without its ``[Lead]:`` prefix. */
  fromLeadSessionId?: string | null
  /** This report answers a message sent to another workspace. */
  replyFrom?: ReplyFrom | null
  onOpenSession?: OpenSessionHandler
  /** The skill this prompt ran (``/name args``). */
  skill?: string | null
  /** The server has not answered this send's request yet (D3): its row says so. */
  unconfirmed?: boolean
}) {
  // Just sent (a live prompt, not one loaded from history): it rises into
  // place. Decided once, on mount.
  const [fresh] = useState(() => timestamp != null && Date.now() - timestamp.getTime() < FRESH_BUBBLE_MS)
  // The row under the prompt (model, Edit, Copy, time) shows while the pointer
  // is over the prompt or the row, on keyboard focus, and always on touch.
  // Every prompt alike: the latest one hides it at rest too.
  const [rowShown, setRowShown] = useState(false)
  const { copied, copy } = useCopyFeedback()
  // Long text, opened, keeps its collapse control in view and closes in place.
  const { open: expanded, setOpen: setExpanded, close: closeText, anchorRef: toggleRef } = useStickyFold()
  // An agent's report starts closed: its header shows, and clicking it opens the report.
  const report = useStickyFold<HTMLDivElement>()
  const reportExpanded = report.open
  const reportBodyId = useId()
  const textRef = useRef<HTMLParagraphElement>(null)
  // Height before an expand/collapse, so the layout effect can animate from it.
  const toggleFromHeight = useRef<number | null>(null)

  const handleCopy = () => copy(content)

  // A phone: a long press on the prompt opens its actions (mockup J5).
  const isPhone = useIsPhone()
  const [actionsOpen, setActionsOpen] = useState(false)
  const actionItems: ActionSheetItem[] = [
    ...(onEdit ? [{ id: 'edit', label: 'Edit and resend', disabled: editLocked, run: onEdit }] : []),
    { id: 'copy', label: 'Copy', run: handleCopy },
    ...(onRevert ? [{ id: 'revert', label: 'Undo to here', danger: true, separatorBefore: true, disabled: editLocked, run: onRevert }] : []),
    // Says how it differs from Undo to here (which takes the files back too).
    ...(onRevertMessages ? [{ id: 'revert-messages', label: 'Undo messages, keep files', danger: true, separatorBefore: !onRevert, disabled: editLocked, run: onRevertMessages }] : []),
  ]
  const longPress = useLongPress(isPhone && !fromAgent, () => {
    mediumHapticFeedback()
    setActionsOpen(true)
  })

  // Long pastes, design feedback from the Preview tab and comments from the
  // Plan tab show as cards, not raw text; the collapse and mention rendering
  // below only see the typed text. Pastes come out first: they are read by
  // length, and the others tidy blank lines.
  const { text: withoutPastes, blocks: pastedTexts } = splitPastedText(content)
  const { text: withoutPlan, block: planComments } = splitPlanComments(withoutPastes)
  const { text, blocks: feedbackBlocks } = splitDesignFeedback(withoutPlan)
  const renderedLines = useRenderedLines(textRef, text)
  const needsCollapse = (renderedLines ?? estimateWrappedLines(text)) > USER_COLLAPSE_AFTER_LINES
  const collapsed = needsCollapse && !expanded
  const visibleAttachments = attachments?.filter((att) => att.source !== 'mention') ?? []

  const toggleExpanded = (control: HTMLElement) => {
    toggleFromHeight.current = textRef.current?.getBoundingClientRect().height ?? null
    if (expanded) closeText(control)
    else setExpanded(true)
  }
  const toggleReport = (control: HTMLElement) => (reportExpanded ? report.close(control) : report.setOpen(true))

  // Glide between the folded and full height instead of jumping.
  const glideRef = useRef<Animation | null>(null)
  useLayoutEffect(() => {
    const el = textRef.current
    const from = toggleFromHeight.current
    toggleFromHeight.current = null
    if (!el || from === null || typeof el.animate !== 'function') return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    const to = el.getBoundingClientRect().height
    if (Math.abs(to - from) < 1) return
    // A second toggle mid-glide replaces the first (``from`` was measured as
    // drawn), rather than stacking two height animations.
    glideRef.current?.cancel()
    el.style.overflow = 'hidden'
    const animation = el.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: DURATIONS_S.base * 1000,
      easing: cssEasing(EASINGS.out),
    })
    animation.finished.catch(() => {})
    glideRef.current = animation
    const settle = () => {
      if (glideRef.current !== animation) return
      glideRef.current = null
      el.style.overflow = ''
    }
    animation.onfinish = settle
    animation.oncancel = settle
  }, [expanded])

  if (fromAgent) {
    const reply = replyFrom ?? null
    // A reply is read in the session that sent it: the sender's name opens
    // that session, and the reply has no fold of its own.
    const linked = reply && onOpenSession ? reply : null
    const meta = (
      <>
        {reply && <span className="shrink-0 text-meta text-(--color-text-muted)">{replyLabel(reply)}</span>}
        {timestamp && <span className="shrink-0 text-meta text-(--color-text-muted)">· {formatMessageTime(timestamp)}</span>}
      </>
    )
    return (
      <div className="group mb-3 flex justify-start">
        <div className="flex max-w-full flex-col items-start gap-2 md:max-w-[85%]">
          {/* Opened, the report's header pins while the report scrolls under it. */}
          <div
            ref={report.anchorRef}
            className={cn('flex max-w-full items-center gap-2 px-0.5 text-xs text-(--color-text-muted)', reportExpanded && cn(PINNED_HEADER, 'self-stretch bg-(--bg-page)'))}
          >
            {linked ? (
              <>
                <button
                  type="button"
                  onClick={() => onOpenSession?.(linked.sessionId, linked.workspace)}
                  className={cn(chipClass({ mono: true }), 'touch-hit relative transition-colors hover:bg-(--color-fill-key-hover) hover:text-(--color-text)')}
                  title={linked.workspace}
                  aria-label={`Open ${fromAgent}'s session`}
                >
                  {fromAgent}
                </button>
                {meta}
              </>
            ) : <button
              type="button"
              onClick={(event) => toggleReport(event.currentTarget)}
              aria-expanded={reportExpanded}
              aria-controls={reportExpanded ? reportBodyId : undefined}
              aria-label={`${reportExpanded ? 'Collapse' : 'Expand'} ${reply ? 'reply' : 'report'} from ${fromAgent}`}
              className="-mx-1 flex min-w-0 items-center gap-2 rounded-xs px-1 py-0.5 text-left transition-colors duration-(--motion-instant) hover:bg-(--color-fill-hover) pointer-coarse:min-h-9"
            >
              {!reply && <span className="shrink-0 text-meta text-(--color-text-muted)">Report from</span>}
              <Chip mono className="min-w-0">{fromAgent}</Chip>
              {meta}
              <ChevronRight
                size={12}
                aria-hidden="true"
                className={cn('size-3', 'shrink-0 transition-transform duration-(--motion-fast) ease-(--ease-out)', reportExpanded && 'rotate-90')}
              />
            </button>}
            <CopyButton label={linked ? 'Copy reply' : 'Copy report'} text={content} className="ml-0.5" />
          </div>
          {!linked && <Collapsible open={reportExpanded} id={reportBodyId} className="max-w-full">
            <div className="min-w-0 max-w-full rounded-control border border-(--color-border-subtle) bg-(--bg-card) px-4 py-2 text-sm leading-relaxed text-(--color-text)">
              <MarkdownBlock content={content} />
            </div>
          </Collapsible>}
        </div>
      </div>
    )
  }

  return (
    <div
      data-user-bubble=""
      className={cn('mb-3 flex justify-end', fresh && 'oa-rise-in')}
    >
      {/* One hover region: the prompt, what is attached to it, and its row. */}
      <div
        className={cn('flex max-w-full flex-col items-end gap-2 md:max-w-[min(78%,38rem)]', isPhone && '[-webkit-touch-callout:none]')}
        onMouseEnter={() => setRowShown(true)}
        onMouseLeave={() => setRowShown(false)}
        {...(isPhone ? longPress : {})}
      >
         {sentFrom && <SentFromChip source={sentFrom} onOpenSession={onOpenSession} />}
         {fromLeadSessionId && <FromLeadChip sessionId={fromLeadSessionId} onOpenSession={onOpenSession} />}
         {skill && <SkillChip name={skill} />}
         {/* Attachments */}
         {visibleAttachments.length > 0 && (
           <AttachmentStrip attachments={visibleAttachments} />
         )}

          {/* No shadow: the bubble is a tonal step above the page, not a
              floating layer (see DESIGN.md — Elevation & Depth). It clips
              rather than hides overflow, so the collapse button can pin. */}
          {text && (
          <div data-user-bubble-text="" className="relative min-w-0 max-w-full overflow-clip rounded-control bg-(--bg-key) px-3 py-2 text-sm leading-relaxed text-(--color-text) selectable-text">
           {/* Expand / collapse button — top-right inside the bubble, on a rail
               as tall as the bubble so an expanded message keeps it in view. */}
           {needsCollapse && (
             <div className="pointer-events-none absolute top-1.5 right-1.5 bottom-1.5 z-10">
               <div className="pointer-events-auto sticky top-1.5">
                 <Button
                   ref={toggleRef}
                   variant="quiet"
                   size="icon-xs"
                   onClick={(event) => toggleExpanded(event.currentTarget)}
                   aria-expanded={expanded}
                   aria-label={expanded ? 'Collapse' : 'Expand'}
                   title={expanded ? 'Collapse' : 'Expand'}
                   // On the bubble's own wash, so it lifts a step: a card fill.
                   className="bg-(--bg-card) text-(--color-text) hover:bg-(--color-fill-key-hover)"
                 >
                   {expanded ? <ChevronUp size={12} className="size-3" /> : <ChevronDown size={12} className="size-3" />}
                 </Button>
               </div>
             </div>
           )}
           <p
             ref={textRef}
             data-collapsed={collapsed || undefined}
             className={cn('min-w-0 break-words whitespace-pre-wrap [overflow-wrap:anywhere]', needsCollapse && 'pr-6', collapsed && 'overflow-hidden')}
             style={collapsed ? { maxHeight: USER_COLLAPSED_MAX_HEIGHT } : undefined}
           >
             {renderMentionSegments(text, onMentionFileOpen, mentions)}
           </p>
           {/* Gradient fade at bottom when collapsed */}
           {collapsed && (
             <div
                className="pointer-events-none absolute inset-x-0 bottom-0"
               style={{
                 height: '2.4rem',
                 background: 'linear-gradient(to bottom, transparent 0%, var(--bg-key) 90%)',
               }}
             />
           )}
         </div>
          )}

         {pastedTexts.map((paste, index) => (
           // The send time survives the message id's change from the
           // optimistic one to the server's; the index tells pastes apart.
           <PastedTextCard key={`paste-${index}`} paste={paste} openKey={timestamp ? `${timestamp.getTime()}:${index}` : undefined} />
         ))}
         {feedbackBlocks.map((feedback, index) => (
           <DesignFeedbackCard key={index} feedback={feedback} onMentionFileOpen={onMentionFileOpen} />
         ))}
         {planComments && <PlanCommentsCard block={planComments} />}

         {/* The prompt's row: model, Edit, Copy, time. Always rendered: Copy and
             Edit do not depend on the metadata, and a pending prompt has neither
             yet. Every prompt, the latest too, shows it only on hover and keyboard
             focus; touch has no hover, so it always shows there. This row is where
             a turn's model, time and Edit live: the answer's footer repeats none. */}
            {/* A phone draws Edit and Copy 28px and close together, as the
                answer's footer does; ``touch-hit`` keeps each a 44px target.
                Side by side their targets would overlap (Copy's took 8px of
                Edit), so Edit's reaches left and Copy's right (``!``: the
                ``touch-hit`` rule is unlayered). */}
            <div className={cn('flex items-center gap-1 text-meta text-(--color-text-muted) transition-opacity duration-(--motion-fast) focus-within:opacity-100 pointer-coarse:opacity-100 max-md:pointer-coarse:gap-0', rowShown || unconfirmed ? 'opacity-100' : 'opacity-0')}>
              {/* Said once to a screen reader: the region is here from the
                  first render, empty — a region that mounts with its text is
                  not announced by most screen readers. The mark arrives into
                  it, and the server's answer takes it away. */}
              <span role="status" className={unconfirmed ? 'mr-1' : undefined}>
                {unconfirmed ? 'Not sent yet' : ''}
              </span>
              {modelId && (
                // One tooltip for the whole line: the model name draws none of
                // its own here, so two never stack.
                <span
                  data-prompt-model
                  title={thinkingLevel ? `${modelId} · thinking ${thinkingLevel}` : modelId}
                  className="mr-1 flex min-w-0 font-mono phone:font-sans"
                >
                  <ModelName id={modelId} tooltip={false} />
                  {thinkingLevel && <span className="shrink-0 whitespace-pre">{` · ${thinkingLevel}`}</span>}
                </span>
              )}
              {onEdit && editLocked && (
                <TurnActionButton
                  locked
                  title="Available when this turn ends"
                  aria-label="Edit prompt, available when this turn ends"
                  className={EDIT_HIT_CLASS}
                >
                  <Pencil size={16} aria-hidden="true" />
                </TurnActionButton>
              )}
              {onEdit && !editLocked && (
                // Undo, so later turns come back with Redo.
                <TurnActionButton onClick={onEdit} title="Edit prompt" aria-label="Edit prompt" className={EDIT_HIT_CLASS}>
                  <Pencil size={16} aria-hidden="true" />
                </TurnActionButton>
              )}
              <TurnActionButton onClick={handleCopy} title="Copy prompt" aria-label="Copy prompt" className={onEdit ? COPY_HIT_CLASS : undefined}>
                {copied ? (
                  <Check size={16} aria-hidden="true" className="text-(--accent-green-text)" />
                ) : (
                  <Copy size={16} aria-hidden="true" />
                )}
              </TurnActionButton>
              {timestamp && (
                <span
                  title={formatFullDateTime(timestamp)}
                >
                  {formatMessageTime(timestamp)}
                </span>
              )}
            </div>
      </div>
      {isPhone && (
        <ActionSheet
          open={actionsOpen}
          onClose={() => setActionsOpen(false)}
          title="Prompt"
          description={editLocked ? 'Edit and Undo are available when this turn ends.' : undefined}
          items={actionItems}
        />
      )}
    </div>
  )
})
