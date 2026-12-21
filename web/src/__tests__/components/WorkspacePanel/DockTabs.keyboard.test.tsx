/**
 * Dock tab keys and the tab menu: ⌘1–⌘9 (Ctrl on Linux) pick a tab of the
 * one strip by position with 9 as the last, ⌃Tab / ⌃⇧Tab step with
 * wrap-around, both only while the dock is open; focus follows only when it
 * was already in the dock. The tab menu's Close Others / Close to the Right
 * act on the strip and confirm before stopping a running shell. No split
 * rows, no split keys.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { renderWithQueryAct } from '@/__tests__/helpers/comp-nz/render'
import { iconStubs } from '@/__tests__/helpers/comp-nz/icons'
import { gitDiffResponse } from '../../git-diff-mock'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { useGitPanelStore } from '@/stores/useGitPanelStore'
import { useTerminalStore, _resetTerminalStoreForTests } from '@/stores/useTerminalStore'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { installVimModeBindings } from '@/lib/keyboard/vim-bindings'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'

const WORKSPACE = '/repo/project'
const filesResponse = { workspace: WORKSPACE, truncated: false, files: [] }
const diffResponse = { workspace: WORKSPACE, is_git_repo: false, diff: '', untracked: [] as string[] }

mock.module('lucide-react', iconStubs)
mock.module('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => false }))
let os: 'linux' | 'macos' = 'linux'
mock.module('@/hooks/use-platform', () => ({
  usePlatform: () => ({ isTauri: false, os, isMacOverlay: false }),
  getPlatform: () => ({ isTauri: false, os, isMacOverlay: false }),
}))
mock.module('@/api/terminal', () => ({
  connectTerminal: mock(() => new Promise(() => {})),
}))

beforeEach(() => {
  _resetKeyboardForTests()
  _resetTerminalStoreForTests()
  useGitPanelStore.setState({ workspaces: {} })
  globalThis.fetch = mock(async (input: unknown) => {
    const url = String(input)
    if (url.includes('/workspace/files/list')) return new Response(JSON.stringify(filesResponse))
    if (url.includes('/workspace/git-diff')) return gitDiffResponse(url, diffResponse)
    if (url.includes('/workspace/status')) return new Response(JSON.stringify({ workspace: WORKSPACE }))
    return new Response(null, { status: 404 })
  }) as typeof fetch
})
afterEach(cleanup)

/**
 * By default Git and three terminals in the one strip, views first:
 * [Git, Terminal 1, Terminal 2, Terminal 3], Git active.
 */
async function renderDock({ open = true, exited = false, terminals = 3, git = true, onRequestClose = undefined as (() => void) | undefined } = {}) {
  for (let i = 0; i < terminals; i++) useTerminalStore.getState().open({ workspace: WORKSPACE }, WORKSPACE)
  if (exited) {
    useTerminalStore.setState((state) => ({
      sessions: Object.fromEntries(Object.entries(state.sessions).map(([id, meta]) => [id, { ...meta, shellState: { kind: 'exited' as const, reason: 'exit' as const } }])),
    }))
  }
  const { WorkspacePanel } = await import('@/components/WorkspacePanel')
  await renderWithQueryAct(
    <WorkspacePanel
      workspace={WORKSPACE}
      open={open}
      terminalOpenKey={0}
      viewRequest={git ? { view: 'review', key: 1 } : null}
      onRequestClose={onRequestClose}
    />
  )
  if (terminals > 0) await waitFor(() => expect(screen.getByRole('button', { name: `Terminal ${terminals}` })).toBeTruthy())
}

const tab = (name: string) => screen.getByRole('button', { name })
const isActive = (name: string) => tab(name).getAttribute('aria-current') === 'true'
const frame = () => act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(null))) })
/** Click a tab: it becomes active. */
const pick = (name: string) => act(async () => { tab(name).click() })
/** A plain key press on a target (no Ctrl). */
function pressKey(key: string, target: EventTarget, init: KeyboardEventInit = {}) {
  return act(async () => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
    target.dispatchEvent(event)
    return event
  })
}

