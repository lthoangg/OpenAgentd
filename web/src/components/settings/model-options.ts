/** Helpers shared by the pickers that choose a model and a thinking level. */
import type { ModelCatalogEntry } from '@/api/types'

/** `high` → `High`. */
export function levelLabel(level: string): string {
  return level.charAt(0).toUpperCase() + level.slice(1)
}

/** `options` with `model` added when its provider no longer lists it, so the picker never shows a blank for a real value. */
export function withSaved(options: ModelCatalogEntry[], model: string): ModelCatalogEntry[] {
  if (!model || !model.includes(':') || options.some((m) => m.id === model)) return options
  const [provider, name] = model.split(':', 2)
  return [...options, { id: model, provider, model: name, vision: false, output_image: false, output_video: false, thinking_levels: [], summary_trigger_tokens: 0, fast_mode: false }]
}
