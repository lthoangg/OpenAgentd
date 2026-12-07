import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import {
  computerRowsMachine,
  openingDevice,
  ROWS_IDLE,
  rowsError,
  type ComputerRows,
  type ComputerRowsEvent,
} from '@/components/phone/computer-rows-state'
import { approverPromotionMachine, PROMOTION_IDLE, type ApproverPromotion, type ApproverPromotionEvent } from '@/components/phone/approver-promotion-state'

const step = computerRowsMachine.transition

describe('computer rows', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(computerRowsMachine.moves().map(([s, e]) => `${s}/${e}`))
    const states: ComputerRows[] = [ROWS_IDLE, { kind: 'starting' }, { kind: 'opening', deviceId: 'd' }, { kind: 'failed', error: 'x' }]
    const events: ComputerRowsEvent[] = [
      { type: 'start' },
      { type: 'started' },
      { type: 'open', deviceId: 'd' },
      { type: 'opened' },
      { type: 'open_cancelled' },
      { type: 'failed', error: 'x' },
    ]
    for (const state of states) {
      for (const event of events) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => step(state, event)).toThrow(IllegalTransition)
      }
    }
  })

  it('opens one computer at a time, and a new try clears the last failure', () => {
    const opening = step(ROWS_IDLE, { type: 'open', deviceId: 'd' })
    expect(openingDevice(opening)).toBe('d')
    expect(computerRowsMachine.can(opening, { type: 'open', deviceId: 'e' })).toBe(false)
    const failed = step(opening, { type: 'failed', error: 'offline' })
    expect(rowsError(failed)).toBe('offline')
    expect(rowsError(step(failed, { type: 'open', deviceId: 'd' }))).toBeNull()
    // Backing out of the switching screen is no failure.
    expect(step(opening, { type: 'open_cancelled' })).toEqual(ROWS_IDLE)
  })
})

describe('approver promotion', () => {
  it('rejects every move the table does not list, and keeps a failure until the next try', () => {
    const listed = new Set(approverPromotionMachine.moves().map(([s, e]) => `${s}/${e}`))
    const states: ApproverPromotion[] = [PROMOTION_IDLE, { kind: 'promoting' }, { kind: 'failed', error: 'x' }]
    const events: ApproverPromotionEvent[] = [{ type: 'promote' }, { type: 'promoted' }, { type: 'failed', error: 'x' }]
    for (const state of states) {
      for (const event of events) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => approverPromotionMachine.transition(state, event)).toThrow(IllegalTransition)
      }
    }
    expect(approverPromotionMachine.transition({ kind: 'failed', error: 'x' }, { type: 'promote' }).kind).toBe('promoting')
  })
})
