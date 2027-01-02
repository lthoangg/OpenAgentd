/**
 * Keeps the phone on the account computer it last used, and tells the
 * shell when the app comes back, goes away, or the network changes. Phone
 * only, and loaded on demand by `App.tsx` so it stays out of the startup
 * bundle.
 *
 * An account computer is reached through its link in the shell (spec 5.5):
 * directly on the home network or through the account's relay. The link
 * moves between the two by itself, under one fixed origin per computer, so
 * nothing here switches routes and nothing reloads. A saved server
 * (address and access key) is a separate thing and is never used for an
 * account computer.
 *
 * - At launch: the computer last opened (`last_account_device`) is opened
 *   again, unless the app is on it already, also when no server is saved.
 *   A switch that starts meanwhile wins: a notification from another
 *   computer launched the app and its tap opens that one
 *   (`open-on-server.ts`), or the person picked one on the Servers screen.
 *   So does a tap still on its way to its computer: the reload waits for
 *   it, and is left to the tap when it switches to a computer of its own.
 *   With a saved server too, the app's start waits for this check
 *   (`holdAppStart`, from `App.tsx`), so it starts once on the server it
 *   stays on, not on the saved server and again on the computer.
 * - On resume and on a network change: `cloud_poke`, so each link checks its
 *   session and tries the direct route again. On resume the shell first
 *   makes its bridges listen again (iOS may take a suspended app's
 *   listening sockets); once it answers, the page checks health at once, and
 *   reloads if the shell had to move the bridge to another port.
 * - When the page starts visible it says `resumed` too: a page that reloaded
 *   (onto a computer, or by itself) said `background` as it unloaded, and
 *   would otherwise leave every link waiting for the app to come back. The
 *   `visibilitychange` of its own unload is not reported as `background`.
 * - On an account computer, a failed health check pokes `user_retry` once
 *   (until health answers again) and checks again.
 * - A reply that goes quiet pokes `user_retry` too, on the desktop as well:
 *   see `quietReplyCheck`.
 */
import {
  cloudPoke,
  cloudPokeAndWait,
  getPhoneCloudDevices,
  isPhoneCloudShell,
  isServer,
  phoneAccountConnected,
} from '@/api/phone-cloud'
import { accountBridgeDeviceId, accountComputerTitle, getAppBackendStatus } from '@/lib/app-backend'
import { apiBaseUrl } from '@/api/base-url'
import { connectAccountComputer, landOnSwitchedBackend, normalizeServerBaseUrl, reloadForBackendSwitch, reloadOntoMovedBridge } from '@/lib/backend-switch'
import { sessionOpensSettled, sessionServerOpenInFlight } from '@/lib/open-on-server'
import { pageUnloading, resetPageUnloading } from '@/stores/page-life'
import { noteShellResume, watchShellResume } from '@/lib/shell-resume'
import { queryClient } from '@/lib/query-client'
import { queryKeys } from '@/queries/keys'
import { openServersScreen } from '@/stores/useServersScreenStore'
import { useAgentStore } from '@/stores/useAgentStore'
import { isRunLive } from '@/stores/useAgentStore/run-state'
import { backendSwitchActive } from '@/stores/useBackendSwitchStore'

export type RouteOutcome = 'switched' | 'failed' | 'skipped'

let launched = false

/** Test seam: a new launch. */
export function resetAccountRoute(): void {
  launched = false
  resetPageUnloading()
}

async function runLaunch(): Promise<RouteOutcome> {
  const status = await getAppBackendStatus()
  // A phone with only account computers has no server to be on at launch
  // (a bridge is never saved): it opens the last one all the same.
  if (!status?.external) return 'skipped'
  const last = status.last_account_device
  if (!last || status.account_device?.device_id === last) return 'skipped'
  if (!(await phoneAccountConnected())) return 'skipped'
  const devices = await getPhoneCloudDevices().catch(() => [])
  const device = devices.find((d) => !d.me && isServer(d) && d.device_id === last)
  if (!device) return 'skipped'
  // Another switch, or a tapped notification, already chose where the app goes.
  if (backendSwitchActive() || sessionServerOpenInFlight()) return 'skipped'
  const result = await connectAccountComputer({
    deviceId: device.device_id,
    label: accountComputerTitle(device, status.computer_names),
    currentBaseUrl: normalizeServerBaseUrl(status.base_url),
  })
  if (!result.ok) {
    // Replaced by a newer switch (Back leaves none under way): that one goes on.
    if (result.cancelled && backendSwitchActive()) return 'skipped'
    openServersScreen()
    return 'failed'
  }
  // A tap that came meanwhile has not switched yet. It goes first: it may
  // reload onto its own computer, and a reload now would end it.
  if (sessionServerOpenInFlight()) {
    await sessionOpensSettled()
    if (pageUnloading()) return 'skipped'
  }
  if (!result.reload) return 'skipped'
  // At a cold launch with no server the app has not started yet: it starts
  // on this computer here, without a second page load.
  await landOnSwitchedBackend()
  return 'switched'
}

