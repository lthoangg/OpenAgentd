/**
 * How the command tab folds each read of a command's output into what it
 * shows: the first read and a reset replace it, later reads add to it, and
 * reads go on while the command runs or output is still behind.
 */
import { describe, expect, it } from 'bun:test'

import type { CommandOutputResponse } from '@/api/types'
import {
  NO_OUTPUT_YET,
  commandOutputMachine,
  outputShown,
  readAfter,
  readsMore,
  type CommandOutput,
  type CommandOutputEvent,
} from '@/components/WorkspacePanel/command-output-state'

function res(over: Partial<CommandOutputResponse>, output: Partial<NonNullable<CommandOutputResponse['output']>> | null = {}): CommandOutputResponse {
  return {
    number: 2, command: 'make dev', description: '', started_at: 100, waited: false, running: true, outcome: null,
    output: output === null ? null : { text: '', from: 0, next: 0, size: 0, earlier_hidden: false, reset: false, ...output },
    ...over,
  }
}
const read = (state: CommandOutput, answer: CommandOutputResponse | null) => commandOutputMachine.transition(state, { type: 'read', res: answer })

describe('command output', () => {
  it('takes every event in every state: a read may answer anything at any time', () => {
    const states: CommandOutput[] = [
      NO_OUTPUT_YET,
      { kind: 'missing', info: null },
      read(NO_OUTPUT_YET, res({}, null)),
      read(NO_OUTPUT_YET, res({}, { text: 'x', next: 1, size: 1 })),
    ]
    const events: CommandOutputEvent[] = [{ type: 'read', res: null }, { type: 'readFailed', message: 'no' }, { type: 'reset' }]
    for (const state of states) for (const event of events) expect(commandOutputMachine.can(state, event)).toBe(true)
  })

  it('starts from the first read and adds later ones', () => {
    const first = read(NO_OUTPUT_YET, res({}, { text: 'one\n', next: 4, size: 4, earlier_hidden: true, from: 900 }))
    expect([outputShown(first).text, outputShown(first).earlierHidden, readAfter(first)]).toEqual(['one\n', true, 4])
    const second = read(first, res({}, { text: 'two\n', from: 4, next: 8, size: 8 }))
    expect([outputShown(second).text, outputShown(second).earlierHidden, readAfter(second)]).toEqual(['one\ntwo\n', true, 8])
  })

  it('starts over when the log was cut back', () => {
    const state = read(NO_OUTPUT_YET, res({}, { text: 'old\n', next: 4, size: 4 }))
    expect(outputShown(read(state, res({}, { text: 'new\n', next: 4, size: 4, reset: true }))).text).toBe('new\n')
  })

  it('stops once an ended command has all its output in, and goes on while output is behind', () => {
    const ended = { running: false, outcome: { end: 'exited' as const, exit_code: 0, signal: null, ran_seconds: 3 } }
    expect(readsMore(res(ended, { text: 'x', next: 1, size: 1 }))).toBe(false)
    expect(readsMore(res(ended, { text: 'x', next: 1, size: 9 }))).toBe(true)
    expect(readsMore(res({}, { text: 'x', next: 1, size: 1 }))).toBe(true)
  })

  it('says when the command or its log is gone, and reads a gone log afresh', () => {
    expect(outputShown(read(NO_OUTPUT_YET, null)).missing).toBe(true)
    expect(readsMore(null)).toBe(false)
    const gone = read(NO_OUTPUT_YET, res({ running: false }, null))
    expect([outputShown(gone).logGone, readsMore(res({ running: false }, null)), outputShown(gone).info?.command]).toEqual([true, false, 'make dev'])
    expect(readAfter(gone)).toBeUndefined()
  })

  it('a failed read keeps what shows and says why; the next answer clears it', () => {
    const shown = read(NO_OUTPUT_YET, res({}, { text: 'one\n', next: 4, size: 4 }))
    const failed = commandOutputMachine.transition(shown, { type: 'readFailed', message: 'offline' })
    expect([outputShown(failed).text, outputShown(failed).error, readAfter(failed)]).toEqual(['one\n', 'offline', 4])
    expect(outputShown(read(failed, res({}, { text: 'two\n', next: 8, size: 8 }))).error).toBeNull()
    expect(outputShown(commandOutputMachine.transition(NO_OUTPUT_YET, { type: 'readFailed', message: 'offline' })).error).toBe('offline')
  })

  it('another command starts from nothing', () => {
    const shown = read(NO_OUTPUT_YET, res({}, { text: 'one\n', next: 4, size: 4 }))
    expect(commandOutputMachine.transition(shown, { type: 'reset' })).toBe(NO_OUTPUT_YET)
  })
})
