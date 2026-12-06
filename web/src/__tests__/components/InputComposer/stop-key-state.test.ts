import { describe, expect, it } from 'bun:test'
import { STOP_KEY_IDLE, pressStops, showsStopHint, stopKeyMachine, type StopKey, type StopKeyEvent } from '@/components/InputComposer/stop-key-state'

const idle = (seq: number): StopKey => ({ kind: 'idle', seq })
const armed = (seq: number): StopKey => ({ kind: 'armed', seq })

describe('stop key machine', () => {
  const table: Array<[StopKey, StopKeyEvent, StopKey]> = [
    [idle(0), { type: 'press' }, armed(1)],
    [idle(3), { type: 'expire', seq: 3 }, idle(3)],
    [idle(3), { type: 'cancel' }, idle(3)],
    [armed(1), { type: 'press' }, idle(1)],
    [armed(2), { type: 'expire', seq: 2 }, idle(2)],
    [armed(2), { type: 'expire', seq: 1 }, armed(2)],
    [armed(2), { type: 'cancel' }, idle(2)],
  ]
  for (const [from, event, to] of table) {
    it(`${from.kind}#${from.seq} + ${event.type} -> ${to.kind}#${to.seq}`, () => {
      expect(stopKeyMachine.transition(from, event)).toEqual(to)
    })
  }

  it('lists exactly these moves', () => {
    expect(stopKeyMachine.moves().map(([k, t]) => `${k} ${t}`).sort((a, b) => a.localeCompare(b))).toEqual([
      'armed cancel', 'armed expire', 'armed press',
      'idle cancel', 'idle expire', 'idle press',
    ])
  })

  it('stops only on the second esc, and hints only while armed', () => {
    expect(pressStops(STOP_KEY_IDLE)).toBe(false)
    expect(showsStopHint(STOP_KEY_IDLE)).toBe(false)
    const once = stopKeyMachine.transition(STOP_KEY_IDLE, { type: 'press' })
    expect(pressStops(once)).toBe(true)
    expect(showsStopHint(once)).toBe(true)
  })
})
