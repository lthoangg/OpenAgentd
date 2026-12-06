/**
 * Settings → Web search: where the agent's `web_search` tool gets results —
 * the free search, Exa or Firecrawl with the user's key, or a model
 * provider's built-in search — and whether a failing source falls back to
 * the free search. Each change saves at once; keys go in and never come
 * back out (only their last four characters).
 */
import { useId, useMemo, useState, type FormEvent } from 'react'

import type { WebSearchService, WebSearchSettings, WebSearchSource, WebSearchTestResult } from '@/api/client'
import { testWebSearch } from '@/api/client'
import { ModelCombobox } from '@/components/settings/ModelCombobox'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Switch } from '@/components/ui/switch'
import {
  useRegistryQuery,
  useSaveWebSearchKeyMutation,
  useUpdateWebSearchSettingsMutation,
  useWebSearchSettingsQuery,
} from '@/queries'
import { useToastStore } from '@/stores/useToastStore'
import { errorMessage } from '@/utils/errors'

const SOURCE_OPTIONS = [
  { value: 'free', label: 'Free' },
  { value: 'exa', label: 'Exa' },
  { value: 'firecrawl', label: 'Firecrawl' },
  { value: 'model', label: 'Your model' },
] as const

const SOURCE_TEXT: Record<WebSearchSource, string> = {
  free: "DuckDuckGo, then Exa's free tier. No key, but shared limits: searches can be slowed or blocked.",
  exa: 'Search built for AI agents, with relevant snippets. Uses your Exa account and its limits.',
  firecrawl: 'Web search with page descriptions. Uses your Firecrawl account and its limits.',
  model: 'OpenAI, Anthropic or Gemini search the web for the agent, whatever model the agent itself uses. Each search is billed to that provider.',
}

const SERVICES: Record<WebSearchService, { label: string; env: string; site: string; url: string; placeholder: string }> = {
  exa: { label: 'Exa', env: 'EXA_API_KEY', site: 'dashboard.exa.ai', url: 'https://dashboard.exa.ai/api-keys', placeholder: 'Paste your Exa API key' },
  firecrawl: { label: 'Firecrawl', env: 'FIRECRAWL_API_KEY', site: 'firecrawl.dev', url: 'https://www.firecrawl.dev/app/api-keys', placeholder: 'fc-…' },
}

/** What a test search found, or why it failed. */
function TestOutcome({ result }: { result: WebSearchTestResult | null }) {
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

function useTest() {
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

function KeySection({ service, settings }: { service: WebSearchService; settings: WebSearchSettings }) {
  const meta = SERVICES[service]
  const key = settings.keys[service]
  const inputId = useId()
  const [draft, setDraft] = useState('')
  const save = useSaveWebSearchKeyMutation()
  const test = useTest()
  const push = useToastStore((s) => s.push)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const value = draft.trim()
    if (!value) return
    try {
      await save.mutateAsync({ service, apiKey: value })
      setDraft('')
      push({ tone: 'success', title: `${meta.label} key saved` })
    } catch (err) {
      push({ tone: 'error', title: `Couldn't save the ${meta.label} key`, description: errorMessage(err) })
    }
  }
  const remove = async () => {
    try {
      await save.mutateAsync({ service, apiKey: '' })
      test.reset()
      push({ tone: 'success', title: `${meta.label} key removed` })
    } catch (err) {
      push({ tone: 'error', title: `Couldn't remove the ${meta.label} key`, description: errorMessage(err) })
    }
  }
  const canTest = !!draft.trim() || key.saved

  const hint = key.env_pinned
    ? `${meta.env} is set in the server's environment, so it is used instead of a saved key.`
    : key.saved
      ? `Saved key ${key.hint ?? ''}. Paste a new one to replace it.`
      : null

  return (
    <PanelSection title={`${meta.label} API key`} flush>
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-2 px-3 py-3 md:px-4">
        <Field label={`${meta.label} API key`} htmlFor={inputId} hint={hint}>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id={inputId}
              type="password"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value)
                test.reset()
              }}
              placeholder={key.saved ? `Saved (${key.hint ?? '••••'})` : meta.placeholder}
              autoComplete="off"
              spellCheck={false}
              className="h-9 min-w-0 flex-1 basis-48 font-mono text-xs"
            />
            <Button type="submit" size="sm" variant="primary" className="min-h-9 md:min-h-0" disabled={save.isPending || !draft.trim()}>
              Save
            </Button>
            <Button
              type="button"
              size="sm"
              className="min-h-9 md:min-h-0"
              disabled={test.running || !canTest}
              onClick={() => void test.run({ source: service, api_key: draft.trim() || undefined })}
            >
              {test.running ? 'Testing…' : 'Test'}
            </Button>
          </div>
        </Field>
        <TestOutcome result={test.result} />
        <p className="text-meta text-(--color-text-subtle)">
          Get a key at{' '}
          <a href={meta.url} target="_blank" rel="noreferrer" className="underline underline-offset-2">
            {meta.site}
          </a>
          . Kept with your other keys on this computer.
        </p>
        {key.saved && !key.env_pinned && (
          <div>
            <Button type="button" size="xs" variant="subtle" disabled={save.isPending} onClick={() => void remove()}>
              Remove key
            </Button>
          </div>
        )}
      </form>
    </PanelSection>
  )
}

