/**
 * Review dock editor tabs — diff and commit tabs, neighbour activation on
 * close, and the Changes view's segmented control.
 *
 * Diff tabs read the shared whole-workspace diff query; commit tabs read the
 * commit-diff query. Both are opened from row actions in the Git review tab.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { gitDiffResponse } from '../git-diff-mock'
import type React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useGitPanelStore } from '@/stores/useGitPanelStore'
import { _resetTerminalStoreForTests } from '@/stores/useTerminalStore'

const WORKSPACE = '/repo/project'
const DIFF = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -1,2 +1,2 @@',
  ' const keep = 1',
  '-const before = 2',
  '+const after = 3',
].join('\n')
const COMMIT_DIFF = [
  'diff --git a/README.md b/README.md',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1 +1 @@',
  '-old readme line',
  '+new readme line',
].join('\n')
const commit = {
  sha: 'aaaaaaabbbbbbbcccccccddddddd',
  short_sha: 'aaaaaaa',
  author_name: 'Mai Tran',
  author_email: 'mai@example.com',
  timestamp: 1700000000,
  subject: 'docs: refresh readme',
  body: null,
  refs: null,
}
const appFile = { path: 'src/app.ts', name: 'app.ts', size: 40, mtime: 1, mime: 'text/plain' }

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
mock.module('@/api/terminal', () => ({ connectTerminal: mock(() => new Promise(() => {})) }))

let requestedUrls: string[] = []

beforeEach(() => {
  _resetTerminalStoreForTests()
  useGitPanelStore.setState({ workspaces: {} })
  requestedUrls = []
  globalThis.fetch = mock(async (input: unknown) => {
    const url = String(input)
    requestedUrls.push(url)
    if (url.includes('/workspace/files/list')) return new Response(JSON.stringify({ workspace: WORKSPACE, truncated: false, files: [appFile] }))
    if (url.includes('/workspace/files/read')) return new Response('const after = 3')
    if (url.includes('/workspace/git-diff')) return gitDiffResponse(url, { workspace: WORKSPACE, is_git_repo: true, diff: DIFF, untracked: [] })
    if (url.includes('/workspace/status')) return new Response(JSON.stringify({ workspace: WORKSPACE, name: 'project', is_git_repo: true }))
    if (url.includes('/workspace/git/history')) return new Response(JSON.stringify({ workspace: WORKSPACE, is_git_repo: true, commits: [commit], next_cursor: null }))
    if (url.includes('/workspace/git/commit-diff')) return new Response(JSON.stringify({ sha: commit.sha, diff: COMMIT_DIFF }))
    return new Response(null, { status: 404 })
  }) as typeof fetch
})
afterEach(cleanup)

async function renderPanel(onFileSelect = mock(() => {}), ready: RegExp | string = /diff for src\/app\.ts/) {
  const { WorkspacePanel } = await import('@/components/WorkspacePanel')
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <WorkspacePanel workspace={WORKSPACE} open onFileSelect={onFileSelect} viewRequest={{ view: 'review', key: 1 }} />
      </QueryClientProvider>,
    )
  })
  await waitFor(() => expect(screen.getByRole('button', { name: ready })).toBeTruthy())
}

/** "Open diff in tab" from the row's ⋯ menu: a click on the row shows the diff in place. */
async function openDiffTabFor(user: ReturnType<typeof userEvent.setup>, path: string) {
  await user.click(screen.getByRole('button', { name: `More actions for ${path}` }))
  await user.click(screen.getByRole('menuitem', { name: 'Open diff in tab' }))
}

const tabStrip = () => screen.getByRole('button', { name: 'Git' }).closest('.scrollbar-none') as HTMLElement

