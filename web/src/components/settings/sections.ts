/**
 * Settings section registry.
 *
 * The single source for grouping, order, labels, icons and the one-line
 * descriptions shown in the section list. Every page is a row of the
 * sidebar, under a heading for what it is about: General, Agent (Model
 * providers and Agents first, then what the agent uses and remembers), Remote control,
 * Extensions (Skills, Connectors, Plugins), then About apart at the bottom.
 * No page is a list of links to others. The content switch stays in
 * SettingsModal because each section takes genuinely different props; it
 * has no default, so a section without a page is a type error there.
 */
import {
  AppWindow,
  BookOpen,
  Bot,
  FolderTree,
  Globe,
  Info,
  Keyboard,
  KeyRound,
  MessageSquare,
  MessagesSquare,
  Mic,
  MonitorSmartphone,
  Palette,
  Plug,
  Puzzle,
  Server,
  ShieldCheck,
  Sparkles,
  Wrench,
  type LucideIcon,
} from 'lucide-react'

import {
  parentSection as listOfEditor,
  type SettingsSection,
} from '@/stores/useSettingsStore'

/** The pages in the sidebar: every section but an editor. */
export type TopLevelSection = Exclude<SettingsSection, `${string}-new` | `${string}-edit` | 'account_devices-account'>

type SettingsGroupId = 'general' | 'agent' | 'remote' | 'extensions' | 'footer'

interface SettingsGroupDef {
  id: SettingsGroupId
  /** The heading over the group's rows; About's group has none. */
  label: string | null
}

/** The headings, in order, then About apart at the bottom. */
export const SETTINGS_GROUPS: readonly SettingsGroupDef[] = [
  { id: 'general', label: 'General' },
  { id: 'agent', label: 'Agent' },
  { id: 'remote', label: 'Remote control' },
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
   * names of the pages it took in (Desktop, Providers…).
   */
  keywords?: readonly string[]
  icon: LucideIcon
  group: SettingsGroupId
  /** Shown only when the backend advertises this capability (see `useServerCapability`). */
  capability?: string
  /** Shown only inside the desktop app (it controls the builtin backend). */
  desktopOnly?: boolean
  /** Shown on a touch phone only once a hardware keyboard has been used (`useHardwareKeyboard`). */
  keyboardOnly?: boolean
  /**
   * Shown in the desktop and phone apps whatever the server offers (they
   * reach the account themselves); elsewhere only with `capability`.
   */
  inApps?: boolean
}

