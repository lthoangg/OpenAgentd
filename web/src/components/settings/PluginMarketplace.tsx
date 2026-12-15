/**
 * The plugin marketplace on Settings → Plugins, under the installed plugin
 * folders: plugins people have shared, each with who made it and how many
 * installed it. It follows the Model providers pattern (DESIGN.md → Panels and
 * management surfaces): the first four, then "Show N more".
 *
 * Add installs nothing by itself. It opens a new session whose composer
 * holds the entry's pinned `agentd plugin add` command; the user sends it,
 * and the agent shows what the plugin adds before installing exactly that
 * commit. A plugin already in a plugin folder says "Installed" instead.
 */
import { useState } from 'react'
import { Puzzle } from 'lucide-react'

import { ApiValidationError, type MarketplacePlugin } from '@/api/client'
import { SettingsListSkeletonRows, SettingsLoadError } from '@/components/settings/SettingsPage'
import { TEXT } from '@/components/settings/tokens'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { DisclosureButton } from '@/components/ui/link-row'
import { PanelSection } from '@/components/ui/panel-section'
import { useDraftInNewChat } from '@/hooks/useDraftInNewChat'
import { plural } from '@/lib/plural'
import { cn } from '@/lib/utils'
import { usePluginMarketplaceQuery } from '@/queries/usePluginsQuery'

/** Plugins shown before "Show N more". */
export const MARKETPLACE_SHOWN = 4

const COMPACT = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

/** "1 install", "999 installs", "1.2k installs". */
export function installsLabel(n: number): string {
  return n < 1000 ? plural(n, 'install') : `${COMPACT.format(n).toLowerCase()} installs`
}

/** "by OpenAgentd · 1.2k installs", or the host it comes from when no author is named. */
function byline(p: MarketplacePlugin): string {
  let from = p.author ? `by ${p.author}` : null
  if (!from) {
    try {
      const host = new URL(p.source).host
      from = host ? `from ${host}` : null
    } catch {
      from = null
    }
  }
  return [from, p.installs ? installsLabel(p.installs) : null].filter(Boolean).join(' · ')
}

export function installPrompt(p: MarketplacePlugin): string {
  return `Install the "${p.name}" plugin from the marketplace: ${p.install_command}`
}

function MarketplaceRow({ plugin, onAdd }: { plugin: MarketplacePlugin; onAdd: (p: MarketplacePlugin) => void }) {
  const line = byline(plugin)
  return (
    <li aria-label={plugin.name} data-plugin={plugin.id} className="flex items-start gap-3 px-3 py-2.5 md:px-4 md:py-3">
      <div className="min-w-0 flex-1">
        <span className={cn(TEXT.label, 'block [overflow-wrap:anywhere]')}>{plugin.name}</span>
        <p className={TEXT.hint}>{plugin.description}</p>
        {line && <p className={TEXT.subtle}>{line}</p>}
      </div>
      <div className="flex min-h-8 shrink-0 items-center">
        {plugin.installed ? (
          <span className={TEXT.hint}>Installed</span>
        ) : (
          <Button size="sm" aria-label={`Add ${plugin.name}`} onClick={() => onAdd(plugin)}>Add</Button>
        )}
      </div>
    </li>
  )
}

export function PluginMarketplace() {
  const { data, isLoading, error, refetch, isFetching } = usePluginMarketplaceQuery()
  const draft = useDraftInNewChat()
  const [showAll, setShowAll] = useState(false)

  // A server from before the marketplace answers 404: nothing to offer, nothing to report.
  if (error instanceof ApiValidationError && error.status === 404) return null

  const plugins = data?.plugins ?? []
  const shown = showAll ? plugins : plugins.slice(0, MARKETPLACE_SHOWN)
  const more = plugins.length - shown.length

  let body
  if (isLoading) {
    body = <SettingsListSkeletonRows label="Loading the marketplace" rows={3} />
  } else if (error) {
    body = <div className="p-3 md:p-4"><SettingsLoadError message="Couldn't load the marketplace." error={error} onRetry={() => void refetch()} retrying={isFetching} /></div>
  } else if (plugins.length === 0) {
    body = data?.source === 'none'
      ? <EmptyState fill={false} className="py-6" icon={Puzzle} title="Couldn't reach the marketplace." body="You can still ask an agent to install a plugin." />
      : <EmptyState fill={false} className="py-6" icon={Puzzle} title="No plugins in the marketplace yet." />
  } else {
    body = (
      <ul id="plugin-marketplace-list" className="divide-y divide-(--color-border-subtle)">
        {shown.map((p) => <MarketplaceRow key={p.id} plugin={p} onAdd={(entry) => draft(installPrompt(entry))} />)}
        {more > 0 && (
          <li>
            <DisclosureButton open={false} controls="plugin-marketplace-list" onClick={() => setShowAll(true)} className="min-h-11 items-center px-3 md:px-4">
              <span className={TEXT.label}>{`Show ${more} more`}</span>
            </DisclosureButton>
          </li>
        )}
      </ul>
    )
  }

  return (
    <PanelSection
      aria-label="Marketplace"
      title="Marketplace"
      description="Plugins people have shared. Add starts a session with the install command typed in, for you to send."
      actions={plugins.length > 0 ? <span className={cn('tabular-nums', TEXT.hint)}>{plural(plugins.length, 'plugin')}</span> : undefined}
      flush
    >
      {body}
    </PanelSection>
  )
}
