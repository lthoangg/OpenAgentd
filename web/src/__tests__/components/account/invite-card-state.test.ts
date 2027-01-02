import { describe, expect, it } from 'bun:test'
import type { InviteCandidate, InviteView } from '@/api/phone-cloud'
import {
  cancelsOnClose,
  INVITE_UNSTARTED,
  inviteError,
  invitePolled,
  inviteReviewed,
  inviteCardMachine as machine,
  type InviteCardEvent,
  type InviteCardState,
} from '@/components/account/invite-card-state'
import { IllegalTransition } from '@/utils/machine'

/** Synthetic: not a real invitation. */
const INVITE: InviteView = { link: 'agentd://invite?k=test-only', expires_at: 0 }
const CANDIDATE: InviteCandidate = { enrollment_id: 'enr-1', fingerprint: '9C02 E1B7', kind: 'linux' }

const run = (events: InviteCardEvent[], from: InviteCardState = INVITE_UNSTARTED) =>
  events.reduce((s, e) => machine.transition(s, e), from)
const OPEN = run([{ type: 'start' }, { type: 'started', invite: INVITE }])
const WITH_CANDIDATE = run([{ type: 'polled', poll: { state: 'candidate', candidate: CANDIDATE } }], OPEN)
const ADDING = run([{ type: 'add', candidate: CANDIDATE }], WITH_CANDIDATE)

describe('invite card machine', () => {
  it('opens on the QR code with nothing claimed yet', () => {
    expect(OPEN).toEqual({ kind: 'open', invite: INVITE, step: 'qr', candidate: null, reviewing: false, copied: false, error: null })
    expect(invitePolled(OPEN)).toBe(INVITE)
  })

  it('stops looking while Add is answered, and closes after a yes', () => {
    expect(invitePolled(ADDING)).toBeNull()
    expect(run([{ type: 'add_answered', added: true }], ADDING)).toEqual({ kind: 'added' })
  })

  it('asks about a device only when it is reviewed, and goes on waiting when that is closed', () => {
    expect(inviteReviewed(WITH_CANDIDATE)).toBeNull()
    const asked = run([{ type: 'review' }], WITH_CANDIDATE)
    expect(inviteReviewed(asked)).toEqual(CANDIDATE)
    const back = run([{ type: 'review_closed' }], asked)
    expect(inviteReviewed(back)).toBeNull()
    expect(back.kind === 'open' && back.candidate).toEqual(CANDIDATE)
  })

  it('closes the question when another device takes the place of the one on screen', () => {
    const asked = run([{ type: 'review' }], WITH_CANDIDATE)
    const same = run([{ type: 'polled', poll: { state: 'candidate', candidate: { ...CANDIDATE } } }], asked)
    expect(inviteReviewed(same)).toEqual(CANDIDATE)
    const other = run([{ type: 'polled', poll: { state: 'candidate', candidate: { ...CANDIDATE, enrollment_id: 'enr-2' } } }], asked)
    expect(inviteReviewed(other)).toBeNull()
  })

  it('keeps the candidate waiting when the person cancels the native check', () => {
    const back = run([{ type: 'add_answered', added: false }], ADDING)
    expect(back.kind).toBe('open')
    expect(back.kind === 'open' && back.candidate).toEqual(CANDIDATE)
  })

  it('drops the candidate and says why when Add fails', () => {
    const back = run([{ type: 'add_failed', message: 'It cancelled.' }], ADDING)
    expect(back.kind === 'open' && back.candidate).toBeNull()
    expect(inviteError(back)).toBe('It cancelled.')
  })

  it('ends on a compromised invitation and offers a fresh start', () => {
    const ended = run([{ type: 'polled', poll: { state: 'compromised' } }], OPEN)
    expect(ended).toEqual({ kind: 'ended', end: 'compromised' })
    expect(run([{ type: 'start' }], ended)).toEqual({ kind: 'starting' })
  })

  it('cancels on close unless none was asked for, it was added, or it already closed', () => {
    const live: InviteCardState[] = [{ kind: 'starting' }, OPEN, ADDING, { kind: 'ended', end: 'ended' }]
    for (const s of live) expect(cancelsOnClose(s)).toBe(true)
    expect(cancelsOnClose(INVITE_UNSTARTED)).toBe(false)
    expect(cancelsOnClose({ kind: 'added' })).toBe(false)
    expect(cancelsOnClose({ kind: 'closed' })).toBe(false)
    // The app page already gave its invitation up when it was chosen.
    expect(cancelsOnClose({ kind: 'app' })).toBe(false)
  })

  it('swaps an open invitation for the app page, and asks for a fresh one on "Show a new code"', () => {
    const app = run([{ type: 'get_app' }], OPEN)
    expect(app).toEqual({ kind: 'app' })
    expect(invitePolled(app)).toBeNull()
    expect(run([{ type: 'start' }], app)).toEqual({ kind: 'starting' })
    expect(run([{ type: 'close' }], app)).toEqual({ kind: 'closed' })
  })

  it('refuses get_app where no invitation is open to replace', () => {
    const without: InviteCardState[] = [INVITE_UNSTARTED, { kind: 'starting' }, { kind: 'app' }, { kind: 'added' }, { kind: 'closed' }]
    for (const s of without) expect(() => machine.transition(s, { type: 'get_app' })).toThrow(IllegalTransition)
  })

  it('stays closed for every answer that comes after the sheet went away', () => {
    const late: InviteCardEvent[] = [
      { type: 'started', invite: INVITE },
      { type: 'start_failed', message: 'x' },
      { type: 'polled', poll: { state: 'waiting' } },
      { type: 'add_answered', added: true },
      { type: 'add_failed', message: 'x' },
      { type: 'reject_failed', message: 'x' },
      { type: 'copied' },
      { type: 'close' },
    ]
    for (const e of late) expect(machine.transition({ kind: 'closed' }, e)).toEqual({ kind: 'closed' })
  })

  it('refuses Add twice and a step change while adding', () => {
    expect(machine.can(ADDING, { type: 'add', candidate: CANDIDATE })).toBe(false)
    expect(() => machine.transition(ADDING, { type: 'go', step: 'link' })).toThrow(IllegalTransition)
  })
})
