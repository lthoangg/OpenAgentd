/**
 * Settings → Tools: the agent's built-in tools. Every one is always on, so
 * the page only shows them, grouped by what they are for; connectors and
 * plugins add more on their own pages. Each row opens to the full
 * description the model gets.
 */
import { ChevronRight } from 'lucide-react'
import { Fragment, useId, useMemo, useState, type ReactNode } from 'react'

import { useRegistryQuery } from '@/queries'
import { PanelSection } from '@/components/ui/panel-section'
import { TEXT } from '@/components/ui/panel-tokens'
import { Callout } from '@/components/ui/callout'
import { Button } from '@/components/ui/button'
import { ErrorDetails } from '@/components/ui/error-details'
import { Collapsible } from '@/components/ui/collapsible'
import { SettingsPage, SettingsSkeleton } from '@/components/settings/SettingsPage'
import type { ToolCatalogEntry } from '@/api/types'
import { cn } from '@/lib/utils'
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

/** Text with `backtick` spans shown as code. */
function withCode(text: string): ReactNode {
  return text.split(/(`[^`\n]+`)/).map((part, i) =>
    part.length > 2 && part.startsWith('`') && part.endsWith('`') ? (
      <code key={i} className="rounded-xs bg-(--bg-key) px-1 font-mono text-[0.9em] text-(--color-text-2)">
        {part.slice(1, -1)}
      </code>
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
        {where && <span className="text-(--color-text-subtle)"> Set up in {where}.</span>}
      </span>
    </span>
  )
  if (!tool.details) return <div className="flex gap-2 px-3 py-2.5 pl-9 md:px-4 md:py-3 md:pl-10">{summary}</div>

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-start gap-2 px-3 py-2.5 text-left transition-colors duration-(--motion-instant) hover:bg-(--color-fill-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--focus-ring) md:px-4 md:py-3"
      >
        <ChevronRight
          size={14}
          aria-hidden
          className={cn('mt-0.5 shrink-0 text-(--color-text-muted) transition-transform duration-(--motion-fast)', open && 'rotate-90')}
        />
        {summary}
      </button>
      <Collapsible open={open} id={detailsId}>
        <div className="px-3 pb-3.5 pl-9 md:px-4 md:pl-10">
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
        <Callout
          tone="error"
          role="alert"
          title="Couldn't load the tools"
          action={<Button size="sm" onClick={() => { void registry.refetch() }}>Retry</Button>}
        >
          Check that the server is running, then Retry.
          <ErrorDetails of="the tools" error={errorMessage(registry.error)} />
        </Callout>
      ) : (
        <div className="space-y-6">
          {groups.map((g) => (
            <PanelSection key={g.title} title={g.title} flush>
              {g.tools.map((t) => (
                <ToolRow key={t.name} tool={t} />
              ))}
            </PanelSection>
          ))}
          <p className="text-meta text-(--color-text-muted)">Open a tool to see everything the agent is told about it. More tools come from connectors and plugins, which you manage on their own pages.</p>
        </div>
      )}
    </SettingsPage>
  )
}
