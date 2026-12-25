/**
 * BtwPanel — `/btw` side questions above the composer: the question, its
 * answer streaming in, and the earlier ones to step back through. Side
 * questions are kept beside the session, never in its chat.
 *
 * On desktop with a workspace the review dock's BTW tab shows them instead
 * (``SideQuestionsTabView``); this is then only the reopen chip
 * (``chipOnly``), which opens that tab through ``onReopen``.
 *
 * Closing only hides the panel; Clear deletes. While it is closed and the
 * session has side questions, a small chip reopens it (so does a bare
 * `/btw` or Cmd+K → Side Questions).
 *
 * Clear asks first, through the shared ConfirmDialog: deleting every side
 * question of the session cannot be undone. The chip is always "Side
 * questions" (one name; it truncates when space is short).
 */
import { failureToast } from '@/lib/failure-toast'
import { useState } from 'react'
import { ChevronLeft, ChevronRight, MessageCircleQuestion } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { useIsPhone } from '@/hooks/use-is-phone'
import { usePlatform } from '@/hooks/use-platform'
import { formatChord } from '@/lib/keyboard/chord'
import { cn } from '@/lib/utils'
import { CloseButton } from '@/components/ui/close-button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { CopyButton } from '@/components/ui/copy-button'
import { EmptyState } from '@/components/ui/empty-state'
import { IconButton } from '@/components/ui/icon-button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DockLinesSkeleton } from '@/components/WorkspacePanel/DockSkeleton'
import { useSideQuestions, type BtwExchange } from '@/queries/useSideQuestionsQuery'
import { useBtwStore } from '@/stores/useBtwStore'
import { useToastStore } from '@/stores/useToastStore'
import { ExchangeView, SideQuestionsMenu, SIDE_QUESTIONS_COPY as COPY } from './BtwExchangeView'

interface BtwPanelProps {
  sessionId: string | null
  workspace: string | null
  /** Fetch the stored count for the reopen chip (the session has messages). */
  countEnabled: boolean
  /** Never show the panel, only the chip (the dock shows side questions). */
  chipOnly?: boolean
  /** What the chip does; defaults to reopening this panel. */
  onReopen?: () => void
}

