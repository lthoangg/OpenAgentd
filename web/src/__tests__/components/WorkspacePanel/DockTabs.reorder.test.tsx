/**
 * Dock tab order: views and terminals open in the one strip, a view before
 * the documents, a terminal right after the open tab; terminal sync never
 * re-sorts the strip. Tabs move by drag along the strip or ⌥⇧←/→ (Alt+Shift
 * on Linux); there are no panes to carry a tab to. (Order within the strip,
 * views before documents, is covered by ``dock-strip.test.ts``.)
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { gitDiffResponse } from '../../git-diff-mock'
import type React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useGitPanelStore } from '@/stores/useGitPanelStore'
import { useTerminalStore, _resetTerminalStoreForTests } from '@/stores/useTerminalStore'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { dropIndex } from '@/components/WorkspacePanel/useTabDrag'
import type { DockViewRequest } from '@/components/WorkspacePanel/dock-tabs'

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

/** Two terminals (or ``terminals``) in the strip, Terminal 1 active. */
async function renderDock(terminals = 2) {
  for (let i = 0; i < terminals; i++) useTerminalStore.getState().open({ workspace: WORKSPACE }, WORKSPACE)
  const { WorkspacePanel } = await import('@/components/WorkspacePanel')
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (viewRequest: DockViewRequest | null) => (
    <QueryClientProvider client={queryClient}>
      <WorkspacePanel workspace={WORKSPACE} open terminalOpenKey={0} viewRequest={viewRequest} />
    </QueryClientProvider>
  )
  let rerender: (node: React.ReactElement) => void = () => {}
  await act(async () => {
    rerender = render(ui(null)).rerender
  })
  await waitFor(() => expect(tab('Terminal 1').getAttribute('aria-current')).toBe('true'))
  return { request: (viewRequest: DockViewRequest) => act(async () => rerender(ui(viewRequest))) }
}

const tab = (name: string) => screen.getByRole('button', { name })
/** Each strip's tab titles in order (there is one). */
const strips = () => Array.from(document.querySelectorAll<HTMLElement>('[data-dock-strip]'))
  .map((node) => Array.from(node.querySelectorAll('[data-dock-tab]')).map((item) => item.textContent))
/** Tab titles in strip order. */
const order = () => strips().flat()
/** New terminals open from the strip's "Open…" menu (the strip ``beside`` is in). */
const newTerminal = async (beside = 'Terminal 1') => {
  const terminals = tab(beside).closest<HTMLElement>('[data-dock-strip]')!
  await act(async () => { within(terminals).getByRole('button', { name: 'Open in canvas' }).click() })
  await act(async () => { screen.getByRole('menuitem', { name: 'Terminal' }).click() })
}
const frame = () => act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(null))) })

function altShift(target: Element, key: 'ArrowLeft' | 'ArrowRight') {
  return act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, shiftKey: true, bubbles: true, cancelable: true }))
  })
}

describe('dock tab order', () => {
  it('opens a view before the terminals; reopening only activates it', async () => {
    const { request } = await renderDock()
    await request({ view: 'review', key: 1 })
    expect(strips()).toEqual([['Changes', 'Terminal 1', 'Terminal 2']])
    expect(tab('Changes').getAttribute('aria-current')).toBe('true')

    act(() => tab('Terminal 2').click())
    await request({ view: 'review', key: 2 })
    expect(order()).toEqual(['Changes', 'Terminal 1', 'Terminal 2'])
    expect(tab('Changes').getAttribute('aria-current')).toBe('true')
    expect(tab('Terminal 2').hasAttribute('aria-current')).toBe(false)
  })

  it('opens a new terminal right after the open tab, like any tab', async () => {
    const { request } = await renderDock()
    await request({ view: 'review', key: 1 })
    act(() => tab('Terminal 1').click())
    await newTerminal()
    await waitFor(() => expect(strips()).toEqual([['Changes', 'Terminal 1', 'Terminal 3', 'Terminal 2']]))
    expect(tab('Terminal 3').getAttribute('aria-current')).toBe('true')
  })

  it('keeps a moved terminal where it is when the terminal store changes', async () => {
    await renderDock()
    await altShift(tab('Terminal 2'), 'ArrowLeft')
    expect(order()).toEqual(['Terminal 2', 'Terminal 1'])

    const [first] = useTerminalStore.getState().sessionsForContext(WORKSPACE)
    act(() => useTerminalStore.getState().rename(first.id, 'Server'))
    await newTerminal('Server')
    await waitFor(() => expect(order()).toEqual(['Terminal 2', 'Server', 'Terminal 3']))
  })
})

