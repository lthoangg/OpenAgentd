import { describe, expect, it } from 'bun:test'
import { HTML_FRAME_LOADING, htmlFrameMachine, type HtmlFrame, type HtmlFrameEvent } from '@/components/WorkspacePanel/html-frame-state'
import { IllegalTransition } from '@/utils/machine'

const STATES: HtmlFrame[] = [HTML_FRAME_LOADING, { kind: 'ready', src: 'http://127.0.0.1:1/a.html' }, { kind: 'failed', message: 'no' }]
const EVENTS: HtmlFrameEvent[] = [{ type: 'open' }, { type: 'opened', src: 'x' }, { type: 'failed', message: 'no' }]

describe('html frame', () => {
  it('rejects every move the table does not list: an answer only while opening', () => {
    const listed = new Set(htmlFrameMachine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => htmlFrameMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBe(4)
  })

  it('opens, fails, and opens again on Retry', () => {
    let state = htmlFrameMachine.transition(HTML_FRAME_LOADING, { type: 'failed', message: 'down' })
    state = htmlFrameMachine.transition(state, { type: 'open' })
    expect(htmlFrameMachine.transition(state, { type: 'opened', src: 'x' })).toEqual({ kind: 'ready', src: 'x' })
  })
})
