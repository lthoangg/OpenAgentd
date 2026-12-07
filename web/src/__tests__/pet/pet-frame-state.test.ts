import { describe, expect, it } from 'bun:test'
import {
  PET_UNPLACED,
  petFrameMachine as machine,
  petPlaced,
  petShifting,
  type PetFrame,
  type PetFrameEvent,
} from '@/pet/pet-frame-state'

const run = (events: PetFrameEvent[], from: PetFrame = PET_UNPLACED) => events.reduce((s, e) => machine.transition(s, e), from)
const PLACED = run([{ type: 'framed', answers: true }])

describe('pet frame machine', () => {
  it('asks for frames only once a shell has placed the window', () => {
    expect(petPlaced(PET_UNPLACED)).toBe(false)
    expect(PLACED).toEqual({ kind: 'placed', hiddenFor: '' })
  })

  it('hides the pet until the shell answers, then while the webview redraws', () => {
    const shifting = run([{ type: 'shift', key: 'f1' }], PLACED)
    expect(petShifting(shifting)).toBe(true)
    // An older answer keeps the wait.
    expect(run([{ type: 'framed', answers: false }], shifting).kind).toBe('shifting')
    const settling = run([{ type: 'framed', answers: true }], shifting)
    expect(settling).toEqual({ kind: 'settling' })
    expect(run([{ type: 'settled' }], settling)).toEqual({ kind: 'placed', hiddenFor: '' })
  })

  it('does not hide the pet twice for a frame a shell never answered', () => {
    const waitedOut = run([{ type: 'shift', key: 'f1' }, { type: 'settled' }], PLACED)
    expect(waitedOut).toEqual({ kind: 'placed', hiddenFor: 'f1' })
    expect(run([{ type: 'shift', key: 'f1' }], waitedOut)).toBe(waitedOut)
    expect(run([{ type: 'shift', key: 'f2' }], waitedOut).kind).toBe('shifting')
  })

  it('hides again for the same frame once the shell has said anything since', () => {
    const waitedOut = run([{ type: 'shift', key: 'f1' }, { type: 'settled' }], PLACED)
    const told = run([{ type: 'framed', answers: true }], waitedOut)
    expect(run([{ type: 'shift', key: 'f1' }], told).kind).toBe('shifting')
  })
})
