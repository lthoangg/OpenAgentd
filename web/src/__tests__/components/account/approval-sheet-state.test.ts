import { describe, expect, it } from 'bun:test'
import type { ApprovalView } from '@/api/cloud'
import {
  IDLE_SHEET,
  approvalSheetMachine as machine,
  approvalView,
  closeRejects,
  isApprovalBusy,
  type ApprovalSheetEvent,
  type ApprovalSheetState,
} from '@/components/account/approval-sheet-state'
import { IllegalTransition } from '@/utils/machine'

const VIEW = { code: '123456', server: true, client: false } as ApprovalView
const STARTING: ApprovalSheetState = { kind: 'starting' }
const AWAITING: ApprovalSheetState = { kind: 'awaiting_code', view: VIEW }
const CONFIRMING: ApprovalSheetState = { kind: 'confirming', view: VIEW }
const REJECTING: ApprovalSheetState = { kind: 'rejecting', back: AWAITING }
const STATES: ApprovalSheetState[] = [IDLE_SHEET, STARTING, AWAITING, CONFIRMING, REJECTING, { kind: 'added' }, { kind: 'rejected' }]
const EVENTS: ApprovalSheetEvent[] = [
  { type: 'start' },
  { type: 'began', view: VIEW },
  { type: 'confirm' },
  { type: 'confirmed' },
  { type: 'confirmFailed' },
  { type: 'reject' },
  { type: 'rejected' },
  { type: 'rejectFailed' },
]

const run = (from: ApprovalSheetState, ...events: ApprovalSheetEvent[]) => events.reduce(machine.transition, from)

describe('approval sheet', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(machine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => machine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBe(46)
  })

  it('goes from starting to added', () => {
    const end = run(IDLE_SHEET, { type: 'start' }, { type: 'began', view: VIEW }, { type: 'confirm' }, { type: 'confirmed' })
    expect(end).toEqual({ kind: 'added' })
  })

  it('starts once: only an idle sheet takes start (strict mode runs the effect twice)', () => {
    const started = run(IDLE_SHEET, { type: 'start' })
    expect(machine.can(IDLE_SHEET, { type: 'start' })).toBe(true)
    expect(machine.can(started, { type: 'start' })).toBe(false)
  })

  it('a close during confirming waits: it does not reject', () => {
    expect(closeRejects(CONFIRMING)).toBe(false)
    expect(isApprovalBusy(CONFIRMING)).toBe(true)
  })

  it('a failed confirm returns to the code, where a close rejects', () => {
    const back = machine.transition(CONFIRMING, { type: 'confirmFailed' })
    expect(back).toEqual(AWAITING)
    expect(closeRejects(back)).toBe(true)
  })

  it('a refused request ends rejected, and a failed reject returns to where it was', () => {
    expect(run(AWAITING, { type: 'reject' }, { type: 'rejected' })).toEqual({ kind: 'rejected' })
    expect(run(AWAITING, { type: 'reject' }, { type: 'rejectFailed' })).toEqual(AWAITING)
    expect(run(STARTING, { type: 'reject' }, { type: 'began', view: VIEW }, { type: 'rejectFailed' })).toEqual(AWAITING)
  })

  it('shows the code only once it is here', () => {
    expect(approvalView(STARTING)).toBeNull()
    expect(approvalView(AWAITING)).toBe(VIEW)
    expect(approvalView(REJECTING)).toBe(VIEW)
    expect(approvalView({ kind: 'rejecting', back: STARTING })).toBeNull()
  })
})
