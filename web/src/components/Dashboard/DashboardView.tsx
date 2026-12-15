/**
 * The Dashboard (/dashboard, desktop and tablet; a phone has none): every
 * session at work across every workspace, in the main area where the chat
 * is, so what runs is seen without opening sessions one by one. Sessions
 * point to the repository + branch they work on; one line of counts under
 * the diagram is its legend. The diagram moves as a whole (`usePan`: drag
 * empty space, scroll or the trackpad; Fit brings it back); below 720px of
 * main area it is a scrolling list of cards instead. Loaded on first use
 * (`lazySurface`).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type HTMLAttributes, type KeyboardEvent, type ReactNode } from 'react'
import { LayoutDashboard, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Skeleton } from '@/components/ui/skeleton'
import { dispatchAppEvent, APP_EVENTS } from '@/lib/app-events'
import { cn } from '@/lib/utils'
import { useDashboardCanvasStore, type DashboardCanvasView } from '@/stores/useDashboardCanvasStore'
import { useDashboardActions } from './actions'
import { DashboardCards } from './DashboardCards'
import { DashboardGraph } from './DashboardGraph'
import { nodeLabel, type DashboardRepository } from './model'
import { StatusRing } from './StatusRing'
import { useDashboardData } from './useDashboardData'
import { DashboardSwitch } from './DashboardSwitch'
import { usePan } from './usePan'

/** Under this main-area width the diagram gives way to cards. */
export const DIAGRAM_MIN_WIDTH = 720
const PAD_X = 52

type Filter = { kind: 'node'; key: string } | { kind: 'repository'; path: string } | null

function applyFilter(repositories: DashboardRepository[], filter: Filter): DashboardRepository[] {
  if (!filter) return repositories
  if (filter.kind === 'repository') return repositories.filter((r) => r.path === filter.path)
  return repositories.map((r) => ({ ...r, nodes: r.nodes.filter((n) => n.key === filter.key) })).filter((r) => r.nodes.length > 0)
}

