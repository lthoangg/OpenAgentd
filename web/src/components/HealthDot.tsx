import { useState } from 'react'

import { AppBackendDialog } from '@/components/LazyAppBackendDialog'
import { StatusDot, reachabilityLabel, type Reachability } from '@/components/ui/status-dot'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useBackendStatusQuery, useHealthQuery } from '@/queries/useHealthQuery'
import { connectionDisplayName, formatBackendConnectionLabel } from '@/lib/app-backend'
import { apiBaseUrl } from '@/api/base-url'
import { cn } from '@/lib/utils'
import { useIsPhone } from '@/hooks/use-is-phone'
import { openServersScreen } from '@/stores/useServersScreenStore'

/**
 * The connected server as a chip: a status dot and its name (`built-in`, a
 * saved server's name, or its host), in the phone's text size on the keycap
 * wash, as the Sessions screen's top bar draws the server (the bar is 44px,
 * and ``touch-hit`` grows the target to match). The dot and the words are
 * the shared ones (Connected, Connecting…, Can't reach); the tooltip adds
 * the address and the server's version. It opens the computers.
 */
export function HealthDot({ className }: { className?: string } = {}) {
  const health = useHealthQuery()
  const backendStatus = useBackendStatusQuery()
  const isPhone = useIsPhone()
  const [dialogOpen, setDialogOpen] = useState(false)
  const connectionLabel = formatBackendConnectionLabel(backendStatus.data ?? null, apiBaseUrl())
  const state: Reachability = health.isSuccess ? 'connected' : health.isError ? 'unreachable' : 'connecting'
  // No shell status in a browser: the page's own server.
  const serverName = connectionDisplayName(connectionLabel, backendStatus.isSuccess && backendStatus.data === null)
  const address = backendStatus.data?.base_url || apiBaseUrl()
  const version = health.data?.version
  const word = reachabilityLabel(state).replace(/…$/, '')

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              onClick={() => (isPhone ? openServersScreen() : setDialogOpen(true))}
              className={cn(
                'touch-hit relative flex h-8 max-w-full items-center gap-2 rounded-full bg-(--bg-key) px-3 text-subhead text-(--color-text-2) transition-colors hover:bg-(--color-fill-key-hover) hover:text-(--color-text) focus-visible:outline-none',
                className,
              )}
              aria-label={`${word}. Change computer`}
            >
              <StatusDot state={state} />
              <span className="min-w-0 truncate">{serverName}</span>
            </button>
          }
        />
        <TooltipContent>
          <span className="block">{`${serverName} · ${reachabilityLabel(state)}`}</span>
          <span className="block font-mono text-(--color-text-muted)">{version ? `${address} · v${version}` : address}</span>
        </TooltipContent>
      </Tooltip>
      {!isPhone && <AppBackendDialog open={dialogOpen} onOpenChange={setDialogOpen} />}
    </>
  )
}
