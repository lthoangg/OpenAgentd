/**
 * Sidebar and dock list rows (DESIGN.md → Fixed geometry): 28px (36px on touch,
 * via ``--spacing-list-row``) ``rounded-control`` rows in ``text-xs``, a keycap
 * wash on hover and a deeper one on the current row. Touch has no hover, so
 * a finger press shows the current-row wash right away instead; a mouse
 * press does not, since the click selects the row at once.
 */

/** Row geometry; callers add tone, or use ``listRowClass``. */
export const LIST_ROW_GEOMETRY =
  'flex h-(--spacing-list-row) w-full min-w-0 items-center gap-1.5 rounded-control px-1.5 text-left text-xs'

/** Background for a row (or the wrapper of a row with inline actions). */
export function listRowSurface(current = false): string {
  return current ? 'bg-(--bg-key)' : 'hover:bg-(--color-fill-hover) pointer-coarse:active:bg-(--bg-key)'
}

/** Text tone: current rows are ink, the rest step down and lift on hover. */
export function listRowText(current = false): string {
  return current ? 'text-(--color-text)' : 'text-(--color-text-2) hover:text-(--color-text)'
}

/** A complete clickable row. */
export function listRowClass({ current = false }: { current?: boolean } = {}): string {
  return `${LIST_ROW_GEOMETRY} transition-colors ${listRowSurface(current)} ${listRowText(current)}`
}

/**
 * An icon action inside a list row (DESIGN.md → Sidebar sections): 24px,
 * borderless, keycap wash on hover; on touch it fills the row (36px, the
 * phone's control step on a phone). Not `Button`, whose padding and radius
 * suit a toolbar rather than a row. The focus ring is the global
 * `:focus-visible` one.
 */
export const ROW_ACTION =
  'flex size-6 shrink-0 items-center justify-center rounded-md text-(--color-text-subtle) transition-colors duration-(--motion-instant) hover:bg-(--color-fill-hover) hover:text-(--color-text) pointer-coarse:size-9 pointer-coarse:active:bg-(--bg-key) phone:size-(--phone-control)'

/** A text action inside a list row (e.g. "Show all"), sized like `ROW_ACTION`. */
export const ROW_TEXT_ACTION =
  'inline-flex h-6 shrink-0 items-center rounded-md px-2 text-meta text-(--color-text-muted) transition-colors duration-(--motion-instant) hover:bg-(--color-fill-hover) hover:text-(--color-text) pointer-coarse:h-9 pointer-coarse:px-2.5 phone:h-(--phone-control)'

/**
 * A count chip in a row (subagents, worktrees): a 20px mono pill on a soft
 * keycap wash; `active` (expanded with work, or a filter applied) inks it.
 * A mouse gets a 24px target around the pill (a row action's size); touch
 * grows the pill itself to the row's height.
 */
export function rowChipClass(active = false): string {
  return `relative inline-flex h-5 shrink-0 items-center gap-0.5 rounded-full px-1.5 font-mono text-meta leading-4 transition-colors duration-(--motion-instant) hover:bg-(--color-fill-hover) hover:text-(--color-text) pointer-fine:before:absolute pointer-fine:before:inset-x-0 pointer-fine:before:-inset-y-0.5 pointer-coarse:h-9 pointer-coarse:min-w-9 pointer-coarse:justify-center pointer-coarse:rounded-md pointer-coarse:px-2.5 phone:h-(--phone-control) phone:min-w-(--phone-control) ${
    active ? 'bg-(--bg-key) text-(--color-text)' : 'bg-(--bg-key)/60 text-(--color-text-muted)'
  }`
}

/**
 * Row actions appear in place of the row's meta on hover or keyboard focus
 * and take no room at rest; touch shows them always. `group` is the row's
 * Tailwind group name (`row`, `sub`, or `''` for an unnamed `group`).
 */
export function rowActionsReveal(group: 'row' | 'sub' | '' = 'row'): string {
  // ``oa-reveal``: the actions fade in over ``instant`` each time they show
  // (a CSS animation replays when ``display`` turns it back on), so the
  // swap with the row's meta reads as one change rather than a flicker.
  if (group === 'row') return 'oa-reveal hidden group-hover/row:flex group-focus-within/row:flex pointer-coarse:flex'
  if (group === 'sub') return 'oa-reveal hidden group-hover/sub:flex group-focus-within/sub:flex pointer-coarse:flex'
  return 'oa-reveal hidden group-hover:flex group-focus-within:flex pointer-coarse:flex'
}
