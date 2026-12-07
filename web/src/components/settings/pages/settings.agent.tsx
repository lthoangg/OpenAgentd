/**
 * Settings → Agent (redesign 5.1, gallery page 6): what the agent may use,
 * what it remembers, and how chats are kept. Each row opens the page for it
 * (Tools, Web search, Blocked files, Memory, Chats, Workspaces) with the
 * page's own name and description from `SETTINGS_PAGES`, so the row and the
 * page never disagree. Chats shows as two rows, its titles, summaries and
 * goals, and History, which lands on its setting.
 */
import { SettingsPage } from '@/components/settings/SettingsPage'
import { SETTINGS_PAGES } from '@/components/settings/sections'
import { useSettingsSectionCounts } from '@/components/settings/useVisibleSections'
import { PanelLinkRow } from '@/components/ui/link-row'
import { PanelSection } from '@/components/ui/panel-section'
import type { SettingsSection } from '@/stores/useSettingsStore'

interface AgentRow {
  section: SettingsSection
  label: string
  description: string
  /** A setting on that page to land on (History). */
  reveal?: string
}

/** A page's row, in its own words. */
function pageRow(section: SettingsSection): AgentRow {
  const page = SETTINGS_PAGES.find((p) => p.id === section)
  return { section, label: page?.label ?? section, description: page?.description ?? '' }
}

const CAN_USE: readonly AgentRow[] = [pageRow('tools'), pageRow('web_search'), pageRow('blocked_files')]

const REMEMBERS: readonly AgentRow[] = [
  pageRow('memory'),
  // Chats is one page in two rows: its naming, summaries and goals, and History.
  { section: 'sessions', label: 'Titles, summaries and goals', description: 'How chats are named, when long ones are summarized, how goals are checked' },
  { section: 'sessions', label: 'History', description: 'How long usage history is kept', reveal: 'History' },
  pageRow('workspaces'),
]

export function AgentSettingsPage({ onOpen }: { onOpen: (section: SettingsSection, reveal?: string) => void }) {
  const counts = useSettingsSectionCounts()
  const row = (item: AgentRow) => (
    <PanelLinkRow
      key={item.label}
      label={item.label}
      hint={item.description}
      // A count beside the row where the page has one ("3 rules").
      count={item.reveal ? null : counts[item.section]}
      onClick={() => onOpen(item.section, item.reveal)}
    />
  )
  return (
    <SettingsPage title="Agent" description="What the agent may use, what it remembers, and how chats are kept.">
      <PanelSection title="What it can use" flush>{CAN_USE.map(row)}</PanelSection>
      <PanelSection title="What it remembers" flush>{REMEMBERS.map(row)}</PanelSection>
    </SettingsPage>
  )
}
