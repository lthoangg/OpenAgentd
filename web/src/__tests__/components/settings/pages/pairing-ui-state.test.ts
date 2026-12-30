import { describe, expect, it } from 'bun:test'
import type { CloudPending, CloudStatus } from '@/api/cloud'
import {
  PAIRING_NONE,
  pairingMachine,
  pairingStep,
  setupDone,
  sheetOf,
  signOutAsked,
  type PairingEvent,
  type PairingSheet,
  type PairingUi,
} from '@/components/settings/pages/pairing-ui-state'
import { IllegalTransition } from '@/utils/machine'

const GUEST: CloudStatus = { state: 'guest', notice: null }
const SIGNING_IN: CloudStatus = { state: 'signing_in', user_code: 'A', url: 'https://x', fingerprint: 'f', expires_in: 60 }
const JOINING: CloudStatus = { state: 'joining', fingerprint: 'f', code: null }
const CONNECTED = { state: 'connected', fingerprint: 'f', signer: true, relay: { state: 'online' }, sessions: 0 } as CloudStatus
const CLOSING = { state: 'closing', fingerprint: 'f', deletes_at: null } as CloudStatus

const run = (events: PairingEvent[], from: PairingUi = PAIRING_NONE) => events.reduce(pairingStep, from)
const status = (s: CloudStatus): PairingEvent => ({ type: 'status', status: s })

const STATES: PairingUi[] = [
  PAIRING_NONE,
  run([status(GUEST)]),
  run([status(SIGNING_IN)]),
  run([status(CONNECTED)]),
  run([status(CLOSING)]),
]
const REVIEW: PairingSheet = { kind: 'review', row: { enrollment_id: 'enr-1' } as CloudPending }
const EVENTS: PairingEvent[] = [
  status(GUEST),
  { type: 'sheet', sheet: REVIEW },
  { type: 'signOut', open: true },
  { type: 'doneSeen' },
]

describe('cloud pairing ui', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(pairingMachine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => pairingMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBeGreaterThan(0)
  })

  it('shows Done once after a setup on this page reaches the account', () => {
    const done = run([status(GUEST), status(SIGNING_IN), status(JOINING), status(CONNECTED)])
    expect(setupDone(done)).toBe(true)
    expect(setupDone(run([{ type: 'doneSeen' }], done))).toBe(false)
  })

  it('shows no Done for a computer already signed in when the page opens', () => {
    expect(setupDone(run([status(CONNECTED)]))).toBe(false)
    expect(setupDone(run([status(GUEST), status(CONNECTED)]))).toBe(false)
  })

  it('closes a sheet when the signed-in page goes', () => {
    const ui = run([status(CONNECTED), { type: 'sheet', sheet: REVIEW }, status(GUEST), status(CONNECTED)])
    expect(sheetOf(ui)).toEqual({ kind: 'none' })
  })

  it('keeps the sign-out question from signed in to closing, and drops it after sign-out', () => {
    const asked = run([status(CONNECTED), { type: 'signOut', open: true }, status(CLOSING)])
    expect(signOutAsked(asked)).toBe(true)
    const gone = run([status(GUEST), { type: 'signOut', open: false }], asked)
    expect(signOutAsked(gone)).toBe(false)
  })

  it('returns the same state for a status that changes nothing, so the page does not re-render', () => {
    const ui = run([status(SIGNING_IN)])
    expect(pairingStep(ui, status(JOINING))).toBe(ui)
  })
})