function press(key: string, mods: { shiftKey?: boolean } = {}, target: EventTarget = document.activeElement ?? document.body) {
  const code = /^[1-9]$/.test(key) ? `Digit${key}` : key
  return act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, code, ctrlKey: true, bubbles: true, cancelable: true, ...mods }))
  })
}

describe('dock tab keys', () => {
  it('Ctrl+N picks the tab at that position of the strip and Ctrl+9 the last', async () => {
    await renderDock()
    expect(isActive('Changes')).toBe(true)
    await press('2')
    expect(isActive('Terminal 1')).toBe(true)
    await press('3')
    expect(isActive('Terminal 2')).toBe(true)
    await press('9')
    expect(isActive('Terminal 3')).toBe(true)
    await press('1')
    expect(isActive('Changes')).toBe(true)
    // Past the last tab: nothing to pick.
    await press('6')
    expect(isActive('Changes')).toBe(true)
  })

  it('Ctrl+9 is the last tab however many there are', async () => {
    await renderDock({ terminals: 9 })
    await press('9')
    expect(isActive('Terminal 9')).toBe(true)
    // Ctrl+8 is still the eighth tab (Git is the first).
    await press('8')
    expect(isActive('Terminal 7')).toBe(true)
  })

  it('does nothing while the dock is closed', async () => {
    await renderDock({ open: false })
    const git = screen.getByRole('button', { name: 'Changes', hidden: true })
    expect(git.getAttribute('aria-current')).toBe('true')
    await press('3')
    await press('Tab')
    expect(git.getAttribute('aria-current')).toBe('true')
  })

  it('Ctrl+Tab and Ctrl+Shift+Tab step through the tabs and wrap', async () => {
    await renderDock()
    await pick('Terminal 1')
    await press('Tab', { shiftKey: true })
    expect(isActive('Changes')).toBe(true)
    await press('Tab', { shiftKey: true })
    expect(isActive('Terminal 3')).toBe(true)
    await press('Tab')
    expect(isActive('Changes')).toBe(true)
    await press('Tab')
    expect(isActive('Terminal 1')).toBe(true)
  })

  // Ctrl+PageUp/PageDown as in browsers on Windows and Linux; the macOS
  // pair (Ctrl+Shift+[ / ] here) is not bound off macOS.
  it('Ctrl+PageUp / PageDown step through the tabs off macOS, Ctrl+Shift+[ / ] do not', async () => {
    await renderDock()
    await pick('Terminal 1')
    const key = (init: KeyboardEventInit) => act(async () => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, bubbles: true, cancelable: true, ...init }))
    })
    await key({ key: '}', code: 'BracketRight', shiftKey: true })
    expect(isActive('Terminal 1')).toBe(true)
    await key({ key: 'PageUp', code: 'PageUp' })
    expect(isActive('Changes')).toBe(true)
    await key({ key: 'PageUp', code: 'PageUp' })
    expect(isActive('Terminal 3')).toBe(true)
    await key({ key: 'PageDown', code: 'PageDown' })
    expect(isActive('Changes')).toBe(true)
  })

  it('⌘⇧[ / ⌘⇧] step through the tabs on macOS, Ctrl+PageUp / PageDown do not', async () => {
    os = 'macos'
    try {
      await renderDock()
      await pick('Terminal 1')
      const key = (init: KeyboardEventInit) => act(async () => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
      })
      await key({ key: '}', code: 'BracketRight', metaKey: true, shiftKey: true })
      expect(isActive('Terminal 2')).toBe(true)
      await key({ key: '{', code: 'BracketLeft', metaKey: true, shiftKey: true })
      expect(isActive('Terminal 1')).toBe(true)
      await key({ key: 'PageUp', code: 'PageUp', ctrlKey: true })
      expect(isActive('Terminal 1')).toBe(true)
    } finally {
      os = 'linux'
    }
  })

  it('steps between tabs with Left and Right, wrapping at both ends', async () => {
    await renderDock()
    const first = tab('Terminal 1')
    act(() => first.focus())
    await pressKey('ArrowRight', first)
    expect(isActive('Terminal 2')).toBe(true)
    expect(document.activeElement).toBe(tab('Terminal 2'))
    await pressKey('ArrowLeft', tab('Terminal 2'))
    expect(isActive('Terminal 1')).toBe(true)
    expect(document.activeElement).toBe(tab('Terminal 1'))
    act(() => tab('Changes').focus())
    await pressKey('ArrowLeft', tab('Changes'))
    expect(isActive('Terminal 3')).toBe(true)
    expect(document.activeElement).toBe(tab('Terminal 3'))
  })

  it('takes h and l as Left and Right in the tab strip while Vim mode is on', async () => {
    await renderDock()
    useDisplayPrefsStore.setState({ vimMode: true })
    const dispose = installVimModeBindings()
    try {
      const first = tab('Terminal 1')
      act(() => first.focus())
      await pressKey('l', first)
      expect(isActive('Terminal 2')).toBe(true)
      expect(document.activeElement).toBe(tab('Terminal 2'))
      await pressKey('h', tab('Terminal 2'))
      expect(isActive('Terminal 1')).toBe(true)
      expect(document.activeElement).toBe(tab('Terminal 1'))
    } finally {
      dispose()
      useDisplayPrefsStore.setState({ vimMode: false })
    }
  })

  /** Install the Vim gate; call the returned cleanup in a finally. */
  function installVim() {
    useDisplayPrefsStore.setState({ vimMode: true })
    const dispose = installVimModeBindings()
    return () => {
      dispose()
      useDisplayPrefsStore.setState({ vimMode: false })
    }
  }

  /** Press a sequence of bare Vim keys on the focused element (or ``target``). */
  async function pressVim(keys: string[], target?: EventTarget) {
    for (const key of keys) {
      const on = target ?? document.activeElement ?? document.body
      await pressKey(key, on, /^[A-Z]$/.test(key) ? { shiftKey: true } : {})
    }
  }

  it('takes gt and gT as the next and previous canvas tab, like the tab step chords', async () => {
    await renderDock()
    const dispose = installVim()
    try {
      // From outside the dock the tab changes and focus stays put.
      const outside = document.createElement('button')
      document.body.appendChild(outside)
      outside.focus()
      await pressVim(['g', 't'])
      expect(isActive('Terminal 1')).toBe(true)
      expect(document.activeElement).toBe(outside)
      await pressVim(['g', 'T'])
      expect(isActive('Changes')).toBe(true)
      outside.remove()
      // From the strip focus moves with the new tab, wrapping both ways.
      act(() => tab('Changes').focus())
      await pressVim(['g', 't'])
      expect(isActive('Terminal 1')).toBe(true)
      expect(document.activeElement).toBe(tab('Terminal 1'))
      await pressVim(['g', 'T'])
      expect(isActive('Changes')).toBe(true)
      expect(document.activeElement).toBe(tab('Changes'))
      await pressVim(['g', 'T'])
      expect(isActive('Terminal 3')).toBe(true)
      expect(document.activeElement).toBe(tab('Terminal 3'))
      await pressVim(['g', 't'])
      expect(isActive('Changes')).toBe(true)
    } finally {
      dispose()
    }
  })

  it('does nothing for gt or gT while the dock is closed or with one tab', async () => {
    await renderDock({ open: false })
    let dispose = installVim()
    try {
      await pressVim(['g', 't'], document.body)
      await pressVim(['g', 'T'], document.body)
      expect(screen.getByRole('button', { name: 'Changes', hidden: true }).getAttribute('aria-current')).toBe('true')
    } finally {
      dispose()
    }
    cleanup()
    await renderDock({ terminals: 0 })
    dispose = installVim()
    try {
      const only = tab('Changes')
      act(() => only.focus())
      await pressVim(['g', 't'], only)
      await pressVim(['g', 'T'], only)
      expect(isActive('Changes')).toBe(true)
      expect(document.activeElement).toBe(only)
    } finally {
      dispose()
    }
  })

  // Each digit key calls the dock tab shortcut action: 1–8 pick that
  // position of the strip, 9 picks the last tab (see DOCK_TAB_SHORTCUTS).
  for (let slot = 1; slot <= 8; slot += 1) {
    it(`opens canvas tab ${slot} with g${slot}, like the dock tab shortcut`, async () => {
      await renderDock({ terminals: 9 })
      const dispose = installVim()
      try {
        await pick('Terminal 9')
        act(() => tab('Terminal 9').focus())
        await pressVim(['g', String(slot)], tab('Terminal 9'))
        const expected = slot === 1 ? 'Changes' : `Terminal ${slot - 1}`
        expect(isActive(expected)).toBe(true)
        expect(document.activeElement).toBe(tab(expected))
      } finally {
        dispose()
      }
    })
  }

  it('opens the last canvas tab with g9, like the dock tab shortcut for 9', async () => {
    await renderDock({ terminals: 9 })
    const dispose = installVim()
    try {
      await pick('Changes')
      act(() => tab('Changes').focus())
      await pressVim(['g', '9'], tab('Changes'))
      expect(isActive('Terminal 9')).toBe(true)
      expect(document.activeElement).toBe(tab('Terminal 9'))
    } finally {
      dispose()
    }
  })

  it('does nothing for a digit past the end of the strip and keeps focus outside the dock', async () => {
    await renderDock({ terminals: 2 })
    const dispose = installVim()
    try {
      const outside = document.createElement('button')
      document.body.appendChild(outside)
      outside.focus()
      await pick('Changes')
      outside.focus()
      await pressVim(['g', '5'], outside)
      expect(isActive('Changes')).toBe(true)
      outside.remove()
      act(() => tab('Changes').focus())
      await pressVim(['g', '2'], tab('Changes'))
      expect(isActive('Terminal 1')).toBe(true)
      expect(document.activeElement).toBe(tab('Terminal 1'))
    } finally {
      dispose()
    }
  })

  it('does nothing for g1–g9 while the dock is closed', async () => {
    await renderDock({ open: false })
    const dispose = installVim()
    try {
      await pressVim(['g', '1'], document.body)
      await pressVim(['g', '9'], document.body)
      expect(screen.getByRole('button', { name: 'Changes', hidden: true }).getAttribute('aria-current')).toBe('true')
    } finally {
      dispose()
    }
  })

  it('goes to the first and last canvas tab with g g and G in the tab strip', async () => {
    await renderDock()
    const dispose = installVim()
    try {
      act(() => tab('Terminal 2').focus())
      await pressVim(['g', 'g'], tab('Terminal 2'))
      expect(isActive('Changes')).toBe(true)
      expect(document.activeElement).toBe(tab('Changes'))
      await pressVim(['G'], tab('Changes'))
      expect(isActive('Terminal 3')).toBe(true)
      expect(document.activeElement).toBe(tab('Terminal 3'))
    } finally {
      dispose()
    }
  })

  it('leaves Home and End native in the tab strip with Vim mode off', async () => {
    await renderDock()
    await pick('Terminal 2')
    const second = tab('Terminal 2')
    act(() => second.focus())
    const home = await pressKey('Home', second)
    expect(home.defaultPrevented).toBe(false)
    expect(isActive('Terminal 2')).toBe(true)
    expect(document.activeElement).toBe(second)
    const end = await pressKey('End', second)
    expect(end.defaultPrevented).toBe(false)
    expect(isActive('Terminal 2')).toBe(true)
    expect(document.activeElement).toBe(second)
  })

  it('keeps g g and G on a one-tab strip', async () => {
    await renderDock({ terminals: 0 })
    const dispose = installVim()
    try {
      const only = tab('Changes')
      act(() => only.focus())
      await pressVim(['g', 'g'], only)
      expect(isActive('Changes')).toBe(true)
      expect(document.activeElement).toBe(only)
      await pressVim(['G'], only)
      expect(isActive('Changes')).toBe(true)
      expect(document.activeElement).toBe(only)
    } finally {
      dispose()
    }
  })

  it('keeps Vim movement keys and digits as typing in a terminal tab rename field', async () => {
    await renderDock({ terminals: 2 })
    await pick('Terminal 1')
    await pressKey('F2', tab('Terminal 1'))
    const field = await screen.findByRole('textbox', { name: 'Terminal name' })
    act(() => field.focus())
    const dispose = installVim()
    try {
      for (const [key, init] of [['g', {}], ['t', {}], ['g', {}], ['2', {}], ['H', { shiftKey: true }], ['L', { shiftKey: true }]] as Array<[string, KeyboardEventInit]>) {
        const event = await pressKey(key, field, init)
        expect([key, event.defaultPrevented]).toEqual([key, false])
      }
      expect(screen.getByRole('button', { name: 'Terminal 2' }).getAttribute('aria-current')).toBeNull()
      expect(document.activeElement).toBe(field)
      expect(field.isConnected).toBe(true)
    } finally {
      dispose()
    }
  })

  it('leaves gt, gT, g1 and g9 as typed keys with Vim mode off', async () => {
    await renderDock({ terminals: 4 })
    await pick('Terminal 3')
    await pressKey('g', tab('Terminal 3'))
    await pressKey('t', tab('Terminal 3'))
    await pressKey('g', tab('Terminal 3'))
    await pressKey('T', tab('Terminal 3'), { shiftKey: true })
    await pressKey('g', tab('Terminal 3'))
    await pressKey('1', tab('Terminal 3'))
    expect(isActive('Terminal 3')).toBe(true)
  })

  it('keeps Left and Right in a terminal tab’s rename field, without switching tabs or committing the name', async () => {
    await renderDock({ terminals: 2 })
    await pick('Terminal 1')
    await pressKey('F2', tab('Terminal 1'))
    const field = await screen.findByRole('textbox', { name: 'Terminal name' })
    act(() => field.focus())
    fireEvent.change(field, { target: { value: 'Renamed' } })
    const otherActive = () => screen.getByRole('button', { name: 'Terminal 2' }).getAttribute('aria-current')
    const right = await pressKey('ArrowRight', field)
    expect(right.defaultPrevented).toBe(false)
    expect(otherActive()).toBeNull()
    expect(document.activeElement).toBe(field)
    expect(field.isConnected).toBe(true)
    const left = await pressKey('ArrowLeft', field)
    expect(left.defaultPrevented).toBe(false)
    expect(otherActive()).toBeNull()
    expect(document.activeElement).toBe(field)
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)[0]?.title).toBe('Terminal 1')
  })

  it('moves focus to the new tab only when focus was in the dock', async () => {
    await renderDock()
    await pick('Terminal 1')
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    outside.focus()
    await press('3')
    await frame()
    expect(isActive('Terminal 2')).toBe(true)
    expect(document.activeElement).toBe(outside)

    act(() => tab('Terminal 2').focus())
    await press('4')
    await frame()
    expect(isActive('Terminal 3')).toBe(true)
    expect(document.activeElement).toBe(tab('Terminal 3'))
    // A tab switch is not keyboard navigation inside the strip: no ring.
    expect(tab('Terminal 3').hasAttribute('data-quiet-focus')).toBe(true)
    outside.remove()
  })
})

