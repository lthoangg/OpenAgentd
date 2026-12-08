import type { WorkspaceGroup } from '@/api/types'

/**
 * The palette colours a group can take by name, in the order new groups get
 * them. A name is drawn with its accent token, so it follows the theme. Red
 * is left out: a group would read as an error. The server's
 * `GROUP_COLOR_NAMES` (db/queries/workspace_groups.rs) is the same list.
 */
export const GROUP_COLOR_NAMES = ['green', 'orange', 'purple', 'pink', 'blue'] as const
export type GroupColorName = (typeof GROUP_COLOR_NAMES)[number]

/**
 * Accent tokens for groups that have not picked a colour, chosen by a stable
 * hash of the id so a group keeps its colour across renames, windows and
 * devices. Red is left out: unpicked, it would read as an error.
 */
const DERIVED_TOKENS = ['green', 'orange', 'purple', 'pink'] as const

const HEX = /^#[0-9a-f]{6}$/i

function isColorName(value: string | null | undefined): value is GroupColorName {
  return (GROUP_COLOR_NAMES as readonly string[]).includes(value ?? '')
}

function derivedName(id: string): string {
  let hash = 0
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0
  return DERIVED_TOKENS[hash % DERIVED_TOKENS.length]!
}

/** The accent token a group draws with when it has no hex colour. */
function accentToken(group: Pick<WorkspaceGroup, 'id' | 'color'>): string {
  return `--accent-${isColorName(group.color) ? group.color : derivedName(group.id)}`
}

/** A group's colour as a CSS value: its picked hex, its named accent, else a derived accent. */
export function groupColor(group: Pick<WorkspaceGroup, 'id' | 'color'>): string {
  return group.color && HEX.test(group.color) ? group.color : `var(${accentToken(group)})`
}

/**
 * A group's colour as `#rrggbb`, for a colour input: the picked colour, else
 * the named or derived accent as the current theme renders it.
 */
export function groupColorHex(group: Pick<WorkspaceGroup, 'id' | 'color'>): string {
  if (group.color && HEX.test(group.color)) return group.color.toLowerCase()
  const value = typeof document === 'undefined' ? '' : getComputedStyle(document.documentElement).getPropertyValue(accentToken(group)).trim()
  return HEX.test(value) ? value.toLowerCase() : '#808080'
}

/**
 * A group's colour as the settings field shows it: the saved name or hex,
 * else the name of the accent it is drawn in.
 */
export function groupColorText(group: Pick<WorkspaceGroup, 'id' | 'color'>): string {
  if (isColorName(group.color) || (group.color && HEX.test(group.color))) return group.color.toLowerCase()
  return derivedName(group.id)
}

/**
 * A typed or pasted hex colour as `#rrggbb`, or null when it is not one.
 * Takes `#rgb` / `#rrggbb` in any case, with or without the `#`, so a value
 * copied from a design tool works as is.
 */
export function parseHexColor(input: string): string | null {
  const raw = input.trim().replace(/^#/, '').toLowerCase()
  if (/^[0-9a-f]{6}$/.test(raw)) return `#${raw}`
  if (/^[0-9a-f]{3}$/.test(raw)) return `#${raw.replace(/./g, '$&$&')}`
  return null
}

/** A typed palette name (any case) or hex colour, as it is saved; null when it is neither. */
export function parseGroupColor(input: string): string | null {
  const name = input.trim().toLowerCase()
  return isColorName(name) ? name : parseHexColor(input)
}

/** The `index`-th new group's colour: the next palette name, wrapping after blue. */
export function suggestedGroupColor(index: number): GroupColorName {
  return GROUP_COLOR_NAMES[index % GROUP_COLOR_NAMES.length]!
}
