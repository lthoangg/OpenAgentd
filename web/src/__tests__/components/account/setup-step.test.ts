import { describe, expect, test } from 'bun:test'

import { setupStep } from '@/components/account/setup-step'

describe('setupStep', () => {
  test('a signed-out device is on step 1', () => {
    expect(setupStep({ state: 'guest' })).toEqual({ step: 1, kind: 'signed_out' })
  })

  test('a sign-in in the browser is step 1, and says when it recovers the account', () => {
    expect(setupStep({ state: 'signing_in' })).toEqual({ step: 1, kind: 'browser', recovering: false })
    expect(setupStep({ state: 'signing_in', recovering: true })).toEqual({ step: 1, kind: 'browser', recovering: true })
  })

  test('the account decides step 2: a new account saves its code, one with devices approves', () => {
    expect(setupStep({ state: 'recovery' })).toEqual({ step: 2, kind: 'recovery_code' })
    expect(setupStep({ state: 'joining' })).toEqual({ step: 2, kind: 'approve' })
    expect(setupStep({ state: 'invited' })).toEqual({ step: 2, kind: 'invited' })
    expect(setupStep({ state: 'scanned' })).toEqual({ step: 2, kind: 'scanned' })
    expect(setupStep({ state: 'confirming' })).toEqual({ step: 2, kind: 'pick_number' })
  })

  test('signed in is Done only right after a setup; otherwise the account page shows', () => {
    expect(setupStep({ state: 'connected' }, true)).toEqual({ step: 3, kind: 'done' })
    expect(setupStep({ state: 'connected' })).toBeNull()
    expect(setupStep({ state: 'closing' })).toBeNull()
    expect(setupStep({ state: 'unavailable' })).toBeNull()
  })
})
