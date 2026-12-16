/**
 * From a server theme entry to the set kept on this device
 * (`lib/custom-theme.ts`), and back: which themes offer a light or a dark
 * set, and the kept choice refreshed from the server's list.
 */
import type { ThemeEntry } from '@/api/client'
import type { CustomThemeChoice, CustomThemeSet } from '@/lib/custom-theme'

export type ThemeMode = 'light' | 'dark'

/** The entry's set for `mode`, or null when it has none (or is not a theme). */
export function themeSet(entry: ThemeEntry, mode: ThemeMode): CustomThemeSet | null {
  const tokens = entry[mode]
  if (entry.error || !tokens || Object.keys(tokens).length === 0) return null
  return { id: entry.id, name: entry.name ?? entry.id, tokens, wash: entry.wash ?? null }
}

/** Themes that offer a set for `mode`. */
export function themesFor(themes: readonly ThemeEntry[], mode: ThemeMode): ThemeEntry[] {
  return themes.filter((t) => themeSet(t, mode) !== null)
}

/**
 * The kept choice brought up to date with the server: a theme that changed
 * takes its new tokens, one that is gone (its plugin removed) falls back to
 * the app's own colours, and one whose file has an error right now (being
 * edited) keeps the colours it had. Null when nothing changed.
 */
export function refreshedChoice(choice: CustomThemeChoice, themes: readonly ThemeEntry[]): CustomThemeChoice | null {
  const next: CustomThemeChoice = { ...choice }
  for (const mode of ['light', 'dark'] as const) {
    const kept = choice[mode]
    if (!kept) continue
    const entry = themes.find((t) => t.id === kept.id)
    if (entry?.error) continue
    next[mode] = entry ? themeSet(entry, mode) : null
  }
  return JSON.stringify(next) === JSON.stringify(choice) ? null : next
}