export function BtwPanel({ sessionId, workspace, countEnabled, chipOnly = false, onReopen }: BtwPanelProps) {
  const btw = useSideQuestions(sessionId, { countEnabled, listEnabled: chipOnly ? false : undefined })
  const [confirmClear, setConfirmClear] = useState(false)
  const { exchanges, view } = btw
  const open = btw.open && !chipOnly
  // A phone asks aside in a half-height sheet (mockup J5), not a card over the composer.
  const isPhone = useIsPhone()
  const { os } = usePlatform()

  if (!sessionId) return null
  const store = useBtwStore.getState()

  // A phone: a small "btw" pill in the status line above the composer, in
  // the flow, so it never covers the transcript (user request). It stays
  // while the sheet is open, pressed, so the line keeps its height and the
  // chat behind the sheet does not move.
  const pill = isPhone && btw.total > 0 ? (
    <button
      type="button"
      onClick={() => (open ? store.dismiss(sessionId) : onReopen ? onReopen() : store.reopen(sessionId))}
      aria-label={open ? 'Hide side questions' : `Show side questions (${btw.total})`}
      aria-expanded={open}
      data-btw-pill=""
      className={cn(
        'relative touch-hit ml-auto flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-meta transition-transform duration-(--motion-instant) pointer-coarse:active:scale-95 motion-reduce:active:scale-100 animate-in fade-in-0 animation-duration-(--motion-base)',
        open ? 'bg-(--color-fill-key-hover) text-(--color-text)' : 'bg-(--bg-key) text-(--color-text-2)',
      )}
    >
      btw
      <span className="tabular-nums text-(--color-text-muted)">{btw.total}</span>
    </button>
  ) : null

  if (!open) {
    if (btw.total <= 0) return null
    if (isPhone) return pill
    return (
      <div className="pointer-events-auto absolute right-3 bottom-full z-10 mb-3 flex max-w-[calc(100%-1.5rem)] origin-bottom-right animate-in fade-in-0 zoom-in-95 animation-duration-(--motion-base) ease-(--ease-out)">
        <Tooltip className="min-w-0">
          <TooltipTrigger
            className="min-w-0"
            render={
              <button
                type="button"
                onClick={() => (onReopen ? onReopen() : store.reopen(sessionId))}
                aria-label={`Show side questions (${btw.total})`}
                // Floats over the transcript like the jump-to-latest chip, so the
                // composer never moves for it.
                className="flex h-7 min-w-0 items-center gap-1 rounded-full bg-(--bg-key) px-2 text-xs text-(--color-text-2) shadow-(--shadow-depth) transition-colors duration-(--motion-instant) hover:bg-(--color-fill-key-hover) hover:text-(--color-text) pointer-coarse:active:scale-95 motion-reduce:active:scale-100 pointer-coarse:h-9 pointer-coarse:px-3"
              >
                <MessageCircleQuestion size={13} aria-hidden="true" className="shrink-0" />
                <span className="min-w-0 truncate">{COPY.title}</span>
                <span className="shrink-0 tabular-nums text-(--color-text-muted)">{btw.total}</span>
              </button>
            }
          />
          <TooltipContent>Side questions (/btw)</TooltipContent>
        </Tooltip>
      </div>
    )
  }

  const count = exchanges.length
  const index = count === 0 ? -1 : view === null ? count - 1 : Math.min(Math.max(view, 0), count - 1)
  const current: BtwExchange | undefined = exchanges[index]
  const step = (delta: number) => {
    const next = index + delta
    if (next < 0 || next >= count) return
    store.setView(sessionId, next === count - 1 ? null : next)
  }
  const onClear = () => {
    // Failures surface as a toast; the dialog closes either way.
    return store.clear(sessionId).catch((err: unknown) => {
      useToastStore.getState().push(failureToast("Couldn't delete side questions", err))
    })
  }
  const onStop = () => {
    if (!current) return
    if (current.live) void store.stop(sessionId)
    else if (current.id) void store.stopStored(sessionId, current.id)
  }

  const panel = (
    <section
      aria-label="Side questions"
      data-swipe-ignore
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          store.dismiss(sessionId)
        } else if (e.key === 'ArrowLeft' && e.shiftKey) {
          step(-1)
        } else if (e.key === 'ArrowRight' && e.shiftKey) {
          step(1)
        }
      }}
      // Rises out of the composer it sits on (DESIGN.md → Motion: ``base``).
      className={isPhone
        ? 'flex flex-col text-sm'
        : 'pointer-events-auto mb-2 flex flex-col overflow-hidden rounded-surface border border-(--color-border-subtle) bg-(--bg-card) text-xs shadow-(--shadow-depth) animate-in fade-in-0 slide-in-from-bottom-1 animation-duration-(--motion-base) ease-(--ease-out)'}
    >
      <header className="flex h-8 shrink-0 items-center gap-0.5 pl-2.5 pr-1">
        {/* A phone's sheet names it under its handle. */}
        {!isPhone && <span className="text-(--color-text)">{COPY.title}</span>}
        <span className="ml-1.5 hidden truncate text-(--color-text-muted) sm:inline">{COPY.note}</span>
        <span className="flex-1" />
        {count > 1 && (
          <>
            {/* The tooltip names the key, so the label goes in it, not the plain one. */}
            <Tooltip>
              <TooltipTrigger render={<IconButton size="xs" tip="none" label="Earlier side question" disabled={index <= 0} onClick={() => step(-1)}><ChevronLeft aria-hidden="true" /></IconButton>} />
              <TooltipContent>{`Earlier (${formatChord({ key: 'ArrowLeft', shift: true }, os)})`}</TooltipContent>
            </Tooltip>
            <span className="px-0.5 tabular-nums text-(--color-text-muted)" aria-live="polite">
              {index + 1}/{count}
            </span>
            <Tooltip>
              <TooltipTrigger render={<IconButton size="xs" tip="none" label="Later side question" disabled={index >= count - 1} onClick={() => step(1)}><ChevronRight aria-hidden="true" /></IconButton>} />
              <TooltipContent>{`Later (${formatChord({ key: 'ArrowRight', shift: true }, os)})`}</TooltipContent>
            </Tooltip>
          </>
        )}
        <CopyButton label="Copy response" size="toolbar" text={current?.answer ?? ''} disabled={!current?.answer} />
        {isPhone ? (
          // One action needs no ⋯, and the sheet closes by a pull or a tap outside: no ×.
          <Button size="xs" variant="quiet" className="text-(--color-error)!" disabled={count === 0} onClick={() => setConfirmClear(true)}>
            Delete
          </Button>
        ) : (
          <>
            <SideQuestionsMenu size="icon-xs" count={count} onDelete={() => setConfirmClear(true)} />
            <CloseButton size="icon-xs" label="Close side questions" onClick={() => store.dismiss(sessionId)} />
          </>
        )}
      </header>
      <div className={cn('min-h-0 scroll-y overscroll-contain touch-pan-y px-3 py-2', !isPhone && 'max-h-[calc(var(--app-vh,100vh)*0.4)]')}>
        {current ? (
          <ExchangeView exchange={current} sessionId={sessionId} workspace={workspace} />
        ) : btw.isLoading ? (
          <DockLinesSkeleton label="Loading side questions" lines={3} className="oa-fade-in-late py-1" />
        ) : (
          <EmptyState compact icon={MessageCircleQuestion} title={COPY.emptyTitle} body={COPY.emptyBody} className="py-1" />
        )}
      </div>
      {current?.status === 'streaming' && (
        <footer className="flex shrink-0 justify-end px-1.5 py-1">
          <Button size="xs" variant="quiet" onClick={onStop}>Stop</Button>
        </footer>
      )}
    </section>
  )

  return (
    <>
    {pill}
    {isPhone ? (
      <BottomSheet open onClose={() => store.dismiss(sessionId)} label="Side questions" title={COPY.title} detents={['medium', 'large']}>
        <div data-btw-sheet="">{panel}</div>
      </BottomSheet>
    ) : panel}
    <ConfirmDialog
      open={confirmClear}
      onOpenChange={setConfirmClear}
      title={COPY.confirmTitle}
      description={COPY.confirmBody}
      confirmLabel={COPY.confirmLabel}
      onConfirm={onClear}
    />
    </>
  )
}
