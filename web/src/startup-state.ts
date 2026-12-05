import { defineMachine } from '@/utils/machine'
import type { PendingBackendSwitch } from '@/stores/useBackendSwitchStore'

/**
 * What the window shows from launch until the app runs (``App``), and the
 * server switch that may have brought it here.
 *
 * - ``starting``: the loading screen (the logo, or a phone's app-shaped
 *   skeleton) while the shell reports a server.
 * - ``servers``: a phone gave up waiting, or had no server to wait for, and
 *   shows its Servers screen in place of the loading screen.
 * - ``running``: the app is up.
 *
 * ``handoff`` is the server switch that reloaded this window, read once from
 * the page load (``pendingBackendSwitch``): the loading screen keeps saying
 * where it is going. It goes when the person leaves the switch (Back) or the
 * app drops back to starting, so no later screen repeats it.
 */
export type Startup =
  | { kind: 'starting'; handoff: PendingBackendSwitch | null }
  | { kind: 'servers'; handoff: PendingBackendSwitch | null }
  | { kind: 'running'; handoff: PendingBackendSwitch | null }

export type StartupEvent =
  /** The backend bootstrap finished: the app mounts. */
  | { type: 'ready' }
  /** The backend went away after start-up (the shell's error): back to the loading screen. */
  | { type: 'unready' }
  /** Connecting takes long, there is no server to wait for, a launch check failed, or a link was scanned: a phone shows Servers. */
  | { type: 'slow' }
  /** Back on "Switching to …": forget the switch; ``toServers`` on a phone, whose list is Servers. */
  | { type: 'leave'; toServers: boolean }

export const initialStartup = (handoff: PendingBackendSwitch | null): Startup => ({ kind: 'starting', handoff })

export const startupMachine = defineMachine<Startup, StartupEvent>('startup', {
  starting: {
    ready: (s) => ({ kind: 'running', handoff: s.handoff }),
    slow: (s) => ({ kind: 'servers', handoff: s.handoff }),
    leave: (_, e) => ({ kind: e.toServers ? 'servers' : 'starting', handoff: null }),
  },
  servers: {
    ready: (s) => ({ kind: 'running', handoff: s.handoff }),
    // Another reason to show Servers while it is up.
    slow: (s) => s,
    leave: () => ({ kind: 'servers', handoff: null }),
  },
  running: {
    unready: () => ({ kind: 'starting', handoff: null }),
    // A launch check or a scanned link that answers after the app started
    // has nothing to show: the app is up, and Servers must not wait behind it.
    slow: (s) => s,
    // Back pressed as the app mounted: the switch is over either way.
    leave: () => ({ kind: 'running', handoff: null }),
  },
})

export const startupStep = (s: Startup, e: StartupEvent): Startup => startupMachine.transition(s, e)

/** The app is up. */
export const isRunning = (s: Startup): boolean => s.kind === 'running'

/** A phone shows Servers in place of the loading screen. */
export const showsServers = (s: Startup, isPhone: boolean): boolean => isPhone && s.kind === 'servers'

/** Back (button and system Back) applies: loading, a switch brought us here, and no Servers screen over it. */
export const canLeaveSwitch = (s: Startup, isPhone: boolean): boolean =>
  s.kind !== 'running' && s.handoff !== null && !showsServers(s, isPhone)
