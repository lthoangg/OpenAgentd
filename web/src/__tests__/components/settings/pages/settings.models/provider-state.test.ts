import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import {
  NOT_CHECKED,
  providerCheckMachine,
  providerCheckStep,
  verifiedKeyOf,
  type ProviderCheck,
  type ProviderCheckEvent,
} from '@/components/settings/pages/settings.models/provider-check-state'
import {
  providerSaveMachine,
  SAVE_IDLE,
  savePhase,
  type ProviderSave,
  type ProviderSaveEvent,
} from '@/components/settings/pages/settings.models/provider-save-state'

describe('provider check', () => {
  it('takes every event in every state', () => {
    const states: ProviderCheck[] = [NOT_CHECKED, { kind: 'verified', key: 'k', cloud: '' }, { kind: 'unreachable' }]
    const events: ProviderCheckEvent[] = [{ type: 'verified', key: 'k', cloud: '' }, { type: 'unreachable' }, { type: 'forget' }]
    for (const state of states) for (const event of events) expect(providerCheckMachine.can(state, event)).toBe(true)
  })

  it('forgets a verified key on an edit, and stays unreachable until a check passes', () => {
    const verified = providerCheckStep(NOT_CHECKED, { type: 'verified', key: 'k', cloud: '' })
    expect(verifiedKeyOf(verified)).toBe('k')
    expect(providerCheckStep(verified, { type: 'forget' })).toEqual(NOT_CHECKED)
    const unreachable = providerCheckStep(verified, { type: 'unreachable' })
    // Verified and unreachable at once cannot be stated: the last check says which.
    expect(verifiedKeyOf(unreachable)).toBe('')
    expect(providerCheckStep(unreachable, { type: 'forget' })).toEqual(unreachable)
  })
})

describe('provider save', () => {
  const states: ProviderSave[] = [SAVE_IDLE, { kind: 'checking' }, { kind: 'failed', message: 'm' }, { kind: 'saving', verified: true }]
  const events: ProviderSaveEvent[] = [
    { type: 'check' },
    { type: 'passed' },
    { type: 'failed', message: 'm' },
    { type: 'save', verified: false },
    { type: 'saved' },
    { type: 'edit' },
  ]

  it('rejects every move the table does not list', () => {
    const listed = new Set(providerSaveMachine.moves().map(([s, e]) => `${s}/${e}`))
    for (const state of states) {
      for (const event of events) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => providerSaveMachine.transition(state, event)).toThrow(IllegalTransition)
      }
    }
  })

  it('draws Checking…, then Verified while it stores, and Save for Save anyway', () => {
    const checking = providerSaveMachine.transition(SAVE_IDLE, { type: 'check' })
    expect(savePhase(checking)).toEqual({ phase: 'checking' })
    expect(savePhase(providerSaveMachine.transition(checking, { type: 'passed' }))).toEqual({ phase: 'verified' })
    const failed = providerSaveMachine.transition(checking, { type: 'failed', message: 'no answer' })
    expect(savePhase(failed)).toEqual({ phase: 'failed', message: 'no answer' })
    expect(savePhase(providerSaveMachine.transition(failed, { type: 'save', verified: false }))).toEqual({ phase: 'idle' })
    expect(providerSaveMachine.transition(failed, { type: 'edit' })).toEqual(SAVE_IDLE)
  })

  it('refuses a second Save while one checks or stores', () => {
    expect(providerSaveMachine.can({ kind: 'checking' }, { type: 'check' })).toBe(false)
    expect(providerSaveMachine.can({ kind: 'saving', verified: true }, { type: 'save', verified: true })).toBe(false)
  })
})
