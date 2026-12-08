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
 * Every page Settings can show: the ones in the sidebar, then the pages under
 * them (`sections.ts`). `-new` / `-edit` are the drill-down editors of a list.
 */
export const SETTINGS_SECTION_IDS = [
  // The sidebar: General, Models & keys, Agent, Devices, the Extensions
  // group (Skills, Connectors, Plugins), About.
  'general',
  'models',
  'agent',
  'switch_computer',
  'about',
  // Extensions, one page per kind, and the editors a row opens.
  'skills',
  'skills-new',
  'skills-edit',
  'connectors',
  'connectors-new',
  'connectors-edit',
  'plugins',
  // The rows of Agent, each its own page.
  'tools',
  'web_search',
  'memory',
  'sessions',
  'workspaces',
] as const

export type SettingsSection = (typeof SETTINGS_SECTION_IDS)[number]

/** Whether `value` names a section (a saved or linked id may be stale). */
export function isSettingsSection(value: unknown): value is SettingsSection {
  return (SETTINGS_SECTION_IDS as readonly unknown[]).includes(value)
}

/**
 * Sections that are lists with `-new` / `-edit` drill-down views. Declared here
 * next to the union it describes, so the store and the section registry share
 * one definition instead of both hardcoding the same prefixes.
 */
const DRILL_DOWN_FAMILIES = ['skills', 'connectors'] as const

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
  section: SettingsSection
  /** Name param for editor views (skills-edit, mcp-edit). */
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
        setDraftDirty: (id, dirty) => set((state) => {
          if (dirty) state.dirtyDrafts[id] = true
          else delete state.dirtyDrafts[id]
        }),
        resolvePendingNavigation: (discard) => set((state) => {
          const pending = state.pendingNavigation
          state.pendingNavigation = null
          if (!discard || !pending) return
          state.dirtyDrafts = {}
          if (pending.close) state.open = false
          else if (pending.index) state.mobileView = 'index'
          else if (pending.section) {
            state.section = pending.section
            state.selectedName = pending.name ?? null
            state.mobileView = 'section'
          }
        }),
        section: 'general',
        selectedName: null,
        mobileView: 'index',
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
      // A section saved under an id that no longer exists opens General.
      merge: (persisted, current) => {
        const saved = (persisted as { section?: unknown } | undefined)?.section
        // Pages that joined another: Remote control (Devices), Desktop (General),
        // Secrets (Models & keys); Extensions split into its kinds, Skills first;
        // Blocked files is gone, so its parent, Agent, opens.
        const moved: Record<string, SettingsSection> = { remote: 'switch_computer', desktop: 'general', secrets: 'models', extensions: 'skills', blocked_files: 'agent' }
        if (typeof saved === 'string' && moved[saved]) return { ...current, section: moved[saved] }
        return { ...current, section: isSettingsSection(saved) ? parentSection(saved) : 'general' }
      },
    },
  ),
)
