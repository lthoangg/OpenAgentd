/**
 * useSettingsStore — controls the VS Code–style settings modal.
 *
 * Navigation is self-contained: section + optional selectedName covers
 * the skill and MCP drill-down editors. The coding agent is a fixed editor.
 *
 * The last visited section is persisted, so reopening settings returns you
 * where you left off instead of resetting to About every time. Drill-down
 * views are collapsed to their parent list on rehydrate, because the item they
 * pointed at (a skill or MCP server) may since have been deleted.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { immer } from 'zustand/middleware/immer'
import { useUIStore, _registerCloseSettings } from './useUIStore'

/**
 * Every page Settings can show, each a row of the sidebar (`sections.ts`).
 * `-new` / `-edit` are the drill-down editors of a list.
 */
const SETTINGS_SECTION_IDS = [
  // General: Appearance, Chat, Voice, and the desktop app's own page.
  'appearance',
  'keyboard',
  'chat',
  'voice',
  'desktop',
  // Remote control: Local servers, Account devices.
  'local_servers',
  'account_devices',
  // The phone's own account, a page under Account devices.
  'account_devices-account',
  'about',
  // Agent: Model providers (a phone opens one provider as its own page), then
  // what the agent uses and remembers.
  'models',
  'models-edit',
  'agents',
  'tools',
  'web_search',
  'permissions',
  'memory',
  'sessions',
  'workspaces',
  // Extensions, one page per kind, and the editors a row opens.
  'skills',
  'skills-new',
  'skills-edit',
  'connectors',
  'connectors-new',
  'connectors-edit',
  'plugins',
] as const

export type SettingsSection = (typeof SETTINGS_SECTION_IDS)[number]

/** Whether `value` names a section (a saved or linked id may be stale). */
function isSettingsSection(value: unknown): value is SettingsSection {
  return (SETTINGS_SECTION_IDS as readonly unknown[]).includes(value)
}

/**
 * Pages that joined or split into others, by their old id, for a saved
 * section and a `/settings/<page>` link: Secrets (Model providers); General,
 * Devices, Extensions and Agent split into their pages, each opening on its
 * first (Appearance, Local servers, Skills, Model providers), and the old
 * Remote control page is Account devices; Blocked files is gone, so Tools
 * opens.
 */
export const MOVED_SECTIONS: Readonly<Record<string, SettingsSection>> = {
  remote: 'account_devices',
  switch_computer: 'local_servers',
  secrets: 'models',
  general: 'appearance',
  extensions: 'skills',
  agent: 'models',
  blocked_files: 'tools',
}

/**
 * Sections that are lists with `-new` / `-edit` drill-down views. Declared here
 * next to the union it describes, so the store and the section registry share
 * one definition instead of both hardcoding the same prefixes.
 */
const DRILL_DOWN_FAMILIES = ['skills', 'connectors', 'models', 'account_devices'] as const

/**
 * Collapses a drill-down section to the list it belongs to. Used for restoring
 * persisted state (an editor without a valid `selectedName` would render an
 * empty pane) and for sidebar highlighting.
 */
export function parentSection(section: SettingsSection): SettingsSection {
  return DRILL_DOWN_FAMILIES.find((f) => section.startsWith(f)) ?? section
}

