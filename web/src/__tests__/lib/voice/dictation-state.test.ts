import { describe, expect, it } from 'bun:test'

import { DICTATION_OFF, dictationMachine, isDictating, showsListening, type DictationState } from '@/lib/voice/dictation-state'

const { transition, can } = dictationMachine
const listening: DictationState = { kind: 'listening', since: 5 }

describe('a dictation', () => {
  it('runs from the click to the last word', () => {
    const starting = transition(DICTATION_OFF, { type: 'start' })
    expect(starting).toEqual({ kind: 'starting' })
    expect(transition(starting, { type: 'live', at: 5 })).toEqual(listening)
    const finishing = transition(listening, { type: 'finish', send: null })
    expect(finishing).toEqual({ kind: 'finishing', since: 5, send: null })
    expect(transition(finishing, { type: 'done' })).toEqual(DICTATION_OFF)
  })

  it('keeps a Send pressed while the last words settle', () => {
    const finishing = transition(listening, { type: 'finish', send: null })
    const sending = transition(finishing, { type: 'finish', send: 'steer' })
    expect(sending).toMatchObject({ send: 'steer' })
    expect(transition(sending, { type: 'finish', send: null })).toMatchObject({ send: 'steer' })
  })

  it('shows the listening control only once it listened', () => {
    const early = transition({ kind: 'starting' }, { type: 'finish', send: null })
    expect(early).toEqual({ kind: 'finishing', since: null, send: null })
    expect([{ kind: 'starting' } as const, early, listening, transition(listening, { type: 'finish', send: null }), DICTATION_OFF].map(showsListening)).toEqual([false, false, true, true, false])
  })

  it('cannot start twice or finish what is off', () => {
    expect(can(listening, { type: 'start' })).toBe(false)
    expect(can(DICTATION_OFF, { type: 'finish', send: null })).toBe(false)
  })

  it('says a failure until it is dismissed or tried again', () => {
    const failed = transition({ kind: 'starting' }, { type: 'fail', reason: 'denied' })
    expect(isDictating(failed)).toBe(false)
    expect(transition(failed, { type: 'dismiss' })).toEqual(DICTATION_OFF)
    expect(transition(failed, { type: 'start' })).toEqual({ kind: 'starting' })
  })
})
