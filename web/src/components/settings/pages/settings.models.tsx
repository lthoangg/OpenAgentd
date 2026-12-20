import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import type { ProviderInfo } from '@/api/client'
import { useProvidersQuery } from '@/queries'
import { eagerlyWarmProviderModels } from './settings.models/eagerModels'
import { isConnectedProvider } from './settings.models/providerUtils'
import { Search } from 'lucide-react'
import { SearchBar } from '@/components/ui/search-bar'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { SectionCard } from '@/components/ui/section-card'
import { DisclosureButton } from '@/components/ui/link-row'
import { plural } from '@/lib/plural'
import { SettingsListSkeleton, SettingsLoadError, SettingsPage } from '@/components/settings/SettingsPage'
import { PINNED_FILTER, TEXT } from '@/components/settings/tokens'
import { cn } from '@/lib/utils'
import { useIsPhone } from '@/hooks/use-is-phone'
import { ProviderCard } from './settings.models/ProviderCard'
import { useSettingsStore } from '@/stores/useSettingsStore'

// ─── Groups and the filter ───────────────────────────────────────────────────

/**
 * Yours (signed in, a key saved, or found on its own) or one to add. Yours
 * split again: shown in pickers (Connected) or hidden from them. A saved one
 * that does not answer is still yours ("Unreachable").
 */
/** Models of `p` whose id holds `q`: only a connected provider's list counts. */
export function matchingModelCount(p: ProviderInfo, q: string): number {
  if (!q || !p.is_configured) return 0
  return (p.cached_models ?? []).filter((id) => id.toLowerCase().includes(q)).length
}

/** `q` is trimmed and lower-cased. A provider matches by its name or by a model. */
function matchesQuery(p: ProviderInfo, q: string): boolean {
  if (!q) return true
  return p.label.toLowerCase().includes(q) ||
    p.id.toLowerCase().includes(q) ||
    p.description.toLowerCase().includes(q) ||
    matchingModelCount(p, q) > 0
}

/** Providers to add shown before "Show N more" while the filter is empty. */
export const ADD_PROVIDERS_SHOWN = 4

// ─── Page ───────────────────────────────────────────────────────────────────

