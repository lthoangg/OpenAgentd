import { describe, expect, it } from 'bun:test'
import {
  NO_UPDATE,
  desktopUpdateMachine as machine,
  updateLine,
  updateStatus,
  waitsForAgents,
  type DesktopUpdate,
  type DesktopUpdateEvent,
} from '@/components/desktop-update-state'
import { IllegalTransition } from '@/utils/machine'
import type { UpdateStatus } from '@/lib/updater'

const A: UpdateStatus = { status: 'available', version: '1.71.0' }
const DOWNLOADED_A: UpdateStatus = { status: 'downloaded', version: '1.71.0' }
const DOWNLOADED_B: UpdateStatus = { status: 'downloaded', version: '1.72.0' }

const AVAILABLE: DesktopUpdate = { kind: 'available', status: A }
const DOWNLOADING: DesktopUpdate = { kind: 'downloading', status: A, retry: null }
const READY: DesktopUpdate = { kind: 'ready', status: DOWNLOADED_A, waiting: false }
const INSTALLING: DesktopUpdate = { kind: 'installing', status: DOWNLOADED_A }
const DISMISSED: DesktopUpdate = { kind: 'dismissed' }
const STATES: DesktopUpdate[] = [NO_UPDATE, AVAILABLE, DOWNLOADING, READY, INSTALLING, DISMISSED]
const EVENTS: DesktopUpdateEvent[] = [
  { type: 'offer', status: A },
  { type: 'progress', status: A },
  { type: 'installing', status: A },
  { type: 'downloaded', status: DOWNLOADED_A },
  { type: 'downloadFailed' },
  { type: 'cleared' },
  { type: 'download' },
  { type: 'later' },
  { type: 'recheck' },
  { type: 'wait' },
  { type: 'cancelWait' },
  { type: 'install' },
  { type: 'installEnded', to: 'idle' },
]

const run = (from: DesktopUpdate, ...events: DesktopUpdateEvent[]) => events.reduce(machine.transition, from)

describe('desktop update', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(machine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => machine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBe(33)
  })

  it('Later during a download goes to dismissed, and the download ending cannot leave it', () => {
    const dismissed = run(DOWNLOADING, { type: 'later' })
    expect(dismissed).toEqual(DISMISSED)
    for (const event of EVENTS.filter((e) => e.type !== 'recheck')) {
      if (machine.can(dismissed, event)) expect(machine.transition(dismissed, event)).toBe(dismissed)
    }
    expect(run(dismissed, { type: 'downloaded', status: DOWNLOADED_A })).toBe(dismissed)
    expect(run(dismissed, { type: 'downloadFailed' })).toBe(dismissed)
  })

  it('only a recheck takes it out of dismissed', () => {
    expect(run(DISMISSED, { type: 'recheck' })).toEqual(NO_UPDATE)
    expect(machine.can(DISMISSED, { type: 'install' })).toBe(false)
  })

  it('a download this window started goes back to its offer when it fails, whatever a check says meanwhile', () => {
    const pressed = run(AVAILABLE, { type: 'download' })
    expect(run(pressed, { type: 'cleared' })).toBe(pressed)
    expect(run(pressed, { type: 'offer', status: A })).toBe(pressed)
    expect(run(pressed, { type: 'downloadFailed' })).toEqual(AVAILABLE)
  })

  it('a download the shell runs follows the shell', () => {
    const shell = run(READY, { type: 'progress', status: { ...A, status: 'downloading' } })
    expect(shell).toMatchObject({ kind: 'downloading', retry: null })
    expect(run(shell, { type: 'cleared' })).toEqual(NO_UPDATE)
    expect(run(shell, { type: 'downloaded', status: DOWNLOADED_B })).toMatchObject({ kind: 'ready', status: { version: '1.72.0' } })
  })

  it('waits for the agents in ready only, and installing clears the wait', () => {
    const waiting = run(READY, { type: 'wait' })
    expect(waitsForAgents(waiting)).toBe(true)
    expect(waitsForAgents(run(waiting, { type: 'cancelWait' }))).toBe(false)
    expect(run(waiting, { type: 'install' })).toEqual(INSTALLING)
    expect(machine.can(DOWNLOADING, { type: 'wait' })).toBe(false)
  })

  it('an install that ended goes back to ready (Android) or to idle, and takes no news meanwhile', () => {
    expect(run(INSTALLING, { type: 'installEnded', to: 'ready' })).toMatchObject({ kind: 'ready', status: { status: 'downloaded' } })
    expect(run(INSTALLING, { type: 'installEnded', to: 'idle' })).toEqual(NO_UPDATE)
    expect(run(INSTALLING, { type: 'downloaded', status: DOWNLOADED_B })).toBe(INSTALLING)
  })

  it('puts the right line on screen', () => {
    expect(updateLine(AVAILABLE, true)).toBe('available')
    expect(updateLine(AVAILABLE, false)).toBeNull()
    expect(updateLine(DOWNLOADING, true)).toBe('downloading')
    expect(updateLine(DOWNLOADING, false)).toBeNull()
    expect(updateLine(READY, false)).toBe('ready')
    expect(updateLine(INSTALLING, true)).toBe('installing')
    expect(updateLine(DISMISSED, true)).toBeNull()
    expect(updateStatus(DISMISSED).status).toBe('idle')
  })
})
