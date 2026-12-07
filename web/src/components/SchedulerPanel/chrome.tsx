/**
 * Scheduler surface chrome.
 *
 * The scheduler renders in two hosts: the full-screen / centered overlay
 * (mobile, and desktop without a workspace) and the desktop review dock's
 * Schedule tab. Pane headers sit on the overlay's rail tone, but on the page
 * tone in the dock so the active editor tab opens onto its content.
 */
import { createContext, useContext } from 'react'
import { ArrowLeft } from 'lucide-react'
import { IconButton } from '@/components/ui/icon-button'
import { CANVAS_TOOLBAR_CLASS } from '@/components/ui/toolbar'
import { useIsMobile } from '@/hooks/use-mobile'

export type SchedulerChrome = 'overlay' | 'dock'

export const SchedulerChromeContext = createContext<SchedulerChrome>('overlay')

export function useSchedulerChrome(): SchedulerChrome {
  return useContext(SchedulerChromeContext)
}

/**
 * Class for a detail / form pane header in the current host. In the canvas
 * it is the shared toolbar row (no fill, the subtle hairline), grown around a
 * title and its schedule line; its one child fills the row.
 */
export function useSchedulerPaneHeaderClass(): string {
  return useSchedulerChrome() === 'dock'
    ? `${CANVAS_TOOLBAR_CLASS} py-1.5 [&>*]:min-w-0 [&>*]:flex-1`
    : 'border-b border-(--color-border) bg-(--bg-sidebar) px-4 py-3 @xl:px-6'
}

/**
 * Extra class for a pane's bottom bar. On phones the dock is a sheet pinned to
 * the screen's bottom edge with no bottom inset of its own (the overlay pads
 * the safe area itself), so the bar has to clear the home indicator.
 */
export function useSchedulerFooterSafeArea(): string {
  const chrome = useSchedulerChrome()
  const isMobile = useIsMobile()
  return chrome === 'dock' && isMobile ? 'pb-safe' : ''
}

/** Leading back control for stacked (list → detail) hosts. */
export function SchedulerBackButton({ onClick, label = 'Back to automations' }: { onClick: () => void; label?: string }) {
  return (
    <IconButton label={label} className="-ml-1" onClick={onClick}>
      <ArrowLeft aria-hidden="true" />
    </IconButton>
  )
}
