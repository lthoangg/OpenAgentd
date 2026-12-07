/**
 * Terminal tabs in WorkspacePanel — multi-instance + persistence.
 *
 * Sessions live in useTerminalStore (module-level), so tabs must:
 *  - open a numbered session per "Open…" → Terminal action,
 *  - focus the existing terminal on terminalOpenKey bumps (VS Code style),
 *  - close the *session* when the tab is closed,
 *  - be re-adopted from the store when the panel remounts (panel close /
 *    reopen must not kill or forget running terminals).
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { gitDiffResponse } from '../git-diff-mock'
import { useDockHost } from './dock-request-host'
import type React from 'react'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useGitPanelStore } from '@/stores/useGitPanelStore'
import { getTerminalRuntime, useTerminalStore, _resetTerminalStoreForTests } from '@/stores/useTerminalStore'

const WORKSPACE = '/repo/project'
const filesResponse = { workspace: WORKSPACE, truncated: false, files: [] }
const diffResponse = { workspace: WORKSPACE, is_git_repo: false, diff: '', untracked: [] as string[] }

const Icon = () => null
mock.module('lucide-react', () => ({
  MoreHorizontal: Icon, SlidersHorizontal: Icon, AlertTriangle: Icon, CheckCircle2: Icon, Info: Icon,
  Globe: Icon, ArrowRight: Icon, MousePointerClick: Icon, RotateCw: Icon, Smartphone: Icon, SquareTerminal: Icon, Send: Icon, Bot: Icon,
  CalendarClock: Icon, Activity: Icon, ListTodo: Icon, MessageCircleQuestion: Icon, Target: Icon, CircleCheck: Icon, Square: Icon, Unlink: Icon, MessageSquarePlus: Icon, FileVideo: Icon, ImageOff: Icon,
  AlertCircle: Icon, ArrowLeft: Icon, CalendarIcon: Icon, Circle: Icon, Clock: Icon, Minus: Icon,
  Pause: Icon, Play: Icon, Terminal: Icon, Trash2: Icon, Zap: Icon,
  ChevronDownIcon: Icon, ChevronLeftIcon: Icon, ChevronRightIcon: Icon,
  Check: Icon, ChevronDown: Icon, ChevronUp: Icon, ChevronLeft: Icon, ChevronRight: Icon,
  ChevronsDownUp: Icon, ChevronsUpDown: Icon,
  Copy: Icon, Download: Icon, ExternalLink: Icon, WrapText: Icon, File: Icon, FileDiff: Icon, FileHeadphone: Icon, FileText: Icon,
  Folder: Icon, FolderOpen: Icon, GitCommitHorizontal: Icon, GitCompare: Icon, Loader2: Icon,
  Maximize2: Icon, Columns2: Icon, Rows2: Icon, Minimize2: Icon, PanelRight: Icon, Plus: Icon,
  Pencil: Icon, RefreshCw: Icon, RotateCcw: Icon, Search: Icon, TerminalSquare: Icon, Eraser: Icon, Undo2: Icon, X: Icon,
}))
mock.module('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => false }))
mock.module('@/hooks/use-platform', () => ({
  usePlatform: () => ({ isTauri: false, os: 'linux', isMacOverlay: false }),
  getPlatform: () => ({ isTauri: false, os: 'linux', isMacOverlay: false }),
}))
mock.module('framer-motion', () => ({
  // The phone's row sheets (ActionSheet → BottomSheet) import it.
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  motion: {
    aside: ({ children, className, 'aria-label': ariaLabel }: { children: React.ReactNode; className?: string; 'aria-label'?: string }) => (
      <aside className={className} aria-label={ariaLabel}>{children}</aside>
    ),
  },
}))
// Keep sessions in 'connecting' (never resolves) — these tests only assert
// tab bookkeeping, not the transport.
mock.module('@/api/terminal', () => ({
  connectTerminal: mock(() => new Promise(() => {})),
}))

beforeEach(() => {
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

async function renderPanel(terminalOpenKey = 0) {
  const { WorkspacePanel } = await import('@/components/WorkspacePanel')
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let result: ReturnType<typeof render>
  await act(async () => {
    result = render(
      <QueryClientProvider client={queryClient}>
        <WorkspacePanel workspace={WORKSPACE} open terminalOpenKey={terminalOpenKey} />
      </QueryClientProvider>,
    )
  })
  return result!
}

describe('WorkspacePanel terminal tabs', () => {
  it('terminalOpenKey bump opens a store-backed session and tab', async () => {
    await renderPanel(1)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close Terminal 1' })).toBeTruthy())
    const termBtn = screen.getByRole('button', { name: 'Terminal 1' })
    expect(termBtn.getAttribute('aria-current')).toBe('true')
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(1)
  })

  it('opens the first terminal in an empty panel, with no empty launcher above it', async () => {
    await renderPanel(1)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close Terminal 1' })).toBeTruthy())
    // One strip: no panes to name.
    expect(screen.queryAllByRole('group', { name: /^Pane \d/ })).toHaveLength(0)
    expect(screen.queryByRole('group', { name: 'Open in canvas' })).toBeNull()
  })

  it('"Open…" → Terminal opens additional numbered sessions in the strip', async () => {
    await renderPanel(1)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close Terminal 1' })).toBeTruthy())
    const pane = screen.getByRole('button', { name: 'Terminal 1' }).closest<HTMLElement>('[data-dock-strip]')!

    await act(async () => {
      within(pane).getByRole('button', { name: 'Open in canvas' }).click()
    })
    await act(async () => {
      screen.getByRole('menuitem', { name: 'Terminal' }).click()
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close Terminal 2' })).toBeTruthy())
    expect(within(pane).getByRole('button', { name: 'Terminal 2' })).toBeTruthy()
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(2)
  })

  it('closing a terminal tab closes its session', async () => {
    await renderPanel(1)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close Terminal 1' })).toBeTruthy())

    await act(async () => {
      screen.getByRole('button', { name: 'Close Terminal 1' }).click()
    })
    expect(screen.queryByRole('button', { name: 'Close Terminal 1' })).toBeNull()
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(0)
  })

  const pressCtrlW = () => act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', ctrlKey: true, bubbles: true, cancelable: true }))
  })

  it('asks before Ctrl+W stops a live shell', async () => {
    await renderPanel(1)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close Terminal 1' })).toBeTruthy())

    await pressCtrlW()
    expect(await screen.findByRole('dialog', { name: 'Close terminal?' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close Terminal 1' })).toBeTruthy()

    await act(async () => { screen.getByRole('button', { name: 'Cancel' }).click() })
    // Let the dialog's exit animation finish (same wait as UpdateCard's tests).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)) })
    expect(screen.queryByRole('dialog', { name: 'Close terminal?' })).toBeNull()
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(1)

    await pressCtrlW()
    await act(async () => { (await screen.findByRole('button', { name: 'Close terminal' })).click() })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close Terminal 1' })).toBeNull())
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(0)
  })

  it('closes an exited terminal on Ctrl+W without asking', async () => {
    await renderPanel(1)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close Terminal 1' })).toBeTruthy())
    const [session] = useTerminalStore.getState().sessionsForContext(WORKSPACE)
    act(() => {
      useTerminalStore.setState((state) => ({ sessions: { ...state.sessions, [session.id]: { ...state.sessions[session.id], shellState: { kind: 'exited', reason: 'exit' } } } }))
    })

    await pressCtrlW()
    expect(screen.queryByRole('dialog', { name: 'Close terminal?' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Close Terminal 1' })).toBeNull()
  })

  it('asks before the close button stops a running command', async () => {
    await renderPanel(1)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close Terminal 1' })).toBeTruthy())
    const [session] = useTerminalStore.getState().sessionsForContext(WORKSPACE)
    act(() => {
      useTerminalStore.setState((state) => ({
        sessions: { ...state.sessions, [session.id]: { ...state.sessions[session.id], shellState: { kind: 'connected' }, busy: true } },
      }))
    })

    await act(async () => { screen.getByRole('button', { name: 'Close Terminal 1' }).click() })
    expect(await screen.findByRole('dialog', { name: 'Close terminal?' })).toBeTruthy()
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(1)

    await act(async () => { screen.getByRole('button', { name: 'Close terminal' }).click() })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close Terminal 1' })).toBeNull())
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(0)
  })

  it('remount re-adopts live sessions from the store as tabs', async () => {
    // Session opened before the panel mounts (e.g. panel was closed and
    // reopened) — the tab must reappear and the session must survive.
    useTerminalStore.getState().open({ workspace: WORKSPACE }, WORKSPACE)
    const view = await renderPanel(0)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close Terminal 1' })).toBeTruthy())

    view.unmount()
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(1)

    await renderPanel(0)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close Terminal 1' })).toBeTruthy())
  })

  it('closing a terminal tab and reopening panel keeps terminal closed', async () => {
    const { WorkspacePanel } = await import('@/components/WorkspacePanel')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    // The shell keeps the request across the panel unmounting; open terminal asks for one.
    function Host({ mounted }: { mounted: boolean }) {
      const host = useDockHost([{ slot: 'terminalOpen', type: 'post', payload: {} }])
      return (
        <QueryClientProvider client={queryClient}>
          {mounted && (
            <WorkspacePanel
              workspace={WORKSPACE}
              open
              terminalOpenKey={host.panelProps.terminalOpenKey}
              onRequestHandled={host.panelProps.onRequestHandled}
            />
          )}
        </QueryClientProvider>
      )
    }
    let view!: ReturnType<typeof render>
    await act(async () => { view = render(<Host mounted />) })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close Terminal 1' })).toBeTruthy())

    // Close the terminal tab
    await act(async () => {
      screen.getByRole('button', { name: 'Close Terminal 1' }).click()
    })
    expect(screen.queryByRole('button', { name: 'Close Terminal 1' })).toBeNull()
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(0)

    // Close panel (unmount)
    await act(async () => { view.rerender(<Host mounted={false} />) })

    // Reopen panel (the shell holds the request as delivered)
    await act(async () => { view.rerender(<Host mounted />) })

    // Terminal tab should NOT reopen
    expect(screen.queryByRole('button', { name: /Close Terminal/ })).toBeNull()
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(0)
  })

  it('sessions from other contexts are not adopted', async () => {
    useTerminalStore.getState().open({ workspace: '/workspace/project' }, 'workspace:/workspace/project')
    await renderPanel(0)
    expect(screen.queryByRole('button', { name: /Close Terminal/ })).toBeNull()
  })
})

/** Run in terminal: a shell code block's command reaches a shell at its prompt. */
describe('WorkspacePanel run in terminal', () => {
  /**
   * A shell the server holds: connected, with a socket that records what it
   * is sent. ``busy`` is what the server reports; ``undefined`` is a server
   * that reports nothing (Windows).
   */
  async function connectShell(busy: boolean | undefined) {
    const id = useTerminalStore.getState().open({ workspace: WORKSPACE }, WORKSPACE)
    const rt = getTerminalRuntime(id)!
    const input: string[] = []
    // The store builds the terminal itself (a lazy chunk): stand in for its
    // paste, which reaches the shell the way typing does.
    await waitFor(() => expect(rt.handle).not.toBeNull())
    rt.handle!.term.paste = (text: string) => useTerminalStore.getState().sendInput(id, text)
    rt.socket = { protocol: 2, sendInput: (data: string) => { input.push(data) }, sendResize: () => {}, close: () => {} } as unknown as typeof rt.socket
    rt.busySupported = busy !== undefined
    useTerminalStore.setState((state) => ({
      sessions: { ...state.sessions, [id]: { ...state.sessions[id], shellState: { kind: 'connected' }, busy: busy === true } },
    }))
    return { id, input }
  }

  async function renderRun(command: string) {
    const { WorkspacePanel } = await import('@/components/WorkspacePanel')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let result: ReturnType<typeof render>
    await act(async () => {
      result = render(
        <QueryClientProvider client={queryClient}>
          <WorkspacePanel workspace={WORKSPACE} open terminalRunRequest={{ command, key: 1 }} />
        </QueryClientProvider>,
      )
    })
    return result!
  }

  const isFront = (title: string) => screen.getByRole('button', { name: title }).getAttribute('aria-current') === 'true'
  const shells = () => useTerminalStore.getState().sessionsForContext(WORKSPACE)

  it('runs in the last idle terminal and brings its tab to the front', async () => {
    const first = await connectShell(false)
    const second = await connectShell(false)
    const busy = await connectShell(true)

    await renderRun('echo hi')

    await waitFor(() => expect(isFront('Terminal 2')).toBe(true))
    expect(second.input).toEqual(['echo hi', '\r'])
    expect(first.input).toEqual([])
    expect(busy.input).toEqual([])
    expect(shells()).toHaveLength(3)
  })

  it('opens a terminal when the workspace has none', async () => {
    await renderRun('echo hi')

    await waitFor(() => expect(isFront('Terminal 1')).toBe(true))
    expect(shells()).toHaveLength(1)
  })

  it('never types into a busy terminal: a new one takes the command', async () => {
    const devServer = await connectShell(true)

    await renderRun('bun test')

    await waitFor(() => expect(isFront('Terminal 2')).toBe(true))
    expect(devServer.input).toEqual([])
    expect(shells()).toHaveLength(2)
  })

  it('treats a shell whose server cannot say it is idle (Windows) as busy', async () => {
    const unknown = await connectShell(undefined)

    await renderRun('dir')

    await waitFor(() => expect(isFront('Terminal 2')).toBe(true))
    expect(unknown.input).toEqual([])
  })

  it('runs each request once, even when the panel is closed and reopened', async () => {
    const shell = await connectShell(false)
    const { WorkspacePanel } = await import('@/components/WorkspacePanel')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let host!: ReturnType<typeof useDockHost>
    function Host({ mounted }: { mounted: boolean }) {
      host = useDockHost([{ slot: 'terminalRun', type: 'post', payload: { command: 'echo hi' } }])
      return (
        <QueryClientProvider client={queryClient}>
          {mounted && (
            <WorkspacePanel
              workspace={WORKSPACE}
              open
              terminalRunRequest={host.panelProps.terminalRunRequest}
              onRequestHandled={host.panelProps.onRequestHandled}
            />
          )}
        </QueryClientProvider>
      )
    }

    let view!: ReturnType<typeof render>
    await act(async () => { view = render(<Host mounted />) })
    await waitFor(() => expect(shell.input).toEqual(['echo hi', '\r']))
    await act(async () => { view.rerender(<Host mounted={false} />) })
    await act(async () => { view.rerender(<Host mounted />) })
    expect(shell.input).toEqual(['echo hi', '\r'])

    // A new request is a new key, and runs.
    await act(async () => { host.post({ slot: 'terminalRun', type: 'post', payload: { command: 'echo hi' } }) })
    await waitFor(() => expect(shell.input).toEqual(['echo hi', '\r', 'echo hi', '\r']))
  })
})
