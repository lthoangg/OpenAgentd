import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import { FEED_CONNECTING, globalFeedMachine, reconnectDelay, resumeReconnects, type GlobalFeed, type GlobalFeedEvent } from '@/hooks/global-feed-state'

const STATES: GlobalFeed[] = [FEED_CONNECTING, { kind: 'open' }, { kind: 'waiting' }, { kind: 'unsupported' }]
const EVENTS: GlobalFeedEvent[] = [{ type: 'connect' }, { type: 'opened' }, { type: 'dropped' }, { type: 'refused' }]

describe('global feed', () => {
  it('rejects a drop with none open: a connection drops once', () => {
    const listed = new Set(globalFeedMachine.moves().map(([s, e]) => `${s}/${e}`))
    const rejected: string[] = []
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => globalFeedMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected.push(`${state.kind}/${event.type}`)
      }
    }
    expect(rejected).toEqual(['waiting/dropped', 'waiting/refused', 'unsupported/dropped', 'unsupported/refused'])
  })

  it('a 404 leaves the feed off until a new connection goes out', () => {
    const off = globalFeedMachine.transition(FEED_CONNECTING, { type: 'refused' })
    expect(off.kind).toBe('unsupported')
    expect(globalFeedMachine.transition(off, { type: 'connect' })).toBe(FEED_CONNECTING)
  })

  it('says when a resume reconnects', () => {
    const open: GlobalFeed = { kind: 'open' }
    // A live stream is left alone, unless a retry is pending or sockets die in the background.
    expect(resumeReconnects(open, false, false)).toBe(false)
    expect(resumeReconnects(open, true, false)).toBe(true)
    expect(resumeReconnects(open, false, true)).toBe(true)
    // A stalled first connect and a dropped one are asked again at once.
    expect(resumeReconnects(FEED_CONNECTING, false, false)).toBe(true)
    expect(resumeReconnects({ kind: 'waiting' }, true, false)).toBe(true)
    // A server without the feed is not.
    expect(resumeReconnects({ kind: 'unsupported' }, false, true)).toBe(false)
  })
})

describe('reconnect delay', () => {
  it('doubles from 1.5 s and stops at 30 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 40].map(reconnectDelay)).toEqual([1_500, 3_000, 6_000, 12_000, 24_000, 30_000, 30_000, 30_000])
  })
})
