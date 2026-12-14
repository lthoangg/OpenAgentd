import type { ModelCatalogEntry } from '@/api/types'

/**
 * The levels the run picker offers for a model. Nothing while ``known`` is
 * false (the model list is still the placeholder built from the providers
 * list, whose rows carry no levels), and nothing for a model that declares
 * none or that the registry does not list: a lone "Off" there would save
 * ``none`` over the session's level and is no choice anyway. ``__none__`` is
 * an internal registry marker, never a level to pick.
 */
export function pickableThinkingLevels(entry: ModelCatalogEntry | undefined, known: boolean): string[] {
  if (!known || !entry) return []
  // An older server, or a partial entry, may leave the list out.
  const levels = (entry.thinking_levels ?? []).filter((value) => value !== '__none__')
  return levels.length === 1 && levels[0] === 'none' ? [] : levels
}

const LADDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/**
 * The level that actually runs for a saved ``level`` on a model offering
 * ``levels``: the server's ``fit_thinking_level`` rule. Off on a model that
 * cannot turn thinking off runs at its lowest level; another unlisted level
 * runs at the nearest listed one at or above it, else the highest. With no
 * levels known, the saved level stands.
 */
export function fitThinkingLevel(levels: string[], level: string | null): string | null {
  if (level === null) return null
  const wanted = level === 'off' ? 'none' : level
  if (levels.length === 0 || levels.includes(wanted)) return wanted
  const rank = LADDER.indexOf(wanted)
  if (rank < 0) return wanted
  const ranked = levels.filter((l) => LADDER.includes(l)).sort((a, b) => LADDER.indexOf(a) - LADDER.indexOf(b))
  return ranked.find((l) => LADDER.indexOf(l) >= rank) ?? ranked.at(-1) ?? wanted
}
