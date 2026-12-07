import { describe, expect, it } from 'bun:test'
import { ZOOM_DASHES } from '@/pet/motion'
import { NO_ZOOM, petZoomMachine, zoomPhase, type PetZoom, type PetZoomEvent } from '@/pet/pet-zoom-state'
import { IllegalTransition } from '@/utils/machine'

const none = (due = false): PetZoom => ({ kind: 'none', due })
const run = (dashes: number, due = false): PetZoom => ({ kind: 'run', dashes, due })
const pant = (due = false): PetZoom => ({ kind: 'pant', due })

describe('pet zoom machine', () => {
  const table: Array<[PetZoom, PetZoomEvent, PetZoom]> = [
    [none(), { type: 'due' }, none(true)],
    [none(true), { type: 'start' }, run(ZOOM_DASHES)],
    [none(), { type: 'start' }, run(ZOOM_DASHES)],
    [none(true), { type: 'work' }, none(true)],
    [none(true), { type: 'forget' }, none()],
    [run(2), { type: 'due' }, run(2, true)],
    [run(3), { type: 'dash' }, run(2)],
    [run(1, true), { type: 'dash' }, pant(true)],
    [run(2, true), { type: 'work' }, none(true)],
    [pant(), { type: 'due' }, pant(true)],
    [pant(true), { type: 'rest' }, none(true)],
    [pant(), { type: 'work' }, none()],
  ]
  for (const [from, event, to] of table) {
    it(`${JSON.stringify(from)} + ${event.type} -> ${JSON.stringify(to)}`, () => {
      expect(petZoomMachine.transition(from, event)).toEqual(to)
    })
  }

  it('lists exactly these moves', () => {
    expect(petZoomMachine.moves().map(([k, t]) => `${k} ${t}`).sort()).toEqual(
      [...new Set(table.map(([from, event]) => `${from.kind} ${event.type}`))].sort(),
    )
  })

  it('dashes ZOOM_DASHES times, then pants', () => {
    let zoom = petZoomMachine.transition(NO_ZOOM, { type: 'start' })
    for (let i = 1; i < ZOOM_DASHES; i += 1) {
      zoom = petZoomMachine.transition(zoom, { type: 'dash' })
      expect(zoomPhase(zoom)).toBe('run')
    }
    expect(zoomPhase(petZoomMachine.transition(zoom, { type: 'dash' }))).toBe('pant')
  })

  // Each of these is cleared with the effect that started it, or gated on the bout's state.
  it('refuses a second start mid-bout, a dash out of a run, and a rest out of the pant', () => {
    expect(() => petZoomMachine.transition(run(2), { type: 'start' })).toThrow(IllegalTransition)
    expect(() => petZoomMachine.transition(pant(), { type: 'dash' })).toThrow(IllegalTransition)
    expect(() => petZoomMachine.transition(none(), { type: 'rest' })).toThrow(IllegalTransition)
    expect(() => petZoomMachine.transition(run(2), { type: 'forget' })).toThrow(IllegalTransition)
  })
})
