/**
 * Settings → Tools: the agent's built-in tools. Every one is always on, so
 * the page only shows them, grouped by what they are for; connectors and
 * plugins add more on their own pages. Each row opens to the full
 * description the model gets.
 */
import { Fragment, useId, useMemo, useState, type ReactNode } from 'react'

import { useRegistryQuery } from '@/queries'
import { PanelSection } from '@/components/ui/panel-section'
import { TEXT } from '@/components/ui/panel-tokens'
import { Collapsible } from '@/components/ui/collapsible'
import { InlineCode } from '@/components/ui/inline-code'
import { DisclosureButton } from '@/components/ui/link-row'
import { SettingsLoadError, SettingsPage, SettingsSkeleton } from '@/components/settings/SettingsPage'
import type { ToolCatalogEntry } from '@/api/types'
import { cn } from '@/lib/utils'
import { pageLabel, parentSection } from '@/components/settings/sections'
import type { SettingsSection } from '@/stores/useSettingsStore'

/** Each tool's group; a tool not named here goes under Other. */
const GROUPS: { title: string; tools: string[] }[] = [
  { title: 'Files', tools: ['read', 'glob', 'grep', 'patch'] },
  { title: 'Commands and web', tools: ['shell', 'script', 'web_search', 'web_fetch', 'browser'] },
  { title: 'Planning and teamwork', tools: ['todo', 'plan', 'update_goal', 'team', 'schedule', 'ask_user'] },
  { title: 'Extensions', tools: ['skill', 'mcp', 'secret'] },
]

/** Where a tool is configured, when somewhere is. */
const CONFIGURED_IN: Record<string, SettingsSection> = {
  web_search: 'web_search',
  skill: 'skills',
  mcp: 'connectors',
}

/** "Agent → Web search": a page under one of the six, as the sidebar names them. */
const pagePath = (section: SettingsSection) => `${pageLabel(parentSection(section))} → ${pageLabel(section)}`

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

/** Text with `backtick` spans shown as code. */
function withCode(text: string): ReactNode {
  return text.split(/(`[^`\n]+`)/).map((part, i) =>
    part.length > 2 && part.startsWith('`') && part.endsWith('`') ? (
      <InlineCode key={i}>{part.slice(1, -1)}</InlineCode>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  )
}

function ToolRow({ tool }: { tool: ToolCatalogEntry }) {
  const [open, setOpen] = useState(false)
  const detailsId = useId()
  const where = CONFIGURED_IN[tool.name]
  const summary = (
    <span className="min-w-0 flex-1">
      <code className={cn('block font-mono text-code', TEXT.label)}>{tool.name}</code>
      <span className={cn('mt-0.5 block', TEXT.hint)}>
        {withCode(tool.description)}
        {where && <span className="text-(--color-text-subtle)"> Set up in {pagePath(where)}.</span>}
      </span>
    </span>
  )
  if (!tool.details) return <div className="flex px-4 py-3 pl-9.5">{summary}</div>

  return (
    <div>
      <DisclosureButton open={open} controls={detailsId} onClick={() => setOpen((o) => !o)}>
        {summary}
      </DisclosureButton>
      <Collapsible open={open} id={detailsId}>
        <div className="px-4 pb-3.5 pl-9.5">
          <p className={cn('max-w-prose whitespace-pre-line', TEXT.hint, 'text-(--color-text-2)')}>{withCode(tool.details)}</p>
        </div>
      </Collapsible>
    </div>
  )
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
        <SettingsLoadError
          message="Couldn't load the tools. Check that the server is running, then Retry."
          error={registry.error}
          onRetry={() => { void registry.refetch() }}
          retrying={registry.isFetching}
        />
      ) : (
        // The page sets the space between sections; no inner stack of its own.
        <>
          {groups.map((g) => (
            <PanelSection key={g.title} title={g.title} flush>
              {g.tools.map((t) => (
                <ToolRow key={t.name} tool={t} />
              ))}
            </PanelSection>
          ))}
          <p className="text-meta text-(--color-text-muted)">Open a tool to see everything the agent is told about it. More tools come from connectors and plugins, which you manage on their own pages.</p>
        </>
      )}
    </SettingsPage>
  )
}
