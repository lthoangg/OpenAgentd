/**
 * The ordered list of web search sources: drag a row by its handle (mouse or
 * finger, or the keyboard on the handle) to change the order, switch a row
 * off to skip it, and test any row. Turned-off rows sit below, unnumbered.
 * A provider row needs the model that searches before it can be on.
 */
import { GripVertical } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'

import type { WebSearchSettings, WebSearchSource, WebSearchTestResult } from '@/api/client'
import { testWebSearch } from '@/api/client'
import { ModelCombobox } from '@/components/settings/ModelCombobox'
import { SettingsPageLink } from '@/components/settings/SettingsPageLink'
import { Button } from '@/components/ui/button'
import { ErrorDetails } from '@/components/ui/error-details'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { useRegistryQuery } from '@/queries'
import { errorMessage } from '@/utils/errors'
import { formatDuration } from '@/utils/format'
import { searchTestMachine, TEST_IDLE, type SearchTestEvent } from './search-test-state'
import { useDragOrder } from './useDragOrder'

/** What a test search found, or why it failed. */
export function TestOutcome({ result }: { result: WebSearchTestResult | null }) {
  if (!result) return null
  if (!result.ok) {
    return (
      <div role="status">
        <p className="text-meta text-(--color-error)">The test search failed. Check the key, then test again.</p>
        <ErrorDetails of="the test search" error={result.error} />
      </div>
    )
  }
  const found = result.count === 0 && result.answer ? 'an answer, no sources' : `${result.count} ${result.count === 1 ? 'result' : 'results'}`
  return (
    <p role="status" className="text-meta text-(--accent-green-text)">
      ✓ Works: {found} in {formatDuration(result.latency_ms)}
    </p>
  )
}

export function useTest() {
  // One test at a time (search-test-state). A ref, so a second press in the
  // same frame finds it running; ``view`` mirrors it.
  const searchTest = useRef(TEST_IDLE)
  const [view, setView] = useState(TEST_IDLE)
  const move = (event: SearchTestEvent) => {
    searchTest.current = searchTestMachine.transition(searchTest.current, event)
    setView(searchTest.current)
  }
  const run = async (body: Parameters<typeof testWebSearch>[0]) => {
    if (!searchTestMachine.can(searchTest.current, { type: 'run' })) return
    move({ type: 'run' })
    let result: WebSearchTestResult
    try {
      result = await testWebSearch(body)
    } catch (err) {
      result = { ok: false, count: 0, latency_ms: 0, error: errorMessage(err), results: [] }
    }
    move({ type: 'finished', result })
  }
  return {
    result: view.kind === 'done' ? view.result : null,
    running: view.kind === 'running',
    run,
    reset: () => move({ type: 'reset' }),
  }
}

/** Providers whose search draws on a subscription plan rather than a bill. */
const PLAN_NAMES: Record<string, string> = { codex: 'ChatGPT', grok: 'Grok' }

function describe(s: WebSearchSource): string {
  if (s.kind === 'free') return "DuckDuckGo, then Exa's free tier. Shared limits, so it can be slow or blocked."
  if (s.kind === 'key') {
    const what = s.id === 'exa' ? 'search built for AI agents' : s.id === 'treg' ? 'one key routed across search providers' : 'web search with page descriptions'
    return `Key ${s.key?.hint ?? ''}, ${what}`
  }
  const plan = PLAN_NAMES[s.id]
  const billing = plan ? `Uses your ${plan} plan's limits.` : `Billed by ${s.provider_label ?? 'the provider'}.`
  return `${s.model ?? 'No model chosen'}. ${billing}`
}

function coolingText(c: NonNullable<WebSearchSource['cooling']>): string {
  if (c.retry_in_s == null) return 'Key rejected, skipped until it changes'
  return `Skipped for ${Math.max(1, Math.ceil(c.retry_in_s / 60))} min`
}

