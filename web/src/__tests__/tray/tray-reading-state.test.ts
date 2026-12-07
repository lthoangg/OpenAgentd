import { describe, expect, it } from 'bun:test'
import type { TrayUsageResult } from '@/tray/usage'
import {
  AUTO_SERVER,
  isRefreshing,
  NOT_READ,
  switchingTo,
  trayReadingMachine,
  type TrayReading,
  type TrayReadingEvent,
} from '@/tray/tray-reading-state'

const step = trayReadingMachine.transition
const reading = { server_id: 'a', server_name: 'Work', summary: { checked_at: 't', items: [] }, error: null } as unknown as TrayUsageResult

describe('tray reading', () => {
  it('takes every event in every state', () => {
    const states: TrayReading[] = [
      NOT_READ,
      { kind: 'reading', n: 1, last: { result: null, error: null }, refreshing: false },
      { kind: 'switching', n: 1, last: { result: null, error: null }, to: 'Home', target: 'b', refreshing: false },
    ]
    const events: TrayReadingEvent[] = [
      { type: 'read', force: false },
      { type: 'switch', to: 'Home', target: 'b' },
      { type: 'answered', n: 1, result: reading },
      { type: 'failed', n: 1, reason: 'x' },
    ]
    for (const state of states) for (const event of events) expect(trayReadingMachine.can(state, event)).toBe(true)
  })

  it('drops the answer to a request a newer one replaced', () => {
    const first = step(NOT_READ, { type: 'read', force: false })
    const second = step(first, { type: 'read', force: false })
    expect(step(second, { type: 'answered', n: first.n, result: reading })).toBe(second)
    const shown = step(second, { type: 'answered', n: second.n, result: reading })
    expect(shown).toEqual({ kind: 'idle', n: 2, last: { result: reading, error: null } })
    expect(step(shown, { type: 'failed', n: first.n, reason: 'late' })).toBe(shown)
  })

  it('keeps the last reading when a refresh fails, and refreshes once at a time', () => {
    const shown = step(step(NOT_READ, { type: 'read', force: false }), { type: 'answered', n: 1, result: reading })
    const refreshing = step(shown, { type: 'read', force: true })
    expect(isRefreshing(refreshing)).toBe(true)
    const failed = step(refreshing, { type: 'failed', n: refreshing.n, reason: 'offline' })
    expect(failed).toEqual({ kind: 'idle', n: 2, last: { result: reading, error: 'offline' } })
    expect(isRefreshing(failed)).toBe(false)
  })

  it("never shows the last server's numbers under a picked one, even when its read fails", () => {
    const shown = step(step(NOT_READ, { type: 'read', force: false }), { type: 'answered', n: 1, result: reading })
    const picked = step(shown, { type: 'switch', to: 'Home', target: 'b' })
    expect(switchingTo(picked)).toBe('Home')
    const failed = step(picked, { type: 'failed', n: picked.n, reason: 'unreachable' })
    expect(failed.last.result).toMatchObject({ summary: null, error: 'unreachable', server_name: 'Home', server_id: 'b' })
    // Auto names no server of its own: the last one's id stays.
    const auto = step(shown, { type: 'switch', to: 'This Mac', target: AUTO_SERVER })
    expect(step(auto, { type: 'failed', n: auto.n, reason: 'x' }).last.result?.server_id).toBe('a')
  })
})
