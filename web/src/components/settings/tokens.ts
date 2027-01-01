/**
 * Settings layout tokens. The type and icon scale and row padding are shared
 * app-wide from `ui/panel-tokens`; only the page column is Settings-specific.
 */
export { ICON_SIZE, ROW_PAD, TEXT } from '@/components/ui/panel-tokens'

/**
 * Page body column: one inset for every settings page, so headers, sections
 * and the save bar line up. It starts 32px from the sidebar (`md:pl-8`) and
 * takes the pane's full width: the Settings overlay's own width cap bounds
 * it. The right inset (`md:pr-12`) keeps the page's Close (top right) clear
 * of a header's actions (DESIGN.md → panels, Settings Layout).
 */
export const PAGE_BODY = 'w-full px-4 md:pr-12 md:pl-8'

/**
 * Whether the page list stands alone, with a page over it, because the two do
 * not fit side by side: the `settings-alone:` variant in `index.css`.
 */
export const SETTINGS_ALONE = '(max-width: 767px), (max-width: 899px) and (pointer: fine), (max-width: 899px) and (pointer: none)'

/** Body column for editor pages, which sit under their own sub-header. */
export const EDITOR_BODY = `${PAGE_BODY} py-6 md:py-8`

/**
 * A row of a phone's file list (Agents, Memory): the height and inset of a
 * `PanelLinkRow`, so these lists read like every other Settings list.
 */
export const PHONE_LIST_ROW =
  'flex min-h-(--phone-row) w-full items-center gap-3 px-3 py-2 text-left text-xs text-(--color-text) transition-colors duration-(--motion-instant) active:bg-(--bg-key)'

/**
 * A list's filter pinned to the top of a phone's Settings page while the
 * list scrolls under it: the page's ground behind it, edge to edge.
 */
export const PINNED_FILTER = 'sticky top-0 z-10 -mx-4 bg-(--bg-page) px-4 py-2'
