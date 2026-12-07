import type { InlineFailure } from '@/lib/inline-failure'
import { defineMachine } from '@/utils/machine'

/** ``pending`` while Check again looks at the providers again (no provider has this id). */
export const CHECKING = ':check'

/**
 * The new chat's model setup card (``ModelSetupCard``): one request at a
 * time (Use a detected provider, Connect with a key, Check again), and
 * what the last one said.
 *
 * - ``busy``: ``pending`` names the provider whose button spins, or
 *   ``CHECKING``. Every button is off meanwhile.
 * - ``idle``: ``error`` is the last request's failure, gone with the next
 *   one or a pick. ``stillOff``: the last Check again found the model's app
 *   still not answering; only the next Check again asks again.
 *
 * A request that succeeds replaces the whole card, so ``done`` is rarely seen.
 */
export type ModelSetup =
  | { kind: 'idle'; error: InlineFailure | null; stillOff: boolean }
  | { kind: 'busy'; pending: string; stillOff: boolean }

export type ModelSetupEvent =
  | { type: 'use'; providerId: string }
  | { type: 'connect'; providerId: string }
  | { type: 'check' }
  | { type: 'done' }
  | { type: 'still_off' }
  | { type: 'failed'; error: InlineFailure }
  /** A provider tile was picked: the last failure no longer applies. */
  | { type: 'pick' }

export const SETUP_IDLE: ModelSetup = { kind: 'idle', error: null, stillOff: false }

const start = (s: ModelSetup, e: Extract<ModelSetupEvent, { type: 'use' | 'connect' }>): ModelSetup =>
  ({ kind: 'busy', pending: e.providerId, stillOff: s.stillOff })

export const modelSetupMachine = defineMachine<ModelSetup, ModelSetupEvent>('model setup', {
  idle: {
    use: start,
    connect: start,
    check: () => ({ kind: 'busy', pending: CHECKING, stillOff: false }),
    pick: (s) => ({ ...s, error: null }),
  },
  busy: {
    done: (s) => ({ kind: 'idle', error: null, stillOff: s.stillOff }),
    // Still here after the providers were read again: a running app would have replaced this card.
    still_off: () => ({ kind: 'idle', error: null, stillOff: true }),
    failed: (s, e) => ({ kind: 'idle', error: e.error, stillOff: s.stillOff }),
  },
})

/** The provider id (or ``CHECKING``) whose request runs, or ``null``. */
export const pendingOf = (s: ModelSetup): string | null => (s.kind === 'busy' ? s.pending : null)

export const setupError = (s: ModelSetup): InlineFailure | null => (s.kind === 'idle' ? s.error : null)
