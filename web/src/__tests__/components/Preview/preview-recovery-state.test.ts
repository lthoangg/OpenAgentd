import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import { RECOVERY_IDLE, isCurrentRecovery, previewRecoveryMachine as m } from '@/components/Preview/preview-recovery-state'

describe('preview recovery', () => {
  it('one try at a time, each numbered', () => {
    const first = m.transition(RECOVERY_IDLE, { type: 'begin' })
    expect(first).toEqual({ kind: 'recovering', attempt: 1 })
    expect(() => m.transition(first, { type: 'begin' })).toThrow(IllegalTransition)
    const done = m.transition(first, { type: 'finished', attempt: 1 })
    expect(m.transition(done, { type: 'begin' })).toEqual({ kind: 'recovering', attempt: 2 })
  })

  it('a try given up at its deadline no longer counts, and its late end changes nothing', () => {
    const first = m.transition(RECOVERY_IDLE, { type: 'begin' })
    const given = m.transition(first, { type: 'expired', attempt: 1 })
    expect(isCurrentRecovery(given, 1)).toBe(false)
    const second = m.transition(given, { type: 'begin' })
    expect(m.transition(second, { type: 'finished', attempt: 1 })).toBe(second)
    expect(m.transition(second, { type: 'expired', attempt: 1 })).toBe(second)
    expect(isCurrentRecovery(second, 2)).toBe(true)
  })
})
