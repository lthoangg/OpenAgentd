/**
 * The sidebar panel's header on the desktop stage (design/redesign.md →
 * Stage layout): the macOS traffic lights sit over its left end, and the
 * bare header drags the window (the shell's ``useTauriDrag`` handlers);
 * Hide, Search (the command palette) and New chat sit at its right.
 */
import { PanelLeft, Search, SquarePen } from 'lucide-react'
import type { HTMLAttributes, ReactNode } from 'react'
import type { OS } from '@/hooks/use-platform'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { usePlatform } from '@/hooks/use-platform'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { cn } from '@/lib/utils'

function HeaderIconButton({ label, tooltip, onClick, children }: {
  label: string
  tooltip: string
  onClick?: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button type="button" variant="ghost" size="icon-sm" onClick={onClick} aria-label={label}>
            {children}
          </Button>
        }
      />
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  )
}

/** Hide sidebar, Search and New chat: the sidebar header's buttons, and the chat header's while the sidebar is hidden. */
export function SidebarButtons({ os, hideLabel = 'Hide sidebar', onToggleSidebar, onSearch, onNewChat, sidebarBadge }: {
  os: OS
  hideLabel?: string
  onToggleSidebar?: () => void
  onSearch?: () => void
  onNewChat?: () => void
  /** Drawn over the sidebar button (the Needs you count while it is hidden). */
  sidebarBadge?: ReactNode
}) {
  return (
    <>
      <span className="relative inline-flex">
        <HeaderIconButton label={hideLabel} tooltip={`${hideLabel} (${shortcutLabel(APP_SHORTCUTS.sidebar, os)})`} onClick={onToggleSidebar}>
          <PanelLeft size={14} strokeWidth={1.8} aria-hidden="true" />
        </HeaderIconButton>
        {sidebarBadge}
      </span>
      <HeaderIconButton label="Search" tooltip={`Search (${shortcutLabel(APP_SHORTCUTS.commandPalette, os)})`} onClick={onSearch}>
        <Search size={14} strokeWidth={1.8} aria-hidden="true" />
      </HeaderIconButton>
      <HeaderIconButton label="New chat" tooltip={`New chat (${shortcutLabel(APP_SHORTCUTS.newSession, os)})`} onClick={onNewChat}>
        <SquarePen size={14} strokeWidth={1.8} aria-hidden="true" />
      </HeaderIconButton>
    </>
  )
}

export function SidebarStageHeader({ onHide, onSearch, onNewChat, dragHandlers }: {
  onHide?: () => void
  onSearch?: () => void
  onNewChat?: () => void
  dragHandlers?: HTMLAttributes<HTMLElement>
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
      <SidebarButtons os={os} onToggleSidebar={onHide} onSearch={onSearch} onNewChat={onNewChat} />
    </div>
  )
}
