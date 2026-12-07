/**
 * The Review panel's row action surfaces: the discard confirmation is a
 * confirm dialog (title "Discard changes?", Cancel first, the destructive
 * action never the default, no ×), and the phone's file sheet marks the row
 * that opens that dialog with "…", as the desktop menu does.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { DockActionMenus, type DockActionMenusProps } from '@/components/WorkspacePanel/DockActionMenus'
import type { ChangedFileInfo } from '@/components/WorkspacePanel/diff-helpers'
import { NO_GIT_ACTION } from '@/components/WorkspacePanel/git-actions-state'

afterEach(cleanup)

const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-action-sheet-item]'))

const file: ChangedFileInfo = { path: 'src/app.ts', status: 'M', additions: 1, deletions: 1 } as ChangedFileInfo

function renderMenus(overrides: Partial<DockActionMenusProps> = {}) {
  const noop = () => {}
  const props: DockActionMenusProps = {
    workspace: '/Users/me/repo/',
    actions: NO_GIT_ACTION,
    send: noop,
    isLatestCommit: false,
    gitActionPending: false,
    hasWorkingDiff: () => true,
    onOpenFile: noop,
    onOpenDiffTab: noop,
    onOpenCommitTab: noop,
    onCommitAction: noop,
    onConfirmDiscard: noop,
    ...overrides,
  }
  return render(<DockActionMenus {...props} />)
}

describe('discard confirmation', () => {
  it('is "Discard changes?" with Cancel then the danger action, and no ×', () => {
    renderMenus({ actions: { kind: 'confirmDiscard', file } })
    const dialog = screen.getByRole('dialog', { name: 'Discard changes?' })

    expect(dialog.querySelector('[data-close-button]')).toBeNull()
    const buttons = within(dialog).getAllByRole('button').map((button) => button.textContent)
    expect(buttons).toEqual(['Cancel', 'Discard changes'])
    expect(within(dialog).getByRole('button', { name: 'Discard changes' }).getAttribute('data-variant')).toBe('danger')
    expect(dialog.textContent).toContain('src/app.ts')
  })

  it('never makes the destructive action the default: Cancel takes focus', async () => {
    renderMenus({ actions: { kind: 'confirmDiscard', file } })
    const dialog = screen.getByRole('dialog', { name: 'Discard changes?' })
    // Focus lands on the next frame.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Cancel'))
    expect(dialog.contains(document.activeElement)).toBe(true)
  })

  it('Cancel dismisses without discarding; the action confirms', () => {
    const send = mock((..._args: unknown[]) => {})
    const onConfirmDiscard = mock(() => {})
    renderMenus({ actions: { kind: 'confirmDiscard', file }, send, onConfirmDiscard })

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(send).toHaveBeenCalledWith({ type: 'close' })
    expect(onConfirmDiscard).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(onConfirmDiscard).toHaveBeenCalledTimes(1)
  })

  it('holds both buttons while the discard runs, and closes once it is done', async () => {
    let finish = () => {}
    const onConfirmDiscard = mock(() => new Promise<void>((resolve) => { finish = resolve }))
    const send = mock((..._args: unknown[]) => {})
    renderMenus({ actions: { kind: 'confirmDiscard', file }, onConfirmDiscard, send })

    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true))
    expect((screen.getByRole('button', { name: 'Discard changes' }) as HTMLButtonElement).disabled).toBe(true)
    expect(send).not.toHaveBeenCalled()

    finish()
    await waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'close' }))
  })
})

describe('file actions', () => {
  it('mark Discard changes… with the ellipsis on the phone sheet, as on the desktop menu: it opens the dialog', () => {
    const send = mock((..._args: unknown[]) => {})
    const first = renderMenus({ actions: { kind: 'fileMenu', file: file, at: null }, send })
    const sheet = screen.getByRole('dialog')
    fireEvent.click(within(sheet).getByRole('button', { name: 'Discard changes…' }))
    expect(send).toHaveBeenCalledWith({ type: 'askDiscard', file })
    first.unmount()

    renderMenus({ actions: { kind: 'fileMenu', file, at: { x: 10, y: 10 } } })
    expect(screen.getByRole('menuitem', { name: 'Discard changes…' })).toBeTruthy()
  })

  it('is the app\'s action sheet on a phone: the path as its title, no ×, Discard last in red', () => {
    const send = mock((..._args: unknown[]) => {})
    const onOpenFile = mock((..._args: unknown[]) => {})
    renderMenus({ actions: { kind: 'fileMenu', file: file, at: null }, send, onOpenFile })
    const sheet = screen.getByRole('dialog', { name: 'src/app.ts' })
    expect(sheet.querySelector('[data-action-sheet]')).toBeTruthy()
    expect(sheet.querySelector('[data-close-button]')).toBeNull()
    expect(rows().map((row) => row.textContent)).toEqual(['Open diff in tab', 'Open file', 'Copy path', 'Copy relative path', 'Discard changes…'])
    expect(rows().at(-1)!.className).toContain('text-(--color-error)')
    fireEvent.click(rows()[1]!)
    expect(send).toHaveBeenCalledWith({ type: 'close' })
    expect(onOpenFile).toHaveBeenCalledWith('src/app.ts')
  })

  it('leaves out Open file for a deleted file and Open diff when there is no working diff', () => {
    renderMenus({ actions: { kind: 'fileMenu', file: { ...file, status: 'D' }, at: null }, hasWorkingDiff: () => false })
    expect(rows().map((row) => row.textContent)).toEqual(['Copy path', 'Copy relative path', 'Discard changes…'])
  })

  describe('copying the path', () => {
    const writes: string[] = []
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    const stubClipboard = () => {
      writes.length = 0
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: (text: string) => { writes.push(text); return Promise.resolve() } },
      })
    }
    afterEach(() => {
      if (original) Object.defineProperty(navigator, 'clipboard', original)
      else Reflect.deleteProperty(navigator, 'clipboard')
    })

    it('copies the absolute path and the relative one from the right-click menu', () => {
      stubClipboard()
      const send = mock((..._args: unknown[]) => {})
      renderMenus({ actions: { kind: 'fileMenu', file, at: { x: 10, y: 10 } }, send })
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy relative path' }))
      expect(writes).toEqual(['/Users/me/repo/src/app.ts', 'src/app.ts'])
      expect(send).toHaveBeenCalledWith({ type: 'close' })
    })

    it('copies the same two from the phone sheet', () => {
      stubClipboard()
      renderMenus({ actions: { kind: 'fileMenu', file: file, at: null } })
      fireEvent.click(rows().find((row) => row.textContent === 'Copy path')!)
      expect(writes).toEqual(['/Users/me/repo/src/app.ts'])
      cleanup()
      renderMenus({ actions: { kind: 'fileMenu', file: file, at: null } })
      fireEvent.click(rows().find((row) => row.textContent === 'Copy relative path')!)
      expect(writes).toEqual(['/Users/me/repo/src/app.ts', 'src/app.ts'])
    })
  })
})

describe('commit actions', () => {
  const commit = { sha: 'abcdef1234567890', shortSha: 'abcdef1', subject: 'Fix the parser' }

  it('names a commit by its subject and short SHA on a phone, with Undo last only on the latest commit', () => {
    const onOpenCommitTab = mock((..._args: unknown[]) => {})
    const first = renderMenus({ actions: { kind: 'commitMenu', commit, at: null }, isLatestCommit: true, onOpenCommitTab })
    const sheet = screen.getByRole('dialog', { name: 'Fix the parser' })
    expect(within(sheet).getByText('abcdef1')).toBeTruthy()
    expect(rows().map((row) => row.textContent)).toEqual([
      'Open in tab', 'Copy commit ID', 'Copy message', 'Revert commit…', 'Undo commit…',
    ])
    fireEvent.click(rows()[0]!)
    expect(onOpenCommitTab).toHaveBeenCalledWith('abcdef1234567890')
    first.unmount()
    renderMenus({ actions: { kind: 'commitMenu', commit, at: null }, isLatestCommit: false })
    expect(rows().map((row) => row.textContent)).not.toContain('Undo commit…')
  })

  it('offers the same five on right-click, one ID to copy, the destructive one last', () => {
    const writes: string[] = []
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { writes.push(text) } } })
    try {
      const view = renderMenus({ actions: { kind: 'commitMenu', commit, at: { x: 10, y: 10 } }, isLatestCommit: true })
      expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
        'Open in tab', 'Copy commit ID', 'Copy message', 'Revert commit…', 'Undo commit…',
      ])
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy commit ID' }))
      view.unmount()
      renderMenus({ actions: { kind: 'commitMenu', commit, at: { x: 10, y: 10 } }, isLatestCommit: false })
      expect(screen.queryByRole('menuitem', { name: 'Undo commit…' })).toBeNull()
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy message' }))
      // The full ID: it works everywhere a short one does.
      expect(writes).toEqual(['abcdef1234567890', 'Fix the parser'])
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('a commit row closes its menu and asks first; the confirmation runs that action', () => {
    const send = mock((..._args: unknown[]) => {})
    const first = renderMenus({ actions: { kind: 'commitMenu', commit, at: { x: 10, y: 10 } }, isLatestCommit: true, send })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Revert commit…' }))
    expect(send.mock.calls.map(([event]) => event)).toEqual([
      { type: 'close' },
      { type: 'askCommit', action: { kind: 'revert', sha: 'abcdef1234567890', shortSha: 'abcdef1' } },
    ])
    first.unmount()

    const onCommitAction = mock((..._args: unknown[]) => {})
    renderMenus({ actions: { kind: 'confirmCommit', action: { kind: 'undo' } }, onCommitAction })
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Undo the last commit?' })).getByRole('button', { name: 'Undo commit' }))
    expect(onCommitAction).toHaveBeenCalledWith({ kind: 'undo' })
  })

  it('keeps the phone sheet up while a commit action runs, and says so on its rows', () => {
    const send = mock((..._args: unknown[]) => {})
    renderMenus({ actions: { kind: 'commitMenu', commit, at: null }, isLatestCommit: true, gitActionPending: true, send })
    expect(rows().map((row) => row.textContent)).toContain('Reverting…')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(send).not.toHaveBeenCalledWith({ type: 'close' })
  })
})
