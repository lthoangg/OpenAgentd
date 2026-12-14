/**
 * Settings → Agents: the profiles a session can run as. They come from three
 * places and the nearest wins: this workspace's own, the global ones, and
 * those a plugin adds. A row opens its editor (`settings.agents.$name.tsx`);
 * a plugin's profile is read-only, with Copy to edit. New agent starts an
 * empty one. On a phone the button docks under the list.
 */
import { Plus, Users } from 'lucide-react'

import type { AgentProfile } from '@/api/types'
import { AgentProfileRow, PluginProfileRow } from '@/components/settings/AgentProfileRow'
import { SettingsListSkeleton, SettingsLoadError, SettingsPage } from '@/components/settings/SettingsPage'
import { TEXT } from '@/components/settings/tokens'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { SectionCard } from '@/components/ui/section-card'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useAgentProfilesQuery } from '@/queries'
import { isChatWorkspacePath, useChatWorkspace } from '@/queries/useChatWorkspace'
import { useAgentStore } from '@/stores/useAgentStore'
import type { SettingsSection } from '@/stores/useSettingsStore'
import { cn } from '@/lib/utils'
import { workspaceLabel } from '@/utils/workspace'

/** How the settings store names a profile it opens: `project:reviewer`, `global:openagentd`. */
export function profileKey(profile: Pick<AgentProfile, 'source' | 'name'>): string {
  return `${profile.source}:${profile.name}`
}

/**
 * The workspace whose own profiles the Agents pages show and save, or null.
 * The Chat workspace has no project folder for profiles (the server refuses
 * one there), so it counts as none.
 */
export function useProfileWorkspace(): string | null {
  const workspace = useAgentStore((s) => s._workspace)
  const chat = useChatWorkspace()
  return workspace && !isChatWorkspacePath(workspace, chat) ? workspace : null
}

interface Group {
  key: string
  title: string
  profiles: AgentProfile[]
}

function groupsOf(profiles: readonly AgentProfile[], workspace: string | null): Group[] {
  const groups: Group[] = []
  const project = profiles.filter((p) => p.source === 'project')
  if (workspace && project.length > 0) groups.push({ key: 'project', title: `This workspace (${workspaceLabel(workspace)})`, profiles: project })
  const global = profiles.filter((p) => p.source === 'global')
  if (global.length > 0) groups.push({ key: 'global', title: 'Global', profiles: global })
  const plugins = [...new Set(profiles.filter((p) => p.source === 'plugin').map((p) => p.plugin ?? ''))]
  for (const plugin of plugins) {
    groups.push({
      key: `plugin:${plugin}`,
      title: plugin ? `From plugins (${plugin})` : 'From plugins',
      profiles: profiles.filter((p) => p.source === 'plugin' && (p.plugin ?? '') === plugin),
    })
  }
  return groups
}

export function AgentsSettingsPage({ onOpen }: { onOpen: (section: SettingsSection, name?: string) => void }) {
  const workspace = useProfileWorkspace()
  const query = useAgentProfilesQuery(workspace)
  const isPhone = useIsPhone()
  const groups = groupsOf(query.data?.profiles ?? [], workspace)
  const newAgent = (
    <Button variant="primary" size={isPhone ? 'lg' : 'default'} className={isPhone ? 'w-full' : undefined} onClick={() => onOpen('agents-new', undefined)}>
      <Plus aria-hidden="true" />
      New agent
    </Button>
  )

  return (
    <>
      <SettingsPage
        title="Agents"
        description="Profiles a session can run as. A workspace's own agents beat global ones with the same name."
        actions={isPhone ? undefined : newAgent}
      >
        {query.isLoading ? (
          <SettingsListSkeleton label="Loading agents" />
        ) : query.isError ? (
          <SettingsLoadError message="Couldn't load agents." error={query.error} retrying={query.isFetching} onRetry={() => { void query.refetch() }} />
        ) : groups.length === 0 ? (
          <SectionCard>
            <EmptyState fill={false} className="py-6" icon={Users} title="No agents yet" body="New agent writes one as a Markdown file." />
          </SectionCard>
        ) : groups.map((group) => (
          <section key={group.key} aria-label={`${group.title} ${group.profiles.length}`} className="space-y-2 md:space-y-3">
            <h2 className={cn('select-none', TEXT.title)}>
              {group.title} <span className="font-normal tabular-nums text-(--color-text-muted)">{group.profiles.length}</span>
            </h2>
            <SectionCard>
              <ul className="divide-y divide-(--color-border-subtle)">
                {group.profiles.map((profile) => (
                  <li key={profileKey(profile)}>
                    {profile.source === 'plugin'
                      ? <PluginProfileRow profile={profile} onCopy={() => onOpen('agents-new', profile.name)} />
                      : <AgentProfileRow profile={profile} onOpen={() => onOpen('agents-edit', profileKey(profile))} />}
                  </li>
                ))}
              </ul>
            </SectionCard>
          </section>
        ))}
      </SettingsPage>
      {isPhone && (
        <div className="shrink-0 border-t border-(--color-border-subtle) bg-(--bg-page) px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {newAgent}
        </div>
      )}
    </>
  )
}
