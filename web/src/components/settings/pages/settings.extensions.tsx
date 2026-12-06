/**
 * Settings → Extensions (redesign 5.1, gallery page 6): skills, connectors
 * and plugins in one list, because to the user they are one thing: something
 * extra the agent can do. A filter splits them by kind. Adding one is a chat
 * message, so the page says so; a row opens today's editor for that item
 * (a skill's text, a connector's connection, the plugins page), and a failed
 * one has Fix, which starts a chat with the error for the agent to sort out.
 */
import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ChevronRight, Puzzle } from 'lucide-react'

import type { PluginBundle, ServerStatus } from '@/api/client'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { skillSourceLabel } from '@/components/settings/pages/settings.skills'
import { ICON_SIZE } from '@/components/settings/tokens'
import { Button } from '@/components/ui/button'
import { Collapsible } from '@/components/ui/collapsible'
import { EmptyState } from '@/components/ui/empty-state'
import { TEXT } from '@/components/ui/panel-tokens'
import { SectionCard } from '@/components/ui/section-card'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Skeleton } from '@/components/ui/skeleton'
import { startNewSession } from '@/lib/new-session'
import { cn } from '@/lib/utils'
import { CAPABILITY, useMcpServersQuery, useServerCapability, useSkillFilesQuery } from '@/queries'
import { useChatWorkspace } from '@/queries/useChatWorkspace'
import { useUpdateMcpServerMutation } from '@/queries/useMcpQuery'
import { usePluginsQuery, useSetPluginBundleEnabledMutation } from '@/queries/usePluginsQuery'
import { Switch } from '@/components/ui/switch'
import { useToastStore } from '@/stores/useToastStore'
import { errorMessage } from '@/utils/errors'
import { useAgentStore } from '@/stores/useAgentStore'
import { useSettingsStore, type SettingsSection } from '@/stores/useSettingsStore'
import { useUIStore } from '@/stores/useUIStore'
import { loadLastWorkspace } from '@/utils/workspace'

export type ExtensionKind = 'skills' | 'connectors' | 'plugins'
type Filter = 'all' | ExtensionKind

interface ExtensionRow {
  key: string
  kind: ExtensionKind
  title: string
  /** "Connector · 34 tools · connected" */
  detail: string
  /** What failed, for Fix; set only on one that failed. */
  failure?: string
  open: () => void
  /** On or off, where the user owns it (a connector in mcp.json, a plugin). */
  toggle?: { on: boolean; pending: boolean; set: (on: boolean) => void }
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`

/**
 * A failed one in one plain line: what failed and what Fix does. The raw
 * error (often a service's JSON) waits behind Details, and goes to the
 * agent with Fix.
 */
function failedDetail(kind: string, error: string | null | undefined): { detail: string; failure: string } {
  const raw = error?.trim() || "it couldn't start"
  const what = /oauth|token|sign.?in|unauthori[sz]ed|401|403/i.test(raw) ? 'sign-in failed' : "couldn't start"
  return { detail: `${kind} · ${what}. Fix asks the agent to sort it out.`, failure: raw }
}

function connectorDetail(srv: ServerStatus): { detail: string; failure?: string } {
  if (!srv.enabled) return { detail: 'Connector · off' }
  switch (srv.state) {
    case 'ready': return { detail: `Connector · ${plural(srv.tool_names.length, 'tool')} · connected` }
    case 'starting': return { detail: 'Connector · starting' }
    case 'auth_required': return { detail: 'Connector · needs sign-in' }
    case 'needs_approval': return { detail: 'Connector · waiting for your approval' }
    case 'error': return failedDetail('Connector', srv.error)
    default: return { detail: 'Connector · stopped' }
  }
}

function pluginDetail(bundle: PluginBundle): { detail: string; failure?: string } {
  if (bundle.state === 'failed') return failedDetail('Plugin', bundle.errors.join('; '))
  const parts = ['Plugin', bundle.description, bundle.enabled ? plural(bundle.tools.length, 'tool') : 'off'].filter(Boolean)
  return { detail: parts.join(' · ') }
}

/**
 * Fix: a new chat whose composer holds what failed, for the agent to sort
 * out. The user still presses Send. In the last project, else Chat.
 */
function useFixInChat() {
  const navigate = useNavigate()
  const chat = useChatWorkspace()
  return (row: ExtensionRow) => {
    const kind = row.kind === 'connectors' ? 'connector' : 'plugin'
    const text = `The ${kind} ${row.title} couldn't start: ${row.failure}. Find out why and fix it.`
    useSettingsStore.getState().closeSettings()
    const workspace = loadLastWorkspace()?.path ?? chat?.path ?? null
    if (!workspace) {
      void navigate({ to: '/' })
      return
    }
    useUIStore.getState().requestComposerPrefill(workspace, text)
    startNewSession({ navigate, workspace })
  }
}

