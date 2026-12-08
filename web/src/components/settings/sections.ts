/**
 * Settings section registry.
 *
 * The single source for grouping, order, labels, icons and the one-line
 * descriptions shown in the section list. The sidebar holds four pages, then
 * the Extensions group (Skills, Connectors, Plugins, each its own page), then
 * About; Agent's rows live under it (`SETTINGS_PAGES`) and search still
 * finds each by its name. The content switch stays in SettingsModal because
 * each section takes genuinely different props; it has no default, so a
 * section without a page is a type error there.
 */
import {
  Bot,
  Info,
  KeyRound,
  MonitorSmartphone,
  Plug,
  Puzzle,
  SlidersHorizontal,
  Sparkles,
  type LucideIcon,
} from 'lucide-react'

import {
  parentSection as listOfEditor,
  type SettingsSection,
} from '@/stores/useSettingsStore'

/** The pages in the sidebar. */
export type TopLevelSection = 'general' | 'models' | 'agent' | 'switch_computer' | 'skills' | 'connectors' | 'plugins' | 'about'

type SettingsGroupId = 'main' | 'extensions' | 'footer'

interface SettingsGroupDef {
  id: SettingsGroupId
  /** Shown above the group; only Extensions has one. */
  label: string | null
}

/** The four pages, the Extensions group, then About apart at the bottom. */
export const SETTINGS_GROUPS: readonly SettingsGroupDef[] = [
  { id: 'main', label: null },
  { id: 'extensions', label: 'Extensions' },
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
  agent: { label: 'Agent', description: 'Tools, memory, chats', keywords: ['tools', 'web search', 'blocked files', 'memory', 'sessions', 'workspaces', 'history', 'titles', 'summaries', 'goals'], icon: Bot, group: 'main' },
  // One home: the computers, Remote control (the account) and the local network.
  switch_computer: { label: 'Devices', description: 'Computers, phones, your account', keywords: ['computers', 'server', 'connection', 'backend', 'switch computer', 'remote control', 'account', 'cloud', 'sign in', 'connect your phone'], icon: MonitorSmartphone, group: 'main' },
  skills: { label: 'Skills', description: 'Reusable instruction packs', keywords: ['extensions', 'skill.md', 'instructions'], icon: Sparkles, group: 'extensions' },
  connectors: { label: 'Connectors', description: 'Outside tools and services the agent can use', keywords: ['extensions', 'mcp servers', 'mcp', 'model context protocol'], icon: Plug, group: 'extensions' },
  plugins: { label: 'Plugins', description: 'Skills, connectors and tools from plugins', keywords: ['extensions', 'bundles'], icon: Puzzle, group: 'extensions', capability: 'api.plugins' },
  about: { label: 'About', description: 'Version and updates', keywords: ['about openagentd'], icon: Info, group: 'footer' },
} satisfies Record<TopLevelSection, Omit<SettingsSectionDef, 'id'>>

export const SETTINGS_SECTIONS: readonly SettingsSectionDef[] = (
  Object.entries(SECTION_DEFS) as [TopLevelSection, Omit<SettingsSectionDef, 'id'>][]
).map(([id, def]) => ({ id, ...def }))

/** A page under one in the sidebar: a row of Agent. */
export interface SettingsSubPageDef {
  id: Exclude<SettingsSection, TopLevelSection | `${string}-new` | `${string}-edit`>
  parent: TopLevelSection
  label: string
  description: string
  /** Its other names, for search. */
  keywords?: readonly string[]
  capability?: string
}

/** Agent's rows, each its own page; each found by search under its name. */
export const SETTINGS_PAGES: readonly SettingsSubPageDef[] = [
  { id: 'tools', parent: 'agent', label: 'Tools', description: 'Built-in tools the agent can use', keywords: ['built-in tools', 'capabilities'] },
  { id: 'web_search', parent: 'agent', label: 'Web search', description: 'Free search, Exa, Firecrawl and your models, in order', keywords: ['exa', 'firecrawl', 'search api key', 'search engine', 'duckduckgo', 'google search', 'fallback'] },
  { id: 'blocked_files', parent: 'agent', label: 'Blocked files', description: "Files and folders agents can't read or change", keywords: ['denied paths', 'denied', 'deny'] },
  { id: 'memory', parent: 'agent', label: 'Memory', description: 'Markdown pages shared by every chat' },
  { id: 'sessions', parent: 'agent', label: 'Chats', description: 'Titles, summaries and goals, and how long history is kept', keywords: ['sessions', 'session titles', 'context', 'goals', 'retention', 'history'] },
  { id: 'workspaces', parent: 'agent', label: 'Workspaces', description: 'Messages and groups across workspaces' },
]

const BY_ID = new Map(SETTINGS_SECTIONS.map((s) => [s.id, s]))
const PAGE_BY_ID = new Map<SettingsSection, SettingsSubPageDef>(SETTINGS_PAGES.map((p) => [p.id, p]))

/** The sidebar entry a (possibly nested) section shows under. */
export function sectionDef(section: SettingsSection): SettingsSectionDef | undefined {
  return BY_ID.get(parentSection(section))
}

/** Whether a section is one of the pages in the sidebar. */
export function isTopLevel(section: SettingsSection): section is TopLevelSection {
  return BY_ID.has(section as TopLevelSection)
}

/** Which sidebar page a section belongs to. */
export function parentSection(section: SettingsSection): TopLevelSection {
  const list = listOfEditor(section)
  return PAGE_BY_ID.get(list)?.parent ?? (list as TopLevelSection)
}

/** The name a section's own page goes by: "Tools" under Agent, "Models & keys" for its own. */
export function pageLabel(section: SettingsSection): string {
  const list = listOfEditor(section)
  return PAGE_BY_ID.get(list)?.label ?? BY_ID.get(list as TopLevelSection)?.label ?? 'Settings'
}

/**
 * Where Back goes: an editor to its list (a skill to Skills), a row of Agent
 * to Agent, and a sidebar page to the list of pages.
 */
export function mobileBackTarget(section: SettingsSection): SettingsSection | 'index' {
  const list = listOfEditor(section)
  if (section !== list) return list
  return PAGE_BY_ID.get(section)?.parent ?? 'index'
}
