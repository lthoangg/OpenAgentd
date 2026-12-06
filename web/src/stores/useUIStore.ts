/**
 * useUIStore — tiny client-state store for UI panels that live above the
 * AgentChatView and were previously owned by ``Sidebar``. Lifting state to a
 * shared store lets shortcuts and command palette items coordinate modal
 * visibility from one path.
 *
 * Mirrors the size and shape of ``useToastStore`` — Zustand + immer, no
 * persistence, no derived selectors.
 */
import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'

/**
 * Weak back-reference to closeSettings, set by useSettingsStore at module
 * init to avoid a circular import. UIStore is the lower-level store; it
 * cannot import useSettingsStore directly.
 */
let _closeSettings: (() => void) | null = null
export function _registerCloseSettings(fn: () => void): void {
  _closeSettings = fn
}

interface UIStore {
  schedulerOpen: boolean
  /**
   * The run picker (model, thinking, account) over the composer's run chip;
   * ⇧⌘A, ``/model``, ``/think`` and the palette open it.
   */
  runPickerOpen: boolean
  /** Where the run picker puts focus as it opens. */
  runPickerFocus: RunPickerFocus
  /** The composer's "+" menu; ``plusMenuSection`` scrolls it to a part (``/mcp``). */
  plusMenuOpen: boolean
  plusMenuSection: PlusMenuSection | null
  paletteOpen: boolean
  /** Ids of the palette pages it opens on, outermost first; empty for the root list. */
  palettePage: string[]
  /** Bumped when the palette opens at a page, so an open palette remounts there. */
  paletteKey: number
  quickOpenOpen: boolean
  /** What Quick Open searches for as it opens; empty from its shortcut. */
  quickOpenQuery: string
  /** Telemetry overlay (mounted at the app root, reachable from any route). */
  telemetryOpen: boolean
  /** Keyboard Shortcuts sheet (app root). */
  shortcutsHelpOpen: boolean
  /**
   * Task the scheduler should open on next (a sidebar click), or
   * ``NEW_SCHEDULED_TASK`` for its create form; taken once.
   */
  scheduledTaskFocus: string | null
  focusScheduledTask: (taskId: string | null) => void
  /**
   * A deep link asked for the scheduler. Kept until the chat view takes it,
   * because on a cold start the link arrives before that view mounts.
   */
  schedulerOpenPending: boolean
  /** Open the scheduler (on ``taskId`` when set) once the chat view can. */
  requestSchedulerOpen: (taskId: string | null) => void
  /** Clear a pending scheduler request; true when there was one. */
  takeSchedulerOpenRequest: () => boolean
  /** Usage was asked for: the chat view opens its canvas tab, or the overlay without a workspace. */
  usageOpenPending: boolean
  requestUsageOpen: () => void
  /** Clear a pending Usage request; true when there was one. */
  takeUsageOpenRequest: () => boolean
  /**
   * Text a deep link (``openagentd://new?prompt=…``) asked to put in a new
   * draft's composer in ``workspace``. Kept until that draft's composer
   * takes it, because on a cold start the link arrives before it mounts.
   * Never sent: the user still presses Send.
   */
  composerPrefill: { workspace: string; text: string } | null
  requestComposerPrefill: (workspace: string, text: string) => void
  /** Take the pending prefill for ``workspace``'s draft, once. */
  takeComposerPrefill: (workspace: string) => string | null
  toggleScheduler: () => void
  toggleRunPicker: () => void
  /** Open the run picker focused on ``focus`` (stays open when it already is). */
  openRunPicker: (focus?: RunPickerFocus) => void
  openPlusMenu: (section?: PlusMenuSection | null) => void
  closePlusMenu: () => void
  togglePalette: () => void
  /**
   * Open the palette on a page (Switch Workspace/Session…, or a workspace's
   * sessions). Closes it when it is already open on that page.
   */
  openPaletteAt: (page: string[]) => void
  toggleQuickOpen: () => void
  /** Open Quick Open already searching, e.g. for a file reference that matched several files. */
  openQuickOpen: (query: string) => void
  openTelemetry: () => void
  toggleTelemetry: () => void
  toggleShortcutsHelp: () => void
  closeShortcutsHelp: () => void
  closeScheduler: () => void
  closeRunPicker: () => void
  closePalette: () => void
  closeQuickOpen: () => void
  closeTelemetry: () => void
  closeAll: () => void
}

