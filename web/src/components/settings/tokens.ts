/**
 * Settings layout tokens. The type and icon scale and row padding are shared
 * app-wide from `ui/panel-tokens`; only the page column is Settings-specific.
 */
export { ICON_SIZE, ICON_SIZE_INLINE, ROW_PAD, TEXT } from '@/components/ui/panel-tokens'

/**
 * Page body column: one inset for every settings page, so headers, sections
 * and the save bar line up. It starts 36px from the sidebar (`md:pl-9`) and
 * takes the pane's full width: the Settings overlay's own width cap bounds
 * it. The right inset (`md:pr-12`) keeps the page's Close (top right) clear
 * of a header's actions (DESIGN.md → panels, Settings Layout).
 */
export const PAGE_BODY = 'w-full px-4 md:pr-12 md:pl-9'

/** Body column for editor pages, which sit under their own sub-header. */
export const EDITOR_BODY = `${PAGE_BODY} py-6 md:py-8`
