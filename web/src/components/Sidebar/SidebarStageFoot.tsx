/**
 * The sidebar panel's foot on the desktop stage (design/redesign.md → Stage
 * layout): the computer this window works on, which opens the computer
 * list, and Settings.
 */
import { useState } from 'react'
import { Settings } from 'lucide-react'

import { AppBackendDialog } from '@/components/LazyAppBackendDialog'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { apiBaseUrl } from '@/api/base-url'
import { usePlatform } from '@/hooks/use-platform'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { BUILT_IN_NAME_KEY, computerNameKey, connectionDisplayName, formatBackendConnectionLabel } from '@/lib/app-backend'
import { cn } from '@/lib/utils'
import { useBackendStatusQuery, useHealthQuery } from '@/queries/useHealthQuery'
import { useSettingsStore } from '@/stores/useSettingsStore'

export function SidebarStageFoot() {
  const { os } = usePlatform()
  const health = useHealthQuery()
  const backendStatus = useBackendStatusQuery()
  const openSettings = useSettingsStore((s) => s.openSettings)
  const [dialogOpen, setDialogOpen] = useState(false)
  const status = backendStatus.data ?? null
  const label = formatBackendConnectionLabel(status, apiBaseUrl())
  const builtIn = label === BUILT_IN_NAME_KEY
  // The name the computer goes by, when the app knows it; else what the
  // connection is called ("This computer", a server's name).
  const key = computerNameKey(status)
  const knownName = key ? status?.computer_names?.[key]?.trim() : undefined
  const where = connectionDisplayName(label, backendStatus.isSuccess && status === null)
  const name = knownName || where
  const state = health.isError ? "Can't reach" : health.isSuccess ? 'Connected' : 'Connecting'
  // The second line says which computer this is; it never repeats the first.
  const detail = builtIn && name !== where ? where : state
  return (
    <div data-sidebar-foot="" className="flex shrink-0 items-center gap-1 border-t border-(--color-border-subtle) p-2">
      <button
        type="button"
        onClick={() => setDialogOpen(true)}
        aria-label={`${name}, ${detail}. Change computer`}
        className="flex min-w-0 flex-1 flex-col items-start rounded-(--radius-control) px-2 py-1.5 text-left transition-colors hover:bg-(--bg-key) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--focus-ring)"
      >
        <span className="w-full truncate text-sm text-(--color-text)">{name}</span>
        <span className="flex w-full items-center gap-1.5 text-meta text-(--color-text-muted)">
          <span
            aria-hidden="true"
            className={cn('size-1.5 shrink-0 rounded-full', health.isSuccess ? 'bg-(--accent-green-text)' : health.isError ? 'bg-(--color-error)' : 'bg-(--color-text-muted)')}
          />
          <span className="truncate">{detail}</span>
        </span>
      </button>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button type="button" variant="ghost" size="icon-sm" onClick={() => openSettings()} aria-label="Settings">
              <Settings size={14} strokeWidth={1.8} aria-hidden="true" />
            </Button>
          }
        />
        <TooltipContent>{`Settings (${shortcutLabel(APP_SHORTCUTS.settings, os)})`}</TooltipContent>
      </Tooltip>
      <AppBackendDialog open={dialogOpen} onOpenChange={setDialogOpen} />
    </div>
  )
}
