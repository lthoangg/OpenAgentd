/**
 * Settings section registry.
 *
 * The single source for grouping, order, labels, icons and the one-line
 * descriptions shown in the phone section list. The content switch stays in
 * SettingsModal because each section takes genuinely different props; it has
 * no default, so a section without a page is a type error there.
 */
import {
  Brain,
  Globe,
  Info,
  KeyRound,
  MessagesSquare,
  Monitor,
  MonitorSmartphone,
  Plug,
  Puzzle,
  Search,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Waypoints,
  Wrench,
  type LucideIcon,
} from 'lucide-react'

import {
  parentSection as parentSectionId,
  type SettingsSection,
} from '@/stores/useSettingsStore'

/**
 * Sections that own a sidebar entry: every section but the `-new` / `-edit`
 * drill-down editors. Derived, so a new id in `SETTINGS_SECTION_IDS` is one.
 */
export type TopLevelSection = Exclude<SettingsSection, `${string}-new` | `${string}-edit`>

type SettingsGroupId = 'basics' | 'agent' | 'work' | 'devices' | 'footer'

interface SettingsGroupDef {
  id: SettingsGroupId
  /** Shown above the group; the footer (About) has none. */
  label: string | null
}

/**
 * Grouped by what a page is about: what everyone sets once (Basics), what
 * shapes the agent (Agent), how sessions and workspaces behave (Work), and
 * which computers and phones reach each other (Devices). About sits apart at
 * the bottom.
 */
export const SETTINGS_GROUPS: readonly SettingsGroupDef[] = [
  { id: 'basics', label: 'Basics' },
  { id: 'agent', label: 'Agent' },
  { id: 'work', label: 'Work' },
  { id: 'devices', label: 'Devices' },
  { id: 'footer', label: null },
]

export interface SettingsSectionDef {
  id: TopLevelSection
  /** Sidebar label. */
  label: string
  /** One line shown under the label in the phone section list. */
  description: string
  /**
   * Words search also finds the section by and the page never shows: the
   * names it had before (Providers, MCP servers, Server…).
   */
  keywords?: readonly string[]
  icon: LucideIcon
  group: SettingsGroupId
  /** Shown only when the backend advertises this capability (see `useServerCapability`). */
  capability?: string
  /** Shown only inside the desktop app (it controls the builtin backend). */
  desktopOnly?: boolean
}

/**
 * One entry per top-level section, in sidebar order. `satisfies` makes a
 * section without an entry a type error here, so adding an id to
 * `SETTINGS_SECTION_IDS` cannot leave it out of the sidebar and search.
 */
const SECTION_DEFS = {
  // Basics
  general: { label: 'General', description: 'Theme, text size and how chats show', keywords: ['appearance', 'look'], icon: SlidersHorizontal, group: 'basics' },
  models: { label: 'Models', description: 'The default model, and the accounts and API keys models come from', keywords: ['providers', 'provider', 'default model', 'thinking level'], icon: KeyRound, group: 'basics' },
  desktop: { label: 'Desktop', description: 'Opening at login, the notch and the desktop pet', keywords: ['startup', 'autostart'], icon: Monitor, group: 'basics', desktopOnly: true },
  // Agent
  tools: { label: 'Tools', description: 'Built-in tools the agent can use', keywords: ['agent', 'built-in tools', 'capabilities'], icon: Wrench, group: 'agent' },
  skills: { label: 'Skills', description: 'Reusable instruction packs', icon: Sparkles, group: 'agent' },
  connectors: { label: 'Connectors', description: 'Outside tools and services the agent can use', keywords: ['mcp servers', 'mcp', 'model context protocol'], icon: Plug, group: 'agent' },
  plugins: { label: 'Plugins', description: 'Skills, connectors and tools from plugins', icon: Puzzle, group: 'agent', capability: 'api.plugins' },
  memory: { label: 'Memory', description: 'Shared Markdown knowledge base', icon: Brain, group: 'agent' },
  web_search: { label: 'Web search', description: 'Free search, Exa, Firecrawl and your models, in order', keywords: ['exa', 'firecrawl', 'search api key', 'search engine', 'duckduckgo', 'google search', 'fallback'], icon: Search, group: 'agent' },
  // Work
  sessions: { label: 'Sessions', description: 'Names, summaries, goals and history', keywords: ['session titles', 'context', 'goals', 'retention'], icon: MessagesSquare, group: 'work' },
  workspaces: { label: 'Workspaces', description: 'Messages and groups across workspaces', icon: Waypoints, group: 'work' },
  blocked_files: { label: 'Blocked files', description: 'Files and folders agents cannot read or change', keywords: ['denied paths', 'denied', 'deny'], icon: Shield, group: 'work' },
  browser: { label: 'Browser', description: 'Sites the agent may use in the Browser tab', keywords: ['sites', 'websites', 'web', 'cookies', 'preview'], icon: Globe, group: 'work' },
  secrets: { label: 'Secrets', description: 'Keys the agent uses without seeing them', keywords: ['api keys', 'tokens', 'env', 'credentials', 'environment variables'], icon: KeyRound, group: 'work' },
  // Devices
  // One home: the computers, Remote control (the account) and the local network.
  switch_computer: { label: 'Devices', description: 'Which computer this app uses, and which devices can reach it', keywords: ['computers', 'server', 'connection', 'backend', 'switch computer', 'remote control', 'account', 'cloud', 'sign in', 'connect your phone'], icon: MonitorSmartphone, group: 'devices' },
  // Footer
  about: { label: 'About', description: 'Version, updates and community', keywords: ['about openagentd'], icon: Info, group: 'footer' },
} satisfies Record<TopLevelSection, Omit<SettingsSectionDef, 'id'>>

export const SETTINGS_SECTIONS: readonly SettingsSectionDef[] = (
  Object.entries(SECTION_DEFS) as [TopLevelSection, Omit<SettingsSectionDef, 'id'>][]
).map(([id, def]) => ({ id, ...def }))

const BY_ID = new Map(SETTINGS_SECTIONS.map((s) => [s.id, s]))

/** Registry entry for a (possibly drilled-down) section. */
export function sectionDef(section: SettingsSection): SettingsSectionDef | undefined {
  return BY_ID.get(parentSection(section))
}

/** Which top-level section a (possibly drilled-down) section belongs to. */
export function parentSection(section: SettingsSection): TopLevelSection {
  return parentSectionId(section) as TopLevelSection
}

/**
 * Where the phone Back button goes: a drill-down (skill / MCP editor) returns
 * to its list, a top-level section returns to the section list.
 */
export function mobileBackTarget(section: SettingsSection): TopLevelSection | 'index' {
  const parent = parentSection(section)
  return section !== parent ? parent : 'index'
}
