/**
 * The canvas's open tabs, for the palette's Switch tab… (⌘T).
 *
 * The dock owns its strip (``useDockTabs``) and the palette is assembled in
 * the shell, which never sees it. While the dock is mounted, open or parked,
 * it publishes the tabs it shows, the active one, and a way to show one;
 * it clears them when it unmounts, so the palette lists no tabs then.
 */
import { create } from 'zustand'

import type { DockTab } from './dock-tabs'

export interface DockTabList {
  /** The visible tabs, in strip order. */
  tabs: readonly DockTab[]
  activeId: string
  /** Make a tab the active one (the dock may still be closed). */
  activate: (id: string) => void
}

export const useDockTabListStore = create<{ list: DockTabList | null }>(() => ({ list: null }))
