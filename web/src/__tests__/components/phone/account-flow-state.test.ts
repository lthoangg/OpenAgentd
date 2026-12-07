import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import {
  ACCOUNT_CLOSED,
  accountFlowMachine,
  accountSheetOpen,
  pendingAddLink,
  type AccountFlow,
  type AccountFlowEvent,
} from '@/components/phone/account-flow-state'

const step = accountFlowMachine.transition
const run = (events: AccountFlowEvent[], from: AccountFlow = ACCOUNT_CLOSED) => events.reduce(step, from)
const account = (state: string): AccountFlowEvent => ({ type: 'account', state })

describe('account flow', () => {
  it('lists every move of every state', () => {
    const states: AccountFlow[] = [
      ACCOUNT_CLOSED,
      { kind: 'open' },
      { kind: 'joining', leftGuest: false },
      { kind: 'adding', link: 'l', leftGuest: false, sheet: true },
    ]
    const events: AccountFlowEvent[] = [
      { type: 'open' },
      { type: 'close', guest: true },
      { type: 'scan_invite', leftGuest: false },
      { type: 'scan_add', link: 'l', leftGuest: false },
      account('guest'),
    ]
    for (const state of states) {
      for (const event of events) expect(() => step(state, event)).not.toThrow(IllegalTransition)
    }
  })

  it('closes a scanned invitation onto the computers once the phone is in', () => {
    const joining = step(ACCOUNT_CLOSED, { type: 'scan_invite', leftGuest: false })
    expect(accountSheetOpen(joining)).toBe(true)
    // Still a guest as it scans: that is not a cancelled join.
    expect(step(joining, account('guest'))).toBe(joining)
    expect(run([account('invited'), account('connected')], joining)).toEqual(ACCOUNT_CLOSED)
    // Back to guest after it left: cancelled; the sheet stays up.
    expect(run([account('invited'), account('guest')], joining)).toEqual({ kind: 'open' })
  })

  it('waits with a scanned computer through the sign-in, sheet up or down', () => {
    const adding = step(ACCOUNT_CLOSED, { type: 'scan_add', link: 'l', leftGuest: false })
    expect(pendingAddLink(adding)).toBe('l')
    const signingIn = step(adding, account('signing_in'))
    const down = step(signingIn, { type: 'close', guest: false })
    expect(accountSheetOpen(down)).toBe(false)
    expect(pendingAddLink(down)).toBe('l')
    expect(step(down, account('connected'))).toEqual(ACCOUNT_CLOSED)
    // Cancelled after it started: the computer is forgotten.
    expect(step(down, account('guest'))).toEqual(ACCOUNT_CLOSED)
    expect(step(signingIn, account('guest'))).toEqual({ kind: 'open' })
  })

  it('forgets the scanned computer when the sheet closes before any sign-in', () => {
    const adding = step(ACCOUNT_CLOSED, { type: 'scan_add', link: 'l', leftGuest: false })
    expect(step(adding, { type: 'close', guest: true })).toEqual(ACCOUNT_CLOSED)
  })
})
