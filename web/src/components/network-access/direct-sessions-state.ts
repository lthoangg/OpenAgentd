/**
 * The direct sessions switch (`DirectSessionsCard`): its setting is read
 * once the computer is a server of the account, saved by the switch, and
 * shown only while the server has the route. A failed read offers Retry;
 * only a missing route (404) hides the row.
 */
import type { DirectSetting } from '@/api/cloud'
import { defineMachine } from '@/utils/machine'

export type DirectSessions =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; setting: DirectSetting; error: string | null }
  | { kind: 'saving'; setting: DirectSetting }
  | { kind: 'failed'; message: string }
  | { kind: 'unsupported' }

export type DirectSessionsEvent =
  | { type: 'load' }
  | { type: 'loaded'; setting: DirectSetting }
  | { type: 'loadFailed'; missing: boolean; message: string }
  | { type: 'toggle' }
  | { type: 'saved'; setting: DirectSetting }
  | { type: 'saveFailed'; message: string }
  /** No longer a server of the account: forget the last server's setting. */
  | { type: 'serverLost' }

export const DIRECT_IDLE: DirectSessions = { kind: 'idle' }

const lost = () => DIRECT_IDLE
// An answer to a request made for the last server, landing after it went:
// nothing to do with it.
const keep = (s: DirectSessions) => s
const loaded = (_: DirectSessions, e: { setting: DirectSetting }): DirectSessions => ({ kind: 'ready', setting: e.setting, error: null })
const loadFailed = (_: DirectSessions, e: { missing: boolean; message: string }): DirectSessions =>
  e.missing ? { kind: 'unsupported' } : { kind: 'failed', message: e.message }

export const directSessionsMachine = defineMachine<DirectSessions, DirectSessionsEvent>('direct sessions', {
  idle: { load: () => ({ kind: 'loading' }), serverLost: lost, loaded: keep, loadFailed: keep, saved: keep, saveFailed: keep },
  loading: { loaded, loadFailed, serverLost: lost, saved: keep, saveFailed: keep },
  ready: {
    toggle: (s) => ({ kind: 'saving', setting: s.setting }),
    serverLost: lost,
  },
  saving: {
    saved: (_, e) => ({ kind: 'ready', setting: e.setting, error: null }),
    saveFailed: (s, e) => ({ kind: 'ready', setting: s.setting, error: e.message }),
    serverLost: lost,
  },
  failed: { load: () => ({ kind: 'loading' }), serverLost: lost, saved: keep, saveFailed: keep },
  unsupported: { serverLost: lost, saved: keep, saveFailed: keep },
})

export const directSessionsStep = (s: DirectSessions, e: DirectSessionsEvent) => directSessionsMachine.transition(s, e)