/** At launch, once; later calls do nothing. `failed` shows the Servers screen (already opened here). */
export async function checkRouteAtLaunch(): Promise<RouteOutcome> {
  if (launched) return 'skipped'
  launched = true
  try {
    return await runLaunch()
  } catch {
    return 'skipped'
  }
}

/** The page's own server origin, when it has one yet (not the default `/api`). */
function pageOrigin(): string | null {
  const base = apiBaseUrl()
  return base.startsWith('http') ? normalizeServerBaseUrl(base) : null
}

/**
 * After the shell answered a `resumed` poke: follow a bridge the shell had
 * to move to another port (the same computer: the reload keeps the place),
 * else check health now instead of waiting for the next failure to be
 * noticed.
 */
async function followShell(): Promise<void> {
  const here = pageOrigin()
  // Read before the status below names the bridge's new address.
  const computerHere = here ? accountBridgeDeviceId(here) : null
  const status = await getAppBackendStatus().catch(() => null)
  if (status?.base_url && status.external && here && normalizeServerBaseUrl(status.base_url) !== here) {
    if (computerHere && status.account_device?.device_id === computerHere) reloadOntoMovedBridge()
    else reloadForBackendSwitch()
    return
  }
  void queryClient.invalidateQueries({ queryKey: queryKeys.health() })
}

const HEALTH_HASH = JSON.stringify(queryKeys.health())

/**
 * Pokes `user_retry` when health fails on an account computer while the
 * page is visible, then checks again; once per failure, until health answers.
 */
function watchHealthFailures(): () => void {
  let poked = false
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || JSON.stringify(event.query.queryKey) !== HEALTH_HASH) return
    if (event.action.type === 'success') {
      poked = false
      return
    }
    if (event.action.type !== 'error' || poked || document.visibilityState !== 'visible') return
    poked = true
    void (async () => {
      const status = await getAppBackendStatus().catch(() => null)
      if (!status?.account_device) {
        poked = false
        return
      }
      await cloudPokeAndWait('user_retry')
      void queryClient.invalidateQueries({ queryKey: queryKeys.health() })
    })()
  })
}

/** A running reply this quiet is worth asking its link about. */
const QUIET_REPLY_MS = 5_000
/** A long tool call is quiet too: the least time between two asks. */
const QUIET_POKE_GAP_MS = 15_000
const QUIET_LOOK_EVERY_MS = 3_000

/**
 * A link can die with nothing to say so (the network changed, a router
 * dropped it), and by itself notices only after a minute. The bridge keeps
 * the page's event stream pinged meanwhile, so the page sees a healthy
 * stream and a reply that stopped. So while a reply runs on screen and
 * nothing arrives, the link must prove itself (`user_retry`, seconds); a
 * dead one reconnects and the stream attaches again with what it missed.
 */
export function quietReplyCheck(): (now: number) => void {
  let pokedAt = Number.NEGATIVE_INFINITY
  return (now) => {
    const { sessionRun, streamLiveSince } = useAgentStore.getState()
    if (!isRunLive(sessionRun) || document.visibilityState !== 'visible') return
    if (now - pokedAt < QUIET_POKE_GAP_MS || streamLiveSince(now - QUIET_REPLY_MS)) return
    pokedAt = now
    cloudPoke('user_retry')
  }
}

function watchQuietReply(): () => void {
  const check = quietReplyCheck()
  const timer = setInterval(() => check(Date.now()), QUIET_LOOK_EVERY_MS)
  return () => clearInterval(timer)
}

/**
 * Phone only: tell the shell when the app comes back, goes away, or the
 * network changes (`cloud_poke`). Each link then checks its session and,
 * on the relay, tries the direct route again. Returns the stop.
 */
export function startAccountRouteWatch(): () => void {
  if (!isPhoneCloudShell()) return () => {}
  let stopped = false
  const unwatchResume = watchShellResume()
  const resumed = async () => {
    const poke = cloudPokeAndWait('resumed')
    // The chat's reload waits for this answer: the bridge listens again by then.
    noteShellResume(poke)
    await poke
    if (!stopped) await followShell()
  }
  const onVisibility = () => {
    if (document.visibilityState === 'visible') void resumed()
    else if (!pageUnloading()) cloudPoke('background')
  }
  const onOnline = () => cloudPoke('network_changed')
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('online', onOnline)
  const unwatchHealth = watchHealthFailures()
  const unwatchReply = watchQuietReply()
  if (document.visibilityState === 'visible') void resumed()
  return () => {
    stopped = true
    unwatchResume()
    unwatchHealth()
    unwatchReply()
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('online', onOnline)
  }
}

/**
 * Desktop: tell the built-in server's links to the account's computers when
 * a window comes back or the network changes (`cloud_poke`), so a link
 * that died meanwhile reconnects now; and when a reply goes quiet. Never "background": the notch keeps
 * showing those computers' sessions. Returns the stop.
 */
export function startDesktopLinkPokes(): () => void {
  const onVisibility = () => {
    if (document.visibilityState === 'visible') cloudPoke('resumed')
  }
  const onOnline = () => cloudPoke('network_changed')
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('online', onOnline)
  const unwatchReply = watchQuietReply()
  return () => {
    unwatchReply()
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('online', onOnline)
  }
}