type RowProps = {
  source: WebSearchSource
  rank: number | null
  canTurnOff: boolean
  saving: boolean
  dragging: boolean
  rowRef?: (el: HTMLElement | null) => void
  /** Some row has a handle, so every row keeps its width. */
  gutter: boolean
  handle?: ReturnType<ReturnType<typeof useDragOrder>['handleProps']>
  onToggle: (on: boolean) => void
  onModel: (model: string) => void
  modelOpen: boolean
  setModelOpen: (open: boolean) => void
}

function SourceRow({ source, rank, canTurnOff, saving, dragging, rowRef, gutter, handle, onToggle, onModel, modelOpen, setModelOpen }: RowProps) {
  const test = useTest()
  const registry = useRegistryQuery()
  const options = useMemo(
    () => (registry.data?.models ?? []).filter((m) => m.provider === source.id && !m.output_image && !m.output_video),
    [registry.data?.models, source.id],
  )
  const [model, setModel] = useState(source.model ? `${source.id}:${source.model}` : '')
  const on = source.enabled
  const indent = gutter ? INDENT.handle : INDENT.bare

  return (
    <li
      ref={rowRef}
      data-source={source.id}
      data-dragging={dragging || undefined}
      className={cn(
        'group/row relative flex flex-col gap-2 border-t border-(--color-border-subtle) bg-(--bg-card) px-3 py-3 first:border-t-0 md:px-4',
        dragging && 'z-10 rounded-control border-transparent bg-(--bg-card) shadow-(--shadow-depth) ring-1 ring-(--color-border)',
      )}
    >
      <div className="flex items-center gap-2 md:gap-3">
        {handle ? (
          <button
            type="button"
            {...handle}
            aria-label={`Drag to reorder ${source.label}`}
            aria-pressed={dragging}
            title="Drag to reorder"
            className={cn(
              '-ml-2 flex size-9 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-(--color-text-muted) transition-colors select-none hover:bg-(--color-fill-hover) hover:text-(--color-text) active:cursor-grabbing md:size-8',
              dragging && 'bg-(--bg-key) text-(--color-text)',
            )}
          >
            <GripVertical aria-hidden className="size-4" />
          </button>
        ) : gutter && <span aria-hidden className="-ml-2 size-9 shrink-0 md:size-8" />}
        <RankBadge rank={rank} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn('text-xs', on ? 'text-(--color-text)' : 'text-(--color-text-muted)')}>{source.label}</span>
            {source.cooling && on && <span className="text-meta text-(--color-error)">{coolingText(source.cooling)}</span>}
          </div>
          {/* Wraps in full: cut short, a description had no way to be read. */}
          <p className="mt-0.5 text-meta leading-snug text-pretty text-(--color-text-muted)">{describe(source)}</p>
          {source.cooling && on && <p className="text-meta text-(--color-text-muted)">{source.cooling.reason}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2 md:gap-3">
          <Button
            type="button"
            variant="quiet"
            disabled={test.running || (source.kind === 'provider' && !source.model && !model)}
            onClick={() => void test.run({ source: source.id, model: source.kind === 'provider' && model ? model : undefined })}
          >
            {test.running ? 'Testing…' : 'Test'}
          </Button>
          <Switch
            aria-label={`Use ${source.label}`}
            checked={on}
            disabled={saving || (on && !canTurnOff)}
            onCheckedChange={onToggle}
          />
        </div>
      </div>
      {source.kind === 'provider' && (modelOpen || (on && !source.model)) && (
        <div className={cn('flex flex-col gap-1', indent)}>
          <ModelCombobox
            value={model}
            onChange={(value) => {
              setModel(value)
              test.reset()
              if (options.some((m) => m.id === value)) onModel(value)
            }}
            options={options}
            ariaLabel={`Model for ${source.label}`}
            placeholder="Choose the model that searches"
            disabled={saving}
          />
          <p className="text-meta text-(--color-text-muted)">
            {options.length ? 'A small, fast model is enough.' : <>Add a {source.provider_label ?? ''} model in <SettingsPageLink to="models" /> first.</>}
          </p>
        </div>
      )}
      {source.kind === 'provider' && source.model && !modelOpen && (
        <div className={cn('-mt-1', indent)}>
          <Button type="button" variant="quiet" className="-ml-3" onClick={() => setModelOpen(true)}>
            Change model
          </Button>
        </div>
      )}
      <div className={cn('empty:hidden', indent)}>
        <TestOutcome result={test.result} />
      </div>
    </li>
  )
}

