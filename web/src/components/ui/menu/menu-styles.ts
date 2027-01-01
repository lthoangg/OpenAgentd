/**
 * Shared floating-menu geometry (DESIGN.md → Floating Menus & Context Menus).
 *
 * Dropdowns, context menus and hand-built listboxes (model combobox, composer
 * suggestions) all read from here so their panels and rows line up: a
 * ``rounded-md`` card panel with one subtle hairline, ``p-1`` and the depth
 * shadow, and 28px ``rounded-xs`` rows in ``text-xs``. A row under the
 * pointer or the keyboard takes the highlight wash and every word in it takes
 * the wash's text tone, like an OS menu (``.oa-menu-item`` in index.css).
 */

/** Floating panel surface. Callers add position, z-index and width. */
export const MENU_PANEL_CLASS =
  'rounded-menu border border-(--color-border-subtle) bg-(--bg-card) p-1 shadow-(--shadow-depth)'

/**
 * Row geometry (28px, 36px on touch, the phone's control step on a phone) and
 * the accent highlight. Callers add tone and state. The touch heights live
 * here: ``cn`` does not merge, so a caller's plain ``min-h-*`` loses to these.
 */
export const MENU_ITEM_CLASS =
  'oa-menu-item flex w-full cursor-pointer items-center gap-2 rounded-control px-2 py-1 min-h-8 text-left text-xs pointer-coarse:min-h-9 phone:min-h-(--phone-row)'

/** A destructive row: error text at rest, a solid error fill when highlighted. */
export const MENU_ITEM_DANGER = 'oa-menu-item-danger'

/** Hairline between menu groups. */
export const MENU_SEPARATOR_CLASS = 'my-1 border-t border-(--color-border-subtle)'

/**
 * The back chip of a list with pages (the palette's nested pages, the run
 * picker's levels): ‹ and where it goes back to, on the key fill. Callers add
 * the text size and any width cap.
 */
export const BACK_CHIP_CLASS =
  'inline-flex min-w-0 items-center gap-0.5 rounded-md bg-(--bg-key) py-0.5 pl-0.5 pr-1.5 text-(--color-text-muted) transition-colors hover:text-(--color-text)'

/**
 * A small heading over a group of menu rows (a provider's models). It sits
 * first in its group, so the space above a later group is the group's own
 * (``MENU_GROUP_CLASS``), not the heading's.
 */
export const MENU_GROUP_HEADING_CLASS = 'px-2 pb-0.5 pt-1 text-meta text-(--color-text-muted) select-none'

/** A group of menu rows under a heading: apart from the group above it. */
export const MENU_GROUP_CLASS = 'not-first:mt-1.5'

/**
 * A menu group's label ("Group by", "Groups", "Folders"): sentence case in
 * the muted tone, regular weight, the same in every menu and sheet.
 * Callers keep it ``aria-hidden`` and name the group with ``aria-label``.
 */
export const MENU_LABEL_CLASS = 'px-2 pb-0.5 pt-1.5 text-meta text-(--color-text-muted)'