export function ModelsSettingsPage() {
  const providersQ = useProvidersQuery()
  const queryClient = useQueryClient()

  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  // Rows the person opened or closed; the rest follow `onlyOne`.
  const [openRows, setOpenRows] = useState<Record<string, boolean>>({})
  const isPhone = useIsPhone()

  const providers = useMemo(() => providersQ.data?.providers ?? [], [providersQ.data?.providers])

  // Eagerly warm every uncached configured provider in parallel. The registry
  // only needs one refresh after every request has settled.
  useEffect(() => {
    if (!providersQ.data) return
    void eagerlyWarmProviderModels(providersQ.data.providers, queryClient)
  }, [providersQ.data, queryClient])

  const q = query.trim().toLowerCase()
  const filtering = q !== ''
  const matching = useMemo(() => providers.filter((p) => matchesQuery(p, q)), [providers, q])
  const connected = matching.filter((p) => isConnectedProvider(p) && !p.is_disconnected)
  const hidden = matching.filter((p) => isConnectedProvider(p) && p.is_disconnected)
  const toAdd = matching.filter((p) => !isConnectedProvider(p))
  const shownToAdd = filtering || showAll ? toAdd : toAdd.slice(0, ADD_PROVIDERS_SHOWN)
  const more = toAdd.length - shownToAdd.length
  // The only provider on the page opens by itself: there is nothing else to pick.
  const onlyOne = providers.length === 1
  // A phone pushes a provider's own page instead of folding it open here.
  const isOpen = (id: string) => !isPhone && (openRows[id] ?? onlyOne)
  const openPage = (id: string) => useSettingsStore.getState().setSection('models-edit', id)
  const rows = (list: ProviderInfo[]) =>
    list.map((provider) => ({
      // A new hosted-model account gets a fresh card, not the last one's state.
      key: `${provider.id}:${provider.hosted_account ?? ''}`,
      open: isOpen(provider.id),
      node: (
        <ProviderCard
          provider={provider}
          onOpen={isPhone ? () => openPage(provider.id) : undefined}
          expanded={isOpen(provider.id)}
          onExpandedChange={(open) => setOpenRows((rows) => ({ ...rows, [provider.id]: open }))}
          modelMatches={filtering ? { query: q, count: matchingModelCount(provider, q) } : undefined}
        />
      ),
    }))

  return (
    <SettingsPage
      title="Model providers"
      description="The accounts and API keys models come from. Keys stay on this computer."
    >
      {providersQ.isLoading ? (
        <SettingsListSkeleton label="Loading models" rows={4} />
      ) : providersQ.error ? (
        <SettingsLoadError
          message="Couldn't load your models."
          error={providersQ.error}
          onRetry={() => void providersQ.refetch()}
          retrying={providersQ.isFetching}
        />
      ) : (
        <>
          {providers.length > 1 && (
            // On a phone the filter stays pinned while the list scrolls (design/phone.md).
            <div data-pinned-filter={isPhone ? '' : undefined} className={cn(isPhone && PINNED_FILTER)}>
              <SearchBar
                placeholder={`Filter ${plural(providers.length, 'provider')}`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                wrapperClassName={isPhone ? 'w-full' : 'w-72'}
              />
            </div>
          )}

          {filtering && matching.length === 0 && (
            <SectionCard>
              <EmptyState
                fill={false}
                className="py-6"
                icon={Search}
                title="Nothing matches"
                body="No provider or model has that name."
                action={<Button size="sm" variant="secondary" onClick={() => setQuery('')}>Clear filter</Button>}
              />
            </SectionCard>
          )}

          {connected.length > 0 && (
            <ProviderGroup id="providers-connected" title="Connected" count={connected.length}
              hint={filtering ? undefined : 'Open one to manage its keys, hide it from pickers, or choose which models show.'}
              rows={rows(connected)}
            />
          )}

          {hidden.length > 0 && (
            <ProviderGroup id="providers-hidden" title="Hidden from pickers" count={hidden.length}
              hint={filtering ? undefined : 'Still connected; their models stay out of model pickers.'}
              rows={rows(hidden)}
            />
          )}

          {toAdd.length > 0 && (
            <ProviderGroup id="providers-add" title="Add a provider" count={toAdd.length}
              rows={[
                ...rows(shownToAdd),
                ...(more > 0
                  ? [{
                      key: 'show-more',
                      open: false,
                      node: (
                        <DisclosureButton open={false} controls="providers-add" onClick={() => setShowAll(true)} className="min-h-11 items-center px-3 md:px-4">
                          <span className={TEXT.label}>{`Show ${more} more`}</span>
                        </DisclosureButton>
                      ),
                    }]
                  : []),
              ]}
            />
          )}
        </>
      )}
    </SettingsPage>
  )
}

/**
 * One provider's page, which a phone pushes from the list: its name pinned
 * over its keys, usage and models.
 */
export function ProviderSettingsPage({ id }: { id: string }) {
  const providersQ = useProvidersQuery()
  const provider = providersQ.data?.providers.find((p) => p.id === id)
  return (
    <SettingsPage title={provider?.label ?? 'Model provider'} loading={providersQ.isLoading} error={providersQ.error ?? null}>
      {provider ? (
        // No overflow clip here: it would stop the name from staying pinned.
        <div className="rounded-surface border border-(--color-border-subtle) bg-(--bg-card)">
          <ProviderCard provider={provider} page />
        </div>
      ) : !providersQ.isLoading && (
        <p className={TEXT.hint}>This provider is no longer listed.</p>
      )}
    </SettingsPage>
  )
}

type Row = { key: string; open: boolean; node: ReactNode }

/**
 * A titled group of provider rows. Closed rows share one card; an open row
 * is a card of its own, 8px from its neighbours, so where it ends is plain.
 * The rows stay siblings in one list (only their frame changes), so opening
 * one never remounts it: focus and typed values stay.
 */
function ProviderGroup({ id, title, count, hint, rows }: { id: string; title: string; count: number; hint?: string; rows: Row[] }) {
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-2 md:space-y-3">
      <h2 id={`${id}-title`} className={cn('select-none', TEXT.title)}>
        {title} <span className="font-normal tabular-nums text-(--color-text-muted)">{count}</span>
      </h2>
      <div id={id}>
        {rows.map((row, i) => {
          const startsCard = i === 0 || row.open || rows[i - 1].open
          const endsCard = i === rows.length - 1 || row.open || rows[i + 1].open
          return (
            <div
              key={row.key}
              data-provider-frame={row.open ? 'open' : 'closed'}
              className={cn(
                'overflow-hidden border-x border-t border-(--color-border-subtle) bg-(--bg-card)',
                startsCard && 'rounded-t-surface',
                startsCard && i > 0 && 'mt-2',
                endsCard && 'rounded-b-surface border-b',
              )}
            >
              {row.node}
            </div>
          )
        })}
      </div>
      {hint && <p className={TEXT.hint}>{hint}</p>}
    </section>
  )
}
