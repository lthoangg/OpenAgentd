import { describe, expect, it } from 'bun:test'
import {
  NOT_SUBMITTING,
  isSubmitting,
  questionSubmissionMachine as machine,
  submissionError,
  submissionErrorDetail,
  type QuestionSubmission,
  type QuestionSubmissionEvent,
} from '@/components/AskUser/question-submission-state'
import { IllegalTransition } from '@/utils/machine'

const STATES: QuestionSubmission[] = [NOT_SUBMITTING, { kind: 'sending' }]
const EVENTS: QuestionSubmissionEvent[] = [{ type: 'send' }, { type: 'settled' }, { type: 'failed', message: 'x', detail: null }]

describe('question submission', () => {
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
    expect(rejected).toBe(3)
  })

  it('refuses a second send while one is in flight', () => {
    const sending = machine.transition(NOT_SUBMITTING, { type: 'send' })
    expect(isSubmitting(sending)).toBe(true)
    expect(machine.can(sending, { type: 'send' })).toBe(false)
  })

  it('a failure keeps its message until the next send', () => {
    const failed = machine.transition({ kind: 'sending' }, { type: 'failed', message: "Couldn't send the answer. Try again.", detail: '500: boom' })
    expect(submissionError(failed)).toBe("Couldn't send the answer. Try again.")
    expect(submissionErrorDetail(failed)).toBe('500: boom')
    expect(isSubmitting(failed)).toBe(false)
    const again = machine.transition(failed, { type: 'send' })
    expect(submissionError(again)).toBeNull()
    expect(machine.transition(again, { type: 'settled' })).toEqual(NOT_SUBMITTING)
  })
})
