/**
 * The ordered list of web search sources: drag a row by its handle (mouse or
 * finger, or the keyboard on the handle) to change the order, switch a row
 * off to skip it, and test any row. Turned-off rows sit below, unnumbered.
 * A provider row needs the model that searches before it can be on.
 */
import { GripVertical } from 'lucide-react'
import { useMemo, useState } from 'react'

import type { WebSearchSettings, WebSearchSource, WebSearchTestResult } from '@/api/client'
import { testWebSearch } from '@/api/client'
import { ModelCombobox } from '@/components/settings/ModelCombobox'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { useRegistryQuery } from '@/queries'
import { errorMessage } from '@/utils/errors'
import { useDragOrder } from './useDragOrder'

/** What a test search found, or why it failed. */
export function TestOutcome({ result }: { result: WebSearchTestResult | null }) {
  if (!result) return null
  if (!result.ok) {
    return <p role="status" className="text-meta text-(--color-error)">✕ {result.error}</p>
  }
  const seconds = (result.latency_ms / 1000).toFixed(1)
  const found = result.count === 0 && result.answer ? 'an answer, no sources' : `${result.count} ${result.count === 1 ? 'result' : 'results'}`
  return (
    <p role="status" className="text-meta text-(--accent-green-text)">
      ✓ Works — {found} in {seconds} s
    </p>
  )
}

export function useTest() {
  const [result, setResult] = useState<WebSearchTestResult | null>(null)
  const [running, setRunning] = useState(false)
  const run = async (body: Parameters<typeof testWebSearch>[0]) => {
    setRunning(true)
    setResult(null)
    try {
      setResult(await testWebSearch(body))
    } catch (err) {
      setResult({ ok: false, count: 0, latency_ms: 0, error: errorMessage(err), results: [] })
    } finally {
      setRunning(false)
    }
  }
  return { result, running, run, reset: () => setResult(null) }
}

function describe(s: WebSearchSource): string {
  if (s.kind === 'free') return "DuckDuckGo, then Exa's free tier · shared limits, can be slowed or blocked"
  if (s.kind === 'key') {
    const what = s.id === 'exa' ? 'search built for AI agents' : 'web search with page descriptions'
    return `Key ${s.key?.hint ?? ''} · ${what}`
  }
  const billing = s.id === 'codex' ? "uses your ChatGPT plan's limits" : `billed by ${s.provider_label ?? 'the provider'}`
  return s.model ? `${s.model} · ${billing}` : `Choose the model that searches · ${billing}`
}

function coolingText(c: NonNullable<WebSearchSource['cooling']>): string {
  if (c.retry_in_s == null) return 'Key rejected · skipped until it changes'
  return `Skipped for ${Math.max(1, Math.ceil(c.retry_in_s / 60))} min`
}

type RowProps = {
  source: WebSearchSource
  rank: number | null
  canTurnOff: boolean
  saving: boolean
  dragging: boolean
  rowRef?: (el: HTMLElement | null) => void
  handle?: ReturnType<ReturnType<typeof useDragOrder>['handleProps']>
  onToggle: (on: boolean) => void
  onModel: (model: string) => void
  modelOpen: boolean
  setModelOpen: (open: boolean) => void
}

function SourceRow({ source, rank, canTurnOff, saving, dragging, rowRef, handle, onToggle, onModel, modelOpen, setModelOpen }: RowProps) {
  const test = useTest()
  const registry = useRegistryQuery()
  const options = useMemo(
    () => (registry.data?.models ?? []).filter((m) => m.provider === source.id && !m.output_image && !m.output_video),
    [registry.data?.models, source.id],
  )
  const [model, setModel] = useState(source.model ? `${source.id}:${source.model}` : '')
  const on = source.enabled

  return (
    <li
      ref={rowRef}
      data-source={source.id}
      className={cn(
        'flex flex-col gap-2 border-t border-(--color-border-subtle) px-3 py-2.5 first:border-t-0 md:px-4',
        dragging && 'relative z-10 rounded-md bg-(--color-surface) shadow-(--shadow-depth) ring-1 ring-(--color-border)',
      )}
    >
      <div className="flex items-center gap-2">
        {handle ? (
          <button
            type="button"
            {...handle}
            aria-label={`Drag to reorder ${source.label}`}
            aria-pressed={dragging}
            className="-ml-1 flex size-9 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-(--color-text-subtle) select-none hover:bg-(--bg-key) focus-visible:outline-2 focus-visible:outline-(--color-accent) active:cursor-grabbing md:size-7"
          >
            <GripVertical aria-hidden className="size-4" />
          </button>
        ) : (
          <span aria-hidden className="-ml-1 size-9 shrink-0 md:size-7" />
        )}
        <span aria-hidden className="w-4 shrink-0 text-center text-meta text-(--color-text-subtle) tabular-nums">
          {rank ?? '–'}
        </span>
        <div className={cn('min-w-0 flex-1', !on && 'opacity-60')}>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-medium text-(--color-text)">{source.label}</span>
            {source.cooling && on && <Chip tone="warning">{coolingText(source.cooling)}</Chip>}
          </div>
          <p className="truncate text-meta text-(--color-text-muted)">{describe(source)}</p>
          {source.cooling && on && <p className="text-meta text-(--color-text-subtle)">{source.cooling.reason}</p>}
        </div>
        <Button
          type="button"
          size="xs"
          className="min-h-9 md:min-h-0"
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
      {source.kind === 'provider' && (modelOpen || (on && !source.model)) && (
        <div className="flex flex-col gap-1 pl-12">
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
          <p className="text-meta text-(--color-text-subtle)">
            {options.length ? 'A small, fast model is enough.' : `Add a ${source.provider_label ?? ''} model in Settings → Models first.`}
          </p>
        </div>
      )}
      {source.kind === 'provider' && source.model && !modelOpen && (
        <div className="pl-12">
          <Button type="button" size="xs" variant="subtle" onClick={() => setModelOpen(true)}>
            Change model
          </Button>
        </div>
      )}
      <div className="pl-12 empty:hidden">
        <TestOutcome result={test.result} />
      </div>
    </li>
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
  const drag = useDragOrder(enabledIds, (next) => void onSave({ order: next }), (id) => byId.get(id)?.label ?? id)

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
      handle={draggable && enabledIds.length > 1 ? drag.handleProps(s.id) : undefined}
      onToggle={(on) => toggle(s, on)}
      onModel={(m) => void chooseModel(s, m)}
      modelOpen={modelOpen === s.id}
      setModelOpen={(open) => setModelOpen(open ? s.id : null)}
    />
  )

  return (
    <>
      <ul aria-label="Search order" className="flex flex-col">
        {drag.order.map((id, i) => {
          const s = byId.get(id)
          return s ? rowFor(s, i + 1, true) : null
        })}
      </ul>
      {off.length > 0 && (
        <ul aria-label="Turned off" className="flex flex-col border-t border-(--color-border-subtle)">
          {off.map((s) => rowFor(s, null, false))}
        </ul>
      )}
      <span role="status" aria-live="assertive" className="sr-only">
        {drag.announcement}
      </span>
    </>
  )
}
