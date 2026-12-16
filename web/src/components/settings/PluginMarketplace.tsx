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
 *
 * Installed marketplace plugins update themselves (`appv3_api::plugin_updates`)
 * when the new version asks for nothing new. Their row says when; one that
 * asks for more says what and waits for Update. A switch turns this off.
 */
import { useState } from 'react'
import { Puzzle } from 'lucide-react'

import { ApiValidationError, type MarketplacePlugin, type MarketplacePluginAdds } from '@/api/client'
import type { PluginInstallRecord } from '@/api/client/plugin-updates'
import { SettingsListSkeletonRows, SettingsLoadError } from '@/components/settings/SettingsPage'
import { TEXT } from '@/components/settings/tokens'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { DisclosureButton } from '@/components/ui/link-row'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { Switch } from '@/components/ui/switch'
import { useDraftInNewChat } from '@/hooks/useDraftInNewChat'
import { plural } from '@/lib/plural'
import { cn } from '@/lib/utils'
import { failureToast } from '@/lib/failure-toast'
import { usePluginMarketplaceQuery } from '@/queries/usePluginsQuery'
import { usePluginUpdatesQuery, useSetPluginAutoUpdateMutation, useUpdatePluginMutation, useUpdatingPlugins } from '@/queries/usePluginUpdatesQuery'
import { useToastStore } from '@/stores/useToastStore'
import { timeAgo } from '@/utils/telemetryFormat'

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

const ADDS_LABELS: [keyof MarketplacePluginAdds, string][] = [
  ['commands', 'command'],
  ['panels', 'panel'],
  ['statusItems', 'status item'],
  ['keybindings', 'shortcut'],
  ['themes', 'theme'],
  ['tools', 'tool'],
  ['skills', 'skill'],
  ['mcpServers', 'connector'],
]

/** "Adds 3 commands · 1 theme · Asks for net, workspace"; null when the list has no `adds`. */
export function addsLine(adds: MarketplacePluginAdds | null | undefined): string | null {
  if (!adds) return null
  const counts = ADDS_LABELS.flatMap(([key, one]) => {
    const n = adds[key]
    return typeof n === 'number' && n > 0 ? [plural(n, one)] : []
  })
  if (adds.settings) counts.push('settings')
  const parts = [counts.length > 0 ? `Adds ${counts.join(' · ')}` : null]
  parts.push(adds.permissions.length > 0 ? `Asks for ${adds.permissions.join(', ')}` : 'Asks for no permissions')
  return parts.filter(Boolean).join(' · ')
}

const shortRev = (rev: string) => rev.slice(0, 7)

/** What became of the last update, or null when there is nothing to say. */
export function updateLine(record: PluginInstallRecord | undefined, nowMs: number): string | null {
  if (!record) return null
  if (record.rolled_back) return `The update to ${shortRev(record.rolled_back)} didn't load, so the previous version was put back.`
  if (!record.updated_at) return null
  const how = record.auto_updated ? 'Updated automatically' : 'Updated'
  return `${how} to ${shortRev(record.rev)} · ${timeAgo(record.updated_at * 1000, nowMs)}`
}

function MarketplaceRow({
  plugin,
  record,
  updating,
  onAdd,
  onUpdate,
}: {
  plugin: MarketplacePlugin
  record: PluginInstallRecord | undefined
  updating: boolean
  onAdd: (p: MarketplacePlugin) => void
  onUpdate: (p: MarketplacePlugin, rev: string) => void
}) {
  const line = byline(plugin)
  const adds = addsLine(plugin.adds)
  const pending = plugin.installed ? record?.pending : undefined
  const updated = plugin.installed ? updateLine(record, Date.now()) : null
  return (
    <li aria-label={plugin.name} data-plugin={plugin.id} className="flex items-start gap-3 px-3 py-2.5 md:px-4 md:py-3">
      <div className="min-w-0 flex-1">
        <span className={cn(TEXT.label, 'block [overflow-wrap:anywhere]')}>{plugin.name}</span>
        <p className={TEXT.hint}>{plugin.description}</p>
        {adds && <p className={TEXT.subtle}>{adds}</p>}
        {line && <p className={TEXT.subtle}>{line}</p>}
        {updated && <p className={TEXT.subtle}>{updated}</p>}
        {pending && (
          <p className="text-meta leading-relaxed text-pretty text-(--accent-orange-text) [overflow-wrap:anywhere]">
            {`Update needs your OK. It asks for: ${pending.asks.join('; ')}.`}
          </p>
        )}
      </div>
      <div className="flex min-h-8 shrink-0 items-center">
        {pending ? (
          <Button size="sm" aria-label={`Update ${plugin.name}`} pending={updating} onClick={() => onUpdate(plugin, pending.rev)}>
            {updating ? 'Updating…' : 'Update'}
          </Button>
        ) : plugin.installed ? (
          <span className={TEXT.hint}>Installed</span>
        ) : (
          <Button size="sm" aria-label={`Add ${plugin.name}`} onClick={() => onAdd(plugin)}>Add</Button>
        )}
      </div>
    </li>
  )
}

/** The automatic update switch, on a server that updates plugins. */
function AutoUpdateRow() {
  const { data } = usePluginUpdatesQuery()
  const save = useSetPluginAutoUpdateMutation()
  if (!data?.marketplace) return null
  return (
    <PanelRow
      label="Update plugins automatically"
      htmlFor="plugin-auto-update"
      description="Once a day, installed plugins move to their newest reviewed version. One that asks for more waits for you."
    >
      <Switch
        id="plugin-auto-update"
        checked={data.auto}
        disabled={save.isPending}
        onCheckedChange={(auto) => save.mutate(auto, {
          onError: (cause) => useToastStore.getState().push(failureToast("Couldn't save the update setting", cause)),
        })}
      />
    </PanelRow>
  )
}

export function PluginMarketplace() {
  const { data, isLoading, error, refetch, isFetching } = usePluginMarketplaceQuery()
  const draft = useDraftInNewChat()
  const [showAll, setShowAll] = useState(false)
  const updates = usePluginUpdatesQuery()
  const update = useUpdatePluginMutation()
  const updating = useUpdatingPlugins()
  const push = useToastStore((s) => s.push)
  const records = updates.data?.plugins ?? {}

  const handleUpdate = (p: MarketplacePlugin, rev: string) => {
    update.mutate({ name: p.id, rev }, {
      onSuccess: () => push({ tone: 'success', title: `Updated ${p.name}` }),
      onError: (cause) => push(failureToast(`Couldn't update ${p.name}`, cause)),
    })
  }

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
        {shown.map((p) => (
          <MarketplaceRow
            key={p.id}
            plugin={p}
            record={records[p.id]}
            updating={updating.includes(p.id)}
            onAdd={(entry) => draft(installPrompt(entry))}
            onUpdate={handleUpdate}
          />
        ))}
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
      description="Plugins people have shared. Add starts a session with the install command typed in, for you to send. Installed ones update themselves unless an update asks for more."
      actions={plugins.length > 0 ? <span className={cn('tabular-nums', TEXT.hint)}>{plural(plugins.length, 'plugin')}</span> : undefined}
      flush
    >
      <AutoUpdateRow />
      {body}
    </PanelSection>
  )
}
