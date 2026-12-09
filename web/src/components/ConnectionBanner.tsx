/**
 * ConnectionBanner: the one strip at the top of the chat panel for what is
 * wrong (gallery page 2, "Only when something is wrong"). It shows only
 * while something is off, says what and what to do, and leaves when it is
 * fixed; no "reconnected" message, the strip leaving is the confirmation.
 * Two problems make one strip, the worse first (``stripOf``). Amber while it
 * fixes itself, red when it won't, quiet for an update.
 *
 * The connection is worked out here: it shows once the health query has
 * failed its retries (~3 s, ``useHealthQuery``), so a short stream drop
 * never flashes it. Losing this computer's server is amber (it retries);
 * a remote computer that does not answer is offline, red. Desktop offers
 * Reconnect and, in the desktop app, its built-in server; a phone keeps one
 * action, Switch computer. While this client updates the server the strip
 * says that instead, with no actions. Other problems (a key that stopped
 * working, an update ready) are published to ``useProblemStripStore``.
 */
import { lazy, Suspense, useReducer, useRef } from 'react'

import { ProblemStrip } from '@/components/ProblemStrip'
import { Collapsible } from '@/components/ui/collapsible'
import { apiBaseUrl } from '@/api/base-url'
import { useIsPhone } from '@/hooks/use-is-phone'
import { formatBackendConnectionLabel, type AppBackendStatus } from '@/lib/app-backend'
import { connectBundledBackend, reloadForBackendSwitch } from '@/lib/backend-switch'
import { useBackendStatusQuery, useHealthQuery } from '@/queries/useHealthQuery'
import { openServersScreen } from '@/stores/useServersScreenStore'
import { useServerUpdateStore } from '@/stores/useServerUpdateStore'
import { stripOf, useProblemStripStore, type Problem, type ProblemAction } from '@/stores/useProblemStripStore'
import { CONNECTION_IDLE, connectionSwitchStep } from './connection-switch-state'

// Loaded on first open: the dialog pulls in the backend-switching machinery
// (query client, auth), which the chat view does not otherwise import. It is
// already in the main chunk through HealthDot, so this adds no request.
const AppBackendDialog = lazy(() =>
  import('@/components/AppBackendDialog').then((m) => ({ default: m.AppBackendDialog })),
)

/** What the strip offers to do with this computer's own OpenAgentd, if anything. */
function builtinAction(status: AppBackendStatus | null): string | null {
  if (!status?.supports_bundled) return null
  if (status.external) return 'Use this computer'
  return status.sidecar_running || status.backend_starting ? null : 'Start it'
}

export function ConnectionBanner({ retry = true }: {
  /** Off while the view below has its own Retry (nothing could load). */
  retry?: boolean
} = {}) {
  const health = useHealthQuery()
  const backendStatus = useBackendStatusQuery()
  const isPhone = useIsPhone()
  // Starting the built-in server, or the picker (connection-switch-state).
  const [connectionSwitch, send] = useReducer(connectionSwitchStep, CONNECTION_IDLE)
  const starting = connectionSwitch.kind === 'starting'
  const published = useProblemStripStore((s) => s.problems)
  const status = backendStatus.data ?? null
  const label = formatBackendConnectionLabel(status, apiBaseUrl())
  const builtin = isPhone ? null : builtinAction(status)
  const updatingTo = useServerUpdateStore((s) => (s.updatePhase.kind === 'updating' ? s.updatePhase.target : null))

  const switchToBuiltin = async () => {
    send({ type: 'start' })
    const result = await connectBundledBackend(apiBaseUrl())
    if (result.ok) {
      send({ type: 'started' })
      if (result.reload) reloadForBackendSwitch()
    } else {
      send({ type: result.cancelled ? 'start_cancelled' : 'start_failed' })
    }
  }

  let connection: Problem | null = null
  if (health.isError && updatingTo) {
    connection = { severity: 'info', busy: true, text: `Updating to v${updatingTo} · it reconnects on its own` }
  } else if (health.isError) {
    const actions: ProblemAction[] = []
    if (!isPhone && retry) actions.push({ label: 'Reconnect', quiet: true, run: () => { void health.refetch() } })
    if (builtin) actions.push({ label: builtin, disabled: starting, run: () => { void switchToBuiltin() } })
    actions.push({ label: 'Switch computer', run: () => (isPhone ? openServersScreen() : send({ type: 'pick' })) })
    // A phone strip stays one line beside Switch computer, so it says less.
    connection = status?.external
      ? { severity: 'error', text: isPhone ? `${label} is offline` : `${label} is offline. Its sessions can't run until it's back.`, actions }
      : { severity: 'warn', busy: true, text: isPhone
          ? (label === 'built-in' ? 'Stopped on this computer' : `Can't reach ${label}`)
          : `${label === 'built-in' ? 'OpenAgentd stopped on this computer' : `Lost the connection to ${label}`}. Trying again…`, actions }
  }
  const strip = stripOf([...(connection ? [connection] : []), ...Object.values(published)])
  // The strip slides down and, once fixed, back up with its last words
  // (index.css → data-stage-drop; a fast fade under reduced motion). Its
  // row opens and closes on the same curve (``Collapsible``), so the strip
  // rides the row's edge and the chat below moves with it, never in a jump.
  const lastStrip = useRef(strip)
  if (strip) lastStrip.current = strip
  const shownStrip = strip ?? lastStrip.current

  return (
    <>
      <Collapsible open={strip !== null}>
        {shownStrip && (
          <div data-stage-drop={strip ? 'in' : 'out'}>
            <ProblemStrip strip={shownStrip} />
          </div>
        )}
      </Collapsible>
      {connectionSwitch.kind === 'picking' && (
        <Suspense fallback={null}>
          <AppBackendDialog open onOpenChange={(open) => { if (!open) send({ type: 'close' }) }} />
        </Suspense>
      )}
    </>
  )
}
