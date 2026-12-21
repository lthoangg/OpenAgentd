/**
 * Settings → Skills and Settings → Connectors: two pages of the sidebar's
 * Extensions group, one list each (Plugins has its own page,
 * `settings.plugins.tsx`). A skill is added by asking in a session, so the
 * page says so; Connectors also lists the ready-made ones below the added
 * ones (`ConnectorGallery`). A row opens the editor for that item (a skill's
 * text, a connector's connection), and a failed one has Fix, which starts a
 * session with the error for the agent to sort out.
 */
import type { ReactNode } from 'react'
import { Plug, Sparkles, type LucideIcon } from 'lucide-react'

import type { ServerStatus } from '@/api/client'
import { ConnectorGallery } from '@/components/settings/ConnectorGallery'
import { SettingsListSkeleton, SettingsPage } from '@/components/settings/SettingsPage'
import { skillSourceLabel } from '@/components/settings/pages/settings.skills'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ErrorDetails } from '@/components/ui/error-details'
import { PanelLinkRow } from '@/components/ui/link-row'
import { useIsPhone } from '@/hooks/use-is-phone'
import { SectionCard } from '@/components/ui/section-card'
import { useDraftInNewChat } from '@/hooks/useDraftInNewChat'
import { useMcpServersQuery, useSkillFilesQuery } from '@/queries'
import { useUpdateMcpServerMutation } from '@/queries/useMcpQuery'
import { Switch } from '@/components/ui/switch'
import { useToastStore } from '@/stores/useToastStore'
import { errorMessage } from '@/utils/errors'
import { useAgentStore } from '@/stores/useAgentStore'
import type { SettingsSection } from '@/stores/useSettingsStore'
import { plural } from '@/lib/plural'
import type { SkillSummary } from '@/api/types'
import { TEXT } from '@/components/settings/tokens'
import { cn } from '@/lib/utils'

export type ExtensionKind = 'skills' | 'connectors'

interface ExtensionRow {
  key: string
  kind: ExtensionKind
  title: string
  /** "34 tools · connected" */
  detail: string
  /** What failed, for Fix; set only on one that failed. */
  failure?: string
  /** Turned off in its file: the name shows muted. */
  off?: boolean
  open: () => void
  /** On or off, where the user owns it (a connector in mcp.json). */
  toggle?: { on: boolean; pending: boolean; set: (on: boolean) => void }
}

/** Each kind's page: its name, what it is and how to add one, and its empty state. */
const PAGE: Record<ExtensionKind, { title: string; noun: string; icon: LucideIcon; description: ReactNode }> = {
  skills: {
    title: 'Skills',
    noun: 'skills',
    icon: Sparkles,
    description: (
      <>
        Instructions the agent loads when a task needs them. To add one, ask in any session:
        &ldquo;Install the skill at github.com/…&rdquo;, &ldquo;Make a /review command&rdquo;. It appears here when it is ready.
      </>
    ),
  },
  connectors: {
    title: 'Connectors',
    noun: 'connectors',
    icon: Plug,
    description: (
      <>
        Outside tools and services the agent can use. Add a ready-made one below, or ask in any
        session: &ldquo;Add the Linear connector&rdquo;.
      </>
    ),
  },
}

/**
 * A failed one in one plain line: what failed and what Fix does. The raw
 * error (often a service's JSON) waits behind Details, and goes to the
 * agent with Fix.
 */
function failedDetail(error: string | null | undefined, what?: string): { detail: string; failure: string } {
  const raw = error?.trim() || "it couldn't start"
  const said = what ?? (/oauth|token|sign.?in|unauthori[sz]ed|401|403/i.test(raw) ? 'sign-in failed' : "couldn't start")
  const sentence = said.charAt(0).toUpperCase() + said.slice(1)
  return { detail: `${sentence}. Fix asks the agent to sort it out.`, failure: raw }
}

/** Where a skill comes from, after what its SKILL.md turns off. */
function skillDetail(skill: SkillSummary): string {
  const from = skillSourceLabel(skill.source, skill.built_in)
  // An older server sends neither flag: treat that as on.
  const agents = skill.model_invocable !== false
  const you = skill.user_invocable !== false
  if (!agents && !you) return `Disabled · ${from}`
  if (!agents) return `Only you run this · ${from}`
  if (!you) return `Only agents load it · ${from}`
  return from
}

function connectorDetail(srv: ServerStatus): { detail: string; failure?: string } {
  if (!srv.enabled) return { detail: 'Off' }
  switch (srv.state) {
    case 'ready': return { detail: `${plural(srv.tool_names.length, 'tool')} · connected` }
    case 'starting': return { detail: 'Starting' }
    case 'auth_required': return { detail: 'Needs sign-in' }
    case 'needs_approval': return { detail: 'Waiting for your approval' }
    case 'error': return failedDetail(srv.error)
    default: return { detail: 'Stopped' }
  }
}

