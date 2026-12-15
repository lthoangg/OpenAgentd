/**
 * useUIStore — tiny client-state store for UI panels that live above the
 * AgentChatView and were previously owned by ``Sidebar``. Lifting state to a
 * shared store lets shortcuts and command palette items coordinate modal
 * visibility from one path.
 *
 * Which surface floats over the app is one machine field, ``uiOverlay``
 * (``overlay-state.ts``): opening one replaces the one that was. A surface
 * asked for before the chat view can place it is another, ``overlayRequest``
 * (``overlay-request-state.ts``). Read them with ``isOverlayOpen`` and the
 * ``…Of`` selectors (``overlay-state.ts``), never as stored flags.
 */
import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'
import { useDisplayPrefsStore } from './useDisplayPrefsStore'
import {
  NO_OVERLAY,
  coversSettings,
  overlayMachine,
  type Overlay,
  type OverlayEvent,
  type PlusMenuSection,
  type RunPickerFocus,
} from './overlay-state'
import { NO_OVERLAY_REQUEST, overlayRequestMachine, type AskedOverlay, type OverlayRequest } from './overlay-request-state'

export type { PlusMenuSection, RunPickerFocus }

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
  /** The one surface open over the app, if any; changed only through ``overlayMachine``. */
  uiOverlay: Overlay
  /**
   * Task the scheduler should open on next (a sidebar click), or
   * ``NEW_SCHEDULED_TASK`` for its create form; taken once.
   */
  scheduledTaskFocus: string | null
  focusScheduledTask: (taskId: string | null) => void
  /**
   * A surface asked for (a deep link, Usage from anywhere), kept until the
   * chat view takes it, because on a cold start the ask arrives before that
   * view mounts; changed only through ``overlayRequestMachine``.
   */
  overlayRequest: OverlayRequest
  /** Ask for the scheduler (on ``taskId`` when set) once the chat view can open it. */
  requestSchedulerOpen: (taskId: string | null) => void
  /** Ask for Usage: the chat view opens its canvas tab, or the overlay without a workspace. */
  requestUsageOpen: () => void
  /** Take the pending request, once; ``null`` when there is none (another view took it). */
  takeOverlayRequest: () => AskedOverlay | null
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
  /** The composer's "+" menu; ``section`` scrolls it to a part (``/mcp``). */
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

/** ``scheduledTaskFocus`` value that opens the scheduler's create form. */
export const NEW_SCHEDULED_TASK = ':new'

export const useUIStore = create<UIStore>()(
  immer((set, get) => {
    /**
     * The one way the overlay changes; a surface that now covers Settings
     * closes it. Opening the palette or the shortcuts sheet ends the
     * new-session key hints, wherever it opens: the user found the keys.
     */
    const move = (event: OverlayEvent) => {
      const before = get().uiOverlay
      set((state) => { state.uiOverlay = overlayMachine.transition(state.uiOverlay, event) })
      const after = get().uiOverlay
      if (after !== before && coversSettings(after)) _closeSettings?.()
      if (after.kind === 'palette' || after.kind === 'shortcutsHelp') useDisplayPrefsStore.getState().endKeyHints()
    }
    const request = (asked: AskedOverlay) => set((state) => {
      state.overlayRequest = overlayRequestMachine.transition(state.overlayRequest, { type: 'requested', request: asked })
    })
    return {
      uiOverlay: NO_OVERLAY,
      scheduledTaskFocus: null,
      focusScheduledTask: (taskId) => set((state) => { state.scheduledTaskFocus = taskId }),
      overlayRequest: NO_OVERLAY_REQUEST,
      requestSchedulerOpen: (taskId) => request({ kind: 'scheduler', taskId }),
      requestUsageOpen: () => {
        request({ kind: 'usage' })
        move({ type: 'usageRequested' })
        // Usage comes forward wherever it opens, over Settings too.
        _closeSettings?.()
      },
      takeOverlayRequest: () => {
        const asked = get().overlayRequest
        if (asked.kind === 'none' || !overlayRequestMachine.can(asked, { type: 'taken' })) return null
        set((state) => {
          state.overlayRequest = overlayRequestMachine.transition(state.overlayRequest, { type: 'taken' })
          // The link's task, if any, is where the scheduler opens.
          if (asked.kind === 'scheduler') state.scheduledTaskFocus = asked.taskId
        })
        return asked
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
      toggleScheduler: () => move({ type: 'toggle', to: { kind: 'scheduler' } }),
      toggleRunPicker: () => move({ type: 'toggle', to: { kind: 'runPicker', focus: 'model' } }),
      openRunPicker: (focus = 'model') => move({ type: 'open', to: { kind: 'runPicker', focus } }),
      openPlusMenu: (section = null) => move({ type: 'open', to: { kind: 'plusMenu', section } }),
      closePlusMenu: () => move({ type: 'close', kind: 'plusMenu' }),
      togglePalette: () => move({ type: 'toggle', to: { kind: 'palette', page: [] } }),
      openPaletteAt: (page) => move({ type: 'openPaletteAt', page }),
      toggleQuickOpen: () => move({ type: 'toggle', to: { kind: 'quickOpen', query: '' } }),
      openQuickOpen: (query) => move({ type: 'open', to: { kind: 'quickOpen', query } }),
      openTelemetry: () => move({ type: 'open', to: { kind: 'telemetry' } }),
      toggleTelemetry: () => move({ type: 'toggle', to: { kind: 'telemetry' } }),
      toggleShortcutsHelp: () => move({ type: 'toggle', to: { kind: 'shortcutsHelp' } }),
      closeShortcutsHelp: () => move({ type: 'close', kind: 'shortcutsHelp' }),
      closeScheduler: () => move({ type: 'close', kind: 'scheduler' }),
      closeRunPicker: () => move({ type: 'close', kind: 'runPicker' }),
      closePalette: () => move({ type: 'close', kind: 'palette' }),
      closeQuickOpen: () => move({ type: 'close', kind: 'quickOpen' }),
      closeTelemetry: () => move({ type: 'close', kind: 'telemetry' }),
      closeAll: () => move({ type: 'closeAll' }),
    }
  })
)