interface SettingsStore {
  open: boolean
  dirtyDrafts: Record<string, boolean>
  pendingNavigation: { section?: SettingsSection; name?: string | null; close?: boolean; index?: boolean } | null
  setDraftDirty: (id: string, dirty: boolean) => void
  resolvePendingNavigation: (discard: boolean) => void
  /**
   * Counts Discards. Settings keys its page on it, so a discarded page
   * remounts without its edits: on a phone the page stays mounted under the
   * list, and kept the text it was told to drop.
   */
  discards: number
  section: SettingsSection
  /** Name param for editor views (skills-edit, connectors-edit). */
  selectedName: string | null
  /**
   * Phones show either the grouped section list (`index`) or one section
   * full-screen. Desktop always shows sidebar + section and ignores this.
   * Not persisted: reopening without a target always starts at the list.
   */
  mobileView: 'index' | 'section'
  /**
   * Opens the modal. Omit `section` to resume the last visited one; pass it
   * explicitly to jump somewhere specific (e.g. `openSettings('models')`
   * from the missing-credentials prompt). On phones, omitting it opens the
   * section list; passing it opens that section directly.
   */
  openSettings: (section?: SettingsSection, name?: string | null) => void
  /**
   * A marketplace plugin a link asked to install (`openagentd://plugin/<id>`,
   * `/settings/plugins?install=<id>`). The marketplace opens its install
   * dialog once and clears it; the link itself installs nothing. Not persisted.
   */
  pluginToInstall: string | null
  setPluginToInstall: (id: string | null) => void
  setSection: (section: SettingsSection, name?: string | null) => void
  /** Phones: back to the section list, guarded by the unsaved-changes prompt. */
  showIndex: () => void
  closeSettings: () => void
}

export const useSettingsStore = create<SettingsStore>()(
  persist(
    immer((set, get) => {
      // Register closeSettings with UIStore so its toggle actions can close
      // the settings modal without creating a circular import.
      _registerCloseSettings(() => useSettingsStore.getState().closeSettings())

      return {
        open: false,
        dirtyDrafts: {},
        pendingNavigation: null,
        discards: 0,
        setDraftDirty: (id, dirty) => set((state) => {
          if (dirty) state.dirtyDrafts[id] = true
          else delete state.dirtyDrafts[id]
        }),
        resolvePendingNavigation: (discard) => set((state) => {
          const pending = state.pendingNavigation
          state.pendingNavigation = null
          if (!discard || !pending) return
          state.dirtyDrafts = {}
          state.discards += 1
          if (pending.close) state.open = false
          else if (pending.index) state.mobileView = 'index'
          else if (pending.section) {
            state.section = pending.section
            state.selectedName = pending.name ?? null
            state.mobileView = 'section'
          }
        }),
        section: 'appearance',
        selectedName: null,
        mobileView: 'index',
        pluginToInstall: null,
        setPluginToInstall: (id) => set((state) => { state.pluginToInstall = id }),
        openSettings: (section, name = null) => {
          if (get().open && section !== undefined && Object.keys(get().dirtyDrafts).length) {
            get().setSection(section, name)
            return
          }
          useUIStore.getState().closeAll()
          set((state) => {
            state.open = true
            // `undefined` means "resume where the user left off".
            if (section !== undefined) {
              state.section = section
              state.selectedName = name ?? null
              state.mobileView = 'section'
            } else {
              state.mobileView = 'index'
            }
          })
        },
        setSection: (section, name = null) =>
          set((state) => {
            if (section === state.section && name === state.selectedName) {
              state.mobileView = 'section'
              return
            }
            if (Object.keys(state.dirtyDrafts).length) {
              state.pendingNavigation = { section, name }
              return
            }
            state.section = section
            state.selectedName = name ?? null
            state.mobileView = 'section'
          }),
        showIndex: () =>
          set((state) => {
            if (state.mobileView === 'index') return
            if (Object.keys(state.dirtyDrafts).length) {
              state.pendingNavigation = { index: true }
              return
            }
            state.mobileView = 'index'
          }),
        closeSettings: () =>
          set((state) => {
            if (Object.keys(state.dirtyDrafts).length) {
              state.pendingNavigation = { close: true }
              return
            }
            state.open = false
          }),
      }
    }),
    {
      name: 'oa.settingsStore',
      // `open` is deliberately excluded: the modal should never reappear on
      // its own after a reload.
      partialize: (state) => ({ section: parentSection(state.section) }),
      // A section saved under an id that no longer exists opens Appearance, the first page.
      merge: (persisted, current) => {
        const saved = (persisted as { section?: unknown } | undefined)?.section
        if (typeof saved === 'string' && MOVED_SECTIONS[saved]) return { ...current, section: MOVED_SECTIONS[saved] }
        return { ...current, section: isSettingsSection(saved) ? parentSection(saved) : 'appearance' }
      },
    },
  ),
)
