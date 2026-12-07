/**
 * The sidebar's foot (design/redesign.md → Stage layout): the computer this
 * window works on, as its name over a status dot and the shared word
 * (Connected, Connecting…, Can't reach), which opens the computers; then
 * Settings. One foot for the desktop stage and the narrow drawer: the drawer
 * adds the command palette and Usage, which the stage reaches with ⌘K. The
 * theme lives in Settings → General.
 */
import { useState } from 'react'
import { Activity, Command, Settings } from 'lucide-react'

import { AppBackendDialog } from '@/components/LazyAppBackendDialog'
import { IconButton } from '@/components/ui/icon-button'
import { StatusDot, reachabilityLabel, type Reachability } from '@/components/ui/status-dot'
import { useComputerName } from '@/hooks/use-computer-name'
import { useIsPhone } from '@/hooks/use-is-phone'
import { usePlatform } from '@/hooks/use-platform'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { cn } from '@/lib/utils'
import { useHealthQuery } from '@/queries/useHealthQuery'
import { openServersScreen } from '@/stores/useServersScreenStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { openTelemetry } from '@/stores/useTelemetryStore'

export function SidebarFoot({ layout = 'stage', onClose, onOpenPalette }: {
  /** `drawer`: the narrow window's slide-in sidebar, which also offers the palette and Usage. */
  layout?: 'stage' | 'drawer'
  /** Closes the drawer before an overlay opens over it. */
  onClose?: () => void
  /** Opens the command palette (drawer only); the button hides without it. */
  onOpenPalette?: () => void
}) {
  const { os } = usePlatform()
  const phone = useIsPhone()
  const health = useHealthQuery()
  const openSettings = useSettingsStore((s) => s.openSettings)
  const [dialogOpen, setDialogOpen] = useState(false)
  const { name, where, builtIn } = useComputerName()
  const state: Reachability = health.isError ? 'unreachable' : health.isSuccess ? 'connected' : 'connecting'
  // The second line says which computer this is; it never repeats the first.
  const detail = builtIn && name !== where ? where : null
  const drawer = layout === 'drawer'
  return (
    <div
      data-sidebar-foot={layout}
      className={cn('flex shrink-0 items-center gap-1 border-t border-(--color-border-subtle) p-2', drawer && 'pb-safe md:hidden')}
    >
      <button
        type="button"
        onClick={() => {
          onClose?.()
          if (phone) openServersScreen()
          else setDialogOpen(true)
        }}
        aria-label={`${name}, ${detail ?? reachabilityLabel(state).replace(/…$/, '')}. Change computer`}
        className="flex min-w-0 flex-1 flex-col items-start rounded-control px-2 py-1.5 text-left transition-colors hover:bg-(--color-fill-hover) focus-visible:outline-none focus-visible:ring-inset"
      >
        <span className="w-full truncate text-sm text-(--color-text)">{name}</span>
        <span className="flex w-full min-w-0 items-center gap-1.5 text-meta text-(--color-text-muted)">
          <StatusDot state={state} showLabel={detail === null} />
          {detail && <span className="truncate">{detail}</span>}
        </span>
      </button>
      {drawer && onOpenPalette && (
        <IconButton label="Command palette" size="md" onClick={() => { onClose?.(); onOpenPalette() }}>
          <Command strokeWidth={1.8} aria-hidden="true" />
        </IconButton>
      )}
      {drawer && (
        <IconButton label="Usage" size="md" onClick={() => { openTelemetry(); onClose?.() }}>
          <Activity strokeWidth={1.8} aria-hidden="true" />
        </IconButton>
      )}
      <IconButton
        label="Settings"
        tooltip={`Settings (${shortcutLabel(APP_SHORTCUTS.settings, os)})`}
        size="md"
        onClick={() => { openSettings(); onClose?.() }}
      >
        <Settings strokeWidth={1.8} aria-hidden="true" />
      </IconButton>
      {!phone && <AppBackendDialog open={dialogOpen} onOpenChange={setDialogOpen} />}
    </div>
  )
}