/** The raw error of a failed one, folded under its row. */
function FailureDetails({ title, error }: { title: string; error: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="px-4 pb-3 -mt-1">
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto px-0!"
        aria-expanded={open}
        aria-label={`Details of the error from ${title}`}
        onClick={() => setOpen((was) => !was)}
      >
        {open ? 'Hide details' : 'Details'}
      </Button>
      <Collapsible open={open}>
        <p className="mt-1 font-mono text-xs break-words text-(--color-text-2) select-text">{error}</p>
      </Collapsible>
    </div>
  )
}

export function ExtensionsSettingsPage({
  kind,
  onOpen,
}: {
  /** Opened as one kind's page (Skills, Connectors): starts filtered to it. */
  kind?: ExtensionKind
  onOpen: (section: SettingsSection, name?: string) => void
}) {
  const [filter, setFilter] = useState<Filter>(kind ?? 'all')
  const pluginsOn = useServerCapability(CAPABILITY.plugins)
  const skillsQ = useSkillFilesQuery()
  // The open project's connectors (its `.agents/mcp.json`) list here too.
  const workspace = useAgentStore((st) => st._workspace)
  const mcpQ = useMcpServersQuery({ workspace })
  const pluginsQ = usePluginsQuery(pluginsOn)
  const fix = useFixInChat()
  const setConnector = useUpdateMcpServerMutation()
  const setPlugin = useSetPluginBundleEnabledMutation()
  const push = useToastStore((st) => st.push)
  const failed = (title: string, on: boolean) => (err: unknown) =>
    push({ tone: 'error', title: `Couldn't turn ${on ? 'on' : 'off'} ${title}`, description: `${errorMessage(err)} Try again.` })

  const rows: ExtensionRow[] = [
    ...(mcpQ.data?.servers ?? []).map((srv) => ({
      key: `connector:${srv.name}`,
      kind: 'connectors' as const,
      title: srv.gallery?.name ?? srv.project?.name ?? srv.name,
      ...connectorDetail(srv),
      open: () => onOpen('connectors-edit', srv.name),
      // A plugin's or a project's connector is switched where it comes from.
      toggle: srv.config && !srv.plugin && !srv.project ? {
        on: srv.enabled,
        pending: setConnector.isPending,
        set: (on: boolean) => setConnector.mutate(
          { name: srv.name, server: { ...srv.config!, enabled: on } },
          { onError: failed(srv.gallery?.name ?? srv.name, on) },
        ),
      } : undefined,
    })),
    ...(skillsQ.data?.skills ?? []).map((skill) => ({
      key: `skill:${skill.name}`,
      kind: 'skills' as const,
      title: skill.name,
      detail: `Skill · ${skill.valid ? skillSourceLabel(skill.source, skill.built_in) : `invalid: ${skill.error ?? 'check its file'}`}`,
      open: () => onOpen('skills-edit', skill.name),
    })),
    ...(pluginsOn ? (pluginsQ.data?.bundles ?? []) : []).map((bundle) => ({
      key: `plugin:${bundle.name}`,
      kind: 'plugins' as const,
      title: bundle.name,
      ...pluginDetail(bundle),
      open: () => onOpen('plugins', undefined),
      toggle: {
        on: bundle.enabled,
        pending: setPlugin.isPending,
        set: (on: boolean) => setPlugin.mutate({ name: bundle.name, enabled: on }, { onError: failed(bundle.name, on) }),
      },
    })),
  ]
  const count = (k: ExtensionKind) => rows.filter((row) => row.kind === k).length
  const shown = filter === 'all' ? rows : rows.filter((row) => row.kind === filter)
  const loading = skillsQ.isLoading || mcpQ.isLoading || (pluginsOn && pluginsQ.isLoading)
  const failedToLoad = skillsQ.error ?? mcpQ.error ?? null

  return (
    <SettingsPage
      title="Extensions"
      description={(
        <>
          To add one, ask in any chat: &ldquo;Add the GitHub connector&rdquo;, &ldquo;Install the skill at github.com/…&rdquo;,
          &ldquo;Make a /review command&rdquo;. It appears here when it is ready.
        </>
      )}
      error={failedToLoad}
    >
      <SegmentedControl
        label="Show"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'all' as const, label: `All ${rows.length}` },
          { value: 'skills' as const, label: `Skills ${count('skills')}` },
          { value: 'connectors' as const, label: `Connectors ${count('connectors')}` },
          ...(pluginsOn ? [{ value: 'plugins' as const, label: `Plugins ${count('plugins')}` }] : []),
        ]}
      />
      {loading ? (
        <SectionCard role="status" aria-label="Loading extensions">
          <div className="divide-y divide-(--color-border-subtle)">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex min-h-14 flex-col justify-center gap-1.5 px-4 py-3">
                <Skeleton className="h-3.5 w-40" />
                <Skeleton className="h-3 w-64 max-w-full" />
              </div>
            ))}
          </div>
        </SectionCard>
      ) : shown.length === 0 ? (
        <SectionCard className="border-dashed">
          <EmptyState
            fill={false}
            className="px-6 py-10"
            icon={Puzzle}
            title={filter === 'all' ? 'No extensions yet' : `No ${filter} yet`}
            body="Ask for one in any chat; it shows here when it is ready."
          />
        </SectionCard>
      ) : (
        // Each kind's set fades in as the filter changes (design/motion.md, fast).
        <SectionCard key={filter} className="oa-fade-in-fast">
          <ul className="divide-y divide-(--color-border-subtle)">
            {shown.map((row) => (
              <li key={row.key}>
              <div className="flex items-center gap-2 pr-3">
                <button
                  type="button"
                  onClick={row.open}
                  className={cn(
                    'group flex min-h-14 min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left',
                    'transition-colors duration-(--motion-instant) hover:bg-(--bg-key)/40',
                    'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--focus-ring)',
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className={cn('block truncate', TEXT.label, row.kind === 'skills' && 'font-mono')}>{row.title}</span>
                    <span className={cn('block line-clamp-2', row.failure ? 'text-meta text-(--color-error)' : TEXT.hint)}>{row.detail}</span>
                  </span>
                  {!row.failure && <ChevronRight size={ICON_SIZE} aria-hidden="true" className="shrink-0 text-(--color-text-muted)" />}
                </button>
                {row.failure && (
                  <Button type="button" size="sm" aria-label={`Fix ${row.title}`} onClick={() => fix(row)}>
                    Fix
                  </Button>
                )}
                {row.toggle && (
                  <Switch
                    aria-label={`${row.toggle.on ? 'Turn off' : 'Turn on'} ${row.title}`}
                    checked={row.toggle.on}
                    disabled={row.toggle.pending}
                    onCheckedChange={row.toggle.set}
                  />
                )}
              </div>
              {row.failure && <FailureDetails title={row.title} error={row.failure} />}
              </li>
            ))}
          </ul>
        </SectionCard>
      )}
    </SettingsPage>
  )
}