export function DashboardView({ lead, dragHandlers, selectable = false, lastSession = null, canvasReady = false, canvasOpen = false, onOpenCanvas, onCloseCanvas }: {
  /** The chat header's lead (the traffic lights' room, the sidebar buttons when it is hidden). */
  lead?: ReactNode
  dragHandlers?: HTMLAttributes<HTMLElement>
  selectable?: boolean
  /** The session the switch and ⌘E go back to; null before one was opened. */
  lastSession?: { id: string; title: string } | null
  /** The chat under the Dashboard (`lastSession`) knows its workspace, so its canvas can open. */
  canvasReady?: boolean
  /** Its canvas (Plan, Changes) is open beside the Dashboard; that card stays marked. */
  canvasOpen?: boolean
  /** Opens that chat's canvas on a view. */
  onOpenCanvas?: (view: DashboardCanvasView) => void
  onCloseCanvas?: () => void
}) {
  const [peekId, setPeekId] = useState<string | null>(null)
  const { model, loading, now } = useDashboardData({ pollTail: peekId !== null })
  const actions = useDashboardActions()
  const [filter, setFilter] = useState<Filter>(null)
  const shown = useMemo(() => applyFilter(model.repositories, filter), [model.repositories, filter])
  const scrollRef = useRef<HTMLDivElement>(null)
  const planeRef = useRef<HTMLDivElement>(null)
  const shownSessionId = canvasReady ? lastSession?.id ?? null : null
  const canvasSessionId = canvasOpen ? shownSessionId : null
  // A card asked for a session's Plan or Changes (actions.ts): once the chat
  // under the Dashboard holds that session, open the view there.
  const canvasRequest = useDashboardCanvasStore((s) => s.request)
  useEffect(() => {
    if (!canvasRequest || canvasRequest.sessionId !== shownSessionId || !onOpenCanvas) return
    useDashboardCanvasStore.setState({ request: null })
    onOpenCanvas(canvasRequest.view)
  }, [canvasRequest, onOpenCanvas, shownSessionId])
  // Leaving the Dashboard drops a request it did not get to serve.
  useEffect(() => () => useDashboardCanvasStore.setState({ request: null }), [])
  // Escape closes the canvas open beside the Dashboard, from the Dashboard,
  // the canvas or nowhere in particular; a field, a shell or a menu keeps the
  // key (they stop it).
  useEffect(() => {
    if (!canvasSessionId || !onCloseCanvas) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target as Element
      if (event.key !== 'Escape' || event.defaultPrevented || (target !== document.body && !target.closest('[data-review-dock], [data-dashboard]')) || target.closest('.xterm, input, textarea, [contenteditable="true"]')) return
      event.preventDefault()
      onCloseCanvas()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [canvasSessionId, onCloseCanvas])
  // The canvas closed and left focus nowhere: hand it to the card it showed.
  const shownCanvas = useRef(canvasSessionId)
  useEffect(() => {
    const closed = shownCanvas.current
    shownCanvas.current = canvasSessionId
    if (!closed || canvasSessionId) return
    const frame = requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return
      scrollRef.current?.querySelector<HTMLElement>(`[data-dashboard-session="${CSS.escape(closed)}"] [data-dashboard-card]`)?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [canvasSessionId])
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = () => setWidth(el.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const filterLabel = filter?.kind === 'repository'
    ? model.repositories.find((r) => r.path === filter.path)?.name
    : filter?.kind === 'node'
      ? (() => {
          const node = model.repositories.flatMap((r) => r.nodes).find((n) => n.key === filter.key)
          return node ? `${node.repositoryName} · ${nodeLabel(node)}` : undefined
        })()
      : undefined
  const empty = !loading && model.repositories.length === 0
  const narrow = width > 0 && width < DIAGRAM_MIN_WIDTH
  const diagram = !loading && !empty && width > 0 && !narrow
  const pan = usePan(scrollRef, planeRef, diagram)
  // The selected branch pill (BranchPill); one filtered out is no selection.
  const [selected, setSelected] = useState<string | null>(null)
  const selectedKey = selected && shown.some((r) => r.nodes.some((n) => n.key === selected)) ? selected : null
  // The press that ended was a pan: its click is not a click on the ground.
  const panned = useRef(false)
  const graphProps = {
    repositories: shown,
    now,
    peekId,
    onPeek: setPeekId,
    filter: filter?.kind === 'node' ? filter.key : null,
    onFilter: (key: string | null) => setFilter(key ? { kind: 'node', key } : null),
    onFilterRepository: (path: string) => setFilter({ kind: 'repository', path }),
    actions,
    canvasSessionId,
    selected: selectedKey,
    onSelect: setSelected,
  }
  return (
    <div
      data-dashboard=""
      className="flex min-h-0 flex-1 flex-col"
      // Escape clears a selected branch first (then the canvas, then nothing).
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !selectedKey) return
        event.preventDefault()
        setSelected(null)
      }}
    >
      <header {...dragHandlers} className={cn('flex h-(--spacing-app-header) shrink-0 items-stretch overflow-hidden', selectable && 'select-none')}>
        {lead}
        <div className={cn('flex min-w-0 flex-1 items-center gap-2 pr-3', lead ? 'pl-3' : 'pl-4')}>
          <h1 className="text-xs font-semibold text-(--color-text)">Dashboard</h1>
          <span className="truncate text-xs text-(--color-text-muted)">across every workspace</span>
          {filterLabel && (
            <Button size="xs" variant="secondary" className="ml-auto max-w-[40%]" onClick={() => setFilter(null)} aria-label={`Show everything (now only ${filterLabel})`}>
              <span className="truncate">Only {filterLabel}</span>
              <X aria-hidden="true" className="size-3" />
            </Button>
          )}
          <span className={cn('flex min-w-0 justify-end', !filterLabel && 'ml-auto')}>
            <DashboardSwitch view="dashboard" session={lastSession} />
          </span>
        </div>
      </header>
      <div
        ref={scrollRef}
        data-dashboard-ground={diagram ? '' : undefined}
        className={cn(
          'relative min-h-0 flex-1',
          // The ground moves the diagram: a hand over it, a closed hand while it drags.
          diagram ? 'cursor-grab touch-none overflow-hidden select-none data-panning:cursor-grabbing' : 'overflow-y-auto overflow-x-hidden',
        )}
        style={{ backgroundImage: 'radial-gradient(circle, color-mix(in srgb, var(--color-text-muted) 22%, transparent) 1px, transparent 1.2px)', backgroundSize: '16px 16px' }}
        onKeyDown={moveBetweenCards}
        // Keyboard focus brings its card into view; a press must not move what it presses.
        onFocus={diagram ? (event: FocusEvent<HTMLElement>) => { if (event.target !== event.currentTarget && event.target.matches(':focus-visible')) pan.show(event.target) } : undefined}
        onPointerDown={pan.onPointerDown}
        onPointerMove={pan.onPointerMove}
        onPointerUp={(event) => { panned.current = pan.end(event) }}
        // A click on empty space clears the selected branch.
        onClick={(event) => {
          if (panned.current) panned.current = false
          else if (!(event.target as Element).closest('button, a, [role="menu"], [data-dashboard-peek]')) setSelected(null)
        }}
        onPointerCancel={pan.end}
      >
        <div ref={planeRef} data-dashboard-plane="" className={cn('pb-10 pt-4', narrow ? 'px-4' : 'w-max px-6.5')}>
          {loading ? (
            <div className="flex flex-col gap-2" aria-label="Loading the Dashboard">
              {[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-72 rounded-xl" />)}
            </div>
          ) : empty ? (
            <EmptyState
              icon={LayoutDashboard}
              title="Nothing running"
              body="Sessions show here while they work, wait on a command or need you."
              action={<Button size="sm" variant="primary" onClick={() => dispatchAppEvent(APP_EVENTS.newSession)}>New session</Button>}
            />
          ) : narrow ? (
            <DashboardCards {...graphProps} />
          ) : width > 0 ? (
            <DashboardGraph {...graphProps} width={Math.max(DIAGRAM_MIN_WIDTH, width) - PAD_X} />
          ) : null}
        </div>
      </div>
      {!loading && !empty && (
        <footer className={cn('flex min-h-9 shrink-0 items-center gap-3 border-t border-(--color-border-subtle) py-1.5', narrow ? 'px-4' : 'px-6.5')}>
          <p data-dashboard-counts="" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 text-meta text-(--color-text-muted)">
            <span className="inline-flex items-center gap-1.5"><StatusRing state="working" size="sm" /><b className="font-semibold text-(--color-text)">{model.counts.working}</b> working</span>
            <span className="inline-flex items-center gap-1.5"><StatusRing state="needs_input" size="sm" /><b className="font-semibold text-(--color-text)">{model.counts.needs_input}</b> {model.counts.needs_input === 1 ? 'needs' : 'need'} you</span>
            <span className="inline-flex items-center gap-1.5"><StatusRing state="waiting" size="sm" /><b className="font-semibold text-(--color-text)">{model.counts.waiting}</b> waiting on a command or agents</span>
          </p>
          {diagram && <Button size="xs" variant="quiet" onClick={pan.fit} title="Move the diagram back into view">Fit</Button>}
        </footer>
      )}
    </div>
  )
}

/** ↑/↓ move between session cards, in the order they are drawn. */
function moveBetweenCards(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const target = event.target as HTMLElement
  if (!target.matches('[data-dashboard-card]')) return
  const cards = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-dashboard-card]')]
  const next = cards[cards.indexOf(target) + (event.key === 'ArrowDown' ? 1 : -1)]
  if (!next) return
  event.preventDefault()
  next.focus()
}
