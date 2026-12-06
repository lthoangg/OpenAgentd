/**
 * The sidebar panel's header on the desktop stage (design/redesign.md →
 * Stage layout): the macOS traffic lights sit over its left end, and the
 * bare header drags the window (the shell's ``useTauriDrag`` handlers); Hide
 * sits at its right.
 */
import { PanelLeft } from 'lucide-react'
import type { HTMLAttributes, ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { usePlatform } from '@/hooks/use-platform'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { cn } from '@/lib/utils'

export function SidebarStageHeader({ onHide, dragHandlers, children }: {
  onHide?: () => void
  dragHandlers?: HTMLAttributes<HTMLElement>
  /** More icon buttons after Hide. */
  children?: ReactNode
}) {
  const { isMacOverlay, os } = usePlatform()
  return (
    <div
      {...dragHandlers}
      data-sidebar-header=""
      className={cn(
        'flex h-(--spacing-app-header) shrink-0 items-center justify-end gap-0.5 pr-2',
        isMacOverlay ? 'select-none pl-(--spacing-mac-traffic-inset)' : 'pl-3',
      )}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Button type="button" variant="ghost" size="icon-sm" onClick={onHide} aria-label="Hide sidebar">
              <PanelLeft size={14} strokeWidth={1.8} aria-hidden="true" />
            </Button>
          }
        />
        <TooltipContent>{`Hide sidebar (${shortcutLabel(APP_SHORTCUTS.sidebar, os)})`}</TooltipContent>
      </Tooltip>
      {children}
    </div>
  )
}
