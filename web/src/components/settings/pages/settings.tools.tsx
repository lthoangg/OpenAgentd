/**
 * Settings → Tools: the agent's built-in tools. Every one is always on, so
 * the page only shows them, grouped by what they are for; connectors and
 * plugins add more on their own pages.
 */
import { useMemo } from 'react'

import { useRegistryQuery } from '@/queries'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { Callout } from '@/components/ui/callout'
import { Button } from '@/components/ui/button'
import { SettingsPage, SettingsSkeleton } from '@/components/settings/SettingsPage'
import type { ToolCatalogEntry } from '@/api/types'
import { errorMessage } from '@/utils/errors'

/** Each tool's group; a tool not named here goes under Other. */
const GROUPS: { title: string; tools: string[] }[] = [
  { title: 'Files', tools: ['read', 'glob', 'grep', 'patch'] },
  { title: 'Commands and web', tools: ['shell', 'script', 'web_search', 'web_fetch', 'browser'] },
  { title: 'Planning and teamwork', tools: ['todo', 'plan', 'update_goal', 'team', 'schedule', 'ask_user'] },
  { title: 'Extensions', tools: ['skill', 'mcp', 'secret'] },
]

/** Where a tool is configured, when somewhere is. */
const CONFIGURED_IN: Record<string, string> = {
  web_search: 'Settings → Web search',
  skill: 'Settings → Skills',
  mcp: 'Settings → Connectors',
}

export function groupTools(tools: ToolCatalogEntry[]): { title: string; tools: ToolCatalogEntry[] }[] {
  const byName = new Map(tools.map((t) => [t.name, t]))
  const placed = new Set<string>()
  const groups = GROUPS.map((g) => ({
    title: g.title,
    tools: g.tools.flatMap((n) => {
      const t = byName.get(n)
      if (!t) return []
      placed.add(n)
      return [t]
    }),
  }))
  const other = tools.filter((t) => !placed.has(t.name))
  return [...groups, { title: 'Other', tools: other }].filter((g) => g.tools.length > 0)
}

export function ToolsSettingsPage() {
  const registry = useRegistryQuery()
  const groups = useMemo(() => groupTools(registry.data?.tools ?? []), [registry.data?.tools])
  // The placeholder registry (built from the providers list) has no tools.
  const loading = registry.isLoading || (registry.isPlaceholderData && groups.length === 0)

  return (
    <SettingsPage title="Tools" description="Built into the agent and always available. Nothing to turn on.">
      {loading ? (
        <SettingsSkeleton label="Loading tools" />
      ) : registry.isError ? (
        <Callout
          tone="error"
          role="alert"
          title="Couldn't load the tools"
          action={<Button size="sm" onClick={() => { void registry.refetch() }}>Retry</Button>}
        >
          {errorMessage(registry.error)}
        </Callout>
      ) : (
        <div className="space-y-6">
          {groups.map((g) => (
            <PanelSection key={g.title} title={g.title} flush>
              {g.tools.map((t) => (
                <PanelRow
                  key={t.name}
                  label={<code className="font-mono text-code">{t.name}</code>}
                  description={CONFIGURED_IN[t.name] ? `${t.description} ${CONFIGURED_IN[t.name]}.` : t.description}
                />
              ))}
            </PanelSection>
          ))}
          <p className="text-meta text-(--color-text-muted)">More tools come from connectors and plugins, which you manage on their own pages.</p>
        </div>
      )}
    </SettingsPage>
  )
}
