import { describe, expect, it } from 'bun:test'

import { TOUCH_IDLE, terminalTouchMachine, type TouchGesture, type TouchGestureEvent } from '@/components/Terminal/terminal-touch-state'

const run = (events: TouchGestureEvent[], from: TouchGesture = TOUCH_IDLE) =>
  events.reduce((state, event) => terminalTouchMachine.transition(state, event), from)

const down = { type: 'down', x: 100, y: 100, t: 0 } as const

describe('terminal touch machine', () => {
  it('a press that moves past the tolerance before the hold scrolls', () => {
    expect(run([down, { type: 'move', x: 104, y: 105, t: 10 }]).kind).toBe('pressed')
    expect(run([down, { type: 'move', x: 100, y: 120, t: 20 }]).kind).toBe('scrolling')
  })

  it('a press held still is held; released there it is idle again', () => {
    expect(run([down, { type: 'hold' }]).kind).toBe('held')
    expect(run([down, { type: 'hold' }, { type: 'up' }]).kind).toBe('idle')
  })

  it('a held finger that moves past the tolerance steers, locked to its first axis, until it lifts', () => {
    expect(run([down, { type: 'hold' }, { type: 'move', x: 104, y: 103, t: 700 }]).kind).toBe('held')
    const steering = run([down, { type: 'hold' }, { type: 'move', x: 130, y: 104, t: 700 }])
    expect(steering).toEqual({ kind: 'steering', x0: 100, y0: 100, axis: 'x' })
    // A later move along the other axis keeps the first one.
    expect(run([{ type: 'move', x: 130, y: 300, t: 800 }], steering)).toEqual(steering)
    expect(run([down, { type: 'hold' }, { type: 'move', x: 100, y: 150, t: 700 }])).toMatchObject({ kind: 'steering', axis: 'y' })
    expect(run([{ type: 'move', x: 300, y: 10, t: 800 }, { type: 'up' }], steering)).toBe(TOUCH_IDLE)
  })

  it('scrolling keeps a smoothed velocity in px per ms', () => {
    const state = run([down, { type: 'move', x: 100, y: 120, t: 20 }, { type: 'move', x: 100, y: 140, t: 30 }])
    expect(state.kind).toBe('scrolling')
    if (state.kind === 'scrolling') expect(state.velocity).toBeCloseTo(1.6)
  })

  it('a cancel ends any gesture, and one after it ended changes nothing', () => {
    expect(run([down, { type: 'cancel' }])).toBe(TOUCH_IDLE)
    expect(run([down, { type: 'hold' }, { type: 'cancel' }, { type: 'cancel' }])).toBe(TOUCH_IDLE)
  })

  it('a hold timer that fires after the finger lifted changes nothing', () => {
    expect(run([{ type: 'hold' }])).toBe(TOUCH_IDLE)
  })

  it('a move with nothing pressed is a bug', () => {
    expect(() => terminalTouchMachine.transition(TOUCH_IDLE, { type: 'move', x: 0, y: 0, t: 0 })).toThrow()
  })
})
