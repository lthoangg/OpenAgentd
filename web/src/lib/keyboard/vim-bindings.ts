/**
 * Installs Vim mode's key gate while the mode is on.
 *
 * Loaded only once this device turns the mode on (``routes/__root``);
 * the key table, its handlers and the quiet hint stay out of the startup
 * bundle. The gate looks a bare key up in the table and runs its handler,
 * or swallows it and shows the quiet ``i`` hint. A pending prefix waits for
 * its next key: Escape ends it, Backspace goes up one level (or ends it at
 * the top), a group key opens its level, a matching key runs its entry, and
 * any other key ends the wait and acts as itself; a pointer press or focus
 * moving into a text field also ends it.
 */
import { isEditableTarget } from './is-editable-target'
import { registerBareKeyGate } from './dispatcher'
import { hideVimWriteHint } from './vim-hint'
import { vimKeyGate } from './vim-key-table'
import { installVimNextKeysStrip } from './vim-next-keys'
import { endVimPrefix, resetVimPrefix } from './vim-prefix'

export function installVimModeBindings(): () => void {
  resetVimPrefix()
  const unregister = registerBareKeyGate(vimKeyGate)
  const uninstallStrip = installVimNextKeysStrip()
  const leave = () => {
    endVimPrefix()
    hideVimWriteHint()
  }
  const onFocusIn = (event: FocusEvent) => {
    if (isEditableTarget(event.target)) leave()
  }
  window.addEventListener('pointerdown', leave, true)
  document.addEventListener('focusin', onFocusIn)
  window.addEventListener('blur', leave)
  return () => {
    unregister()
    resetVimPrefix()
    hideVimWriteHint()
    uninstallStrip()
    window.removeEventListener('pointerdown', leave, true)
    document.removeEventListener('focusin', onFocusIn)
    window.removeEventListener('blur', leave)
  }
}