/**
 * Lines extra content up with the label: the badge (20px) and its gap, and
 * the handle before them where the order can change.
 */
const INDENT = { handle: 'pl-16 md:pl-17', bare: 'pl-7 md:pl-8' }

/** The row's place in the order; the first is marked as the one tried first. */
function RankBadge({ rank }: { rank: number | null }) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded-full text-meta tabular-nums transition-colors',
        rank === 1
          ? 'bg-(--color-fill-selected) text-(--color-text)'
          : rank !== null && 'bg-(--bg-key) text-(--color-text-muted)',
      )}
    >
      {rank ?? ''}
    </span>
  )
}

export function SourceList({
  settings,
  saving,
  onSave,
}: {
  settings: WebSearchSettings
  saving: boolean
  onSave: (body: { order?: string[]; models?: Record<string, string> }) => Promise<boolean>
}) {
  const byId = useMemo(() => new Map(settings.sources.map((s) => [s.id, s])), [settings.sources])
  const enabledIds = settings.order.filter((id) => byId.has(id))
  const off = settings.sources.filter((s) => s.available && !s.enabled)
  const [modelOpen, setModelOpen] = useState<string | null>(null)
  const drag = useDragOrder(enabledIds, (next) => onSave({ order: next }), (id) => byId.get(id)?.label ?? id)

  const toggle = (s: WebSearchSource, on: boolean) => {
    if (!on) {
      void onSave({ order: enabledIds.filter((id) => id !== s.id) })
      return
    }
    if (s.kind === 'provider' && !s.model) {
      setModelOpen(s.id)
      return
    }
    void onSave({ order: [...enabledIds, s.id] })
  }
  const chooseModel = async (s: WebSearchSource, model: string) => {
    const bare = model.startsWith(`${s.id}:`) ? model.slice(s.id.length + 1) : model
    // Choosing a model for a row that is off turns it on.
    const body = s.enabled ? { models: { [s.id]: bare } } : { models: { [s.id]: bare }, order: [...enabledIds, s.id] }
    if (await onSave(body)) setModelOpen(null)
  }

  const rowFor = (s: WebSearchSource, rank: number | null, draggable: boolean) => (
    <SourceRow
      key={s.id}
      source={s}
      rank={rank}
      canTurnOff={enabledIds.length > 1}
      saving={saving}
      dragging={drag.dragging === s.id}
      rowRef={draggable ? drag.rowRef(s.id) : undefined}
      gutter={enabledIds.length > 1}
      handle={draggable && enabledIds.length > 1 ? drag.handleProps(s.id) : undefined}
      onToggle={(on) => toggle(s, on)}
      onModel={(m) => void chooseModel(s, m)}
      modelOpen={modelOpen === s.id}
      setModelOpen={(open) => setModelOpen(open ? s.id : null)}
    />
  )

  return (
    <>
      <ul aria-label="Search order" className={cn('relative flex flex-col', drag.dragging && 'select-none')}>
        {drag.order.map((id, i) => {
          const s = byId.get(id)
          return s ? rowFor(s, i + 1, true) : null
        })}
      </ul>
      {off.length > 0 && (
        <div>
          <p aria-hidden className="bg-(--bg-key) px-3 py-2 text-meta text-(--color-text-muted) md:px-4">Off</p>
          <ul aria-label="Turned off" className="flex flex-col border-t border-(--color-border-subtle)">
            {off.map((s) => rowFor(s, null, false))}
          </ul>
        </div>
      )}
      <span role="status" aria-live="assertive" className="sr-only">
        {drag.announcement}
      </span>
    </>
  )
}
