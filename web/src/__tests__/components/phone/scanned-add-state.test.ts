import { describe, expect, it } from 'bun:test'
import { chosenRoles, SCANNED_WAITING, scannedAddMachine, type ScannedAdd, type ScannedAddEvent } from '@/components/phone/scanned-add-state'

const A = { enrollment_id: 'a', fingerprint: 'AAAA', kind: 'macos', server: true, client: true }
const B = { enrollment_id: 'b', fingerprint: 'BBBB', kind: 'linux', server: true, client: false }
const seen = (candidate: typeof A): ScannedAddEvent => ({ type: 'polled', result: { state: 'candidate', candidate } })
const run = (events: ScannedAddEvent[], from: ScannedAdd = SCANNED_WAITING) => events.reduce(scannedAddMachine.transition, from)

describe('scanned add machine', () => {
  it.each([
    ['waiting', [seen(A)], 'candidate'],
    ['candidate → waiting', [seen(A), { type: 'polled', result: { state: 'waiting' } }], 'waiting'],
    ['ended', [{ type: 'polled', result: { state: 'ended' } }], 'ended'],
    ['compromised ends it', [seen(A), { type: 'polled', result: { state: 'compromised' } }], 'ended'],
    ['a late look after the end', [{ type: 'polled', result: { state: 'ended' } }, seen(A), { type: 'pollFailed', message: 'x' }], 'ended'],
  ] as Array<[string, ScannedAddEvent[], ScannedAdd['kind']]>)('%s', (_name, events, kind) => {
    expect(run(events).kind).toBe(kind)
  })

  it('clears a failed look once a look answers', () => {
    const failed = run([seen(A), { type: 'pollFailed', message: 'Load failed' }])
    expect(failed).toMatchObject({ kind: 'candidate', pollError: 'Load failed' })
    expect(run([seen(A)], failed)).toMatchObject({ kind: 'candidate', pollError: null })
    expect(run([{ type: 'pollFailed', message: 'x' }, { type: 'polled', result: { state: 'waiting' } }])).toEqual(SCANNED_WAITING)
  })

  it('keeps choices for the same device and drops them for another', () => {
    const chose = run([seen(A), { type: 'roles', roles: { server: false, client: true } }, { type: 'approver', approver: false }])
    expect(run([seen(A)], chose)).toMatchObject({ roles: { server: false, client: true }, approver: false })
    expect(run([seen(B)], chose)).toMatchObject({ candidate: B, roles: null, approver: null })
    expect(chosenRoles(run([seen(B)], chose))).toEqual({ asked: { server: true, client: false }, chosen: { server: true, client: false } })
  })

  it('takes no choice while nobody claims the code', () => {
    expect(() => scannedAddMachine.transition(SCANNED_WAITING, { type: 'approver', approver: true })).toThrow(/illegal_transition/)
    expect(chosenRoles(SCANNED_WAITING)).toBeNull()
  })
})
