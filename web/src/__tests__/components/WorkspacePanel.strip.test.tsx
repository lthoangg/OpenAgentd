/**
 * The Review panel is one tab strip: no panes, no split handles, no split
 * requests; Maximize grows the whole panel; a terminal is a tab like any
 * other; a file opened from a list is an italic preview tab until it is
 * kept; a strip too narrow for its tabs lists them all. (Dragging tabs
 * along the strip: ``DockTabs.reorder.test.tsx``; keys:
 * ``DockTabs.keyboard.test.tsx``.)
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { gitDiffResponse } from '../git-diff-mock'
import type React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useGitPanelStore } from '@/stores/useGitPanelStore'
import { useTerminalStore, _resetTerminalStoreForTests } from '@/stores/useTerminalStore'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import type { WorkspaceFileInfo } from '@/api/types'
import type { DockViewRequest } from '@/components/WorkspacePanel/dock-tabs'

const WORKSPACE = '/repo/project'
const main: WorkspaceFileInfo = { path: 'main.ts', name: 'main.ts', size: 24, mtime: 1, mime: 'text/plain' }
const other: WorkspaceFileInfo = { path: 'other.ts', name: 'other.ts', size: 12, mtime: 1, mime: 'text/plain' }
const filesResponse = { workspace: WORKSPACE, truncated: false, files: [main, other] }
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
mock.module('@/api/terminal', () => ({
  connectTerminal: mock(() => new Promise(() => {})),
}))

beforeEach(() => {
  _resetKeyboardForTests()
  _resetTerminalStoreForTests()
  useGitPanelStore.setState({ workspaces: {} })
  useLayoutStore.setState({ dockMaximized: false })
  globalThis.fetch = mock(async (input: unknown) => {
    const url = String(input)
    if (url.includes('/workspace/files/list')) return new Response(JSON.stringify(filesResponse))
    if (url.includes('/workspace/files/read')) return new Response('const x = 1')
    if (url.includes('/workspace/git-diff')) return gitDiffResponse(url, diffResponse)
    if (url.includes('/workspace/status')) return new Response(JSON.stringify({ workspace: WORKSPACE }))
    return new Response(null, { status: 404 })
  }) as typeof fetch
})
afterEach(cleanup)

interface PanelProps {
  viewRequest?: DockViewRequest | null
  terminalOpenKey?: number
  selectedFilePath?: string
  selectedFileOpenKey?: number
  onRequestClose?: () => void
}

async function renderPanel(initial: PanelProps = {}) {
  const { WorkspacePanel } = await import('@/components/WorkspacePanel')
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let props = initial
  const ui = () => (
    <QueryClientProvider client={queryClient}>
      <WorkspacePanel
        workspace={WORKSPACE}
        open
        terminalOpenKey={props.terminalOpenKey ?? 0}
        viewRequest={props.viewRequest ?? null}
        selectedFilePath={props.selectedFilePath}
        selectedFileOpenKey={props.selectedFileOpenKey}
        onFileSelect={() => {}}
        onRequestClose={props.onRequestClose}
      />
    </QueryClientProvider>
  )
  let rerender: (node: React.ReactElement) => void = () => {}
  await act(async () => {
    rerender = render(ui()).rerender
  })
  return {
    update: (next: PanelProps) => act(async () => {
      props = { ...props, ...next }
      rerender(ui())
    }),
  }
}

/** Pane groups on screen (there are none: one strip is not named a group). */
const panes = () => screen.queryAllByRole('group', { name: /^Pane \d/ })
const GIT: DockViewRequest = { view: 'review', key: 1 }

describe('one tab strip', () => {
  it('shows one strip over one body, with no split handles', async () => {
    await renderPanel({ viewRequest: GIT, selectedFilePath: main.path, selectedFileOpenKey: 1 })
    await waitFor(() => expect(screen.getByRole('button', { name: main.name })).toBeTruthy())
    expect(document.querySelectorAll('[data-dock-strip]')).toHaveLength(1)
    expect(document.querySelectorAll('[data-dock-body]')).toHaveLength(1)
    expect(panes()).toHaveLength(0)
    expect(screen.queryByRole('separator', { name: 'Resize panes' })).toBeNull()
    expect(document.querySelector('[data-dock-split]')).toBeNull()
  })

  it('offers no split or pane rows in a tab menu, and Ctrl+Alt+arrows leave the tabs where they are', async () => {
    await renderPanel({ viewRequest: GIT, selectedFilePath: main.path, selectedFileOpenKey: 1 })
    await waitFor(() => expect(screen.getByRole('button', { name: main.name })).toBeTruthy())

    fireEvent.contextMenu(screen.getByRole('button', { name: main.name }))
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent ?? '')
    expect(labels.filter((label) => /split|\bpane\b/i.test(label))).toEqual([])
    await act(async () => { fireEvent.keyDown(window, { key: 'Escape' }) })

    for (const key of ['ArrowRight', 'ArrowDown']) {
      await act(async () => { fireEvent.keyDown(window, { key, ctrlKey: true, altKey: true }) })
    }
    expect(document.querySelectorAll('[data-dock-strip]')).toHaveLength(1)
    expect(screen.getByRole('button', { name: main.name }).getAttribute('aria-current')).toBe('true')
  })

  // ⌘⇧D is the whole panel, as the header's panel button is.
  it('maximizes the whole panel, with one Restore button', async () => {
    await renderPanel({ viewRequest: GIT })
    await act(async () => { useLayoutStore.setState({ dockMaximized: true }) })
    expect(screen.getByRole('button', { name: 'Changes' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^Restore canvas/ })).toHaveLength(1)
  })

  it('closing the last tab shows the launcher in the same strip', async () => {
    await renderPanel({ viewRequest: GIT })
    await act(async () => { screen.getByRole('button', { name: 'Close Changes' }).click() })
    expect(screen.queryByRole('button', { name: 'Changes' })).toBeNull()
    expect(screen.getByRole('group', { name: 'Open in canvas' })).toBeTruthy()
    expect(document.querySelectorAll('[data-dock-strip]')).toHaveLength(1)
  })
})

