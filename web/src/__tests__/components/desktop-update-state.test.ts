import { describe, expect, it } from 'bun:test'
import {
  NO_UPDATE,
  desktopUpdateMachine as machine,
  startsFetch,
  updateLine,
  updateStatus,
  waitsForAgents,
  type DesktopUpdate,
  type DesktopUpdateEvent,
} from '@/components/desktop-update-state'
import { IllegalTransition } from '@/utils/machine'
import type { UpdateStatus } from '@/lib/updater'

const A: UpdateStatus = { status: 'available', version: '1.71.0' }
const B: UpdateStatus = { status: 'available', version: '1.72.0' }
const DOWNLOADED_A: UpdateStatus = { status: 'downloaded', version: '1.71.0' }
const DOWNLOADED_B: UpdateStatus = { status: 'downloaded', version: '1.72.0' }

const AVAILABLE: DesktopUpdate = { kind: 'available', status: A }
const DOWNLOADING: DesktopUpdate = { kind: 'downloading', status: A, own: true, retry: null }
const READY: DesktopUpdate = { kind: 'ready', status: DOWNLOADED_A, waiting: false, fetching: null }
const INSTALLING: DesktopUpdate = { kind: 'installing', status: DOWNLOADED_A }
const DISMISSED: DesktopUpdate = { kind: 'dismissed' }
const STATES: DesktopUpdate[] = [NO_UPDATE, AVAILABLE, DOWNLOADING, READY, INSTALLING, DISMISSED]
const EVENTS: DesktopUpdateEvent[] = [
  { type: 'offer', status: A },
  { type: 'fetch', status: A },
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

  it('Later while a newer version downloads behind a ready one also holds', () => {
    const fetching = run(READY, { type: 'fetch', status: B })
    expect(fetching).toMatchObject({ kind: 'ready', fetching: '1.72.0' })
    const after = run(fetching, { type: 'later' }, { type: 'downloaded', status: DOWNLOADED_B })
    expect(after).toEqual(DISMISSED)
  })

  it('only a recheck takes it out of dismissed', () => {
    expect(run(DISMISSED, { type: 'recheck' })).toEqual(NO_UPDATE)
    expect(machine.can(DISMISSED, { type: 'install' })).toBe(false)
  })

  it('downloads a version once', () => {
    const fetching = run(NO_UPDATE, { type: 'fetch', status: A })
    expect(startsFetch(NO_UPDATE, fetching)).toBe(true)
    expect(run(fetching, { type: 'fetch', status: A })).toBe(fetching)
    expect(startsFetch(fetching, run(fetching, { type: 'fetch', status: A }))).toBe(false)
    const ready = run(fetching, { type: 'downloaded', status: DOWNLOADED_A })
    expect(startsFetch(ready, run(ready, { type: 'fetch', status: A }))).toBe(false)
    // A newer one behind a ready one is fetched, once.
    const behind = run(ready, { type: 'fetch', status: B })
    expect(startsFetch(ready, behind)).toBe(true)
    expect(startsFetch(behind, run(behind, { type: 'fetch', status: B }))).toBe(false)
  })

  it('a failed download of its own goes back to where Download was pressed, or to idle', () => {
    const pressed = run(AVAILABLE, { type: 'download' })
    expect(pressed).toMatchObject({ kind: 'downloading', own: true })
    expect(run(pressed, { type: 'downloadFailed' })).toEqual(AVAILABLE)
    expect(run(NO_UPDATE, { type: 'fetch', status: A }, { type: 'downloadFailed' })).toEqual(NO_UPDATE)
    // A newer fetch that failed leaves the ready one.
    expect(run(READY, { type: 'fetch', status: B }, { type: 'downloadFailed' })).toEqual(READY)
  })

  it('a download the shell runs follows the shell', () => {
    const shell = run(NO_UPDATE, { type: 'progress', status: { ...A, status: 'downloading' } })
    expect(shell).toMatchObject({ kind: 'downloading', own: false })
    expect(run(shell, { type: 'cleared' })).toEqual(NO_UPDATE)
    // Its own download is not ended by a cleared check.
    expect(run(DOWNLOADING, { type: 'cleared' })).toBe(DOWNLOADING)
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
