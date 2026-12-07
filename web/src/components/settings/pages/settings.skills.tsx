/**
 * Skills in Settings are rows of Extensions (`settings.extensions.tsx`); a
 * row opens the skill's editor. This names where a skill file lives.
 */

/** Where a skill file lives, in words. */
export function skillSourceLabel(source: string, builtIn: boolean): string {
  if (builtIn || source === 'builtin') return 'Built-in'
  if (source === 'project-agents') return 'From workspace'
  if (source === 'global-agents') return 'From ~/.agents'
  if (source === 'global-universal') return 'From ~/.config/agents'
  return 'From config'
}
