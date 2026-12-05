import { describe, expect, it } from 'bun:test'
import {
  PANEL_LOADING,
  isPanelLocked,
  panelRev,
  panelStatus,
  serverPanelMachine,
  serverPanelStep,
  type ServerPanelEvent,
  type ServerPanelState,
} from '@/components/servers/server-panel-state'
import { IllegalTransition } from '@/utils/machine'
import type { AppBackendStatus } from '@/lib/app-backend'

const status = (base_url: string) => ({ base_url, mode: 'external', sidecar_running: false, external: true }) as AppBackendStatus
const A = status('http://a:4082')
const B = status('http://b:4082')

const run = (events: ServerPanelEvent[], from: ServerPanelState = PANEL_LOADING) => events.reduce(serverPanelStep, from)
const ready = run([{ type: 'loaded', status: A, rev: 0 }])

describe('server panel', () => {
  it('shows nothing until the shell has answered once, and holds no action before that', () => {
    expect(PANEL_LOADING.kind).toBe('loading')
    expect(panelStatus(PANEL_LOADING)).toBeNull()
    expect(serverPanelMachine.can(PANEL_LOADING, { type: 'begin', op: 'use' })).toBe(false)
    expect(serverPanelMachine.can(PANEL_LOADING, { type: 'scan' })).toBe(false)
    expect(ready).toMatchObject({ kind: 'idle', status: A })
  })

  it('answers with no status as a loaded list too (a browser has no shell)', () => {
    expect(run([{ type: 'loaded', status: null, rev: 0 }])).toMatchObject({ kind: 'idle', status: null })
  })

  it('runs one action at a time: a second one is refused, whatever it is', () => {
    const busy = run([{ type: 'begin', op: 'use' }], ready)
    expect(busy).toMatchObject({ kind: 'busy', op: 'use' })
    expect(isPanelLocked(busy)).toBe(true)
    for (const second of [{ type: 'begin', op: 'remove' }, { type: 'scan' }] as ServerPanelEvent[]) {
      expect(serverPanelMachine.can(busy, second)).toBe(false)
      expect(() => serverPanelMachine.transition(busy, second)).toThrow(IllegalTransition)
    }
    const scanning = run([{ type: 'scan' }], ready)
    expect(scanning.kind).toBe('scanning')
    expect(serverPanelMachine.can(scanning, { type: 'begin', op: 'test' })).toBe(false)
  })

  it('frees the panel when the action settles', () => {
    const busy = run([{ type: 'begin', op: 'test' }], ready)
    const id = busy.kind === 'busy' ? busy.id : -1
    expect(run([{ type: 'settle', id }], busy)).toMatchObject({ kind: 'idle', status: A })
    const scanning = run([{ type: 'scan' }], ready)
    expect(run([{ type: 'settle', id: scanning.kind === 'scanning' ? scanning.id : -1 }], scanning).kind).toBe('idle')
  })

  it('takes the action’s new status as it settles', () => {
    const busy = run([{ type: 'begin', op: 'remove' }], ready)
    const id = busy.kind === 'busy' ? busy.id : -1
    expect(run([{ type: 'commit', id, status: B }], busy)).toMatchObject({ kind: 'idle', status: B })
  })

  it('drops a reply from an action that is not the one running', () => {
    const first = run([{ type: 'begin', op: 'use' }], ready)
    const firstId = first.kind === 'busy' ? first.id : -1
    const second = run([{ type: 'settle', id: firstId }, { type: 'begin', op: 'remove' }], first)
    // The first action replies again (a late finally, a retried call): it is not the second one.
    expect(run([{ type: 'commit', id: firstId, status: B }], second)).toBe(second)
    expect(run([{ type: 'settle', id: firstId }], second)).toBe(second)
    // And with nothing running at all.
    const idle = run([{ type: 'settle', id: firstId }], first)
    expect(run([{ type: 'commit', id: firstId, status: B }, { type: 'settle', id: firstId }], idle)).toBe(idle)
  })

  it('drops a list read that an action’s status has overtaken', () => {
    const requestedAt = panelRev(ready)
    const busy = run([{ type: 'begin', op: 'use' }], ready)
    const id = busy.kind === 'busy' ? busy.id : -1
    const done = run([{ type: 'commit', id, status: B }], busy)
    expect(panelRev(done)).toBeGreaterThan(requestedAt)
    // The read started before the action settled, and lands after.
    expect(run([{ type: 'loaded', status: A, rev: requestedAt }], done)).toBe(done)
    // One started after it lands.
    expect(run([{ type: 'loaded', status: A, rev: panelRev(done) }], done)).toMatchObject({ status: A })
  })

  it('takes a fresh list read while an action runs, and keeps the action', () => {
    const busy = run([{ type: 'begin', op: 'test' }], ready)
    const next = run([{ type: 'loaded', status: B, rev: panelRev(busy) }], busy)
    expect(next).toMatchObject({ kind: 'busy', op: 'test', status: B })
  })

  it('does not let a plain settle move the status or its revision', () => {
    const busy = run([{ type: 'begin', op: 'test' }], ready)
    const id = busy.kind === 'busy' ? busy.id : -1
    expect(panelRev(run([{ type: 'settle', id }], busy))).toBe(panelRev(ready))
  })

  it('lists every move, so none is missing from the table', () => {
    const byMove = (a: readonly string[], b: readonly string[]) => a.join('/').localeCompare(b.join('/'))
    expect([...serverPanelMachine.moves()].sort(byMove)).toEqual(
      [
        ['loading', 'loaded'],
        ['idle', 'loaded'], ['idle', 'begin'], ['idle', 'scan'], ['idle', 'settle'], ['idle', 'commit'],
        ['busy', 'loaded'], ['busy', 'settle'], ['busy', 'commit'],
        ['scanning', 'loaded'], ['scanning', 'settle'],
      ].sort(byMove),
    )
  })
})
