/**
 * Stepping onto a terminal tab with a strip key (Left/Right or Vim h/l)
 * keeps focus in the strip: the loaded terminal view skips its open-time
 * autofocus, while clicking the tab still opens it focused.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, screen, waitFor } from '@testing-library/react'
import { renderWithQueryAct } from '@/__tests__/helpers/comp-nz/render'
import { iconStubs } from '@/__tests__/helpers/comp-nz/icons'
import { gitDiffResponse } from '../../git-diff-mock'
import { useGitPanelStore } from '@/stores/useGitPanelStore'
import { useTerminalStore, _resetTerminalStoreForTests } from '@/stores/useTerminalStore'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { installVimModeBindings } from '@/lib/keyboard/vim-bindings'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'

const WORKSPACE = '/repo/project'
const filesResponse = { workspace: WORKSPACE, truncated: false, files: [] }
const diffResponse = { workspace: WORKSPACE, is_git_repo: false, diff: '', untracked: [] as string[] }
const seen: Array<{ sessionId: string; autoFocus: boolean | undefined }> = []

mock.module('lucide-react', iconStubs)
mock.module('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => false }))
mock.module('@/hooks/use-platform', () => ({
  usePlatform: () => ({ isTauri: false, os: 'linux', isMacOverlay: false }),
  getPlatform: () => ({ isTauri: false, os: 'linux', isMacOverlay: false }),
}))
mock.module('@/api/terminal', () => ({
  connectTerminal: mock(() => new Promise(() => {})),
}))
mock.module('@/components/Terminal/TerminalView', () => ({
  TerminalView: ({ sessionId, autoFocus }: { sessionId: string; autoFocus?: boolean }) => {
    seen.push({ sessionId, autoFocus })
    return null
  },
}))

let dispose: (() => void) | null = null

beforeEach(() => {
  seen.length = 0
  _resetKeyboardForTests()
  _resetTerminalStoreForTests()
  useGitPanelStore.setState({ workspaces: {} })
  useDisplayPrefsStore.setState({ vimMode: true })
  dispose = installVimModeBindings()
  globalThis.fetch = mock(async (input: unknown) => {
    const url = String(input)
    if (url.includes('/workspace/files/list')) return new Response(JSON.stringify(filesResponse))
    if (url.includes('/workspace/git-diff')) return gitDiffResponse(url, diffResponse)
    if (url.includes('/workspace/status')) return new Response(JSON.stringify({ workspace: WORKSPACE }))
    return new Response(null, { status: 404 })
  }) as typeof fetch
})

afterEach(() => {
  dispose?.()
  dispose = null
  useDisplayPrefsStore.setState({ vimMode: false })
  cleanup()
})

async function renderDock() {
  for (let i = 0; i < 2; i++) useTerminalStore.getState().open({ workspace: WORKSPACE }, WORKSPACE)
  const { WorkspacePanel } = await import('@/components/WorkspacePanel')
  await renderWithQueryAct(
    <WorkspacePanel
      workspace={WORKSPACE}
      open
      terminalOpenKey={0}
      viewRequest={{ view: 'review', key: 1 }}
    />,
  )
  await waitFor(() => expect(screen.getByRole('button', { name: 'Terminal 2' })).toBeTruthy())
}

const tab = (name: string) => screen.getByRole('button', { name })

describe('terminal tab focus after a strip key', () => {
  it('skips the terminal’s autofocus when l steps onto it, but not when the tab is clicked', async () => {
    await renderDock()
    const ids = useTerminalStore.getState().sessionsForContext(WORKSPACE).map((session) => session.id)
    expect(ids).toHaveLength(2)

    // Clicking Terminal 1 opens it focused.
    await act(async () => { tab('Terminal 1').click() })
    await waitFor(() => expect(seen.some((view) => view.sessionId === ids[0] && view.autoFocus !== false)).toBe(true))

    // l on the strip opens Terminal 2 without taking focus into the shell.
    const first = tab('Terminal 1')
    act(() => first.focus())
    await act(async () => {
      first.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }))
    })
    await waitFor(() => expect(tab('Terminal 2').getAttribute('aria-current')).toBe('true'))
    const second = seen.filter((view) => view.sessionId === ids[1])
    expect(second.length).toBeGreaterThan(0)
    expect(second.at(-1)?.autoFocus).toBe(false)

    // Clicking back to Terminal 1 opens it focused again.
    await act(async () => { tab('Terminal 1').click() })
    await waitFor(() => expect(seen.filter((view) => view.sessionId === ids[0]).at(-1)?.autoFocus).not.toBe(false))
  })
})
