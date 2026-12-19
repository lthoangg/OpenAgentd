/**
 * Settings → Web search: the sources the agent's `web_search` tool tries,
 * top to bottom — the free search, Exa, Firecrawl or treg with the user's
 * key, and the built-in search of models the user connected (ChatGPT, Claude, …).
 * When one fails the next answers and the agent is told. Drag rows to
 * reorder; each change saves at once. Keys go in and never come back out
 * (only their last four characters); saving one adds its service.
 */
import { useId, useState, type FormEvent } from 'react'

import type { WebSearchService, WebSearchSettings } from '@/api/client'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { SettingsPageLink } from '@/components/settings/SettingsPageLink'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Field } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { useSaveWebSearchKeyMutation, useUpdateWebSearchSettingsMutation, useWebSearchSettingsQuery } from '@/queries'
import { useToastStore } from '@/stores/useToastStore'
import { failureToast } from '@/lib/failure-toast'
import { SourceList, TestOutcome, useTest } from './web-search/SourceList'

const SERVICES: Record<WebSearchService, { label: string; env: string; site: string; url: string; placeholder: string; note?: string }> = {
  exa: { label: 'Exa', env: 'EXA_API_KEY', site: 'dashboard.exa.ai', url: 'https://dashboard.exa.ai/api-keys', placeholder: 'Paste your Exa API key' },
  firecrawl: { label: 'Firecrawl', env: 'FIRECRAWL_API_KEY', site: 'firecrawl.dev', url: 'https://www.firecrawl.dev/app/api-keys', placeholder: 'fc-…' },
  treg: {
    label: 'treg',
    env: 'TREG_API_KEY',
    site: 'treg.to',
    url: 'https://treg.to/app',
    placeholder: 'Paste your treg API key',
    note: 'treg tries its providers in turn and bills each attempt, misses included. Every search here is capped at $0.25; treg\'s own default cap is $1.',
  },
}

/** The key rows, in the order the keys section shows them. */
const KEY_SERVICES: WebSearchService[] = ['exa', 'firecrawl', 'treg']

function KeyRow({ service, settings }: { service: WebSearchService; settings: WebSearchSettings }) {
  const meta = SERVICES[service]
  const key = settings.keys[service]
  const inputId = useId()
  const [draft, setDraft] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)
  const save = useSaveWebSearchKeyMutation()
  const test = useTest()
  const push = useToastStore((s) => s.push)
  // An older server may not know this service yet; its row is then left out.
  if (!key) return null

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const value = draft.trim()
    if (!value) return
    try {
      await save.mutateAsync({ service, apiKey: value })
      setDraft('')
      push({ tone: 'success', title: `${meta.label} key saved`, description: key.saved ? undefined : `${meta.label} is now in the search order.` })
    } catch (err) {
      push(failureToast(`Couldn't save the ${meta.label} key`, err))
    }
  }
  const remove = async () => {
    try {
      await save.mutateAsync({ service, apiKey: '' })
      test.reset()
      push({ tone: 'success', title: `${meta.label} key removed` })
    } catch (err) {
      push(failureToast(`Couldn't remove the ${meta.label} key`, err))
    }
  }
  const canTest = !!draft.trim() || key.saved
  const hint = key.env_pinned
    ? `${meta.env} is set in the server's environment, so it is used instead of a saved key.`
    : key.saved
      ? `Saved key ${key.hint ?? ''}. Paste a new one to replace it.`
      : null

  return (
    <form aria-label={`${meta.label} key`} onSubmit={(event) => void submit(event)} className="flex flex-col gap-2 border-t border-(--color-border-subtle) px-3 py-3 first:border-t-0 md:px-4">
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
          <Button type="submit" size="sm" variant="primary" disabled={save.isPending || !draft.trim()}>
            Save
          </Button>
          <Button
            type="button"
            size="sm"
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
      {meta.note && <p className="text-meta text-(--color-text-subtle)">{meta.note}</p>}
      {key.saved && !key.env_pinned && (
        <div>
          <Button type="button" size="sm" variant="danger" disabled={save.isPending} onClick={() => setConfirmRemove(true)}>
            Remove key…
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={`Remove the ${meta.label} key?`}
        description={`${meta.label} leaves the search order. You can paste a key again at any time.`}
        confirmLabel="Remove key"
        onConfirm={remove}
      />
    </form>
  )
}

/** "A, B or C". */
function names(list: string[]): string {
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} or ${list.at(-1)}` : list.join('')
}

export function WebSearchSettingsPage() {
  const { data, isLoading, error } = useWebSearchSettingsQuery()
  const update = useUpdateWebSearchSettingsMutation()
  const push = useToastStore((s) => s.push)

  const save = async (body: Parameters<typeof update.mutateAsync>[0]) => {
    try {
      await update.mutateAsync(body)
      return true
    } catch (err) {
      push(failureToast("Couldn't save web search settings", err))
      return false
    }
  }
  const onlyFree = data ? data.order.length === 1 && data.order[0] === 'free' && !data.sources.some((s) => s.available && s.id !== 'free') : false
  const unconnected = data ? data.sources.filter((s) => s.kind === 'provider' && !s.available).map((s) => s.provider_label ?? s.label) : []

  return (
    <SettingsPage
      title="Web search"
      loading={isLoading}
      error={error}
      description="Where web search gets its results, for every agent."
    >
      {data && (
        <>
          <PanelSection
            title="Search order"
            description={
              data.order.length > 1
                ? 'Tried top to bottom: when one fails, the next answers and the agent is told. Drag a row by its handle to reorder.'
                : 'Tried top to bottom: when one fails, the next answers and the agent is told.'
            }
            flush
          >
            <SourceList settings={data} saving={update.isPending} onSave={save} />
            {onlyFree && (
              <PanelRow
                label="Only the free search is set up"
                description="Add an Exa, Firecrawl or treg key below, or connect a model with built-in search, for a more reliable source and a fallback."
              />
            )}
          </PanelSection>

          <PanelSection title="Search API keys" flush>
            {KEY_SERVICES.filter((service) => service in data.keys).map((service) => (
              <KeyRow key={service} service={service} settings={data} />
            ))}
          </PanelSection>

          {(unconnected.length > 0 || data.no_search_providers.length > 0) && (
            <PanelSection title="Search with your models" flush>
              {unconnected.length > 0 && (
                <PanelRow
                  label={names(unconnected)}
                  description={<>Connect one in <SettingsPageLink to="models" /> to search with its built-in search, through your own key or sign-in.</>}
                />
              )}
              {data.no_search_providers.length > 0 && (
                <PanelRow label="No built-in search" description={`${names(data.no_search_providers)} ${data.no_search_providers.length > 1 ? 'are' : 'is'} connected but cannot search the web.`} />
              )}
            </PanelSection>
          )}
        </>
      )}
    </SettingsPage>
  )
}