function ModelSection({ settings, onChoose, saving }: { settings: WebSearchSettings; onChoose: (model: string) => void; saving: boolean }) {
  const registry = useRegistryQuery()
  const providers = useMemo(() => new Set(settings.model_providers.map((p) => p.id)), [settings.model_providers])
  const options = useMemo(
    () => (registry.data?.models ?? []).filter((m) => providers.has(m.provider) && !m.output_image && !m.output_video),
    [registry.data?.models, providers],
  )
  const [model, setModel] = useState(settings.model)
  const test = useTest()
  const valid = options.some((m) => m.id === model)
  const labels = settings.model_providers.map((p) => p.label)
  const names = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} or ${labels.at(-1)}` : labels.join('')

  return (
    <PanelSection title="Model that searches" flush>
      <PanelRow
        label="Model"
        stack
        description={
          options.length
            ? `Models you added from ${names}. A small, fast one is enough.`
            : `Add a key for ${names} in Settings → Models to use its built-in search.`
        }
      >
        <div className="flex w-full flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 basis-56">
            <ModelCombobox
              value={model}
              onChange={(value) => {
                setModel(value)
                test.reset()
                if (options.some((m) => m.id === value) && value !== settings.model) onChoose(value)
              }}
              options={options}
              ariaLabel="Model that searches"
              placeholder="Choose a model"
              disabled={saving}
            />
          </div>
          <Button size="sm" className="min-h-9 md:min-h-0" disabled={test.running || !valid} onClick={() => void test.run({ source: 'model', model })}>
            {test.running ? 'Testing…' : 'Test'}
          </Button>
        </div>
        <TestOutcome result={test.result} />
      </PanelRow>
    </PanelSection>
  )
}

export function WebSearchSettingsPage() {
  const { data, isLoading, error } = useWebSearchSettingsQuery()
  const update = useUpdateWebSearchSettingsMutation()
  const push = useToastStore((s) => s.push)
  // Model search is saved once a model is chosen; until then the choice is shown only here.
  const [picked, setPicked] = useState<WebSearchSource | null>(null)
  const source = picked ?? data?.source ?? 'free'

  const save = async (body: Parameters<typeof update.mutateAsync>[0]) => {
    try {
      await update.mutateAsync(body)
      setPicked(null)
    } catch (err) {
      push({ tone: 'error', title: "Couldn't save web search settings", description: errorMessage(err) })
    }
  }
  const choose = (next: WebSearchSource) => {
    if (next === 'model' && !data?.model) {
      setPicked('model')
      return
    }
    void save({ source: next })
  }
  const keyMissing = data && (source === 'exa' || source === 'firecrawl') && !data.keys[source].saved

  return (
    <SettingsPage
      title="Web search"
      loading={isLoading}
      error={error}
      description="Where web search gets its results, for every agent."
    >
      {data && (
        <>
          <PanelSection title="Search source" flush>
            <PanelRow label="Search with" stack description={SOURCE_TEXT[source]}>
              <SegmentedControl label="Search with" options={SOURCE_OPTIONS} value={source} disabled={update.isPending} onChange={choose} />
            </PanelRow>
            {keyMissing && (
              <PanelRow
                label="No key saved yet"
                description={data.fallback ? 'Searches use the free search until you save a key.' : 'Searches fail until you save a key.'}
              />
            )}
            {picked === 'model' && <PanelRow label="Choose a model" description="Model search starts once you choose the model that searches." />}
          </PanelSection>

          {(source === 'exa' || source === 'firecrawl') && <KeySection key={source} service={source} settings={data} />}
          {source === 'model' && <ModelSection settings={data} saving={update.isPending} onChoose={(model) => void save({ source: 'model', model })} />}

          {source !== 'free' && (
            <PanelSection title="When search fails" flush>
              <PanelRow
                label="Fall back to free search"
                htmlFor="web-search-fallback"
                description="When the source fails or its quota runs out. The agent is told when this happens."
              >
                <Switch
                  id="web-search-fallback"
                  checked={data.fallback}
                  disabled={update.isPending}
                  onCheckedChange={(checked) => void save({ fallback: checked })}
                />
              </PanelRow>
            </PanelSection>
          )}
        </>
      )}
    </SettingsPage>
  )
}
