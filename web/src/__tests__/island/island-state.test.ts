import { describe, expect, it } from 'bun:test'
import {
  ISLAND_HIDDEN,
  canvasUp,
  islandPresenceMachine,
  listPinned,
  pillOut,
  wantsPill,
  type IslandPresence,
  type IslandPresenceEvent,
} from '@/island/island-state'
import { IllegalTransition } from '@/utils/machine'

const entering = (pinned = false): IslandPresence => ({ kind: 'entering', pinned })
const open = (pinned = false): IslandPresence => ({ kind: 'open', pinned })
const closing: IslandPresence = { kind: 'closing' }

describe('island presence machine', () => {
  const table: Array<[IslandPresence, IslandPresenceEvent, IslandPresence]> = [
    [ISLAND_HIDDEN, { type: 'show' }, entering()],
    [ISLAND_HIDDEN, { type: 'pin' }, ISLAND_HIDDEN],
    [ISLAND_HIDDEN, { type: 'unpin' }, ISLAND_HIDDEN],
    [entering(), { type: 'entered' }, open()],
    [entering(true), { type: 'entered' }, open(true)],
    [entering(true), { type: 'hide' }, closing],
    [entering(), { type: 'pin' }, entering(true)],
    [entering(true), { type: 'unpin' }, entering()],
    [open(true), { type: 'hide' }, closing],
    [open(), { type: 'pin' }, open(true)],
    [open(true), { type: 'unpin' }, open()],
    [closing, { type: 'exited' }, ISLAND_HIDDEN],
    [closing, { type: 'show' }, entering()],
    [closing, { type: 'pin' }, closing],
    [closing, { type: 'unpin' }, closing],
  ]
  for (const [from, event, to] of table) {
    it(`${JSON.stringify(from)} + ${event.type} -> ${JSON.stringify(to)}`, () => {
      expect(islandPresenceMachine.transition(from, event)).toEqual(to)
    })
  }

  it('lists exactly these moves', () => {
    expect(islandPresenceMachine.moves().map(([k, t]) => `${k} ${t}`).sort()).toEqual(
      table.map(([from, event]) => `${from.kind} ${event.type}`).filter((m, i, all) => all.indexOf(m) === i).sort(),
    )
  })

  // A late timer from an earlier state is cleared with its effect; one that
  // arrives anyway is a bug, not something to absorb.
  it('refuses a grow-out or a shrink-end that does not belong to the state', () => {
    expect(() => islandPresenceMachine.transition(ISLAND_HIDDEN, { type: 'entered' })).toThrow(IllegalTransition)
    expect(() => islandPresenceMachine.transition(open(), { type: 'exited' })).toThrow(IllegalTransition)
    expect(() => islandPresenceMachine.transition(open(), { type: 'show' })).toThrow(IllegalTransition)
    expect(() => islandPresenceMachine.transition(closing, { type: 'hide' })).toThrow(IllegalTransition)
  })

  it('keeps the canvas up from the way in to the end of the way out, and the pill out only when open', () => {
    expect([ISLAND_HIDDEN, entering(), open(), closing].map(canvasUp)).toEqual([false, true, true, true])
    expect([ISLAND_HIDDEN, entering(), open(), closing].map(pillOut)).toEqual([false, false, true, false])
    expect([ISLAND_HIDDEN, entering(), open(), closing].map(wantsPill)).toEqual([false, true, true, false])
  })

  it('forgets a click-opened list once the pill goes away', () => {
    expect(listPinned(open(true))).toBe(true)
    const gone = islandPresenceMachine.transition(open(true), { type: 'hide' })
    expect(listPinned(gone)).toBe(false)
    expect(listPinned(islandPresenceMachine.transition(gone, { type: 'show' }))).toBe(false)
  })
})
