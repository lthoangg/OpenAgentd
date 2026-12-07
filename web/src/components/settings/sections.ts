/**
 * Settings section registry.
 *
 * The single source for grouping, order, labels, icons and the one-line
 * descriptions shown in the section list. Six pages sit in the sidebar
 * (redesign 5.1, gallery page 6); today's other pages live under them
 * (`SETTINGS_PAGES`) and search still finds each by its name. The content
 * switch stays in SettingsModal because each section takes genuinely
 * different props; it has no default, so a section without a page is a type
 * error there.
 */
import {
  Bot,
  Info,
  KeyRound,
  MonitorSmartphone,
  Puzzle,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react'

import {
  parentSection as listOfEditor,
  type SettingsSection,
} from '@/stores/useSettingsStore'

/** The six pages in the sidebar. */
export type TopLevelSection = 'general' | 'models' | 'extensions' | 'agent' | 'switch_computer' | 'about'

type SettingsGroupId = 'main' | 'footer'

interface SettingsGroupDef {
  id: SettingsGroupId
  /** Shown above the group; neither has one now. */
  label: string | null
}

/** The five pages, then About apart at the bottom. */
export const SETTINGS_GROUPS: readonly SettingsGroupDef[] = [
  { id: 'main', label: null },
  { id: 'footer', label: null },
]

export interface SettingsSectionDef {
  id: TopLevelSection
  /** Sidebar label. */
  label: string
  /** One line shown under the label in the section list. */
  description: string
  /**
   * Words search also finds the section by and the page never shows: the
   * names of the pages it took in (Secrets, Desktop, Providers…).
   */
  keywords?: readonly string[]
  icon: LucideIcon
  group: SettingsGroupId
  /** Shown only when the backend advertises this capability (see `useServerCapability`). */
  capability?: string
  /** Shown only inside the desktop app (it controls the builtin backend). */
  desktopOnly?: boolean
}

const SECTION_DEFS = {
  general: { label: 'General', description: 'Theme, text size, how chats show', keywords: ['appearance', 'look'], icon: SlidersHorizontal, group: 'main' },
  models: { label: 'Models & keys', description: 'Default model, providers, keys', keywords: ['models', 'providers', 'provider', 'default model', 'thinking level', 'secrets', 'api keys', 'tokens', 'credentials', 'environment variables'], icon: KeyRound, group: 'main' },
  extensions: { label: 'Extensions', description: 'Skills, connectors, plugins', keywords: ['skills', 'connectors', 'plugins'], icon: Puzzle, group: 'main' },
  agent: { label: 'Agent', description: 'Tools, memory, chats', keywords: ['tools', 'web search', 'blocked files', 'memory', 'sessions', 'workspaces', 'history', 'titles', 'summaries', 'goals'], icon: Bot, group: 'main' },
  // One home: the computers, Remote control (the account) and the local network.
  switch_computer: { label: 'Devices', description: 'Computers, phones, your account', keywords: ['computers', 'server', 'connection', 'backend', 'switch computer', 'remote control', 'account', 'cloud', 'sign in', 'connect your phone'], icon: MonitorSmartphone, group: 'main' },
  about: { label: 'About', description: 'Version and updates', keywords: ['about openagentd'], icon: Info, group: 'footer' },
} satisfies Record<TopLevelSection, Omit<SettingsSectionDef, 'id'>>

export const SETTINGS_SECTIONS: readonly SettingsSectionDef[] = (
  Object.entries(SECTION_DEFS) as [TopLevelSection, Omit<SettingsSectionDef, 'id'>][]
).map(([id, def]) => ({ id, ...def }))

/** A page under one of the six: a row of Agent, or Extensions of one kind. */
export interface SettingsSubPageDef {
  id: Exclude<SettingsSection, TopLevelSection | `${string}-new` | `${string}-edit`>
  parent: TopLevelSection
  label: string
  description: string
  /** Its other names, for search. */
  keywords?: readonly string[]
  capability?: string
}

/** Today's pages, under the page that holds them now; each found by search under its name. */
export const SETTINGS_PAGES: readonly SettingsSubPageDef[] = [
  { id: 'tools', parent: 'agent', label: 'Tools', description: 'Built-in tools the agent can use', keywords: ['built-in tools', 'capabilities'] },
  { id: 'web_search', parent: 'agent', label: 'Web search', description: 'Free search, Exa, Firecrawl and your models, in order', keywords: ['exa', 'firecrawl', 'search api key', 'search engine', 'duckduckgo', 'google search', 'fallback'] },
  { id: 'blocked_files', parent: 'agent', label: 'Blocked files', description: "Files and folders agents can't read or change", keywords: ['denied paths', 'denied', 'deny'] },
  { id: 'memory', parent: 'agent', label: 'Memory', description: 'Markdown pages shared by every chat' },
  { id: 'sessions', parent: 'agent', label: 'Chats', description: 'Titles, summaries and goals, and how long history is kept', keywords: ['sessions', 'session titles', 'context', 'goals', 'retention', 'history'] },
  { id: 'workspaces', parent: 'agent', label: 'Workspaces', description: 'Messages and groups across workspaces' },
  { id: 'skills', parent: 'extensions', label: 'Skills', description: 'Reusable instruction packs' },
  { id: 'connectors', parent: 'extensions', label: 'Connectors', description: 'Outside tools and services the agent can use', keywords: ['mcp servers', 'mcp', 'model context protocol'] },
  { id: 'plugins', parent: 'extensions', label: 'Plugins', description: 'Skills, connectors and tools from plugins', capability: 'api.plugins' },
]

const BY_ID = new Map(SETTINGS_SECTIONS.map((s) => [s.id, s]))
const PAGE_BY_ID = new Map<SettingsSection, SettingsSubPageDef>(SETTINGS_PAGES.map((p) => [p.id, p]))

/** The sidebar entry a (possibly nested) section shows under. */
export function sectionDef(section: SettingsSection): SettingsSectionDef | undefined {
  return BY_ID.get(parentSection(section))
}

/** Whether a section is one of the six pages in the sidebar. */
export function isTopLevel(section: SettingsSection): section is TopLevelSection {
  return BY_ID.has(section as TopLevelSection)
}

/** Which of the six pages a section belongs to. */
export function parentSection(section: SettingsSection): TopLevelSection {
  const list = listOfEditor(section)
  return PAGE_BY_ID.get(list)?.parent ?? (list as TopLevelSection)
}

/** The name a section's own page goes by: "Tools" under Agent, "Models & keys" for its own. */
export function pageLabel(section: SettingsSection): string {
  const list = listOfEditor(section)
  return PAGE_BY_ID.get(list)?.label ?? BY_ID.get(list as TopLevelSection)?.label ?? 'Settings'
}

/** Pages that are their parent's own list, filtered (Extensions of one kind), not a page under it. */
const FILTERED_VIEWS: ReadonlySet<SettingsSection> = new Set(['skills', 'connectors'])

/**
 * Where Back goes: an editor to its list, a page under one of the six to that
 * page (a row of Agent to Agent, Plugins to Extensions), and a page
 * (Extensions of one kind included, which is the Extensions list) to the list
 * of six.
 */
export function mobileBackTarget(section: SettingsSection): SettingsSection | 'index' {
  const list = listOfEditor(section)
  if (section !== list) return list
  const page = PAGE_BY_ID.get(section)
  return page && !FILTERED_VIEWS.has(section) ? page.parent : 'index'
}