describe('moving tabs from the keyboard and the menu', () => {
  it('Alt+Shift+Left/Right moves the focused tab and keeps focus on it', async () => {
    await renderDock(3)
    act(() => tab('Terminal 1').focus())

    await altShift(tab('Terminal 1'), 'ArrowRight')
    await frame()
    expect(order()).toEqual(['Terminal 2', 'Terminal 1', 'Terminal 3'])
    expect(document.activeElement).toBe(tab('Terminal 1'))

    await altShift(tab('Terminal 1'), 'ArrowRight')
    // At the end: nothing to move past.
    await altShift(tab('Terminal 1'), 'ArrowRight')
    expect(order()).toEqual(['Terminal 2', 'Terminal 3', 'Terminal 1'])

    await altShift(tab('Terminal 1'), 'ArrowLeft')
    await altShift(tab('Terminal 1'), 'ArrowLeft')
    expect(order()).toEqual(['Terminal 1', 'Terminal 2', 'Terminal 3'])
  })

  it('leaves Move Left and Move Right to the keys and the drag: the tab menu has neither', async () => {
    await renderDock()
    fireEvent.contextMenu(tab('Terminal 1'))
    expect(screen.queryByRole('menuitem', { name: /^Move (left|right)/ })).toBeNull()
  })

  it('has no split or pane rows in the tab menu', async () => {
    await renderDock()
    fireEvent.contextMenu(tab('Terminal 2'))
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent ?? '')
    expect(labels.filter((label) => /split|\bpane\b/i.test(label))).toEqual([])
  })
})

describe('dragging tabs', () => {
  /** Lay the tabs out 100 px wide, by their current place in the strip. */
  function layOut() {
    // A wide strip, so the pointer is never near an edge (no auto-scroll).
    const strip = document.querySelector<HTMLElement>('[data-dock-tab]')!.parentElement!
    strip.getBoundingClientRect = () => ({ left: 0, right: 1000, top: 0, bottom: 30, width: 1000, height: 30, x: 0, y: 0 }) as DOMRect
    for (const node of document.querySelectorAll<HTMLElement>('[data-dock-tab]')) {
      node.getBoundingClientRect = () => {
        const index = Array.from(document.querySelectorAll('[data-dock-tab]')).indexOf(node)
        return { left: index * 100, right: index * 100 + 100, top: 0, bottom: 30, width: 100, height: 30, x: index * 100, y: 0 } as DOMRect
      }
    }
  }
  const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', target: Element, clientX: number, clientY = 0) =>
    act(async () => { fireEvent[type](target, { button: 0, pointerId: 1, pointerType: 'mouse', clientX, clientY }) })
  const node = (name: string) => tab(name).closest<HTMLElement>('[data-dock-tab]')!
  const shift = (name: string) => node(name).style.transform

  it('picks the tab up: it follows the pointer, neighbours make room, and it drops on release', async () => {
    await renderDock(3)
    layOut()
    const handle = tab('Terminal 1')
    await pointer('pointerDown', handle, 50)
    await pointer('pointerMove', handle, 140)
    expect(shift('Terminal 1')).toBe('translateX(90px)')
    expect(shift('Terminal 2')).toBe('')
    expect(node('Terminal 1').hasAttribute('data-dragging')).toBe(true)

    // Past Terminal 2's midpoint: it slides left into the gap; the DOM order holds.
    await pointer('pointerMove', handle, 160)
    expect(shift('Terminal 2')).toBe('translateX(-100px)')
    expect(shift('Terminal 3')).toBe('')
    expect(order()).toEqual(['Terminal 1', 'Terminal 2', 'Terminal 3'])

    await pointer('pointerMove', handle, 260)
    expect(shift('Terminal 3')).toBe('translateX(-100px)')
    expect(order()).toEqual(['Terminal 1', 'Terminal 2', 'Terminal 3'])

    await pointer('pointerUp', handle, 260)
    expect(order()).toEqual(['Terminal 2', 'Terminal 3', 'Terminal 1'])
    for (const name of ['Terminal 1', 'Terminal 2', 'Terminal 3']) expect(shift(name)).toBe('')
    expect(node('Terminal 1').hasAttribute('data-dragging')).toBe(false)

    // Released: further moves do nothing.
    await pointer('pointerMove', handle, 10)
    expect(order()).toEqual(['Terminal 2', 'Terminal 3', 'Terminal 1'])
  })

  it('keeps the tab along the strip near it, and Escape or a cancelled pointer puts it back', async () => {
    await renderDock()
    layOut()
    const handle = tab('Terminal 2')
    await pointer('pointerDown', handle, 150)
    // A little past the strip's start: still along it, held at its end.
    await pointer('pointerMove', handle, -10)
    expect(shift('Terminal 2')).toBe('translateX(-100px)')
    expect(shift('Terminal 1')).toBe('translateX(100px)')
    expect(document.querySelector('[data-dock-tab-ghost]')).toBeNull()

    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(shift('Terminal 1')).toBe('')
    expect(shift('Terminal 2')).toBe('')
    await pointer('pointerUp', handle, -10)
    expect(order()).toEqual(['Terminal 1', 'Terminal 2'])

    await pointer('pointerDown', handle, 150)
    await pointer('pointerMove', handle, 20)
    await pointer('pointerCancel', handle, 20)
    expect(order()).toEqual(['Terminal 1', 'Terminal 2'])
    expect(shift('Terminal 2')).toBe('')
  })

  it('a short press is still a click, and the close button is no handle', async () => {
    await renderDock()
    layOut()
    const handle = tab('Terminal 2')
    await pointer('pointerDown', handle, 150)
    await pointer('pointerMove', handle, 152)
    await pointer('pointerUp', handle, 152)
    act(() => handle.click())
    expect(order()).toEqual(['Terminal 1', 'Terminal 2'])
    expect(handle.getAttribute('aria-current')).toBe('true')

    const close = tab('Close Terminal 1')
    await pointer('pointerDown', close, 50)
    await pointer('pointerMove', close, 190)
    expect(order()).toEqual(['Terminal 1', 'Terminal 2'])
  })
})

