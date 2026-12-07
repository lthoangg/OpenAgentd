import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import {
  isLinting,
  lintFindings,
  memoryLintMachine,
  memoryLintStep,
  NO_MEMORY_LINT,
  type MemoryLint,
  type MemoryLintEvent,
} from '@/components/settings/pages/memory-lint-state'

const finding = { code: 'broken_link', path: 'a.md', message: 'x' } as never
const run = (events: MemoryLintEvent[], from: MemoryLint = NO_MEMORY_LINT) => events.reduce(memoryLintStep, from)

describe('memory lint', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(memoryLintMachine.moves().map(([s, e]) => `${s}/${e}`))
    const states: MemoryLint[] = [NO_MEMORY_LINT, { kind: 'checking', findings: null }, { kind: 'shown', findings: [] }]
    const events: MemoryLintEvent[] = [{ type: 'check' }, { type: 'checked', findings: [] }, { type: 'check_failed' }, { type: 'dismiss' }]
    for (const state of states) {
      for (const event of events) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => memoryLintStep(state, event)).toThrow(IllegalTransition)
      }
    }
  })

  it('keeps the last findings on screen while a new check runs, and after one fails', () => {
    const shown = run([{ type: 'check' }, { type: 'checked', findings: [finding] }])
    const again = memoryLintStep(shown, { type: 'check' })
    expect(isLinting(again)).toBe(true)
    expect(lintFindings(again)).toEqual([finding])
    expect(memoryLintStep(again, { type: 'check_failed' })).toEqual({ kind: 'shown', findings: [finding] })
  })

  it('shows nothing after a first check fails, or after Dismiss', () => {
    expect(run([{ type: 'check' }, { type: 'check_failed' }])).toEqual(NO_MEMORY_LINT)
    expect(lintFindings(run([{ type: 'check' }, { type: 'checked', findings: [] }, { type: 'dismiss' }]))).toBeNull()
  })
})