describe('terminals', () => {
  const terminalTab = () => screen.queryByRole('button', { name: 'Terminal 1' })

  it('opens a terminal as a tab of the strip, with no pane of its own', async () => {
    const { update } = await renderPanel({ viewRequest: GIT })

    await update({ terminalOpenKey: 1 })

    await waitFor(() => expect(terminalTab()).toBeTruthy())
    expect(panes()).toHaveLength(0)
    expect(terminalTab()!.getAttribute('aria-current')).toBe('true')
    expect(screen.getByRole('button', { name: 'Changes' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Hide terminals/ })).toBeNull()
  })

  it('shows the same shell again instead of starting another', async () => {
    const { update } = await renderPanel({ viewRequest: GIT })
    await update({ terminalOpenKey: 1 })
    await waitFor(() => expect(terminalTab()).toBeTruthy())
    await act(async () => { screen.getByRole('button', { name: 'Changes' }).click() })

    await update({ terminalOpenKey: 2 })

    expect(terminalTab()!.getAttribute('aria-current')).toBe('true')
    expect(useTerminalStore.getState().sessionsForContext(WORKSPACE)).toHaveLength(1)
  })

  it('opens a document beside a terminal, in the same strip', async () => {
    const { update } = await renderPanel({ terminalOpenKey: 1 })
    await waitFor(() => expect(terminalTab()).toBeTruthy())

    await update({ selectedFilePath: main.path, selectedFileOpenKey: 1 })

    await waitFor(() => expect(screen.getByRole('button', { name: main.name })).toBeTruthy())
    expect(panes()).toHaveLength(0)
    expect(terminalTab()).toBeTruthy()
  })
})

describe('preview tabs', () => {
  const tabNode = (name: string) => screen.getByRole('button', { name }).closest<HTMLElement>('[data-dock-tab]')!

  it('a file opened from a list replaces the preview tab; a kept one stays', async () => {
    const { update } = await renderPanel({ selectedFilePath: main.path, selectedFileOpenKey: 1 })
    await waitFor(() => expect(screen.getByRole('button', { name: main.name })).toBeTruthy())
    expect(tabNode(main.name).hasAttribute('data-dock-tab-preview')).toBe(true)

    await update({ selectedFilePath: other.path, selectedFileOpenKey: 2 })
    await waitFor(() => expect(screen.getByRole('button', { name: other.name })).toBeTruthy())
    expect(screen.queryByRole('button', { name: main.name })).toBeNull()

    fireEvent.contextMenu(screen.getByRole('button', { name: other.name }))
    await act(async () => { screen.getByRole('menuitem', { name: 'Keep open' }).click() })
    expect(tabNode(other.name).hasAttribute('data-dock-tab-preview')).toBe(false)

    await update({ selectedFilePath: main.path, selectedFileOpenKey: 3 })
    await waitFor(() => expect(screen.getByRole('button', { name: main.name })).toBeTruthy())
    expect(screen.getByRole('button', { name: other.name })).toBeTruthy()
  })

  it('says it is a preview in its description, keeping the file name as its name', async () => {
    await renderPanel({ selectedFilePath: main.path, selectedFileOpenKey: 1 })
    await waitFor(() => expect(screen.getByRole('button', { name: main.name })).toBeTruthy())
    const button = screen.getByRole('button', { name: main.name })
    expect(button.getAttribute('aria-description')).toContain('Preview')
    expect(button.querySelector('.italic')?.textContent).toBe(main.name)
  })
})

describe('a strip that cannot show every tab', () => {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth')
  afterEach(() => {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, 'scrollWidth', descriptor)
    else delete (HTMLElement.prototype as { scrollWidth?: number }).scrollWidth
  })

  it('lists every tab, and picks one from the list', async () => {
    // Strips scroll sideways ("scrollbar-none"); pretend each is overfull.
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get(this: HTMLElement) { return this.classList.contains('scrollbar-none') ? 2000 : 0 },
    })
    for (let i = 0; i < 2; i++) useTerminalStore.getState().open({ workspace: WORKSPACE }, WORKSPACE)
    await renderPanel()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Terminal 2' })).toBeTruthy())

    await act(async () => { screen.getByRole('button', { name: 'All tabs (2)' }).click() })
    const list = screen.getByRole('menu', { name: 'All tabs' })
    const rows = within(list).getAllByRole('menuitemradio')
    expect(rows.map((row) => row.textContent)).toEqual(['Terminal 1', 'Terminal 2'])
    expect(rows[0].getAttribute('aria-checked')).toBe('true')

    await act(async () => { rows[1].click() })
    expect(screen.queryByRole('menu', { name: 'All tabs' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Terminal 2' }).getAttribute('aria-current')).toBe('true')
  })
})