const SECTION_DEFS = {
  // General: how the app looks and how sessions show on this device, then the desktop app's own.
  appearance: { label: 'Appearance', description: 'Theme and text size', keywords: ['general', 'look', 'dark mode'], icon: Palette, group: 'general' },
  keyboard: { label: 'Keyboard shortcuts', description: 'Change any shortcut, for the app and for plugins', keywords: ['general', 'keys', 'keymap', 'keybindings', 'hotkeys', 'rebind'], icon: Keyboard, group: 'general', capability: 'api.keybindings', keyboardOnly: true },
  chat: { label: 'Session view', description: 'How much detail sessions show, how wide they are, and when previews open', keywords: ['general', 'transcript'], icon: MessageSquare, group: 'general' },
  voice: { label: 'Voice', description: 'Talk instead of typing: languages and microphone', keywords: ['general', 'speech', 'dictation', 'dictate', 'microphone', 'mic', 'speech to text', 'transcription'], icon: Mic, group: 'general' },
  desktop: { label: 'Desktop app', description: 'Open at login, the notch', keywords: ['general', 'desktop', 'this mac', 'startup'], icon: AppWindow, group: 'general', desktopOnly: true },
  // Agent: what it runs on, then what it may use and what it remembers.
  models: { label: 'Model providers', description: 'Providers, keys and accounts', keywords: ['agent', 'models', 'providers', 'provider', 'api keys', 'tokens', 'credentials', 'environment variables'], icon: KeyRound, group: 'agent' },
  agents: { label: 'Agents', description: 'Agent files: the model and instructions of each', keywords: ['agent', 'agent profile', 'profiles', 'openagentd.md', 'default model', 'subagent', 'helper', 'team', 'persona', 'role', 'instructions'], icon: Bot, group: 'agent' },
  tools: { label: 'Tools', description: 'Built-in tools the agent can use', keywords: ['agent', 'built-in tools', 'capabilities'], icon: Wrench, group: 'agent' },
  permissions: { label: 'Permissions', description: 'Which tool calls run, ask first, or are refused', keywords: ['agent', 'approval', 'approve', 'allow', 'deny', 'ask', 'rules', 'restricted', 'developer', 'preset', 'ask first', 'shell off'], icon: ShieldCheck, group: 'agent' },
  web_search: { label: 'Web search', description: 'Free search, Exa, Firecrawl, treg and your models, in order', keywords: ['agent', 'exa', 'firecrawl', 'treg', 'search api key', 'search engine', 'duckduckgo', 'google search', 'fallback'], icon: Globe, group: 'agent' },
  memory: { label: 'Memory', description: 'Markdown pages shared by every session', keywords: ['agent'], icon: BookOpen, group: 'agent' },
  sessions: { label: 'Sessions', description: 'Titles, summaries and goals, and how long history is kept', keywords: ['agent', 'sessions', 'session titles', 'context', 'goals', 'retention', 'history'], icon: MessagesSquare, group: 'agent' },
  workspaces: { label: 'Workspaces', description: 'Messages and groups across workspaces', keywords: ['agent'], icon: FolderTree, group: 'agent' },
  // Remote control: the computers this app reaches without the account, then the account's.
  local_servers: { label: 'Local servers', description: 'This computer, the ones added by address, your network', keywords: ['devices', 'computers', 'server', 'connection', 'backend', 'switch computer', 'local network', 'lan'], icon: Server, group: 'remote' },
  account_devices: { label: 'Account devices', description: "Your account's computers and phones", keywords: ['devices', 'remote control', 'account', 'cloud', 'sign in', 'connect your phone', 'add a device', 'phones'], icon: MonitorSmartphone, group: 'remote', capability: 'api.cloud', inApps: true },
  skills: { label: 'Skills', description: 'Reusable instruction packs', keywords: ['extensions', 'skill.md', 'instructions'], icon: Sparkles, group: 'extensions' },
  connectors: { label: 'Connectors', description: 'Outside tools and services the agent can use', keywords: ['extensions', 'mcp servers', 'mcp', 'model context protocol'], icon: Plug, group: 'extensions' },
  plugins: { label: 'Plugins', description: 'Skills, connectors, tools and agents from plugins', keywords: ['extensions', 'bundles'], icon: Puzzle, group: 'extensions', capability: 'api.plugins' },
  about: { label: 'About', description: 'Version, updates and the usage count', keywords: ['about openagentd', 'usage count', 'privacy', 'telemetry', 'analytics', 'do not track'], icon: Info, group: 'footer' },
} satisfies Record<TopLevelSection, Omit<SettingsSectionDef, 'id'>>

export const SETTINGS_SECTIONS: readonly SettingsSectionDef[] = (
  Object.entries(SECTION_DEFS) as [TopLevelSection, Omit<SettingsSectionDef, 'id'>][]
).map(([id, def]) => ({ id, ...def }))

const BY_ID = new Map(SETTINGS_SECTIONS.map((s) => [s.id, s]))

/** The sidebar row a (possibly nested) section shows under. */
export function sectionDef(section: SettingsSection): SettingsSectionDef | undefined {
  return BY_ID.get(parentSection(section))
}

/** Which sidebar row a section belongs to: an editor's list, else itself. */
export function parentSection(section: SettingsSection): TopLevelSection {
  return listOfEditor(section) as TopLevelSection
}

/** The name a section's page goes by: its sidebar row's. */
export function pageLabel(section: SettingsSection): string {
  return sectionDef(section)?.label ?? 'Settings'
}

/** "Agent → Web search": the heading and the row, as a sentence names a page. */
export function pagePath(section: SettingsSection): string {
  const def = sectionDef(section)
  const heading = SETTINGS_GROUPS.find((g) => g.id === def?.group)?.label
  return heading ? `${heading} → ${pageLabel(section)}` : pageLabel(section)
}

/** Where Back goes: an editor to its list (a skill to Skills), a page to the list of pages. */
export function mobileBackTarget(section: SettingsSection): SettingsSection | 'index' {
  const list = listOfEditor(section)
  return section !== list ? list : 'index'
}
