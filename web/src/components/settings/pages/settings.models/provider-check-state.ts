import { defineMachine } from '@/utils/machine'

/**
 * What the last check of a provider's credentials found (``ProviderCard``):
 * Test, or the check Save makes first.
 *
 * - ``verified``: the provider answered with models for ``key`` (or, for a
 *   cloud provider, the fields ``cloud`` signs), so Save stores those
 *   without checking again.
 * - ``unreachable``: it did not answer; the row says so until a check passes.
 *
 * Editing the credentials, or saving them, forgets what was verified; an
 * unreachable provider stays unreachable until a check says otherwise.
 */
export type ProviderCheck =
  | { kind: 'none' }
  | { kind: 'verified'; key: string; cloud: string }
  | { kind: 'unreachable' }

export type ProviderCheckEvent =
  | { type: 'verified'; key: string; cloud: string }
  | { type: 'unreachable' }
  /** The credentials typed were edited or saved: what was verified no longer stands. */
  | { type: 'forget' }

export const NOT_CHECKED: ProviderCheck = { kind: 'none' }

const verified = (_s: ProviderCheck, e: Extract<ProviderCheckEvent, { type: 'verified' }>): ProviderCheck =>
  ({ kind: 'verified', key: e.key, cloud: e.cloud })
const unreachable = (): ProviderCheck => ({ kind: 'unreachable' })
const same = (s: ProviderCheck): ProviderCheck => s

export const providerCheckMachine = defineMachine<ProviderCheck, ProviderCheckEvent>('provider check', {
  none: { verified, unreachable, forget: same },
  verified: { verified, unreachable, forget: () => NOT_CHECKED },
  unreachable: { verified, unreachable, forget: same },
})

export const providerCheckStep = (s: ProviderCheck, e: ProviderCheckEvent): ProviderCheck => providerCheckMachine.transition(s, e)

/** The key the last check verified, or ``''``. */
export const verifiedKeyOf = (s: ProviderCheck): string => (s.kind === 'verified' ? s.key : '')

/** The cloud fields (their signature) the last check verified, or ``''``. */
export const verifiedCloudOf = (s: ProviderCheck): string => (s.kind === 'verified' ? s.cloud : '')