export type RunPickerFocus = 'model' | 'thinking'
export type PlusMenuSection = 'mcp'
/** ``scheduledTaskFocus`` value that opens the scheduler's create form. */
export const NEW_SCHEDULED_TASK = ':new'

export const useUIStore = create<UIStore>()(
  immer((set, get) => ({
    schedulerOpen: false,
    runPickerOpen: false,
    runPickerFocus: 'model',
    plusMenuOpen: false,
    plusMenuSection: null,
    paletteOpen: false,
    palettePage: [],
    paletteKey: 0,
    quickOpenOpen: false,
    quickOpenQuery: '',
    telemetryOpen: false,
    shortcutsHelpOpen: false,
    scheduledTaskFocus: null,
    focusScheduledTask: (taskId) => set((state) => { state.scheduledTaskFocus = taskId }),
    schedulerOpenPending: false,
    requestSchedulerOpen: (taskId) => set((state) => {
      state.scheduledTaskFocus = taskId
      state.schedulerOpenPending = true
    }),
    takeSchedulerOpenRequest: () => {
      if (!get().schedulerOpenPending) return false
      set((state) => { state.schedulerOpenPending = false })
      return true
    },
    usageOpenPending: false,
    requestUsageOpen: () => {
      // Usage comes forward wherever it opens: the other surfaces step aside.
      set((state) => {
        state.usageOpenPending = true
        state.schedulerOpen = false
        state.runPickerOpen = false
        state.paletteOpen = false
        state.quickOpenOpen = false
        state.shortcutsHelpOpen = false
      })
      _closeSettings?.()
    },
    takeUsageOpenRequest: () => {
      if (!get().usageOpenPending) return false
      set((state) => { state.usageOpenPending = false })
      return true
    },
    composerPrefill: null,
    requestComposerPrefill: (workspace, text) => set((state) => {
      state.composerPrefill = { workspace, text }
    }),
    takeComposerPrefill: (workspace) => {
      const pending = get().composerPrefill
      if (!pending || pending.workspace !== workspace) return null
      set((state) => { state.composerPrefill = null })
      return pending.text
    },
    toggleScheduler: () => {
      set((state) => {
        const nextOpen = !state.schedulerOpen
        state.schedulerOpen = nextOpen
        if (nextOpen) {
          state.runPickerOpen = false
          state.paletteOpen = false
          state.quickOpenOpen = false
          state.telemetryOpen = false
          state.shortcutsHelpOpen = false
        }
      })
      if (useUIStore.getState().schedulerOpen) _closeSettings?.()
    },
    toggleRunPicker: () => {
      set((state) => {
        const nextOpen = !state.runPickerOpen
        state.runPickerOpen = nextOpen
        if (nextOpen) {
          state.runPickerFocus = 'model'
          state.plusMenuOpen = false
          state.schedulerOpen = false
          state.paletteOpen = false
          state.quickOpenOpen = false
          state.telemetryOpen = false
          state.shortcutsHelpOpen = false
        }
      })
      if (useUIStore.getState().runPickerOpen) _closeSettings?.()
    },
    openRunPicker: (focus = 'model') => {
      set((state) => {
        state.runPickerOpen = true
        state.runPickerFocus = focus
        state.plusMenuOpen = false
        state.schedulerOpen = false
        state.paletteOpen = false
        state.quickOpenOpen = false
        state.telemetryOpen = false
        state.shortcutsHelpOpen = false
      })
      _closeSettings?.()
    },
    openPlusMenu: (section = null) => {
      set((state) => {
        state.plusMenuOpen = true
        state.plusMenuSection = section
        state.runPickerOpen = false
      })
    },
    closePlusMenu: () => set((state) => {
      state.plusMenuOpen = false
      state.plusMenuSection = null
    }),
    togglePalette: () => {
      set((state) => {
        const nextOpen = !state.paletteOpen
        state.paletteOpen = nextOpen
        if (nextOpen) {
          state.palettePage = []
          state.schedulerOpen = false
          state.runPickerOpen = false
          state.quickOpenOpen = false
          state.telemetryOpen = false
          state.shortcutsHelpOpen = false
        }
      })
      if (useUIStore.getState().paletteOpen) _closeSettings?.()
    },
    openPaletteAt: (page) => {
      set((state) => {
        const samePage = state.palettePage.length === page.length && state.palettePage.every((id, i) => id === page[i])
        if (state.paletteOpen && samePage) {
          state.paletteOpen = false
          return
        }
        state.paletteOpen = true
        state.palettePage = page
        state.paletteKey += 1
        state.schedulerOpen = false
        state.runPickerOpen = false
        state.quickOpenOpen = false
        state.telemetryOpen = false
        state.shortcutsHelpOpen = false
      })
      if (useUIStore.getState().paletteOpen) _closeSettings?.()
    },
    toggleQuickOpen: () => {
      set((state) => {
        const nextOpen = !state.quickOpenOpen
        state.quickOpenOpen = nextOpen
        if (nextOpen) {
          state.quickOpenQuery = ''
          state.schedulerOpen = false
          state.runPickerOpen = false
          state.paletteOpen = false
          state.telemetryOpen = false
          state.shortcutsHelpOpen = false
        }
      })
      if (useUIStore.getState().quickOpenOpen) _closeSettings?.()
    },
    openQuickOpen: (query) => {
      set((state) => {
        state.quickOpenOpen = true
        state.quickOpenQuery = query
        state.schedulerOpen = false
        state.runPickerOpen = false
        state.paletteOpen = false
        state.telemetryOpen = false
        state.shortcutsHelpOpen = false
      })
      _closeSettings?.()
    },
    openTelemetry: () => {
      set((state) => {
        state.telemetryOpen = true
        state.schedulerOpen = false
        state.runPickerOpen = false
        state.paletteOpen = false
        state.quickOpenOpen = false
        state.shortcutsHelpOpen = false
      })
      _closeSettings?.()
    },
    toggleTelemetry: () => {
      if (get().telemetryOpen) get().closeTelemetry()
      else get().openTelemetry()
    },
    toggleShortcutsHelp: () => {
      set((state) => {
        const nextOpen = !state.shortcutsHelpOpen
        state.shortcutsHelpOpen = nextOpen
        if (nextOpen) {
          state.schedulerOpen = false
          state.runPickerOpen = false
          state.paletteOpen = false
          state.quickOpenOpen = false
          state.telemetryOpen = false
        }
      })
      if (useUIStore.getState().shortcutsHelpOpen) _closeSettings?.()
    },
    closeShortcutsHelp: () => set((state) => { state.shortcutsHelpOpen = false }),
    closeScheduler: () => set((state) => { state.schedulerOpen = false }),
    closeRunPicker: () => set((state) => { state.runPickerOpen = false }),
    closePalette: () => set((state) => { state.paletteOpen = false }),
    closeQuickOpen: () => set((state) => { state.quickOpenOpen = false }),
    closeTelemetry: () => set((state) => { state.telemetryOpen = false }),
    closeAll: () => set((state) => {
      state.schedulerOpen = false
      state.runPickerOpen = false
      state.paletteOpen = false
      state.quickOpenOpen = false
      state.telemetryOpen = false
      state.shortcutsHelpOpen = false
    }),
  }))
)