/** Fix: a new session whose composer holds what failed, for the agent to sort out. */
function useFixInChat() {
  const draft = useDraftInNewChat()
  return (row: ExtensionRow) => draft(row.kind === 'connectors'
    ? `The connector ${row.title} couldn't start: ${row.failure}. Find out why and fix it.`
    : `The skill ${row.title} can't be read: ${row.failure}. Find out why and fix it.`)
}

export function ExtensionsSettingsPage({
  kind,
  onOpen,
}: {
  /** Which page: Skills or Connectors. */
  kind: ExtensionKind
  onOpen: (section: SettingsSection, name?: string) => void
}) {
  const skillsQ = useSkillFilesQuery()
  // The open workspace's connectors (its `.agents/mcp.json`) list here too.
  const workspace = useAgentStore((st) => st._workspace)
  const mcpQ = useMcpServersQuery({ workspace })
  const fix = useFixInChat()
  const setConnector = useUpdateMcpServerMutation()
  const isPhone = useIsPhone()
  const push = useToastStore((st) => st.push)
  const failed = (title: string, on: boolean) => (err: unknown) =>
    push({ tone: 'error', title: `Couldn't turn ${on ? 'on' : 'off'} ${title}`, description: `${errorMessage(err)} Try again.` })
  const page = PAGE[kind]

  const rows: ExtensionRow[] = kind === 'connectors'
    ? (mcpQ.data?.servers ?? []).map((srv) => ({
      key: `connector:${srv.name}`,
      kind: 'connectors' as const,
      title: srv.gallery?.name ?? srv.project?.name ?? srv.name,
      ...connectorDetail(srv),
      open: () => onOpen('connectors-edit', srv.name),
      // A plugin's or a workspace's connector is switched where it comes from.
      toggle: srv.config && !srv.plugin && !srv.project ? {
        on: srv.enabled,
        pending: setConnector.isPending,
        set: (on: boolean) => setConnector.mutate(
          { name: srv.name, server: { ...srv.config!, enabled: on } },
          { onError: failed(srv.gallery?.name ?? srv.name, on) },
        ),
      } : undefined,
    }))
    : (skillsQ.data?.skills ?? []).map((skill) => ({
      key: `skill:${skill.name}`,
      kind: 'skills' as const,
      title: skill.name,
      ...(skill.valid
        ? { detail: skillDetail(skill), off: skill.model_invocable === false && skill.user_invocable === false }
        : failedDetail(skill.error ?? 'check its file', "its file can't be read")),
      open: () => onOpen('skills-edit', skill.name),
    }))
  const query = kind === 'connectors' ? mcpQ : skillsQ

  const list = (
    <SectionCard>
      <ul className="divide-y divide-(--color-border-subtle)">
        {rows.map((row) => (
          <li key={row.key}>
          <div className="flex items-center gap-2 pr-3">
            <PanelLinkRow
              className="min-w-0 flex-1 pr-0"
              label={row.title}
              labelClassName={cn(row.off && 'text-(--color-text-muted)')}
              hint={row.failure ? <span className="text-(--color-error)">{row.detail}</span> : row.detail}
              onClick={row.open}
            />
            {row.failure && (
              <Button type="button" size="sm" aria-label={`Fix ${row.title}`} onClick={() => fix(row)}>
                Fix
              </Button>
            )}
            {/* One control per row on a phone: the › to its page, which has On/Off. */}
            {row.toggle && !isPhone && (
              <Switch
                aria-label={`${row.toggle.on ? 'Turn off' : 'Turn on'} ${row.title}`}
                checked={row.toggle.on}
                disabled={row.toggle.pending}
                onCheckedChange={row.toggle.set}
              />
            )}
          </div>
          {row.failure && <ErrorDetails of={row.title} error={row.failure} className="px-4 pb-3 -mt-1" />}
          </li>
        ))}
      </ul>
    </SectionCard>
  )

  if (kind === 'connectors') {
    // As on Model providers: what you added, then what you can add. With none
    // added the ready-made list is the page, so there is no empty card.
    return (
      <SettingsPage title={page.title} description={page.description} error={query.error ?? null}>
        {query.isLoading ? (
          <SettingsListSkeleton label={`Loading ${page.noun}`} />
        ) : rows.length > 0 && (
          <section aria-labelledby="connectors-added" className="space-y-2 md:space-y-3">
            <h2 id="connectors-added" className={cn('select-none', TEXT.title)}>
              Added <span className="font-normal tabular-nums text-(--color-text-muted)">{rows.length}</span>
            </h2>
            {list}
          </section>
        )}
        <ConnectorGallery />
      </SettingsPage>
    )
  }

  return (
    <SettingsPage title={page.title} description={page.description} error={query.error ?? null}>
      {query.isLoading ? (
        <SettingsListSkeleton label={`Loading ${page.noun}`} />
      ) : rows.length === 0 ? (
        <SectionCard>
          <EmptyState
            fill={false}
            className="py-6"
            icon={page.icon}
            title={`No ${page.noun} yet`}
            body="Ask for one in any session; it shows here when it is ready."
          />
        </SectionCard>
      ) : list}
    </SettingsPage>
  )
}
