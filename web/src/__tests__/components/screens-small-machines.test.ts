/**
 * Table tests for the small request machines of Settings, the Computers
 * screen and the sidebar: every move a state does not list is refused, and
 * the one rule each keeps.
 */
import { describe, expect, it } from 'bun:test'
import { IllegalTransition, type Machine } from '@/utils/machine'
import { qrScanMachine, SCAN_IDLE } from '@/components/phone/qr-scan-state'
import { renameMachine, VIEWING, draftOf } from '@/components/computers/rename-state'
import { PASTE_CLOSED, pasteAddressMachine } from '@/components/settings/paste-address-state'
import { AUTOSTART_READING, autostartMachine, autostartValue } from '@/components/settings/autostart-state'
import { folderBrowserMachine, FOLDERS_UNREAD } from '@/components/settings/pages/folder-browser-state'
import { searchTestMachine, TEST_IDLE } from '@/components/settings/pages/web-search/search-test-state'
import { openWorkspaceMachine, pendingRead, workspaceDialogClosed } from '@/components/Sidebar/open-workspace-state'
import { DRAFT_IDLE, draftSaveMachine } from '@/components/settings/draft-save-state'
import { groupFormMachine, NO_GROUP_FORM } from '@/components/settings/group-form-state'
import { HANDOVER_IDLE, handoverMachine } from '@/components/account/handover-state'
import type { WorkspaceBrowserState } from '@/components/Sidebar/browser'
import type { WebSearchTestResult } from '@/api/client'

function rejectsUnlisted<S extends { kind: string }, E extends { type: string }>(machine: Machine<S, E>, states: NoInfer<S>[], events: NoInfer<E>[]) {
  const listed = new Set(machine.moves().map(([s, e]) => `${s}/${e}`))
  for (const state of states) {
    for (const event of events) {
      if (listed.has(`${state.kind}/${event.type}`)) continue
      expect(() => machine.transition(state, event)).toThrow(IllegalTransition)
    }
  }
}

const listing = (path: string): WorkspaceBrowserState => ({ path, parent: '/', directories: [] }) as unknown as WorkspaceBrowserState

describe('qr scan', () => {
  it('refuses a second scan while the camera is up, and takes a join failure after it closed', () => {
    rejectsUnlisted(qrScanMachine, [SCAN_IDLE, { kind: 'scanning' }, { kind: 'failed', error: 'x', detail: null }], [
      { type: 'scan' }, { type: 'closed' }, { type: 'failed', error: 'x' }, { type: 'clear' },
    ])
    expect(qrScanMachine.can({ kind: 'scanning' }, { type: 'scan' })).toBe(false)
    const closed = qrScanMachine.transition({ kind: 'scanning' }, { type: 'closed' })
    expect(qrScanMachine.transition(closed, { type: 'failed', error: 'join', detail: 'shell' })).toEqual({ kind: 'failed', error: 'join', detail: 'shell' })
  })
})

describe('computer rename', () => {
  it('keeps the typed name on a failure, and drops an answer after the dialog closed', () => {
    rejectsUnlisted(renameMachine, [VIEWING, { kind: 'editing', draft: 'a', error: null }, { kind: 'saving', draft: 'a' }], [
      { type: 'edit', name: 'a' }, { type: 'type', draft: 'b' }, { type: 'save' }, { type: 'saved' }, { type: 'save_failed', error: 'x' }, { type: 'cancel' },
    ])
    const saving = renameMachine.transition({ kind: 'editing', draft: 'Work', error: null }, { type: 'save' })
    expect(renameMachine.transition(saving, { type: 'save_failed', error: 'offline' })).toEqual({ kind: 'editing', draft: 'Work', error: 'offline' })
    const closed = renameMachine.transition(saving, { type: 'cancel' })
    expect(renameMachine.transition(closed, { type: 'save_failed', error: 'late' })).toBe(closed)
    expect(draftOf(closed)).toBeNull()
  })
})

describe('paste address', () => {
  it('sends once and keeps the field with why on a failure', () => {
    rejectsUnlisted(pasteAddressMachine, [PASTE_CLOSED, { kind: 'pasting', error: null }, { kind: 'delivering' }], [
      { type: 'open' }, { type: 'submit' }, { type: 'delivered' }, { type: 'failed', error: 'x' },
    ])
    expect(pasteAddressMachine.can({ kind: 'delivering' }, { type: 'submit' })).toBe(false)
    expect(pasteAddressMachine.transition({ kind: 'delivering' }, { type: 'failed', error: 'bad' })).toEqual({ kind: 'pasting', error: 'bad' })
  })
})

describe('autostart', () => {
  it('shows the wanted value while it saves, and the one before when the system refuses', () => {
    rejectsUnlisted(autostartMachine, [AUTOSTART_READING, { kind: 'unsupported' }, { kind: 'shown', on: false, error: null }, { kind: 'saving', want: true, previous: false }], [
      { type: 'read', value: true }, { type: 'change', want: true }, { type: 'saved', on: true }, { type: 'failed', error: 'x' },
    ])
    expect(autostartValue(AUTOSTART_READING)).toBeUndefined()
    expect(autostartValue(autostartMachine.transition(AUTOSTART_READING, { type: 'read', value: null }))).toBeNull()
    const saving = autostartMachine.transition({ kind: 'shown', on: false, error: null }, { type: 'change', want: true })
    expect(autostartValue(saving)).toBe(true)
    expect(autostartMachine.transition(saving, { type: 'failed', error: 'no' })).toEqual({ kind: 'shown', on: false, error: 'no' })
  })
})

