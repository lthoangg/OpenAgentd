/**
 * StageLayout — the desktop window as a stage (design/redesign.md → Stage
 * layout): the sidebar, the chat and the canvas float on the stage colour
 * with ``STAGE_GAP`` between them and around the edge.
 *
 * The sidebar column and the canvas column each hold the gap on their inner
 * side (``stageSidebarGapClass``, ``stageCanvasGapClass``), so a closed panel
 * leaves no gap behind; the panels themselves take ``stagePanelClass``.
 *
 * In the desktop app the bare stage (its edges and gaps) drags the window,
 * as the headers do; a press on anything inside a panel does not.
 */
import type { HTMLAttributes, MouseEvent, ReactNode } from 'react'

/** A floating panel: 16px corners, the panel colour, a hairline edge and, on paper, a faint shadow. */
export const stagePanelClass = 'overflow-hidden rounded-(--radius-panel) border border-(--color-border-subtle) bg-(--bg-page) shadow-(--shadow-panel)'
/** The sidebar column keeps the gap at its right, inside its width. */
export const stageSidebarGapClass = 'pr-(--spacing-stage-gap)'
/** The canvas column keeps the gap at its left, inside its width. */
export const stageCanvasGapClass = 'pl-(--spacing-stage-gap)'

export function StageLayout({ sidebar, children, dragHandlers }: {
  sidebar: ReactNode
  /** The chat panel and the canvas. */
  children: ReactNode
  /** ``useTauriDrag``'s handlers: a press on the bare stage moves the window. */
  dragHandlers?: HTMLAttributes<HTMLElement>
}) {
  const startDrag = dragHandlers?.onMouseDown
  return (
    <div
      data-stage=""
      // Scrollbars sit in the gaps between the panels (GapRail).
      data-gap-rail-host=""
      className="relative flex min-h-0 flex-1 overflow-hidden bg-(--bg-stage) p-(--spacing-stage-gap)"
      onMouseDown={startDrag ? (event: MouseEvent<HTMLDivElement>) => {
        if (event.target === event.currentTarget) startDrag(event)
      } : undefined}
    >
      {sidebar}
      {children}
    </div>
  )
}
