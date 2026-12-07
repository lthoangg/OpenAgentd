import { defineMachine } from '@/utils/machine'

/**
 * Save on a provider's card (``ProviderCard``): check the credentials first
 * ("Checking…"), store them once the check passes ("Verified"), or say why
 * not with Retry and Save anyway. Credentials a check already verified, and
 * Save anyway, store without one (``saving`` with ``verified`` as it was).
 *
 * Editing a field drops a failure; a check or save already on its way goes
 * on as it was. The card holds it in a ref, so a second Save in the same
 * frame finds the first one running.
 */
export type ProviderSave =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'failed'; message: string }
  | { kind: 'saving'; verified: boolean }

export type ProviderSaveEvent =
  | { type: 'check' }
  | { type: 'passed' }
  | { type: 'failed'; message: string }
  | { type: 'save'; verified: boolean }
  | { type: 'saved' }
  | { type: 'edit' }

export const SAVE_IDLE: ProviderSave = { kind: 'idle' }

const check = (): ProviderSave => ({ kind: 'checking' })
const save = (_s: ProviderSave, e: Extract<ProviderSaveEvent, { type: 'save' }>): ProviderSave => ({ kind: 'saving', verified: e.verified })
const same = (s: ProviderSave): ProviderSave => s

export const providerSaveMachine = defineMachine<ProviderSave, ProviderSaveEvent>('provider save', {
  idle: { check, save, edit: same },
  failed: { check, save, edit: () => SAVE_IDLE },
  checking: {
    passed: () => ({ kind: 'saving', verified: true }),
    failed: (_s, e) => ({ kind: 'failed', message: e.message }),
    edit: same,
  },
  saving: { saved: () => SAVE_IDLE, edit: same },
})

/** The phase the card draws: a save without a check looks like rest ("Save"). */
export function savePhase(s: ProviderSave): { phase: 'idle' | 'checking' | 'verified' } | { phase: 'failed'; message: string } {
  if (s.kind === 'failed') return { phase: 'failed', message: s.message }
  if (s.kind === 'checking') return { phase: 'checking' }
  return { phase: s.kind === 'saving' && s.verified ? 'verified' : 'idle' }
}
