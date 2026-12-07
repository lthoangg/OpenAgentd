import { describe, expect, it } from 'bun:test'
import { FILE_TEXT_LOADING, fileTextMachine, shownText, type FileText, type FileTextEvent } from '@/components/viewers/file-text-state'
import { IllegalTransition } from '@/utils/machine'

const STATES: FileText[] = [FILE_TEXT_LOADING, { kind: 'shown', text: 'a' }, { kind: 'failed', message: 'HTTP 500' }]
const EVENTS: FileTextEvent[] = [{ type: 'loaded', text: 'b' }, { type: 'failed', message: 'HTTP 404' }, { type: 'retry' }]

describe('file text', () => {
  it('rejects every move the table does not list: Retry only after a failure', () => {
    const listed = new Set(fileTextMachine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => fileTextMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBe(2)
  })

  it('loads, fails, and loads again on Retry', () => {
    let state = fileTextMachine.transition(FILE_TEXT_LOADING, { type: 'failed', message: 'HTTP 500' })
    expect(shownText(state)).toBeNull()
    state = fileTextMachine.transition(state, { type: 'retry' })
    expect(state).toBe(FILE_TEXT_LOADING)
    state = fileTextMachine.transition(state, { type: 'loaded', text: 'hello' })
    expect(shownText(state)).toBe('hello')
  })

  it('a read after a change on disk replaces the shown text', () => {
    expect(fileTextMachine.transition({ kind: 'shown', text: 'old' }, { type: 'loaded', text: 'new' })).toEqual({ kind: 'shown', text: 'new' })
  })
})
