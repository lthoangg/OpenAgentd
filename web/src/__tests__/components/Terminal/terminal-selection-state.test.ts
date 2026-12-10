import { describe, expect, it } from 'bun:test'

import { NO_TOUCH_SELECTION, touchSelectionMachine, type TouchSelection, type TouchSelectionEvent } from '@/components/Terminal/terminal-selection-state'

const run = (events: TouchSelectionEvent[], from: TouchSelection = NO_TOUCH_SELECTION) =>
  events.reduce((state, event) => touchSelectionMachine.transition(state, event), from)

const word = { start: { col: 4, row: 5 }, end: { col: 9, row: 5 } }
const at = { x: 50, y: 60 }

describe('terminal touch selection', () => {
  it('a hold on a word selects it while the finger is down, and the bar shows once it lifts', () => {
    expect(run([{ type: 'hold', word, at }])).toEqual({ kind: 'selected', range: word, anchor: word, moving: true })
    expect(run([{ type: 'hold', word, at }, { type: 'release' }])).toMatchObject({ kind: 'selected', moving: false })
  })

  it('a hold on a blank cell selects nothing and puts the bar at the finger', () => {
    expect(run([{ type: 'hold', word: null, at }])).toEqual({ kind: 'caret', at })
  })

  it('the holding finger widens from the word; after it lifts a drag does nothing until a handle is grabbed', () => {
    const widened = run([{ type: 'hold', word, at }, { type: 'drag', cell: { col: 2, row: 7 } }, { type: 'release' }])
    expect(widened).toMatchObject({ range: { start: word.start, end: { col: 2, row: 7 } } })
    expect(run([{ type: 'drag', cell: { col: 0, row: 0 } }], widened)).toBe(widened)
  })

  it('grabbing a handle keeps the other end where it is, even when the handle crosses it', () => {
    const selected = run([{ type: 'hold', word, at }, { type: 'release' }])
    const moved = run([{ type: 'grab', end: 'start' }, { type: 'drag', cell: { col: 20, row: 5 } }, { type: 'release' }], selected)
    expect(moved).toMatchObject({ kind: 'selected', range: { start: word.end, end: { col: 20, row: 5 } }, moving: false })
  })

  it('Select all selects the range given, ready for the bar; clear ends any selection', () => {
    const everything = { start: { col: 0, row: 0 }, end: { col: 79, row: 500 } }
    expect(run([{ type: 'all', range: everything }])).toEqual({ kind: 'selected', range: everything, anchor: everything, moving: false })
    expect(run([{ type: 'hold', word, at }, { type: 'clear' }])).toBe(NO_TOUCH_SELECTION)
    expect(run([{ type: 'hold', word: null, at }, { type: 'clear' }])).toBe(NO_TOUCH_SELECTION)
  })

  it('a handle grab with nothing selected is a bug', () => {
    expect(() => touchSelectionMachine.transition(NO_TOUCH_SELECTION, { type: 'grab', end: 'end' })).toThrow()
  })
})
