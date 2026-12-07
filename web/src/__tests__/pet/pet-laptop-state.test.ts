import { describe, expect, it } from 'bun:test'
import { LAPTOP_AT_REST, isCarried, laptopFoldOf, petLaptopMachine, type PetLaptop, type PetLaptopEvent } from '@/pet/pet-laptop-state'
import { IllegalTransition } from '@/utils/machine'

const rest = LAPTOP_AT_REST
const folding: PetLaptop = { kind: 'folding' }
const carried: PetLaptop = { kind: 'carried' }
const unfolding: PetLaptop = { kind: 'unfolding' }

describe('pet laptop machine', () => {
  const table: Array<[PetLaptop, PetLaptopEvent, PetLaptop]> = [
    [rest, { type: 'fold' }, folding],
    [rest, { type: 'stopFold' }, rest],
    [rest, { type: 'carry' }, carried],
    [folding, { type: 'folded' }, rest],
    [folding, { type: 'stopFold' }, rest],
    [carried, { type: 'putDown', unfold: true }, unfolding],
    [carried, { type: 'putDown', unfold: false }, rest],
    [carried, { type: 'stopFold' }, carried],
    [unfolding, { type: 'unfolded' }, rest],
    [unfolding, { type: 'carry' }, carried],
    [unfolding, { type: 'stopFold' }, unfolding],
  ]
  for (const [from, event, to] of table) {
    it(`${from.kind} + ${JSON.stringify(event)} -> ${to.kind}`, () => {
      expect(petLaptopMachine.transition(from, event)).toEqual(to)
    })
  }

  it('lists exactly these moves', () => {
    expect(petLaptopMachine.moves().map(([k, t]) => `${k} ${t}`).sort()).toEqual(
      [...new Set(table.map(([from, event]) => `${from.kind} ${event.type}`))].sort(),
    )
  })

  // The fold ends before the walk that would carry it starts; an unfold ends before the next fold.
  it('refuses to carry a laptop mid-fold, fold one on its back, or put down one it does not carry', () => {
    expect(() => petLaptopMachine.transition(folding, { type: 'carry' })).toThrow(IllegalTransition)
    expect(() => petLaptopMachine.transition(carried, { type: 'fold' })).toThrow(IllegalTransition)
    expect(() => petLaptopMachine.transition(rest, { type: 'putDown', unfold: true })).toThrow(IllegalTransition)
    expect(() => petLaptopMachine.transition(unfolding, { type: 'fold' })).toThrow(IllegalTransition)
  })

  it('draws the fold or the unfold, and knows when it is carried', () => {
    expect([rest, folding, carried, unfolding].map(laptopFoldOf)).toEqual([null, 'folding', null, 'unfolding'])
    expect([rest, folding, carried, unfolding].map(isCarried)).toEqual([false, false, true, false])
  })
})
