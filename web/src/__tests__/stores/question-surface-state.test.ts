import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import {
  NO_PIN_HOST,
  pinsQuestion,
  questionSurfaceMachine as machine,
  type QuestionSurface,
  type QuestionSurfaceEvent,
} from '@/stores/question-surface-state'
import { useQuestionSurfaceStore } from '@/stores/useQuestionSurfaceStore'

const STATES: QuestionSurface[] = [NO_PIN_HOST, { kind: 'pinned', hosts: 1 }]
const EVENTS: QuestionSurfaceEvent[] = [{ type: 'hostMounted' }, { type: 'hostUnmounted' }]
const run = (...events: QuestionSurfaceEvent['type'][]) => events.reduce((s, type) => machine.transition(s, { type }), NO_PIN_HOST)

describe('question surface', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(machine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => machine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBe(1)
  })

  it('pins while any host is mounted, and goes back inline with the last one', () => {
    expect(pinsQuestion(NO_PIN_HOST)).toBe(false)
    expect(pinsQuestion(run('hostMounted'))).toBe(true)
    expect(pinsQuestion(run('hostMounted', 'hostMounted', 'hostUnmounted'))).toBe(true)
    expect(run('hostMounted', 'hostMounted', 'hostUnmounted', 'hostUnmounted')).toEqual(NO_PIN_HOST)
  })

  it('a host that unmounts with none counted is a bug', () => {
    expect(() => run('hostUnmounted')).toThrow(IllegalTransition)
  })

  it('the store starts inline and moves only through the machine', () => {
    const { move } = useQuestionSurfaceStore.getState()
    expect(useQuestionSurfaceStore.getState().questionSurface).toEqual(NO_PIN_HOST)
    move({ type: 'hostMounted' })
    expect(useQuestionSurfaceStore.getState().questionSurface).toEqual({ kind: 'pinned', hosts: 1 })
    move({ type: 'hostUnmounted' })
    expect(useQuestionSurfaceStore.getState().questionSurface).toEqual(NO_PIN_HOST)
  })
})
