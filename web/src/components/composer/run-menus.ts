/**
 * The run chip's menus, in the order the chip shows them and the arrow keys
 * step through them: the model always, its thinking levels when it has any,
 * and the provider's accounts when there is a choice. A menu asked for that
 * the run does not have opens as the model menu.
 */
import { pickableThinkingLevels } from '@/lib/thinking-levels'
import type { RunPickerFocus } from '@/stores/overlay-state'
import type { RunSettings } from './useRunSettings'

/** The levels the model that runs offers (none while the list is the placeholder). */
export function runLevels(settings: RunSettings): string[] {
  return pickableThinkingLevels(settings.models.find((m) => m.id === settings.model), !settings.modelsLoading)
}

/** Whether the provider that runs has accounts to choose from. */
export function runShowsAccounts(settings: RunSettings): boolean {
  return settings.accounts !== null && settings.providerInfo !== undefined
}

export function runMenus(settings: RunSettings): RunPickerFocus[] {
  return [
    'model',
    ...(runLevels(settings).length > 0 ? ['thinking' as const] : []),
    ...(runShowsAccounts(settings) ? ['account' as const] : []),
  ]
}

const ORDER: RunPickerFocus[] = ['model', 'thinking', 'account']

/**
 * The menu that shows for ``focus``: itself when the run has it. Reached by
 * a step (``dir``), one the run lacks gives way to the next it has that way;
 * opened directly, to the model menu.
 */
export function runMenuFor(settings: RunSettings, focus: RunPickerFocus, dir: 1 | -1 | null = null): RunPickerFocus {
  const menus = runMenus(settings)
  if (menus.includes(focus)) return focus
  if (dir === null) return 'model'
  let at = ORDER.indexOf(focus)
  for (let i = 0; i < ORDER.length; i++) {
    at = (at + dir + ORDER.length) % ORDER.length
    if (menus.includes(ORDER[at])) return ORDER[at]
  }
  return 'model'
}

/**
 * The menu a step goes to before the run is known: the neighbour in the
 * chip's order. A step from the model menu may change the model, so the
 * menus it has are read when the next one shows (``runMenuFor`` with ``dir``).
 */
export function runMenuNeighbour(from: RunPickerFocus, dir: 1 | -1): RunPickerFocus {
  return ORDER[(ORDER.indexOf(from) + dir + ORDER.length) % ORDER.length]
}

/** The menu ``dir`` steps from ``from``, wrapping at the ends. */
export function runMenuStep(settings: RunSettings, from: RunPickerFocus, dir: 1 | -1): RunPickerFocus {
  const menus = runMenus(settings)
  const at = Math.max(0, menus.indexOf(from))
  return menus[(at + dir + menus.length) % menus.length]
}
