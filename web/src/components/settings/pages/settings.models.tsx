import { useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import type { ProviderInfo } from '@/api/client'
import { useProvidersQuery } from '@/queries'
import { eagerlyWarmProviderModels } from './settings.models/eagerModels'
import { Search } from 'lucide-react'
import { SearchBar } from '@/components/ui/search-bar'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { SectionCard } from '@/components/ui/section-card'
import { DisclosureButton } from '@/components/ui/link-row'
import { plural } from '@/lib/plural'
import { SettingsListSkeleton, SettingsLoadError, SettingsPage } from '@/components/settings/SettingsPage'
import { TEXT } from '@/components/settings/tokens'
import { cn } from '@/lib/utils'
import { useIsPhone } from '@/hooks/use-is-phone'
import { ProviderCard } from './settings.models/ProviderCard'
import { DefaultModelCard } from '@/components/settings/DefaultModelCard'

// ─── Groups ──────────────────────────────────────────────────────────────────

/**
 * Yours (signed in, a key saved, or found on its own) or one to add. A hidden
 * one stays in its group, chip and all, after the ones shown in pickers.
 * A saved one that does not answer is still yours ("Unreachable").
 */
function isYours(p: ProviderInfo): boolean {
  return p.is_configured || p.is_saved
}

function matchesQuery(p: ProviderInfo, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return p.label.toLowerCase().includes(q) ||
    p.id.toLowerCase().includes(q) ||
    p.description.toLowerCase().includes(q)
}

/** Providers to add shown before "Show N more" while the filter is empty. */
export const ADD_PROVIDERS_SHOWN = 4

// ─── Page ───────────────────────────────────────────────────────────────────

export function ModelsSettingsPage() {
  const providersQ = useProvidersQuery()
  const queryClient = useQueryClient()

  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  const isPhone = useIsPhone()

  const providers = useMemo(() => providersQ.data?.providers ?? [], [providersQ.data?.providers])

  // Eagerly warm every uncached configured provider in parallel. The registry
  // only needs one refresh after every request has settled.
  useEffect(() => {
    if (!providersQ.data) return
    void eagerlyWarmProviderModels(providersQ.data.providers, queryClient)
  }, [providersQ.data, queryClient])

  const connected = useMemo(() => {
    const yours = providers.filter(isYours)
    return [...yours.filter((p) => !p.is_disconnected), ...yours.filter((p) => p.is_disconnected)]
  }, [providers])
  const toAdd = useMemo(() => providers.filter((p) => !isYours(p)), [providers])
  const filtering = query.trim() !== ''
  const matching = useMemo(() => toAdd.filter((p) => matchesQuery(p, query)), [toAdd, query])
  const shown = filtering || showAll ? matching : matching.slice(0, ADD_PROVIDERS_SHOWN)
  const more = matching.length - shown.length
  // The only provider on the page opens by itself: there is nothing else to pick.
  const onlyOne = connected.length + shown.length === 1

  return (
    <SettingsPage
      title="Models & keys"
      description="The default model, and the accounts and API keys models come from. Keys stay on this computer."
    >
      <DefaultModelCard />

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
          {connected.length > 0 && (
            <section aria-labelledby="providers-connected" className="space-y-2 md:space-y-3">
              <ProvidersHeading id="providers-connected" title="Connected" count={connected.length} />
              <SectionCard>
                <div className="divide-y divide-(--color-border-subtle)">
                  {connected.map((provider) => (
                    <ProviderCard key={`${provider.id}:${onlyOne}`} provider={provider} defaultExpanded={onlyOne} />
                  ))}
                </div>
              </SectionCard>
              <p className={TEXT.hint}>Open one to manage its keys, hide it from pickers, or choose which models show.</p>
            </section>
          )}

          {toAdd.length > 0 && (
            <section aria-labelledby="providers-add" className="space-y-2 md:space-y-3">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <ProvidersHeading id="providers-add" title="Add a provider" count={toAdd.length} />
                <SearchBar
                  placeholder={`Filter ${plural(toAdd.length, 'provider')}`}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  wrapperClassName={isPhone ? 'w-full' : 'w-56'}
                />
              </div>
              {matching.length === 0 ? (
                <SectionCard>
                  <EmptyState
                    fill={false}
                    className="py-6"
                    icon={Search}
                    title="Nothing matches"
                    body="No provider to add has that name."
                    action={<Button size="sm" variant="secondary" onClick={() => setQuery('')}>Clear filter</Button>}
                  />
                </SectionCard>
              ) : (
                <SectionCard>
                  <div id="providers-add-list" className="divide-y divide-(--color-border-subtle)">
                    {shown.map((provider) => (
                      <ProviderCard key={`${provider.id}:${onlyOne}`} provider={provider} defaultExpanded={onlyOne} />
                    ))}
                    {more > 0 && (
                      <DisclosureButton open={false} controls="providers-add-list" onClick={() => setShowAll(true)} className="min-h-11 items-center px-3 md:px-4">
                        <span className={TEXT.label}>{`Show ${more} more`}</span>
                      </DisclosureButton>
                    )}
                  </div>
                </SectionCard>
              )}
            </section>
          )}
        </>
      )}
    </SettingsPage>
  )
}

/** A provider group's heading with its size after its name ("Connected 2"). */
function ProvidersHeading({ id, title, count }: { id: string; title: string; count: number }) {
  return (
    <h2 id={id} className={cn('min-w-0 flex-1 select-none', TEXT.title)}>
      {title} <span className="font-normal tabular-nums text-(--color-text-muted)">{count}</span>
    </h2>
  )
}
