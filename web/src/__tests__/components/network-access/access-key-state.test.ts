import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import {
  accessKeyMachine,
  KEY_UNKNOWN,
  knownKey,
  shownKey,
  shownQrLink,
  type AccessKey,
  type AccessKeyEvent,
} from '@/components/network-access/access-key-state'

const KNOWN: AccessKey = { kind: 'known', key: 'k', revealed: false, qrLink: null }
const STATES: AccessKey[] = [KEY_UNKNOWN, { kind: 'reading', seq: 1 }, KNOWN]
const EVENTS: AccessKeyEvent[] = [
  { type: 'read', seq: 1 },
  { type: 'readDone', seq: 1, key: 'k' },
  { type: 'readFailed', seq: 1 },
  { type: 'forget' },
  { type: 'reveal' },
  { type: 'hide' },
  { type: 'showQr', link: 'openagentd://connect' },
  { type: 'hideQr' },
]
const run = (events: AccessKeyEvent[], from: AccessKey = KEY_UNKNOWN) => events.reduce(accessKeyMachine.transition, from)

describe('access key', () => {
  it('shows or encodes the key only once read: every other move is rejected', () => {
    const listed = new Set(accessKeyMachine.moves().map(([s, e]) => `${s}/${e}`))
    const rejected: string[] = []
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => accessKeyMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected.push(`${state.kind}/${event.type}`)
      }
    }
    expect(rejected).toEqual([
      'unknown/reveal', 'unknown/hide', 'unknown/showQr', 'unknown/hideQr',
      'reading/reveal', 'reading/hide', 'reading/showQr', 'reading/hideQr',
    ])
  })

  it('reads, reveals and shows a QR, then forgets it all when the key changes', () => {
    let state = run([{ type: 'read', seq: 1 }, { type: 'readDone', seq: 1, key: 'k' }, { type: 'reveal' }, { type: 'showQr', link: 'L' }])
    expect([shownKey(state), shownQrLink(state)]).toEqual(['k', 'L'])
    state = accessKeyMachine.transition(state, { type: 'forget' })
    expect([knownKey(state), shownKey(state), shownQrLink(state)]).toEqual([null, null, null])
  })

  it('drops a read that answers after the key was forgotten', () => {
    const state = run([{ type: 'read', seq: 1 }, { type: 'forget' }, { type: 'readDone', seq: 1, key: 'old' }])
    expect(state).toBe(KEY_UNKNOWN)
    // A newer read is out: the older answer does not land in its place.
    const reading = run([{ type: 'read', seq: 1 }, { type: 'forget' }, { type: 'read', seq: 2 }])
    expect(accessKeyMachine.transition(reading, { type: 'readDone', seq: 1, key: 'old' })).toBe(reading)
  })

  it('lets a second request wait on the read already out', () => {
    const state = run([{ type: 'read', seq: 1 }, { type: 'read', seq: 2 }, { type: 'readDone', seq: 1, key: 'k' }])
    expect(knownKey(state)).toBe('k')
  })

  it('a failed read leaves the key unread, to try again', () => {
    expect(run([{ type: 'read', seq: 1 }, { type: 'readFailed', seq: 1 }])).toBe(KEY_UNKNOWN)
  })
})
