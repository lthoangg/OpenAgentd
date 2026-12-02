/**
 * How the command tab folds each read of a command's output into what it
 * shows: the first read and a reset replace it, later reads add to it, and
 * reads go on while the command runs or output is still behind.
 */
import { describe, expect, it } from 'bun:test'

import type { CommandOutputResponse } from '@/api/types'
import { applyRead, type CommandOutputState } from '@/components/WorkspacePanel/useCommandOutput'

const EMPTY: CommandOutputState = { info: null, text: '', earlierHidden: false, logGone: false, missing: false, error: null }

function res(over: Partial<CommandOutputResponse>, output: Partial<NonNullable<CommandOutputResponse['output']>> | null = {}): CommandOutputResponse {
  return {
    number: 2, command: 'make dev', description: '', started_at: 100, waited: false, running: true, outcome: null,
    output: output === null ? null : { text: '', from: 0, next: 0, size: 0, earlier_hidden: false, reset: false, ...output },
    ...over,
  }
}

describe('applyRead', () => {
  it('starts from the first read and adds later ones', () => {
    const first = applyRead(EMPTY, res({}, { text: 'one\n', next: 4, size: 4, earlier_hidden: true, from: 900 }), true)
    expect([first.state.text, first.state.earlierHidden, first.next, first.more]).toEqual(['one\n', true, 4, true])
    const second = applyRead(first.state, res({}, { text: 'two\n', from: 4, next: 8, size: 8 }), false)
    expect([second.state.text, second.state.earlierHidden, second.next]).toEqual(['one\ntwo\n', true, 8])
  })

  it('starts over when the log was cut back', () => {
    const state = { ...EMPTY, text: 'old\n' }
    const next = applyRead(state, res({}, { text: 'new\n', next: 4, size: 4, reset: true }), false)
    expect(next.state.text).toBe('new\n')
  })

  it('stops once an ended command has all its output in, and goes on while output is behind', () => {
    const ended = { running: false, outcome: { end: 'exited' as const, exit_code: 0, signal: null, ran_seconds: 3 } }
    expect(applyRead(EMPTY, res(ended, { text: 'x', next: 1, size: 1 }), true).more).toBe(false)
    expect(applyRead(EMPTY, res(ended, { text: 'x', next: 1, size: 9 }), true).more).toBe(true)
  })

  it('says when the command or its log is gone', () => {
    expect(applyRead(EMPTY, null, true).state.missing).toBe(true)
    const gone = applyRead(EMPTY, res({ running: false }, null), true)
    expect([gone.state.logGone, gone.more, gone.state.info?.command]).toEqual([true, false, 'make dev'])
  })
})
