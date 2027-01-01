/**
 * SideQuestionsTabView — the session's `/btw` side questions as a review-dock
 * tab: every question and answer in one list, oldest first, with Copy and
 * Stop on each and a Clear for the whole thread that asks first (the shared
 * ConfirmDialog: it cannot be undone). Like the panel above the composer it
 * replaces on desktop, nothing here enters the chat.
 *
 * The list is read only while the dock is open (``active``); the answer
 * streaming in this tab comes from ``useBtwStore`` through
 * ``useSideQuestions``.
 */
import { failureToast } from '@/lib/failure-toast'
import { useEffect, useRef, useState } from 'react'
import { MessageCircleQuestion } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { CopyButton } from '@/components/ui/copy-button'
import { EmptyState } from '@/components/ui/empty-state'
import { CanvasToolbar } from '@/components/ui/toolbar'
import { ExchangeView, SideQuestionsMenu, SIDE_QUESTIONS_COPY as COPY } from '@/components/BtwExchangeView'
import { useSideQuestions, type BtwExchange } from '@/queries/useSideQuestionsQuery'
import { revealAtStart } from '@/lib/reveal-tab'
import { useBtwStore } from '@/stores/useBtwStore'
import { useToastStore } from '@/stores/useToastStore'
import { DockLinesSkeleton } from './DockSkeleton'

export interface SideQuestionsTabViewProps {
  sessionId: string | null
  workspace: string
  /** The dock is open: read the stored side questions. */
  active: boolean
}

export function SideQuestionsTabView({ sessionId, workspace, active }: SideQuestionsTabViewProps) {
  const btw = useSideQuestions(sessionId, { countEnabled: false, listEnabled: active })
  const { exchanges } = btw
  const [confirmClear, setConfirmClear] = useState(false)
  const newestRef = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const newestKey = exchanges.at(-1)?.key
  const newestQuestion = exchanges.at(-1)?.question

  // A new question (or the tab opening) brings the newest exchange into view;
  // its answer then streams in below the question. The list scrolls itself:
  // ``scrollIntoView`` would also scroll ``<body>`` while a phone's closed
  // panel is parked beside the screen.
  useEffect(() => {
    if (newestKey === undefined) return
    revealAtStart(newestRef.current, listRef.current)
  }, [newestKey, newestQuestion])

  if (!sessionId) {
    return <EmptyState icon={MessageCircleQuestion} title="No session yet" body="Start a conversation, then ask a side question with /btw." />
  }
  const store = useBtwStore.getState()

  const onClear = () => {
    // Failures surface as a toast; the dialog closes either way.
    return store.clear(sessionId).catch((err: unknown) => {
      useToastStore.getState().push(failureToast("Couldn't delete side questions", err))
    })
  }
  const onStop = (exchange: BtwExchange) => {
    if (exchange.live) void store.stop(sessionId)
    else if (exchange.id) void store.stopStored(sessionId, exchange.id)
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <CanvasToolbar
        title={COPY.title}
        meta={<span className="truncate text-meta text-(--color-text-muted)">{COPY.note}</span>}
        actions={<SideQuestionsMenu count={exchanges.length} onDelete={() => setConfirmClear(true)} />}
      />
      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title={COPY.confirmTitle}
        description={COPY.confirmBody}
        confirmLabel={COPY.confirmLabel}
        onConfirm={onClear}
      />
      {exchanges.length === 0 ? (
        btw.isLoading ? (
          <DockLinesSkeleton label="Loading side questions" className="px-4 py-4" />
        ) : (
          <EmptyState icon={MessageCircleQuestion} title={COPY.emptyTitle} body={COPY.emptyBody} />
        )
      ) : (
        <div ref={listRef} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain touch-pan-y">
          {/* `oa-reading` (index.css): a maximized dock widens tables, code
              and diagrams while each exchange keeps the prose measure. */}
          <ol className="oa-reading mx-auto flex max-w-reading flex-col divide-y divide-(--color-border-subtle) text-xs">
            {exchanges.map((exchange, i) => (
              <li key={exchange.key} className="oa-reading-measure w-full">
                <article
                  ref={i === exchanges.length - 1 ? newestRef : undefined}
                  aria-label={exchange.question}
                  className="flex flex-col gap-1 px-4 py-3"
                >
                  <ExchangeView exchange={exchange} sessionId={sessionId} workspace={workspace} />
                  <div className="flex justify-end gap-0.5">
                    {exchange.status === 'streaming' && (
                      <Button size="xs" variant="quiet" onClick={() => onStop(exchange)}>Stop</Button>
                    )}
                    <CopyButton label="Copy response" size="toolbar" text={exchange.answer} disabled={!exchange.answer} />
                  </div>
                </article>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  )
}