describe('Review dock diff tabs', () => {
  it('opens a changed file diff as a full-height tab from the row menu', async () => {
    const user = userEvent.setup()
    await renderPanel()

    await openDiffTabFor(user, 'src/app.ts')

    const diffTab = await screen.findByRole('button', { name: 'app.ts diff' })
    expect(diffTab.getAttribute('aria-current')).toBe('true')
    expect(screen.getByRole('button', { name: 'Git' }).getAttribute('aria-current')).toBeNull()
    expect(await screen.findByText('const before = 2')).toBeTruthy()
    expect(await screen.findByText('const after = 3')).toBeTruthy()
    // The list never loads a body; the tab fetches only its own file.
    expect(requestedUrls.filter((url) => url.includes('/workspace/git-diff/files'))).toHaveLength(1)
    const bodies = requestedUrls.filter((url) => url.includes('/workspace/git-diff/view'))
    expect(bodies).toHaveLength(1)
    expect(new URL(bodies[0], 'http://localhost').searchParams.getAll('paths')).toEqual(['src/app.ts'])
  })

  it('re-opening the same diff focuses the existing tab instead of duplicating it', async () => {
    const user = userEvent.setup()
    await renderPanel()

    await openDiffTabFor(user, 'src/app.ts')
    await user.click(screen.getByRole('button', { name: 'Git' }))
    await openDiffTabFor(user, 'src/app.ts')

    expect(within(tabStrip()).getAllByRole('button', { name: 'app.ts diff' })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'app.ts diff' }).getAttribute('aria-current')).toBe('true')
  })

  // A phone's closed Review panel is parked beside the screen: scrollIntoView
  // on its open tab scrolled <body> and slid the whole app sideways.
  it('showing the open tab never scrolls ancestors', async () => {
    const user = userEvent.setup()
    const scrollIntoView = mock(() => {})
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoView
    try {
      await renderPanel()
      await openDiffTabFor(user, 'src/app.ts')
      expect((await screen.findByRole('button', { name: 'app.ts diff' })).getAttribute('aria-current')).toBe('true')
      expect(scrollIntoView).not.toHaveBeenCalled()
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  it('opens and focuses a diff tab for a diffRequest prop', async () => {
    const { WorkspacePanel } = await import('@/components/WorkspacePanel')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await act(async () => {
      render(
        <QueryClientProvider client={queryClient}>
          <WorkspacePanel
            workspace={WORKSPACE}
            open
            diffRequest={{ path: 'src/app.ts', status: 'M', key: 1 }}
          />
        </QueryClientProvider>,
      )
    })

    const diffTab = await screen.findByRole('button', { name: 'app.ts diff' })
    expect(diffTab.getAttribute('aria-current')).toBe('true')
  })

  it('opens the working file from the diff tab toolbar', async () => {
    const user = userEvent.setup()
    const onFileSelect = mock(() => {})
    await renderPanel(onFileSelect)

    await openDiffTabFor(user, 'src/app.ts')
    await screen.findByRole('button', { name: 'app.ts diff' })
    const [toolbarOpen] = screen.getAllByRole('button', { name: 'Open src/app.ts' })
    await user.click(toolbarOpen)

    expect(onFileSelect).toHaveBeenCalledWith(appFile)
    expect(screen.getByRole('button', { name: 'app.ts' }).getAttribute('aria-current')).toBe('true')
  })

  it('a diff has no Refresh button of its own: it follows the files, and the strip\'s ⋯ menu reloads it', async () => {
    const user = userEvent.setup()
    await renderPanel()

    await openDiffTabFor(user, 'src/app.ts')
    await screen.findByRole('button', { name: 'app.ts diff' })
    const open = (await screen.findAllByRole('button', { name: 'Open src/app.ts' }))[0]!
    const toolbar = open.closest('[class*="spacing-toolbar"]') as HTMLElement
    expect(within(toolbar).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Side by side', 'Wrap lines', 'Open src/app.ts', 'Find in diff'])
    expect(screen.queryByRole('button', { name: /^Refresh/ })).toBeNull()

    const diffRequests = () => requestedUrls.filter((url) => url.includes('/workspace/git-diff')).length
    const before = diffRequests()
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Refresh' }))
    await waitFor(() => expect(diffRequests()).toBeGreaterThan(before))
  })

  it('a file has no Refresh button of its own either; the strip\'s ⋯ menu reloads the listing', async () => {
    const user = userEvent.setup()
    await renderPanel()

    await user.click(screen.getByRole('button', { name: 'More actions for src/app.ts' }))
    await user.click(screen.getByRole('menuitem', { name: 'Open file' }))
    await screen.findByRole('button', { name: 'Download file' })
    expect(screen.queryByRole('button', { name: /^Refresh/ })).toBeNull()

    const listRequests = () => requestedUrls.filter((url) => url.includes('/workspace/files/list')).length
    const before = listRequests()
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Refresh' }))
    await waitFor(() => expect(listRequests()).toBeGreaterThan(before))
  })

  it('opens a tab after the active one, and closing it goes back to the tab used before', async () => {
    const user = userEvent.setup()
    await renderPanel()

    // Open file is in the row's ⋯ menu.
    await user.click(screen.getByRole('button', { name: 'More actions for src/app.ts' }))
    await user.click(screen.getByRole('menuitem', { name: 'Open file' }))
    // Opened from the list it is a preview tab; keep it, or the diff would replace it.
    await user.dblClick(screen.getByRole('button', { name: 'app.ts' }))
    await user.click(screen.getByRole('button', { name: 'Git' }))
    // [Git, app.ts] → the diff opens right after Git: [Git, app.ts diff, app.ts].
    await openDiffTabFor(user, 'src/app.ts')
    await user.click(screen.getByRole('button', { name: 'Close app.ts diff' }))

    expect(screen.queryByRole('button', { name: 'app.ts diff' })).toBeNull()
    // Git was on show before the diff, not its neighbour app.ts.
    expect(screen.getByRole('button', { name: 'Git' }).getAttribute('aria-current')).toBe('true')
  })

  it('middle-click closes a closable tab', async () => {
    const user = userEvent.setup()
    await renderPanel()

    await openDiffTabFor(user, 'src/app.ts')
    fireEvent(screen.getByRole('button', { name: 'app.ts diff' }), new MouseEvent('auxclick', { bubbles: true, button: 1 }))

    await waitFor(() => expect(screen.queryByRole('button', { name: 'app.ts diff' })).toBeNull())
  })

  it('offers row actions on Shift+F10', async () => {
    await renderPanel()
    const row = screen.getByRole('button', { name: 'Expand diff for src/app.ts' })

    await act(async () => {
      row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
    })
    const menu = screen.getByRole('menu', { name: 'Actions for src/app.ts' })
    expect(within(menu).getByRole('menuitem', { name: /Open diff in tab/ })).toBeTruthy()
  })

  it('shows the diff in place from a click on the row, and opens it as a preview tab from the menu', async () => {
    const user = userEvent.setup()
    await renderPanel()
    // The diff view loads on first use (the app prefetches it when idle).
    await (await import('@/components/viewers/LazyDiffPreview')).LazyDiffPreview.preload()

    await user.click(screen.getByRole('button', { name: 'Expand diff for src/app.ts' }))
    expect(screen.getByText('const after = 3')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'app.ts diff' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Collapse diff for src/app.ts' }))
    expect(screen.getByRole('button', { name: 'Expand diff for src/app.ts' }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('button', { name: 'app.ts diff' })).toBeNull()

    await openDiffTabFor(user, 'src/app.ts')
    const diffTab = await screen.findByRole('button', { name: 'app.ts diff' })
    expect(diffTab.closest('[data-dock-tab-preview]')).toBeTruthy()
  })

  it('keeps a ⋯ button on every row, with the same actions as the right-click menu', async () => {
    const user = userEvent.setup()
    const onFileSelect = mock(() => {})
    await renderPanel(onFileSelect)

    const more = screen.getByRole('button', { name: 'More actions for src/app.ts' })
    // Nothing to reveal: no hover or focus-only classes on it or its row.
    expect(more.className).not.toMatch(/hidden|opacity-0/)
    expect(more.className).toContain('pointer-coarse:size-9')
    await user.click(more)
    const menu = screen.getByRole('menu', { name: 'Actions for src/app.ts' })
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Open diff in tab',
      'Open file',
      'Copy path',
      'Copy relative path',
      'Discard changes…',
    ])

    await user.click(within(menu).getByRole('menuitem', { name: 'Open file' }))
    expect(onFileSelect).toHaveBeenCalledWith(appFile)
  })
})

describe('Review dock Changes list', () => {
  it('offers no commit button: committing is left to the agent and the terminal', async () => {
    await renderPanel()

    expect(screen.queryByRole('button', { name: /commit/i })).toBeNull()
  })
})

describe('Review dock commit tabs', () => {
  it('opens a commit as a tab with its header and file patches', async () => {
    const user = userEvent.setup()
    useGitPanelStore.getState().setSubTab(WORKSPACE, 'commits')
    await renderPanel(undefined, 'Open commit aaaaaaa in tab')

    await user.click(screen.getByRole('button', { name: 'Open commit aaaaaaa in tab' }))

    const commitTab = await screen.findByRole('button', { name: 'Commit aaaaaaa' })
    expect(commitTab.getAttribute('aria-current')).toBe('true')
    // The commit tab loads lazily (lazySurface), so its header renders a tick later.
    expect(await screen.findByText('docs: refresh readme')).toBeTruthy()
    expect(screen.getByText('Mai Tran')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('new readme line')).toBeTruthy())
    expect(screen.getByRole('button', { name: /README\.md/ }).getAttribute('aria-expanded')).toBe('true')
  })

  it('offers "Open in tab" from the desktop commit context menu', async () => {
    const user = userEvent.setup()
    useGitPanelStore.getState().setSubTab(WORKSPACE, 'commits')
    await renderPanel(undefined, 'Open commit aaaaaaa in tab')

    const row = (await screen.findByText('docs: refresh readme')).closest('button')!
    fireEvent.contextMenu(row)
    await user.click(await screen.findByRole('menuitem', { name: /Open in tab/ }))

    expect(await screen.findByRole('button', { name: 'Commit aaaaaaa' })).toBeTruthy()
  })
})

describe('Git view toolbar', () => {
  it('is a real tablist wired to the view panel', async () => {
    await renderPanel()

    const tablist = screen.getByRole('tablist', { name: 'Git view' })
    const tabs = within(tablist).getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Changes (1)', 'History'])
    const panel = screen.getByRole('tabpanel')
    expect(tabs[0].getAttribute('aria-controls')).toBe(panel.id)
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs[0].id)
  })

  it('shows the commit list under History, with no View menu or graph', async () => {
    const user = userEvent.setup()
    await renderPanel()

    await user.click(screen.getByRole('tab', { name: 'History' }))
    await waitFor(() => expect(screen.getByText('docs: refresh readme')).toBeTruthy())
    const history = screen.getByRole('tab', { name: 'History' })
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(history.id)
    expect(useGitPanelStore.getState().workspaces[WORKSPACE]?.subTab).toBe('commits')
    expect(screen.queryByRole('button', { name: 'View' })).toBeNull()
    expect(screen.queryByText(/Graph view|All branches/)).toBeNull()
  })

  it('leaves file search to Quick Open; Refresh is in the strip\'s ⋯ menu (no button of its own) and reloads the status', async () => {
    const user = userEvent.setup()
    await renderPanel()
    expect(screen.queryByRole('button', { name: /Search files/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Refresh/ })).toBeNull()

    const statusRequests = () => requestedUrls.filter((url) => url.includes('/workspace/status')).length
    const before = statusRequests()
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Refresh' }))
    await waitFor(() => expect(statusRequests()).toBeGreaterThan(before))
  })

  it('expand-all ends the Git toolbar', async () => {
    await renderPanel()
    const toolbar = screen.getByRole('button', { name: 'Expand all diffs' }).closest('[class*="spacing-toolbar"]')!
    const names = within(toolbar as HTMLElement).getAllByRole('button').map((button) => button.getAttribute('aria-label'))
    expect(names.at(-1)).toBe('Expand all diffs')
  })

  it('expand-all toggles every changed-file diff open and closed', async () => {
    const user = userEvent.setup()
    await renderPanel()

    const toggle = screen.getByRole('button', { name: 'Expand all diffs' })
    await user.click(toggle)
    expect(screen.getByRole('button', { name: /Collapse diff for src\/app\.ts/ })).toBeTruthy()
    // The label carries the state; aria-pressed on top would announce it twice.
    expect(screen.getByRole('button', { name: 'Collapse all diffs' }).hasAttribute('aria-pressed')).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Collapse all diffs' }))
    expect(screen.getByRole('button', { name: /Expand diff for src\/app\.ts/ })).toBeTruthy()
  })

  it('expanding diffs in the list never scrolls ancestors', async () => {
    const user = userEvent.setup()
    await renderPanel()
    const scrollIntoView = mock(() => {})
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoView
    try {
      await user.click(screen.getByRole('button', { name: 'Expand all diffs' }))
      expect(screen.getByText('const after = 3')).toBeTruthy()
      // scrollIntoView also scrolls overflow-hidden shells, shifting the app.
      expect(scrollIntoView).not.toHaveBeenCalled()
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  it('drops remembered expansions for files that are no longer changed', async () => {
    useGitPanelStore.getState().setExpandedDiffs(WORKSPACE, ['src/committed-earlier.ts', 'src/app.ts'])
    await renderPanel(undefined, /Collapse diff for src\/app\.ts/)

    await waitFor(() => expect(useGitPanelStore.getState().workspaces[WORKSPACE].expandedDiffs).toEqual(['src/app.ts']))
  })
})

describe('Review dock tabs keep their scroll position', () => {
  const scrollTo = async (scroller: HTMLElement, top: number) => {
    await act(async () => {
      scroller.scrollTop = top
      scroller.dispatchEvent(new Event('scroll'))
    })
  }

  it('a diff tab opens where it was left after visiting another tab', async () => {
    const user = userEvent.setup()
    await renderPanel()
    await openDiffTabFor(user, 'src/app.ts')
    const diffScroller = () => screen.getByText('const before = 2').closest('.overflow-y-auto') as HTMLElement
    await scrollTo(diffScroller(), 240)

    await user.click(screen.getByRole('button', { name: 'Git' }))
    expect(screen.queryByText('const before = 2')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'app.ts diff' }))

    await waitFor(() => expect(diffScroller().scrollTop).toBe(240))
  })

  it('a file tab opens where it was left after visiting another tab', async () => {
    const user = userEvent.setup()
    await renderPanel()
    await user.click(screen.getByRole('button', { name: 'More actions for src/app.ts' }))
    await user.click(screen.getByRole('menuitem', { name: 'Open file' }))
    const fileScroller = () => document.querySelector('[data-select-container]') as HTMLElement | null
    await waitFor(() => expect(fileScroller()).toBeTruthy())
    await scrollTo(fileScroller()!, 120)

    await user.click(screen.getByRole('button', { name: 'Git' }))
    expect(fileScroller()).toBeNull()
    await user.click(screen.getByRole('button', { name: 'app.ts' }))

    await waitFor(() => expect(fileScroller()?.scrollTop).toBe(120))
  })
})
