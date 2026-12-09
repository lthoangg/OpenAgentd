/**
 * The sidebar's foot (design/redesign.md → Stage layout): the computer this
 * window works on, as one list row (a status dot in the chevron column, its
 * name, then a muted word only when it is news: Connecting…, Can't reach,
 * or which computer this is), which opens the computers; then Settings.
 * Connected is the dot alone, and the row's name says it to a screen
 * reader. Like the header it draws no rule: the
 * panel's top and bottom mirror each other. One foot for the desktop stage
 * and the narrow drawer: the drawer adds the command palette and Usage,
 * which the stage reaches with ⌘K. The theme lives in Settings → Appearance.
 */
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Activity, Command, Settings } from 'lucide-react'

import { AppBackendDialog } from '@/components/LazyAppBackendDialog'
import { IconButton } from '@/components/ui/icon-button'
import { listRowClass } from '@/components/ui/list-row'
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
  // The muted word says whether it fails to answer, else which computer this is; it never repeats the name.
  const detail = builtIn && name !== where ? where : null
  const word = state === 'connected' ? detail : reachabilityLabel(state)
  const drawer = layout === 'drawer'
  return (
    <div
      data-sidebar-foot={layout}
      className={cn('flex shrink-0 items-center gap-0.5 pb-2 pl-1.5 pr-2 pt-1', drawer && 'pb-safe md:hidden')}
    >
      <button
        type="button"
        onClick={() => {
          onClose?.()
          if (phone) openServersScreen()
          else setDialogOpen(true)
        }}
        aria-label={`${name}, ${detail ?? reachabilityLabel(state).replace(/…$/, '')}. Change computer`}
        className={cn(listRowClass(), 'flex-1')}
      >
        <span className="flex size-3 shrink-0 items-center justify-center">
          <StatusDot state={state} />
        </span>
        <span className="min-w-0 truncate">{name}</span>
        {word && <span className="min-w-0 truncate text-meta text-(--color-text-muted)">{word}</span>}
      </button>
      {drawer && onOpenPalette && (
        <IconButton label="Command palette" size="md" onClick={() => { onClose?.(); onOpenPalette() }}>
          <Command aria-hidden="true" />
        </IconButton>
      )}
      {drawer && (
        <IconButton label="Usage" size="md" onClick={() => { openTelemetry(); onClose?.() }}>
          <Activity aria-hidden="true" />
        </IconButton>
      )}
      <IconButton
        label="Settings"
        tooltip={`Settings (${shortcutLabel(APP_SHORTCUTS.settings, os)})`}
        size="md"
        onClick={() => { openSettings(); onClose?.() }}
      >
        <Settings aria-hidden="true" />
      </IconButton>
      {/* On the body: the narrow window's drawer slides away (and goes
          inert) as this row opens the computers, and a fixed dialog inside
          its translated aside would slide away with it. */}
      {!phone && createPortal(<AppBackendDialog open={dialogOpen} onOpenChange={setDialogOpen} />, document.body)}
    </div>
  )
}