describe('dock tab menu', () => {
  it('Close Others keeps only the chosen tab of the strip, and makes it active', async () => {
    await renderDock({ exited: true })
    fireEvent.contextMenu(tab('Terminal 2'))
    await act(async () => { screen.getByRole('menuitem', { name: 'Close others' }).click() })
    expect(screen.queryByRole('button', { name: 'Terminal 1' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Terminal 3' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Changes' })).toBeNull()
    expect(isActive('Terminal 2')).toBe(true)
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(1)
  })

  it('Shift+F10 opens the same menu from the keyboard, with no pane or split rows', async () => {
    await renderDock({ exited: true })
    const last = tab('Terminal 3')
    await act(async () => {
      last.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(screen.getByRole('menu', { name: 'Actions for Terminal 3' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Close' })).toBeTruthy()
    // Terminal 3 is the last tab: nothing to its right.
    expect((screen.getByRole('menuitem', { name: 'Close to the right' }) as HTMLButtonElement).disabled).toBe(true)
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent ?? '')
    expect(labels.filter((label) => /split|\bpane\b/i.test(label))).toEqual([])
  })

  it('Close to the Right asks before stopping running shells', async () => {
    await renderDock()
    await pick('Terminal 3')
    fireEvent.contextMenu(tab('Terminal 1'))
    await act(async () => { screen.getByRole('menuitem', { name: 'Close to the right' }).click() })
    expect(await screen.findByRole('dialog', { name: 'Close 2 terminals?' })).toBeTruthy()
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(3)

    await act(async () => { screen.getByRole('button', { name: 'Close terminals' }).click() })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Terminal 2' })).toBeNull())
    expect(screen.getByRole('button', { name: 'Changes' })).toBeTruthy()
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(1)
    // The active Terminal 3 was among them: the kept tab takes over.
    expect(isActive('Terminal 1')).toBe(true)
  })

  it('Close All empties the strip and says no tab is open', async () => {
    await renderDock({ exited: true })
    await pick('Terminal 3')
    fireEvent.contextMenu(tab('Terminal 3'))
    expect(screen.queryByRole('menuitem', { name: 'Close to the left' })).toBeNull()
    await act(async () => { screen.getByRole('menuitem', { name: 'Close all' }).click() })
    for (const name of ['Changes', 'Terminal 1', 'Terminal 2', 'Terminal 3']) expect(screen.queryByRole('button', { name })).toBeNull()
    expect(screen.getByText('No tab open')).toBeTruthy()
  })

  it('Ctrl+Alt+arrows do nothing: there are no panes to send a tab to', async () => {
    await renderDock({ exited: true })
    await pick('Terminal 2')
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      await act(async () => {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, ctrlKey: true, altKey: true, bubbles: true, cancelable: true }))
      })
    }
    expect(screen.queryAllByRole('group', { name: /^Pane \d/ })).toHaveLength(0)
    expect(document.querySelectorAll('[data-dock-strip]')).toHaveLength(1)
    expect(isActive('Terminal 2')).toBe(true)
  })
})

describe('closing tabs', () => {
  it('goes back to the tab used before, else the right neighbour', async () => {
    await renderDock({ exited: true, git: false })
    await pick('Terminal 1')
    await press('2')
    await press('w')
    expect(screen.queryByRole('button', { name: 'Terminal 2' })).toBeNull()
    // Back to the tab used before (Terminal 1), not on to Terminal 3.
    expect(isActive('Terminal 1')).toBe(true)

    // The × button goes through the dock too, not straight to the store.
    // Terminal 3 was never shown: its right neighbour takes over.
    await act(async () => { tab('Close Terminal 1').click() })
    expect(isActive('Terminal 3')).toBe(true)
  })

  it('says no tab is open once the last tab closes, and Ctrl+W there closes the dock', async () => {
    const onRequestClose = mock(() => {})
    await renderDock({ terminals: 0, onRequestClose })
    await press('w')
    expect(screen.queryByRole('button', { name: 'Changes' })).toBeNull()
    expect(screen.getByText('No tab open')).toBeTruthy()
    expect(onRequestClose).not.toHaveBeenCalled()

    await press('w')
    expect(onRequestClose).toHaveBeenCalledTimes(1)
  })
})
