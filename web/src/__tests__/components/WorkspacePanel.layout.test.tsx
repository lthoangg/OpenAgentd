/**
 * Review dock geometry — side vs overlay mode, maximize/restore, keyboard
 * resizing into the layout store, and hide.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { gitDiffResponse } from '../git-diff-mock'
import type React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useGitPanelStore } from '@/stores/useGitPanelStore'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { DOCK_DEFAULT_WIDTH } from '@/lib/workbench-layout'

const WORKSPACE = '/repo/project'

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
// The mocked aside does not animate; it keeps the inline style the panel
// sets (desktop widths are a straight cut, not a tween), its ref and the
// width target a neighbour sizes itself by.
mock.module('framer-motion', () => ({
  // The phone's row sheets (ActionSheet → BottomSheet) import it.
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  motion: {
    aside: ({ children, className, 'aria-label': ariaLabel, style, ref, 'data-panel-target-width': target }: {
      children: React.ReactNode
      className?: string
      'aria-label'?: string
      style?: React.CSSProperties
      ref?: React.Ref<HTMLElement>
      'data-panel-target-width'?: number
    }) => <aside ref={ref} className={className} aria-label={ariaLabel} style={style} data-panel-target-width={target}>{children}</aside>,
  },
}))

beforeEach(() => {
  useGitPanelStore.setState({ workspaces: {} })
  useLayoutStore.setState({ dockWidth: DOCK_DEFAULT_WIDTH, dockMaximized: false })
  // A 1440px window: the canvas may take up to 60% of it (864px).
  window.innerWidth = 1440
  globalThis.fetch = mock(async (input: unknown) => {
    const url = String(input)
    if (url.includes('/workspace/files/list')) return new Response(JSON.stringify({ workspace: WORKSPACE, truncated: false, files: [] }))
    if (url.includes('/workspace/git-diff')) return gitDiffResponse(url, { workspace: WORKSPACE, is_git_repo: false, diff: '' })
    if (url.includes('/workspace/status')) return new Response(JSON.stringify({ workspace: WORKSPACE }))
    return new Response(null, { status: 404 })
  }) as typeof fetch
})
afterEach(cleanup)

async function renderPanel({ centerWidth = 1000, mobile = false, git = false, coverLead, onRequestClose }: {
  centerWidth?: number
  mobile?: boolean
  git?: boolean
  coverLead?: React.ReactNode
  onRequestClose?: () => void
} = {}) {
  const { WorkspacePanel } = await import('@/components/WorkspacePanel')
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <WorkspacePanel workspace={WORKSPACE} open centerWidth={centerWidth} mobile={mobile} viewRequest={git ? { view: 'review', key: 1 } : null} coverLead={coverLead} onRequestClose={onRequestClose} />
      </QueryClientProvider>,
    )
  })
  return { dock: screen.getByRole('complementary', { name: 'Canvas' }) }
}

describe('Review dock layout', () => {
  it('sits beside the chat with a keyboard-resizable separator by default', async () => {
    const { dock } = await renderPanel({ centerWidth: 1000 })

    expect(dock.className).toContain('md:relative')
    const separator = screen.getByRole('separator', { name: 'Resize canvas' })
    // 470px and the 8px stage gap the column holds before the panel,
    // capped so the chat keeps 520px and its own gap.
    expect(separator.getAttribute('aria-valuenow')).toBe('478')
    expect(separator.getAttribute('aria-valuemax')).toBe('480')
    // Showing it is a straight cut, not a tween: the aside takes its width
    // as a style at once (no animation frame needed), and the body fills it,
    // so a later resize moves it with the edge.
    expect(dock.style.width).toBe('478px')
    const body = dock.querySelector<HTMLElement>('[data-review-dock]')!
    expect(body.parentElement!.style.width).toBe('100%')

    // The stored width is the panel's, without the gap.
    fireEvent.keyDown(separator, { key: 'ArrowRight' })
    expect(useLayoutStore.getState().dockWidth).toBe(454)

    fireEvent.keyDown(separator, { key: 'Enter' })
    expect(useLayoutStore.getState().dockWidth).toBe(DOCK_DEFAULT_WIDTH)
  })

  it('maximizes into an overlay over the chat and restores', async () => {
    const user = userEvent.setup()
    const { dock } = await renderPanel({ centerWidth: 1000 })

    await user.click(screen.getByRole('button', { name: /^Maximize canvas/ }))

    expect(useLayoutStore.getState().dockMaximized).toBe(true)
    expect(dock.className).toContain('md:absolute')
    expect(screen.queryByRole('separator', { name: 'Resize canvas' })).toBeNull()
    // Reading-column tabs widen off this marker.
    expect(dock.querySelector('[data-review-dock]')!.hasAttribute('data-dock-maximized')).toBe(true)

    await user.click(screen.getByRole('button', { name: /^Restore canvas/ }))
    expect(useLayoutStore.getState().dockMaximized).toBe(false)
    expect(dock.className).toContain('md:relative')
    expect(dock.querySelector('[data-review-dock]')!.hasAttribute('data-dock-maximized')).toBe(false)
  })

  it('slides the width when maximized and restored, but not when resized', async () => {
    const user = userEvent.setup()
    const { dock } = await renderPanel({ centerWidth: 1000 })
    expect(dock.style.transition).toBe('')

    // A resize (here the keyboard's, the same path as a drag) stays a cut.
    fireEvent.keyDown(screen.getByRole('separator', { name: 'Resize canvas' }), { key: 'ArrowLeft' })
    expect(dock.style.transition).toBe('')

    await user.click(screen.getByRole('button', { name: /^Maximize canvas/ }))
    expect(dock.style.transition).toContain('width')
    // The body keeps one width while the edge moves, instead of reflowing every frame.
    expect(dock.querySelector<HTMLElement>('[data-review-dock]')!.parentElement!.style.width).not.toBe('100%')

    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)) })
    expect(dock.style.transition).toBe('')

    await user.click(screen.getByRole('button', { name: /^Restore canvas/ }))
    expect(dock.style.transition).toContain('width')
  })

  it('slides the width when Escape gives the chat back', async () => {
    useLayoutStore.setState({ dockMaximized: true })
    const { dock } = await renderPanel({ centerWidth: 1000 })
    expect(dock.style.transition).toBe('')

    fireEvent.keyDown(dock.querySelector('[data-review-dock]')!, { key: 'Escape' })

    expect(useLayoutStore.getState().dockMaximized).toBe(false)
    expect(dock.style.transition).toContain('width')
  })

  it('slides in the first time it opens too (mounted by the toggle), its width easing at base', async () => {
    const { WorkspacePanel } = await import('@/components/WorkspacePanel')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await act(async () => {
      render(
        <QueryClientProvider client={queryClient}>
          <WorkspacePanel workspace={WORKSPACE} open slideIn centerWidth={1000} />
        </QueryClientProvider>,
      )
    })
    const dock = screen.getByRole('complementary', { name: 'Canvas' })
    // The column slides its width (and the gap it holds) from 0, so the
    // chat beside it follows the edge; the body keeps its open width.
    expect(dock.style.width).toBe('478px')
    expect(dock.style.transition).toBe('width var(--motion-base) var(--ease-sheet), padding var(--motion-base) var(--ease-sheet)')
    const body = dock.querySelector<HTMLElement>('[data-review-dock]')!
    expect(body.getAttribute('data-stage-slide')).toBe('in')
    expect(body.parentElement!.style.width).toBe('470px')
  })

  it('slides shut on desktop at fast, the body riding the edge at its open width', async () => {
    const { WorkspacePanel } = await import('@/components/WorkspacePanel')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const panel = (open: boolean) => (
      <QueryClientProvider client={queryClient}>
        <WorkspacePanel workspace={WORKSPACE} open={open} centerWidth={1000} />
      </QueryClientProvider>
    )
    let view: ReturnType<typeof render> | undefined
    await act(async () => { view = render(panel(true)) })
    const dock = screen.getByRole('complementary', { name: 'Canvas' })
    expect(dock.style.transition).toBe('')

    await act(async () => { view!.rerender(panel(false)) })

    const body = dock.querySelector<HTMLElement>('[data-review-dock]')!
    expect(body.getAttribute('data-stage-slide')).toBe('out')
    expect(dock.style.width).toBe('0px')
    expect(dock.style.transition).toBe('width var(--motion-fast) var(--ease-in-out), padding var(--motion-fast) var(--ease-in-out)')
    // The gap goes with the width, so the chat never steps by it at the end.
    expect(dock.className).not.toContain('pl-(--spacing-stage-gap)')
    // The body keeps the panel's open width, the column less the stage gap
    // it holds: pinned any wider, it shifted 4px once the pin let go.
    expect(body.parentElement!.style.width).toBe('470px')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)) })
    expect(dock.style.width).toBe('0px')
    expect(dock.style.transition).toBe('')
  })

  it('parks a closed dock once its close is done, and unparks it in the commit it opens', async () => {
    const { WorkspacePanel } = await import('@/components/WorkspacePanel')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const panel = (open: boolean) => (
      <QueryClientProvider client={queryClient}>
        <WorkspacePanel workspace={WORKSPACE} open={open} centerWidth={1000} />
      </QueryClientProvider>
    )
    let view: ReturnType<typeof render> | undefined
    await act(async () => { view = render(panel(true)) })
    const dock = screen.getByRole('complementary', { name: 'Canvas' })
    const parked = () => dock.querySelector('[data-dock-parked]')

    await act(async () => { view!.rerender(panel(false)) })
    // Not inert at once: the shell can still find focus inside and give it back.
    expect(parked()).toBeNull()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 320)) })
    expect(parked()?.hasAttribute('inert')).toBe(true)

    await act(async () => { view!.rerender(panel(true)) })
    expect(parked()).toBeNull()
    expect(dock.style.transition).toContain('width')
  })

  // Closing frees room the sidebar takes at once (its clamp leaves an open
  // canvas 360px), so a 900px center can drop to 880 mid-slide. Switching to
  // the overlay then pulled the dock out of the row: the chat snapped to
  // full width and the dock slid over it.
  it('closes beside the chat when closing drops the center under the side-by-side minimum', async () => {
    const { WorkspacePanel } = await import('@/components/WorkspacePanel')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const panel = (open: boolean, centerWidth: number) => (
      <QueryClientProvider client={queryClient}>
        <WorkspacePanel workspace={WORKSPACE} open={open} centerWidth={centerWidth} />
      </QueryClientProvider>
    )
    let view: ReturnType<typeof render> | undefined
    await act(async () => { view = render(panel(true, 900)) })
    const dock = screen.getByRole('complementary', { name: 'Canvas' })
    expect(dock.className).toContain('md:relative')

    await act(async () => { view!.rerender(panel(false, 880)) })

    expect(dock.className).toContain('md:relative')
    expect(dock.style.width).toBe('0px')
    expect(dock.querySelector<HTMLElement>('[data-review-dock]')!.parentElement!.style.width).toBe('360px')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)) })
    expect(dock.className).toContain('md:relative')
    expect(dock.style.width).toBe('0px')

    // Opened again at that width, it covers the chat as before.
    await act(async () => { view!.rerender(panel(true, 880)) })
    expect(dock.className).toContain('md:absolute')
  })

  it('falls back to an overlay without a maximize toggle when the center is too narrow', async () => {
    const { dock } = await renderPanel({ centerWidth: 600 })

    expect(dock.className).toContain('md:absolute')
    expect(screen.queryByRole('button', { name: /^(Maximize|Restore) Review panel/ })).toBeNull()
    expect(dock.querySelector('[data-review-dock]')!.hasAttribute('data-dock-maximized')).toBe(false)
  })

  // The chat keeps 520px and the canvas 360px with the gap between them
  // (888px of center); below 1024px of window one panel shows at a time.
  it('sits beside the chat from 888px of center, and covers it below that or in a window under 1024px', async () => {
    const wide = await renderPanel({ centerWidth: 888 })
    expect(wide.dock.className).toContain('md:relative')
    cleanup()
    const narrow = await renderPanel({ centerWidth: 887 })
    expect(narrow.dock.className).toContain('md:absolute')
    cleanup()
    window.innerWidth = 1000
    const onePanel = await renderPanel({ centerWidth: 984 })
    expect(onePanel.dock.className).toContain('md:absolute')
  })

  it('measures the center element it is given so the shell need not re-render on resize', async () => {
    const { WorkspacePanel } = await import('@/components/WorkspacePanel')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const centerRef: { current: HTMLDivElement | null } = { current: null }
    const attach = (node: HTMLDivElement | null) => {
      if (node) node.getBoundingClientRect = () => ({ width: 600 }) as DOMRect
      centerRef.current = node
    }
    await act(async () => {
      render(
        <QueryClientProvider client={queryClient}>
          <div ref={attach}>
            <WorkspacePanel workspace={WORKSPACE} open centerRef={centerRef} />
          </div>
        </QueryClientProvider>,
      )
    })

    expect(screen.getByRole('complementary', { name: 'Canvas' }).className).toContain('md:absolute')
  })

  // Sized from the mid-tween center, the dock chased the sidebar a frame
  // behind and the chat between them overshot, then snapped back.
  it('sizes for where a tweening sidebar beside the center ends', async () => {
    // Wider than the center allows, so the room it leaves decides the width.
    useLayoutStore.setState({ dockWidth: 900 })
    const { WorkspacePanel } = await import('@/components/WorkspacePanel')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const centerRef: { current: HTMLDivElement | null } = { current: null }
    // Collapsing: the sidebar is still 100px wide on its way to 0.
    const sidebar = (node: HTMLDivElement | null) => {
      if (node) node.getBoundingClientRect = () => ({ width: 100 }) as DOMRect
    }
    const attach = (node: HTMLDivElement | null) => {
      if (node) node.getBoundingClientRect = () => ({ width: 1000 }) as DOMRect
      centerRef.current = node
    }
    await act(async () => {
      render(
        <QueryClientProvider client={queryClient}>
          <div>
            <div ref={sidebar} data-panel-target-width={0} />
            <div ref={attach}>
              <WorkspacePanel workspace={WORKSPACE} open centerRef={centerRef} />
            </div>
          </div>
        </QueryClientProvider>,
      )
    })

    // As wide as the 1100px center the sidebar leaves allows (it keeps the
    // chat 520px), not the 1000px now.
    expect(screen.getByRole('separator', { name: 'Resize canvas' }).getAttribute('aria-valuenow')).toBe('580')
  })

  // Re-sized only once the center had grown (a ResizeObserver callback and
  // a frame later), the panel jumped a few frames into the sidebar's slide,
  // and the chat between them overshot, then snapped back.
  it('slides with a sidebar showing or hiding beside the center, from the same commit', async () => {
    // Wider than the center allows, so the room it leaves decides the width.
    useLayoutStore.setState({ dockWidth: 900 })
    const { WorkspacePanel } = await import('@/components/WorkspacePanel')
    const { ResizableAside } = await import('@/components/ResizableAside')
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const centerRef: { current: HTMLDivElement | null } = { current: null }
    const attach = (node: HTMLDivElement | null) => {
      if (node) node.getBoundingClientRect = () => ({ width: 1000 }) as DOMRect
      centerRef.current = node
    }
    // The sidebar is 100px on screen; ``target`` is where its width is headed.
    const row = (target: number, tweenWidth: boolean) => (
      <QueryClientProvider client={queryClient}>
        <div ref={(node) => {
          const sidebar = node?.querySelector<HTMLElement>('aside[aria-label="Sidebar"]')
          if (sidebar) sidebar.getBoundingClientRect = () => ({ width: 100 }) as DOMRect
        }}>
          <ResizableAside
            aria-label="Sidebar"
            resize={{ width: 100, min: 0, max: 500, edge: 'right', onCommit: () => {}, label: 'Resize sidebar' }}
            getMotion={() => ({ animate: { width: target }, transition: { duration: 0.01 }, instantWidth: true, tweenWidth })}
          >
            <p>sidebar</p>
          </ResizableAside>
          <div ref={attach}>
            <WorkspacePanel workspace={WORKSPACE} open centerRef={centerRef} />
          </div>
        </div>
      </QueryClientProvider>
    )
    let view: ReturnType<typeof render> | undefined
    await act(async () => { view = render(row(100, false)) })
    const dock = screen.getByRole('complementary', { name: 'Canvas' })
    expect(dock.style.width).toBe('480px')
    expect(dock.style.transition).toBe('')

    act(() => view!.rerender(row(0, true)))

    // As wide as the 1100px center the sidebar leaves allows, on the sidebar's curve.
    expect(dock.style.width).toBe('580px')
    expect(dock.style.transition).toContain('width')
    // The body fills the panel, so it moves with the edge rather than clipping.
    expect(dock.querySelector<HTMLElement>('[data-review-dock]')!.parentElement!.style.width).toBe('100%')
  })

  it('takes focus stranded in the covered chat so keyboard users land on the active tab', async () => {
    const chat = document.createElement('main')
    chat.setAttribute('inert', '')
    const composer = document.createElement('textarea')
    chat.appendChild(composer)
    document.body.appendChild(chat)
    composer.focus()

    await renderPanel({ centerWidth: 600, git: true })

    const activeTab = document.querySelector('[data-review-dock] [aria-current="true"]')
    expect(activeTab).not.toBeNull()
    expect(document.activeElement).toBe(activeTab)
    chat.remove()
  })

  it('lands stranded focus on the launcher when the covering dock is empty', async () => {
    const chat = document.createElement('main')
    chat.setAttribute('inert', '')
    const composer = document.createElement('textarea')
    chat.appendChild(composer)
    document.body.appendChild(chat)
    composer.focus()

    await renderPanel({ centerWidth: 600 })

    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Changes \(/ }))
    chat.remove()
  })

  it('does not take focus from the chat when it sits beside it', async () => {
    const composer = document.createElement('textarea')
    document.body.appendChild(composer)
    composer.focus()

    await renderPanel({ centerWidth: 1000 })

    expect(document.activeElement).toBe(composer)
    composer.remove()
  })

  it('leaves hiding to the header toggle: the tab bar has no hide button', async () => {
    await renderPanel()

    expect(screen.queryByRole('button', { name: /^(Hide|Close) Review panel/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Hide canvas/ })).toBeNull()
  })

  // Covering the chat, the canvas is the panel's one header row: it sits over
  // the chat header (not under it), and its strip carries the header's lead
  // and a Hide canvas button in the header toggle's place.
  it('covers the chat header too, its strip taking the lead and the canvas toggle', async () => {
    const user = userEvent.setup()
    const close = mock(() => {})
    const { dock } = await renderPanel({
      centerWidth: 1000,
      coverLead: <button type="button">Show sidebar</button>,
      onRequestClose: close,
    })
    const lead = dock.querySelector<HTMLElement>('[data-dock-strip-lead]')!
    // Beside the chat, the lead stays folded away and the header keeps the toggle.
    expect(lead.inert).toBe(true)
    expect(screen.queryByRole('button', { name: /^Hide canvas/ })).toBeNull()

    await user.click(screen.getByRole('button', { name: /^Maximize canvas/ }))

    expect(dock.className).toContain('md:inset-y-0')
    expect(dock.className).not.toContain('md:top-(--spacing-app-header)')
    expect(lead.inert).toBe(false)
    expect(lead.className).toContain('grid-cols-[minmax(0,1fr)]')
    await user.click(screen.getByRole('button', { name: /^Hide canvas/ }))
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('covers the whole chat in a narrow window too, header and composer', async () => {
    const { dock } = await renderPanel({ centerWidth: 600, coverLead: <span>lead</span>, onRequestClose: () => {} })

    // Top to bottom: one panel at a time, so no composer shows under it.
    expect(dock.className).toContain('md:inset-y-0')
    expect(dock.className).not.toContain('--composer-h')
    expect(dock.querySelector<HTMLElement>('[data-dock-strip-lead]')!.inert).toBe(false)
    expect(screen.getByRole('button', { name: /^Hide canvas/ })).toBeTruthy()
  })

  it('keeps mobile on the full-screen sheet without desktop window controls', async () => {
    useLayoutStore.setState({ dockMaximized: true })
    const { dock } = await renderPanel({ mobile: true })

    expect(dock.className).toContain('mobile-safe-top')
    expect(screen.queryByRole('separator', { name: 'Resize canvas' })).toBeNull()
    // No window controls; the "Open…" button is the one control that stays
    expect(screen.queryByRole('button', { name: /^(Maximize|Restore|Hide|Close) Review panel/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open in canvas' })).toBeTruthy()
    expect(dock.querySelector('[data-review-dock]')!.hasAttribute('data-dock-maximized')).toBe(false)
  })

  it('keeps the mobile sheet fixed and full width on a landscape phone wider than md', async () => {
    const { dock } = await renderPanel({ mobile: true })
    const classes = dock.className.split(' ')

    // No desktop `md:` layout leaks in when the phone is wider than md.
    expect(classes.filter((c) => c.startsWith('md:'))).toEqual([])
    expect(classes).toEqual(expect.arrayContaining(['fixed', 'w-full', 'pl-safe', 'pr-safe']))
  })
})