describe('a tab carried off the strip', () => {
  const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', target: Element, clientX: number, clientY: number) =>
    act(async () => { fireEvent[type](target, { button: 0, pointerId: 1, pointerType: 'mouse', clientX, clientY }) })

  it('stays in the strip: no floating copy, no drop target, only a reorder by where it is let go', async () => {
    await renderDock(3)
    const strip = document.querySelector<HTMLElement>('[data-dock-tab]')!.parentElement!
    strip.getBoundingClientRect = () => ({ left: 0, right: 1000, top: 0, bottom: 30, width: 1000, height: 30, x: 0, y: 0 }) as DOMRect
    for (const node of document.querySelectorAll<HTMLElement>('[data-dock-tab]')) {
      node.getBoundingClientRect = () => {
        const index = Array.from(document.querySelectorAll('[data-dock-tab]')).indexOf(node)
        return { left: index * 100, right: index * 100 + 100, top: 0, bottom: 30, width: 100, height: 30, x: index * 100, y: 0 } as DOMRect
      }
    }
    const handle = tab('Terminal 1')
    await pointer('pointerDown', handle, 50, 15)
    // Straight down, far below the strip: not a drag at all.
    await pointer('pointerMove', handle, 50, 400)
    expect(handle.closest('[data-dock-tab]')!.hasAttribute('data-dragging')).toBe(false)
    await pointer('pointerMove', handle, 160, 400)
    expect(document.querySelector('[data-dock-tab-ghost]')).toBeNull()
    expect(document.querySelector('[data-dock-drop]')).toBeNull()
    await pointer('pointerUp', handle, 160, 400)
    expect(strips()).toEqual([['Terminal 2', 'Terminal 1', 'Terminal 3']])
  })
})

describe('dropIndex', () => {
  const rects = [0, 1, 2, 3].map((i) => ({ left: i * 100, right: i * 100 + 100 }))
  it('moves past every midpoint the pointer crossed, either way', () => {
    expect(dropIndex(rects, 0, 140)).toBeNull()
    expect(dropIndex(rects, 0, 151)).toBe(1)
    expect(dropIndex(rects, 0, 390)).toBe(3)
    expect(dropIndex(rects, 3, 10)).toBe(0)
    expect(dropIndex(rects, 3, 260)).toBeNull()
    expect(dropIndex(rects, 3, 240)).toBe(2)
    expect(dropIndex(rects, 2, 250)).toBeNull()
  })
})
