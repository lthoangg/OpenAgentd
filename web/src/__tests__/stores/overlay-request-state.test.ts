import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import {
  NO_OVERLAY_REQUEST,
  overlayRequestMachine as machine,
  serveOverlayRequestWhen,
  type AskedOverlay,
  type OverlayRequest,
  type OverlayRequestEvent,
} from '@/stores/overlay-request-state'

const STATES: OverlayRequest[] = [NO_OVERLAY_REQUEST, { kind: 'scheduler', taskId: 't-1' }, { kind: 'usage' }]
const EVENTS: OverlayRequestEvent[] = [{ type: 'requested', request: { kind: 'usage' } }, { type: 'taken' }]

describe('overlay request', () => {
  it('rejects only a take with nothing asked for', () => {
    const listed = new Set(machine.moves().map(([s, e]) => `${s}/${e}`))
    const rejected: string[] = []
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => machine.transition(state, event)).toThrow(IllegalTransition)
        rejected.push(`${state.kind}/${event.type}`)
      }
    }
    expect(rejected).toEqual(['none/taken'])
    // Two chat views (or a remount) race to take it: the loser asks first.
    expect(machine.can(NO_OVERLAY_REQUEST, { type: 'taken' })).toBe(false)
  })

  it('a later request replaces an earlier one, and a take clears it', () => {
    const scheduler = machine.transition(NO_OVERLAY_REQUEST, { type: 'requested', request: { kind: 'scheduler', taskId: null } })
    const usage = machine.transition(scheduler, { type: 'requested', request: { kind: 'usage' } })
    expect(usage).toEqual({ kind: 'usage' })
    expect(machine.transition(usage, { type: 'taken' })).toEqual(NO_OVERLAY_REQUEST)
  })

  it('serves at once with a workspace, on a phone, or into a Usage overlay already up; otherwise after the settle', () => {
    const usage: AskedOverlay = { kind: 'usage' }
    const scheduler: AskedOverlay = { kind: 'scheduler', taskId: null }
    const none = { workspace: false, phone: false, usageUp: false }
    expect(serveOverlayRequestWhen(scheduler, none)).toBe('afterSettle')
    expect(serveOverlayRequestWhen(usage, none)).toBe('afterSettle')
    expect(serveOverlayRequestWhen(scheduler, { ...none, workspace: true })).toBe('now')
    // A phone lands on Chats, which never restores a workspace: nothing to wait for.
    expect(serveOverlayRequestWhen(scheduler, { ...none, phone: true })).toBe('now')
    expect(serveOverlayRequestWhen(usage, { ...none, usageUp: true })).toBe('now')
    expect(serveOverlayRequestWhen(scheduler, { ...none, usageUp: true })).toBe('afterSettle')
  })
})
