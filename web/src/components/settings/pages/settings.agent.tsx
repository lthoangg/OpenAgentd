/**
 * Settings → Agent (redesign 5.1, gallery page 6): what the agent may use,
 * what it remembers, and how chats are kept. Each row opens today's page
 * for it (Tools, Web search, Blocked files, Memory, Sessions, Workspaces);
 * their insides do not change. Sessions shows as two rows, its titles,
 * summaries and goals, and History, which lands on its setting.
 */
import { ChevronRight } from 'lucide-react'

import { SettingsPage } from '@/components/settings/SettingsPage'
import { ICON_SIZE } from '@/components/settings/tokens'
import { useSettingsSectionCounts } from '@/components/settings/useVisibleSections'
import { PanelSection } from '@/components/ui/panel-section'
import { TEXT } from '@/components/ui/panel-tokens'
import { cn } from '@/lib/utils'
import type { SettingsSection } from '@/stores/useSettingsStore'

interface AgentRow {
  section: SettingsSection
  label: string
  description: string
  /** A setting on that page to land on (History). */
  reveal?: string
}

const CAN_USE: readonly AgentRow[] = [
  { section: 'tools', label: 'Tools', description: 'Built-in tools the agent can use' },
  { section: 'web_search', label: 'Web search', description: 'Free search, Exa, Firecrawl and your models, in order' },
  { section: 'blocked_files', label: 'Blocked files', description: "Files and folders agents can't read or change" },
]

const REMEMBERS: readonly AgentRow[] = [
  { section: 'memory', label: 'Memory', description: 'Markdown pages shared by every chat' },
  { section: 'sessions', label: 'Titles, summaries and goals', description: 'How chats are named, when long ones are summarized, how goals are checked' },
  { section: 'sessions', label: 'History', description: 'How long usage history is kept', reveal: 'History' },
  { section: 'workspaces', label: 'Workspaces', description: 'Messages and groups across workspaces' },
]

export function AgentSettingsPage({ onOpen }: { onOpen: (section: SettingsSection, reveal?: string) => void }) {
  const counts = useSettingsSectionCounts()
  const row = (item: AgentRow) => {
    // A count says more than the description where there is one ("3 rules").
    const count = counts[item.section]
    return (
      <button
        key={item.label}
        type="button"
        onClick={() => onOpen(item.section, item.reveal)}
        className={cn(
          'flex min-h-(--phone-control) w-full items-center gap-3 px-4 py-2.5 text-left',
          'transition-colors duration-(--motion-instant) pointer-fine:hover:bg-(--color-fill-hover) active:bg-(--bg-key)/60',
          'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--focus-ring)',
        )}
      >
        <span className="min-w-0 flex-1">
          <span data-row-label="" className={cn('block truncate', TEXT.label)}>{item.label}</span>
          <span className={cn('block line-clamp-2', TEXT.hint)}>{item.reveal || !count ? item.description : `${count} · ${item.description}`}</span>
        </span>
        <ChevronRight size={ICON_SIZE} aria-hidden="true" className="shrink-0 text-(--color-text-muted)" />
      </button>
    )
  }
  return (
    <SettingsPage title="Agent" description="What the agent may use, what it remembers, and how chats are kept.">
      <PanelSection title="What it can use" flush>{CAN_USE.map(row)}</PanelSection>
      <PanelSection title="What it remembers" flush>{REMEMBERS.map(row)}</PanelSection>
    </SettingsPage>
  )
}
