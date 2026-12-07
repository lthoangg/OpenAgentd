import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import { aboutUpdateMachine, UPDATE_IDLE, type AboutUpdate, type AboutUpdateEvent } from '@/components/settings/pages/about-update-state'

const step = aboutUpdateMachine.transition

describe('about update', () => {
  it('rejects every move the table does not list: one action at a time', () => {
    const listed = new Set(aboutUpdateMachine.moves().map(([s, e]) => `${s}/${e}`))
    const states: AboutUpdate[] = [UPDATE_IDLE, { kind: 'busy', action: 'check', status: { status: 'checking' } }]
    const events: AboutUpdateEvent[] = [
      { type: 'check' },
      { type: 'download' },
      { type: 'install' },
      { type: 'progress', status: { status: 'downloading' } },
      { type: 'settled', status: { status: 'up_to_date' } },
      { type: 'handed_off' },
      { type: 'failed', message: 'x' },
    ]
    for (const state of states) {
      for (const event of events) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => step(state, event)).toThrow(IllegalTransition)
      }
    }
  })

  it('says which action failed, and Android comes back to downloaded', () => {
    const failed = step(step(UPDATE_IDLE, { type: 'download' }), { type: 'failed', message: 'offline' })
    expect(failed).toEqual({ kind: 'idle', action: 'download', status: { status: 'error', message: 'offline' } })
    const found = step(step(UPDATE_IDLE, { type: 'check' }), { type: 'settled', status: { status: 'downloaded', version: '2' } })
    const installing = step(found, { type: 'install' })
    expect(installing.status).toEqual({ status: 'installing', version: '2' })
    expect(step(installing, { type: 'handed_off' })).toEqual({ kind: 'idle', action: 'install', status: { status: 'downloaded', version: '2' } })
  })
})
