import { describe, expect, it } from 'bun:test'
import {
  FAILED_SIGN_IN,
  justSignedIn,
  loginAccount,
  loginError,
  loginEvents,
  NO_LOGIN,
  oauthLoginMachine as machine,
  streamOf,
  type OAuthLogin,
  type OAuthLoginStep,
} from '@/components/settings/pages/settings.models/oauth-login-state'

const run = (steps: OAuthLoginStep[], from: OAuthLogin = NO_LOGIN) => steps.reduce((s, e) => machine.transition(s, e), from)
const OPEN = run([{ type: 'open' }])

describe('oauth login machine', () => {
  it('opens a numbered attempt in device mode with no events', () => {
    expect(OPEN).toEqual({ kind: 'signing-in', n: 1, mode: 'device', events: [] })
    expect(streamOf(OPEN)).toEqual({ n: 1, mode: 'device' })
    expect(streamOf(NO_LOGIN)).toBeNull()
  })

  it('starts the next opening clean, after a failure', () => {
    const failed = run([{ type: 'event', n: 1, event: { event: 'failed' } }], OPEN)
    expect(loginError(failed)).toBe(FAILED_SIGN_IN)
    const again = run([{ type: 'close' }, { type: 'open' }], failed)
    expect(again).toEqual({ kind: 'signing-in', n: 2, mode: 'device', events: [] })
  })

  it('switching to the browser is a new attempt with no events', () => {
    const coded = run([{ type: 'event', n: 1, event: { event: 'device_code', user_code: 'X' } }], OPEN)
    expect(run([{ type: 'use_browser' }], coded)).toEqual({ kind: 'signing-in', n: 2, mode: 'browser', events: [] })
  })

  it('drops what an earlier attempt sends', () => {
    const next = run([{ type: 'use_browser' }], OPEN)
    expect(run([{ type: 'event', n: 1, event: { event: 'success' } }], next)).toBe(next)
    expect(run([{ type: 'stream_failed', n: 1, message: 'x' }], next)).toBe(next)
  })

  it('signs in once, from the stream or the pasted code', () => {
    const checking = run([{ type: 'event', n: 1, event: { event: 'code_required' } }, { type: 'submit_code' }], OPEN)
    const viaStream = run([{ type: 'event', n: 1, event: { event: 'success' } }], checking)
    expect(justSignedIn(checking, viaStream)).toBe(true)
    const thenCode = run([{ type: 'code_accepted', n: 1 }], viaStream)
    expect(justSignedIn(viaStream, thenCode)).toBe(false)
  })

  it('takes the account from the latest event that names one', () => {
    const s = run([
      { type: 'event', n: 1, event: { event: 'started', credential_id: 'a' } },
      { type: 'event', n: 1, event: { event: 'polling', credential_id: 'b' } },
      { type: 'event', n: 1, event: { event: 'polling' } },
    ], OPEN)
    expect(loginAccount(s)).toBe('b')
    expect(loginEvents(s)).toHaveLength(3)
  })
})
