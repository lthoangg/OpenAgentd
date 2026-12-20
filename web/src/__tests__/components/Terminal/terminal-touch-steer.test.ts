import { describe, expect, it } from 'bun:test'

import { arrowKey, steerAxis, steerDirection, steerSteps } from '@/components/Terminal/terminal-touch-steer'

const cell = { width: 8, height: 16 }

describe('steering the cursor with a held finger', () => {
  it('locks to the axis the finger first moved along', () => {
    expect(steerAxis(12, 3)).toBe('x')
    expect(steerAxis(-2, -14)).toBe('y')
    // A tie reads as sideways: moving along the line is the common case.
    expect(steerAxis(10, 10)).toBe('x')
  })

  it('sideways, one step per cell the finger travels; only whole cells count', () => {
    expect(steerSteps('x', 7, 40, cell)).toBe(0)
    expect(steerSteps('x', 8, 40, cell)).toBe(1)
    expect(steerSteps('x', 25, 0, cell)).toBe(3)
    expect(steerSteps('x', -17, 0, cell)).toBe(-2)
  })

  it('up and down, one step per two rows, so history does not race by', () => {
    expect(steerSteps('y', 50, 31, cell)).toBe(0)
    expect(steerSteps('y', 0, 32, cell)).toBe(1)
    expect(steerSteps('y', 0, -70, cell)).toBe(-2)
  })

  it('a step names its direction by axis and sign', () => {
    expect([steerDirection('x', -1), steerDirection('x', 2), steerDirection('y', -1), steerDirection('y', 1)]).toEqual(['left', 'right', 'up', 'down'])
  })

  it('sends the arrow a program asked for: ESC O in application cursor mode (vim), ESC [ otherwise', () => {
    expect(arrowKey('left', false)).toBe('\x1b[D')
    expect(arrowKey('up', false)).toBe('\x1b[A')
    expect(arrowKey('right', true)).toBe('\x1bOC')
    expect(arrowKey('down', true)).toBe('\x1bOB')
  })
})
