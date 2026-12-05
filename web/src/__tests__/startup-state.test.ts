import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import {
  canLeaveSwitch,
  initialStartup,
  showsServers,
  startupMachine,
  type Startup,
  type StartupEvent,
} from '@/startup-state'

const SWITCH = { name: 'Mac', detail: 'Your computer' }
const STATES: Startup[] = [
  initialStartup(SWITCH),
  { kind: 'servers', handoff: SWITCH },
  { kind: 'running', handoff: SWITCH },
]
const EVENTS: StartupEvent[] = [
  { type: 'ready' },
  { type: 'unready' },
  { type: 'slow' },
  { type: 'leave', toServers: false },
]

describe('startup', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(startupMachine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => startupMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    // starting/unready, servers/unready, running/ready.
    expect(rejected).toBe(3)
  })

  it('carries the handoff from loading to running, so the router fallback keeps saying where it goes', () => {
    const running = startupMachine.transition(initialStartup(SWITCH), { type: 'ready' })
    expect(running).toEqual({ kind: 'running', handoff: SWITCH })
  })

  it('forgets Servers and the handoff when the app drops back to loading after it ran', () => {
    let state = startupMachine.transition(initialStartup(SWITCH), { type: 'slow' })
    state = startupMachine.transition(state, { type: 'ready' })
    state = startupMachine.transition(state, { type: 'unready' })
    expect(state).toEqual({ kind: 'starting', handoff: null })
  })

  it('ignores a Servers request that answers after the app started', () => {
    const running: Startup = { kind: 'running', handoff: null }
    expect(startupMachine.transition(running, { type: 'slow' })).toBe(running)
  })

  it('leaves the switch: a phone to Servers, the rest to the loading screen', () => {
    expect(startupMachine.transition(initialStartup(SWITCH), { type: 'leave', toServers: true })).toEqual({ kind: 'servers', handoff: null })
    expect(startupMachine.transition(initialStartup(SWITCH), { type: 'leave', toServers: false })).toEqual({ kind: 'starting', handoff: null })
  })

  it('offers Back only while loading a switch with no Servers screen over it', () => {
    expect(canLeaveSwitch(initialStartup(SWITCH), false)).toBe(true)
    expect(canLeaveSwitch(initialStartup(null), false)).toBe(false)
    expect(canLeaveSwitch({ kind: 'servers', handoff: SWITCH }, true)).toBe(false)
    // Servers is a phone's screen: a desktop window is still on the loading screen.
    expect(canLeaveSwitch({ kind: 'servers', handoff: SWITCH }, false)).toBe(true)
    expect(canLeaveSwitch({ kind: 'running', handoff: SWITCH }, false)).toBe(false)
    expect(showsServers({ kind: 'servers', handoff: null }, false)).toBe(false)
  })
})
