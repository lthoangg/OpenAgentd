/**
 * Registers Vim mode's three keys while the mode is on.
 *
 * Loaded only once this device turns the mode on (``routes/__root``), so a
 * device that never uses it keeps the mode's code out of the startup bundle.
 * Returns the cleanup that takes the keys back.
 */
import { registerShortcut } from './dispatcher'
import {
  VIM_RELOAD_PREVIEW_CHORD,
  VIM_SCROLL_DOWN_CHORD,
  VIM_SCROLL_LINES,
  VIM_SCROLL_UP_CHORD,
} from './vim-keys'
import { reloadPreviewSurface, scrollReadingSurface } from './vim-mode'

export function installVimModeBindings(): () => void {
  const stop = [
    registerShortcut(VIM_SCROLL_DOWN_CHORD, () => {
      scrollReadingSurface(VIM_SCROLL_LINES)
    }),
    registerShortcut(VIM_SCROLL_UP_CHORD, () => {
      scrollReadingSurface(-VIM_SCROLL_LINES)
    }),
    registerShortcut(VIM_RELOAD_PREVIEW_CHORD, () => {
      reloadPreviewSurface()
    }),
  ]
  return () => stop.forEach((off) => off())
}
