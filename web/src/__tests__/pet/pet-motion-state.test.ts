import { describe, expect, it } from 'bun:test'
import {
  PET_SITTING,
  fallsWhenPlaced,
  inMidMove,
  isDragged,
  isJumping,
  isSitting,
  jumpPhaseOf,
  jumpsDown,
  liftOf,
  motionHolds,
  petMotionMachine,
  type PetMotion,
  type PetMotionEvent,
} from '@/pet/pet-motion-state'
import type { JumpPhase } from '@/pet/lift'
import { IllegalTransition } from '@/utils/machine'

const LINEAR = 'var(--ease-linear)'
const sit = PET_SITTING
const roam: PetMotion = { kind: 'roam' }
const drag: PetMotion = { kind: 'drag' }
const dropped: PetMotion = { kind: 'dropped' }
const jump = (phase: JumpPhase, down = false): PetMotion => ({ kind: 'jump', phase, down })
const falling = (wasDropped = false, ms = 400, ease = 'e'): PetMotion => ({ kind: 'lift', lift: { phase: 'fall', ms, ease }, dropped: wasDropped })
const flying: PetMotion = { kind: 'lift', lift: { phase: 'fly', ms: 0, ease: LINEAR }, dropped: true }
const landing = (wasDropped = false): PetMotion => ({ kind: 'lift', lift: { phase: 'land', ms: 0, ease: LINEAR }, dropped: wasDropped })
const fall: PetMotionEvent = { type: 'fall', ms: 400, ease: 'e' }

describe('pet motion machine', () => {
  const table: Array<[PetMotion, PetMotionEvent, PetMotion]> = [
    [sit, { type: 'settle' }, sit],
    [sit, { type: 'wander' }, roam],
    [sit, { type: 'grab' }, drag],
    [sit, { type: 'jump', down: true }, jump('look', true)],
    [sit, fall, falling()],
    [sit, { type: 'landed' }, sit],
    [sit, { type: 'placed' }, sit],
    [roam, { type: 'settle' }, sit],
    [roam, { type: 'wander' }, roam],
    [roam, { type: 'grab' }, drag],
    [roam, { type: 'jump', down: false }, jump('look')],
    [roam, fall, falling()],
    [roam, { type: 'landed' }, sit],
    [roam, { type: 'placed' }, roam],
    [drag, { type: 'settle' }, drag],
    [drag, { type: 'wander' }, drag],
    [drag, { type: 'drop', falls: true }, dropped],
    [drag, { type: 'drop', falls: false }, sit],
    [drag, { type: 'placed' }, drag],
    [dropped, { type: 'settle' }, dropped],
    [dropped, { type: 'wander' }, dropped],
    [dropped, { type: 'grab' }, drag],
    [dropped, fall, falling(true)],
    [dropped, { type: 'fly' }, flying],
    [dropped, { type: 'landed' }, sit],
    [dropped, { type: 'placed' }, dropped],
    [jump('look'), { type: 'settle' }, jump('look')],
    [jump('crouch'), { type: 'wander' }, jump('crouch')],
    [jump('leap'), { type: 'grab' }, drag],
    [jump('look', true), { type: 'step' }, jump('crouch', true)],
    [jump('crouch'), { type: 'step' }, jump('leap')],
    [jump('leap'), { type: 'step' }, jump('land')],
    [jump('land'), { type: 'step' }, roam],
    [jump('leap'), { type: 'cut' }, sit],
    [jump('crouch'), { type: 'placed' }, sit],
    [falling(), { type: 'settle' }, falling()],
    [falling(), { type: 'wander' }, falling()],
    [flying, { type: 'grab' }, drag],
    [flying, fall, falling(true)],
    [landing(), fall, falling()],
    [falling(true), { type: 'touchdown' }, landing(true)],
    [flying, { type: 'touchdown' }, landing(true)],
    [landing(), { type: 'landed' }, sit],
    [falling(true), { type: 'placed' }, dropped],
    [falling(false), { type: 'placed' }, roam],
  ]
  for (const [from, event, to] of table) {
    it(`${JSON.stringify(from)} + ${JSON.stringify(event)} -> ${JSON.stringify(to)}`, () => {
      expect(petMotionMachine.transition(from, event)).toEqual(to)
    })
  }

  it('lists exactly these moves', () => {
    expect(petMotionMachine.moves().map(([k, t]) => `${k} ${t}`).sort()).toEqual(
      [...new Set(table.map(([from, event]) => `${from.kind} ${event.type}`))].sort(),
    )
  })

  // Each is a race the pet guards with `can` or clears with the move that ends it.
  it('refuses a fall, a flight or a landing under the pointer, and a jump out of a hold', () => {
    expect(() => petMotionMachine.transition(drag, fall)).toThrow(IllegalTransition)
    expect(() => petMotionMachine.transition(drag, { type: 'fly' })).toThrow(IllegalTransition)
    expect(() => petMotionMachine.transition(drag, { type: 'landed' })).toThrow(IllegalTransition)
    expect(() => petMotionMachine.transition(dropped, { type: 'jump', down: false })).toThrow(IllegalTransition)
    expect(() => petMotionMachine.transition(falling(), { type: 'jump', down: false })).toThrow(IllegalTransition)
    expect(() => petMotionMachine.transition(jump('leap'), fall)).toThrow(IllegalTransition)
    expect(() => petMotionMachine.transition(sit, { type: 'fly' })).toThrow(IllegalTransition)
    expect(() => petMotionMachine.transition(roam, { type: 'step' })).toThrow(IllegalTransition)
  })

  it('says what holds it, what it draws and where a grab takes it from', () => {
    const all = [sit, roam, drag, dropped, jump('leap', true), falling()]
    expect(all.map(isSitting)).toEqual([true, false, false, false, false, false])
    expect(all.map(motionHolds)).toEqual([false, false, true, true, true, true])
    expect(all.map(isDragged)).toEqual([false, false, true, false, false, false])
    expect(all.map(isJumping)).toEqual([false, false, false, false, true, false])
    expect(all.map(inMidMove)).toEqual([false, false, false, false, true, true])
    expect(all.map(fallsWhenPlaced)).toEqual([false, false, false, true, false, false])
    expect(jumpPhaseOf(jump('crouch'))).toBe('crouch')
    expect(jumpPhaseOf(sit)).toBeNull()
    expect(jumpsDown(jump('look', true))).toBe(true)
    expect(liftOf(falling())).toEqual({ phase: 'fall', ms: 400, ease: 'e' })
    expect(liftOf(roam)).toBeNull()
  })

  it('walks a drop through its fall to a sit, and a jump through its phases to a walk', () => {
    const through = (from: PetMotion, events: PetMotionEvent[]) => events.reduce(petMotionMachine.transition, from)
    expect(through(roam, [{ type: 'grab' }, { type: 'drop', falls: true }, fall, { type: 'touchdown' }, { type: 'landed' }])).toEqual(sit)
    expect(through(sit, [{ type: 'jump', down: false }, { type: 'step' }, { type: 'step' }, { type: 'step' }, { type: 'step' }])).toEqual(roam)
  })
})
