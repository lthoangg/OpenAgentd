/**
 * Settings layout tokens. The type and icon scale and row padding are shared
 * app-wide from `ui/panel-tokens`; only the page column is Settings-specific.
 */
export { ICON_SIZE, ICON_SIZE_INLINE, ROW_PAD, TEXT } from '@/components/ui/panel-tokens'

/**
 * Page body column: one reading width and one inset for every settings page,
 * so headers, sections and the save bar line up. Left-aligned, 36px from the
 * sidebar (`md:pl-9`), a 640px column; the right inset (`md:pr-12`) keeps the
 * page's Close (top right) clear of a header's actions (DESIGN.md → panels,
 * Settings Layout).
 */
export const PAGE_BODY = 'w-full max-w-181 px-4 md:pr-12 md:pl-9'

/**
 * Body of a page that needs more than `PAGE_BODY`'s reading width (Memory's
 * list and editor). It starts at the same left edge as `PAGE_BODY` and takes
 * the rest of the width, so a wide page only ever extends to the right.
 */
export const PAGE_BODY_WIDE = 'w-full px-4 md:pr-12 md:pl-9'

/** Body column for editor pages, which sit under their own sub-header. */
export const EDITOR_BODY = `${PAGE_BODY} py-6 md:py-8`