describe('folder browser', () => {
  it('keeps the folder shown while it reads, and drops an earlier click', () => {
    rejectsUnlisted(folderBrowserMachine, [FOLDERS_UNREAD, { kind: 'loading', n: 1, listing: null }], [
      { type: 'open' }, { type: 'browse' }, { type: 'listed', n: 1, listing: listing('/a') }, { type: 'failed', n: 1, error: 'x' },
    ])
    const first = folderBrowserMachine.transition(FOLDERS_UNREAD, { type: 'open' })
    const shown = folderBrowserMachine.transition(first, { type: 'listed', n: first.n, listing: listing('/a') })
    const twice = folderBrowserMachine.transition(folderBrowserMachine.transition(shown, { type: 'browse' }), { type: 'browse' })
    expect(twice.listing?.path).toBe('/a')
    expect(folderBrowserMachine.transition(twice, { type: 'listed', n: twice.n - 1, listing: listing('/b') })).toBe(twice)
    // A new open starts at the server's starting folder.
    expect(folderBrowserMachine.transition(shown, { type: 'open' }).listing).toBeNull()
  })
})

describe('search test', () => {
  it('runs one test at a time and keeps its outcome until a change', () => {
    const result = { ok: true, count: 3, latency_ms: 10, results: [] } as unknown as WebSearchTestResult
    rejectsUnlisted(searchTestMachine, [TEST_IDLE, { kind: 'running' }, { kind: 'done', result }], [
      { type: 'run' }, { type: 'finished', result }, { type: 'reset' },
    ])
    expect(searchTestMachine.can({ kind: 'running' }, { type: 'run' })).toBe(false)
    expect(searchTestMachine.transition({ kind: 'done', result }, { type: 'reset' })).toEqual(TEST_IDLE)
  })
})

describe('open workspace', () => {
  it('is closed, choosing or trusting', () => {
    rejectsUnlisted(openWorkspaceMachine, [workspaceDialogClosed('native')], [{ type: 'back' }, { type: 'opened' }, { type: 'browse' }])
  })

  it('opens a folder only from the trust question, and Back returns to the choice', () => {
    const closed = workspaceDialogClosed('native')
    const picking = openWorkspaceMachine.transition(closed, { type: 'open_native' })
    expect(openWorkspaceMachine.can(picking, { type: 'opened' })).toBe(false)
    const trusting = openWorkspaceMachine.transition(openWorkspaceMachine.transition(picking, { type: 'picked', path: '/w' }), { type: 'trust', workspace: '/w' })
    expect(openWorkspaceMachine.transition(trusting, { type: 'back' })).toMatchObject({ kind: 'choosing', selected: '/w', loading: false })
    expect(openWorkspaceMachine.transition(trusting, { type: 'opened' }).kind).toBe('closed')
  })

  it('reads the server folders once, and starts the next open where the last one was', () => {
    const browsing = openWorkspaceMachine.transition(workspaceDialogClosed('browser'), { type: 'open_browser' })
    const n = pendingRead(browsing)
    expect(n).toBe(1)
    const shown = openWorkspaceMachine.transition(browsing, { type: 'listed', n: n!, listing: listing('/home') })
    const reopened = openWorkspaceMachine.transition(openWorkspaceMachine.transition(shown, { type: 'close' }), { type: 'open_browser' })
    expect(pendingRead(reopened)).toBeNull()
    expect(reopened.listing?.path).toBe('/home')
    // An earlier click's answer is dropped.
    const clicked = openWorkspaceMachine.transition(openWorkspaceMachine.transition(reopened, { type: 'browse' }), { type: 'browse' })
    expect(openWorkspaceMachine.transition(clicked, { type: 'listed', n: clicked.n - 1, listing: listing('/old') })).toBe(clicked)
  })
})

describe('settings draft save', () => {
  it('saves one at a time, and comes back to idle either way', () => {
    rejectsUnlisted(draftSaveMachine, [DRAFT_IDLE, { kind: 'saving' }], [{ type: 'save' }, { type: 'saved' }, { type: 'failed' }])
    expect(draftSaveMachine.can({ kind: 'saving' }, { type: 'save' })).toBe(false)
  })
})

describe('group form', () => {
  it('opens one form at a time, and a save closes only the form it came from', () => {
    rejectsUnlisted(groupFormMachine, [NO_GROUP_FORM, { kind: 'editing', id: 'a' }, { kind: 'creating' }], [
      { type: 'edit', id: 'a' }, { type: 'create' }, { type: 'cancel' }, { type: 'saved', id: 'a' },
    ])
    const editingB = groupFormMachine.transition({ kind: 'editing', id: 'a' }, { type: 'edit', id: 'b' })
    expect(groupFormMachine.transition(editingB, { type: 'saved', id: 'a' })).toBe(editingB)
    expect(groupFormMachine.transition(editingB, { type: 'saved', id: 'b' })).toEqual(NO_GROUP_FORM)
    expect(groupFormMachine.transition({ kind: 'creating' }, { type: 'saved', id: null })).toEqual(NO_GROUP_FORM)
  })
})

describe('approver handover', () => {
  it('hands over once at a time, and closing forgets a failure', () => {
    rejectsUnlisted(handoverMachine, [HANDOVER_IDLE, { kind: 'promoting' }, { kind: 'failed', error: 'x' }], [
      { type: 'promote' }, { type: 'promoted' }, { type: 'failed', error: 'x' }, { type: 'close' },
    ])
    expect(handoverMachine.can({ kind: 'promoting' }, { type: 'close' })).toBe(false)
    expect(handoverMachine.transition({ kind: 'failed', error: 'x' }, { type: 'close' })).toEqual(HANDOVER_IDLE)
  })
})
