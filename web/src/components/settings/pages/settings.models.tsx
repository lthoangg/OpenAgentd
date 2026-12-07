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
import { SegmentedControl } from '@/components/ui/segmented-control'
import { SettingsListSkeleton, SettingsLoadError, SettingsPage } from '@/components/settings/SettingsPage'
import { TEXT } from '@/components/settings/tokens'
import { cn } from '@/lib/utils'
import { useIsPhone } from '@/hooks/use-is-phone'
import { ProviderCard } from './settings.models/ProviderCard'
import { DefaultModelCard } from '@/components/settings/DefaultModelCard'
import { SecretsSection } from './settings.secrets'

// ─── Filter types ───────────────────────────────────────────────────────────

type ProviderStatus = 'connected' | 'hidden' | 'not-connected'
type StatusFilter = 'all' | ProviderStatus

/** Every provider sits in exactly one status bucket; hidden wins. */
function providerStatus(p: ProviderInfo): ProviderStatus {
  if (p.is_disconnected) return 'hidden'
  return p.is_configured ? 'connected' : 'not-connected'
}

function matchesQuery(p: ProviderInfo, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return p.label.toLowerCase().includes(q) ||
    p.id.toLowerCase().includes(q) ||
    p.description.toLowerCase().includes(q)
}

// ─── Page ───────────────────────────────────────────────────────────────────

export function ModelsSettingsPage() {
  const providersQ = useProvidersQuery()
  const queryClient = useQueryClient()

  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const isPhone = useIsPhone()

  const providers = useMemo(() => providersQ.data?.providers ?? [], [providersQ.data?.providers])

  // Eagerly warm every uncached configured provider in parallel. The registry
  // only needs one refresh after every request has settled.
  useEffect(() => {
    if (!providersQ.data) return
    void eagerlyWarmProviderModels(providersQ.data.providers, queryClient)
  }, [providersQ.data, queryClient])

  // Counts follow the search box, not the status filter, so a segment keeps
  // its number while it is the one chosen.
  const statusCounts = useMemo(() => {
    const counts: Record<ProviderStatus, number> = { connected: 0, hidden: 0, 'not-connected': 0 }
    for (const p of providers) if (matchesQuery(p, query)) counts[providerStatus(p)] += 1
    return counts
  }, [providers, query])

  const filtered = useMemo(() => {
    return providers.filter((p) => {
      if (statusFilter !== 'all' && providerStatus(p) !== statusFilter) return false
      return matchesQuery(p, query)
    })
  }, [providers, statusFilter, query])

  const hasFilters = query.trim() !== '' || statusFilter !== 'all'

  const clearFilters = () => {
    setQuery('')
    setStatusFilter('all')
  }

  const showFilterBar = !providersQ.isLoading && providers.length > 0

  return (
    <SettingsPage
      title="Models & keys"
      description="The default model, the accounts and API keys models come from, and the keys the agent uses for your workspaces. Keys stay on this computer."
    >
      <DefaultModelCard />

      <section aria-labelledby="providers-title" className="space-y-2 md:space-y-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h2 id="providers-title" className={cn('min-w-0 flex-1 select-none', TEXT.title)}>Providers</h2>
          {/* One filter on every width: All, or what is connected. Hidden ones
              are a link under the list, and a third segment only while chosen. */}
          {showFilterBar && (
            <div data-provider-filter="" className={isPhone ? 'sticky top-0 z-10 -mx-1 w-full bg-(--bg-page) px-1 py-1' : 'flex'}>
              <SegmentedControl
                label="Filter by status"
                value={statusFilter}
                onChange={setStatusFilter}
                fill={isPhone}
                options={[
                  { value: 'all' as const, label: `All ${providers.filter((p) => matchesQuery(p, query)).length}` },
                  { value: 'connected' as const, label: `Connected ${statusCounts.connected}` },
                  ...(statusFilter === 'hidden' ? [{ value: 'hidden' as const, label: `Hidden ${statusCounts.hidden}` }] : []),
                ]}
              />
            </div>
          )}
        </div>
        {showFilterBar && (
          <SearchBar placeholder="Filter providers…" value={query} onChange={(e) => setQuery(e.target.value)} />
        )}

        {providersQ.isLoading ? (
          <SettingsListSkeleton label="Loading models" rows={4} />
        ) : providersQ.error ? (
          <SettingsLoadError
            message="Couldn't load your models."
            error={providersQ.error}
            onRetry={() => void providersQ.refetch()}
            retrying={providersQ.isFetching}
          />
        ) : filtered.length === 0 ? (
          <SectionCard>
            <EmptyState
              fill={false}
              className="py-6"
              icon={Search}
              title="Nothing matches"
              body={hasFilters ? 'No provider has that name or that state.' : undefined}
              action={hasFilters ? <Button size="sm" variant="secondary" onClick={clearFilters}>Clear filters</Button> : undefined}
            />
          </SectionCard>
        ) : (
          <>
            <SectionCard>
              <div className="divide-y divide-(--color-border-subtle)">
                {filtered.map((provider) => (
                  <ProviderCard key={`${provider.id}:${filtered.length === 1}`} provider={provider} defaultExpanded={filtered.length === 1} />
                ))}
              </div>
            </SectionCard>
            <p className={TEXT.hint}>
              Open one to manage its keys, hide it from pickers, or choose which models show.
              {statusCounts.hidden > 0 && statusFilter !== 'hidden' && (
                <>
                  {' '}
                  <Button variant="link" size="xs" className="h-auto px-0 align-baseline" onClick={() => setStatusFilter('hidden')}>
                    {`${statusCounts.hidden} hidden`}
                  </Button>
                </>
              )}
            </p>
          </>
        )}
      </section>

      {/* Today's Secrets page, as the last group (Models & keys). */}
      <SecretsSection />
    </SettingsPage>
  )
}
