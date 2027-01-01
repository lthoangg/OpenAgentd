/**
 * The Review panel's tab strip, action side (UX consistency cleanup):
 * "+" and Maximize (Refresh lives in the toolbars of the tabs that read the
 * workspace); one 28px size and one 14px glyph for all of them and for the
 * tab's own ×.
 * The canvas is one strip: no split or pane rows anywhere. Every menu row
 * that has a key shows it, read from the same tables the keys are bound from.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { restoreNavigatorOS, setNavigatorOS } from '@/__tests__/helpers/navigator-os'
import { DockTabBar, type DockTabBarProps } from '@/components/WorkspacePanel/DockTabBar'
import type { DockOpenItem } from '@/components/WorkspacePanel/DockLauncher'
import type { DockTab } from '@/components/WorkspacePanel/dock-tabs'
import { requestDockAddMenu, useDockAddMenuRequest } from '@/components/WorkspacePanel/dock-add-menu-request'
import { APP_SHORTCUTS, DOCK_TAB_SHORTCUTS, ariaShortcut, shortcutLabel } from '@/lib/app-shortcuts'
import { getPlatform } from '@/hooks/use-platform'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { _resetTooltipTimingForTests } from '@/components/ui/tooltip'
import { hoverForTooltip } from '@/__tests__/helpers/tooltip'

beforeEach(() => {
  _resetKeyboardForTests()
  _resetTooltipTimingForTests()
  useDockAddMenuRequest.setState({ pending: false })
})
afterEach(() => {
  cleanup()
  restoreNavigatorOS()
})

const tab = (id: string): DockTab => ({ id, type: 'file', title: id, file: { name: id, path: id } } as unknown as DockTab)
const openItem: DockOpenItem = { id: 'review', label: 'Changes', group: 'view', run: () => {} }

function renderStrip(overrides: Partial<DockTabBarProps> = {}) {
  const props: DockTabBarProps = {
    tabs: ['a', 'b', 'c'].map(tab),
    activeTabId: 'a',
    workspace: '/repo',
    terminalMetas: [],
    mobile: false,
    os: 'macos',
    registerTabRef: () => {},
    onActivate: () => {},
    onClose: () => {},
    openItems: [openItem],
    maximized: false,
    onToggleMaximized: () => {},
    ...overrides,
  }
  // The labels follow the platform the hooks read, not the strip's `os` prop.
  setNavigatorOS(props.os === 'linux' ? 'linux' : 'macos')
  return render(<DockTabBar {...props} />)
}

/** The strip's action cluster: the last child of the strip (menus render in a portal). */
const cluster = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-dock-strip]')!.lastElementChild as HTMLElement
const names = (el: HTMLElement) => within(el).getAllByRole('button').map((button) => button.getAttribute('aria-label'))
/** A menu row's label and the key at its end ("" when it has none). */
const rows = (menu: HTMLElement): [string, string][] =>
  Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')).map((item) => [
    item.querySelector('span.flex-1')?.textContent ?? item.textContent ?? '',
    item.querySelector('kbd')?.textContent ?? '',
  ])

describe('tab strip actions', () => {
  it('has "+" and Maximize, in that order, and no Refresh button', () => {
    const { container } = renderStrip()
    expect(names(cluster(container))).toEqual(['Open in canvas', 'Maximize canvas'])
    expect(screen.queryByRole('button', { name: /^Refresh/ })).toBeNull()
  })

  it('draws every strip action as the shared Icon button, and the tab × at the same 16px', () => {
    const { container } = renderStrip({ maximized: true })
    const buttons = within(cluster(container)).getAllByRole('button')
    expect(buttons).toHaveLength(2)
    for (const button of buttons) {
      expect(button.hasAttribute('data-icon-button')).toBe(true)
      expect(button.querySelector('svg')?.getAttribute('width')).toBe('16')
      expect(button.className).toContain('size-8')
    }
    const close = container.querySelector('[data-dock-tab="a"] [data-dock-tab-close]')!
    expect(close.querySelector('svg')?.getAttribute('width')).toBe('16')
  })

  it('toggles Maximize', () => {
    const onToggleMaximized = mock(() => {})
    renderStrip({ onToggleMaximized })
    fireEvent.click(screen.getByRole('button', { name: /^Maximize canvas/ }))
    expect(onToggleMaximized).toHaveBeenCalledTimes(1)
  })

  it('puts a Restore label on Maximize once maximized, its key named for assistive tech', () => {
    renderStrip({ maximized: true })
    const restore = screen.getByRole('button', { name: 'Restore canvas' })
    expect(restore.getAttribute('aria-keyshortcuts')).toBe(ariaShortcut(APP_SHORTCUTS.maximizeDock, getPlatform().os))
  })
})

describe('no ⋯ menu', () => {
  it('has no More actions button at any width: Refresh is in the tab toolbars', () => {
    const desktop = renderStrip({ maximized: true })
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull()
    desktop.unmount()
    renderStrip({ mobile: true, maximized: null })
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull()
  })
})

describe('a view tab with a count', () => {
  const changes = { id: 'review', type: 'review', title: 'Changes' } as DockTab

  it('shows the changed files beside Changes, keeping its name "Changes"', () => {
    const { container } = renderStrip({ tabs: [changes, tab('a')], activeTabId: 'review', counts: { review: 3 } })
    const button = screen.getByRole('button', { name: 'Changes' })
    expect(button.textContent).toBe('Changes3')
    expect(button.getAttribute('aria-description')).toBe('3 changed files')
    const count = container.querySelector<HTMLElement>('[data-dock-tab-count]')!
    expect(count.className).toContain('font-mono')
    expect(count.className).toContain('text-(--color-text-muted)')
  })

  it('shows no count at zero', () => {
    const { container } = renderStrip({ tabs: [changes], activeTabId: 'review', counts: { review: 0 } })
    expect(container.querySelector('[data-dock-tab-count]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Changes' }).textContent).toBe('Changes')
  })
})

describe('tab titles', () => {
  it('sets file names in mono and terminals in the words font, as views', () => {
    const terminal = { id: 'terminal:1', type: 'terminal', title: 'Terminal 1', termId: '1' } as DockTab
    const { container } = renderStrip({ tabs: [tab('a.ts'), terminal], activeTabId: 'a.ts' })
    expect(container.querySelector('[data-dock-tab="a.ts"] [data-middle-cut]')!.className).toContain('font-mono')
    const termTitle = Array.from(container.querySelectorAll('[data-dock-tab="terminal:1"] span.truncate'))
    expect(termTitle.length).toBeGreaterThan(0)
    for (const span of termTitle) expect(span.className).not.toContain('font-mono')
  })
})

describe('the tab menu', () => {
  async function openTabMenu(overrides: Partial<DockTabBarProps> = {}) {
    renderStrip({
      onCloseOthers: () => {},
      onCloseToRight: () => {},
      onCloseAll: () => {},
      onMove: () => {},
      ...overrides,
    })
    fireEvent.contextMenu(screen.getByRole('button', { name: 'b' }))
    return screen.getByRole('menu', { name: 'Actions for b' })
  }

  it('shows ⌘W beside Close, and a separator before Close all', async () => {
    const menu = await openTabMenu()
    expect(rows(menu)[0]).toEqual(['Close', '⌘W'])
    const labels = rows(menu).map(([label]) => label)
    expect(labels.slice(0, 4)).toEqual(['Close', 'Close others', 'Close to the right', 'Close all'])
    const closeAll = within(menu).getByRole('menuitem', { name: 'Close all' })
    expect(closeAll.previousElementSibling?.getAttribute('role')).toBe('separator')
    // ...and Close all is not run on into the path below it.
    expect(closeAll.nextElementSibling?.getAttribute('role')).toBe('separator')
  })

  it('lists the closings and the path, no splits; what a drag or a key already does is left out', async () => {
    const menu = await openTabMenu()
    expect(rows(menu).map(([label]) => label)).toEqual([
      'Close', 'Close others', 'Close to the right', 'Close all', 'Copy path',
    ])
  })

  it('shows one menu at a time: "+" replaces a tab\'s menu, and a right click moves it to another tab', async () => {
    await openTabMenu()
    const container = document.body
    fireEvent.contextMenu(screen.getByRole('button', { name: 'c' }))
    expect(screen.getByRole('menu', { name: 'Actions for c' })).toBeTruthy()
    expect(screen.queryByRole('menu', { name: 'Actions for b' })).toBeNull()
    fireEvent.click(within(cluster(container)).getByRole('button', { name: 'Open in canvas' }))
    expect(screen.queryByRole('menu', { name: /^Actions for/ })).toBeNull()
    expect(within(cluster(container)).getByRole('button', { name: 'Open in canvas' }).getAttribute('aria-expanded')).toBe('true')
  })

  describe('New tab (⌘T)', () => {
    it('opens "Open in canvas" when asked while the strip is on screen', () => {
      renderStrip()
      expect(screen.queryByRole('menu', { name: 'Open in canvas' })).toBeNull()
      act(() => requestDockAddMenu())
      expect(screen.getByRole('menu', { name: 'Open in canvas' })).toBeTruthy()
      expect(useDockAddMenuRequest.getState().pending).toBe(false)
    })

    it('opens it once the strip mounts, for a canvas that was hidden when asked', () => {
      requestDockAddMenu()
      renderStrip()
      expect(screen.getByRole('menu', { name: 'Open in canvas' })).toBeTruthy()
      cleanup()
      // The request was used: the next mount opens nothing.
      renderStrip()
      expect(screen.queryByRole('menu', { name: 'Open in canvas' })).toBeNull()
    })

    it('opens it over an empty canvas too, which only points at "+"', () => {
      requestDockAddMenu()
      renderStrip({ tabs: [], activeTabId: undefined })
      expect(screen.getByRole('menu', { name: 'Open in canvas' })).toBeTruthy()
      expect(useDockAddMenuRequest.getState().pending).toBe(false)
    })

    it('names the key on "+", which keeps its name', async () => {
      renderStrip()
      const plus = screen.getByRole('button', { name: 'Open in canvas' })
      expect((await hoverForTooltip(() => userEvent.setup().hover(plus))).textContent).toBe(`Open in canvas (${shortcutLabel(APP_SHORTCUTS.newTab, getPlatform().os)})`)
    })
  })

  it('shows every key a row has: ⌘W', async () => {
    const menu = await openTabMenu()
    const keys = Object.fromEntries(rows(menu))
    expect(keys).toMatchObject({ Close: '⌘W' })
    // Rows with no key show none.
    expect(keys['Close others']).toBe('')
    expect(keys['Close all']).toBe('')
  })

  it('spells them for Windows and Linux too', async () => {
    const menu = await openTabMenu({ os: 'linux' })
    const keys = Object.fromEntries(rows(menu))
    expect(keys).toMatchObject({ Close: 'Ctrl+W' })
  })
})

describe('keys the menus spell still work', () => {
  it('⌥⇧→ / ⌥⇧← move the focused tab one place; other chords do not', () => {
    const onMove = mock((..._args: unknown[]) => {})
    renderStrip({ onMove })
    const b = screen.getByRole('button', { name: 'b' })

    fireEvent.keyDown(b, { key: 'ArrowRight', altKey: true, shiftKey: true })
    expect(onMove).toHaveBeenLastCalledWith('b', 2)
    fireEvent.keyDown(b, { key: 'ArrowLeft', altKey: true, shiftKey: true })
    expect(onMove).toHaveBeenLastCalledWith('b', 0)

    onMove.mockClear()
    fireEvent.keyDown(b, { key: 'ArrowRight', altKey: true, shiftKey: true, ctrlKey: true })
    fireEvent.keyDown(b, { key: 'ArrowRight', altKey: true, shiftKey: true, metaKey: true })
    fireEvent.keyDown(b, { key: 'ArrowRight', altKey: true })
    expect(onMove).not.toHaveBeenCalled()
  })
})

describe('the "All tabs" list', () => {
  const savedObserver = globalThis.ResizeObserver
  const widths = { scroll: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth'), client: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth') }

  beforeEach(() => {
    // A strip too narrow for its tabs: the list button shows.
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => 1000 })
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 100 })
  })
  afterEach(() => {
    globalThis.ResizeObserver = savedObserver
    for (const [name, descriptor] of [['scrollWidth', widths.scroll], ['clientWidth', widths.client]] as const) {
      if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor)
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]
    }
  })

  const ten = Array.from({ length: 10 }, (_, i) => tab(`t${i + 1}`))

  it('fades the clipped end of the strip and says how many tabs are out of sight', () => {
    // Tabs 100px wide from x=0 in a 100px strip: all but the first are cut off.
    const rect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const id = this.getAttribute('data-dock-tab')
      const index = id ? Number(id.slice(1)) - 1 : 0
      const left = id ? index * 100 : 0
      return { left, right: left + 100, top: 0, bottom: 28, width: 100, height: 28, x: left, y: 0, toJSON: () => ({}) } as DOMRect
    }
    try {
      const { container } = renderStrip({ tabs: ten, activeTabId: 't1' })
      const scroller = container.querySelector<HTMLElement>('[data-dock-tab-scroller]')!
      expect(scroller.getAttribute('data-clipped')).toBe('end')
      expect(scroller.className).toContain('mask-image')
      const list = within(cluster(container)).getByRole('button', { name: 'All tabs (10)' })
      expect(list.textContent).toBe('+9')
      expect(list.getAttribute('aria-description')).toBe('9 out of sight')
      expect(list.getAttribute('data-slot')).toBe('button')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect
    }
  })

  it('scrolls the active tab, its × included, fully into view', () => {
    // Tabs 100px wide in a 100px strip; t3 is active, from x=200 to 300.
    const rect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const id = this.getAttribute('data-dock-tab')
      const index = id ? Number(id.slice(1)) - 1 : 0
      const left = id ? index * 100 - (this.closest('[data-dock-tab-scroller]') as HTMLElement).scrollLeft : 0
      return { left, right: left + 100, top: 0, bottom: 28, width: 100, height: 28, x: left, y: 0, toJSON: () => ({}) } as DOMRect
    }
    try {
      const { container } = renderStrip({ tabs: ten, activeTabId: 't3' })
      const scroller = container.querySelector<HTMLElement>('[data-dock-tab-scroller]')!
      expect(scroller.scrollLeft).toBe(200)
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect
    }
  })

  it('keeps the active tab whole as the tab list button, then its count, take room from the strip', () => {
    let resized = () => {}
    globalThis.ResizeObserver = class {
      constructor(notify: () => void) { resized = notify }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    // The strip shows t1 and t2 whole, until it narrows.
    let strip = 200
    const rect = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const id = this.getAttribute('data-dock-tab')
      const left = id ? (Number(id.slice(1)) - 1) * 100 - (this.closest('[data-dock-tab-scroller]') as HTMLElement).scrollLeft : 0
      const width = id ? 100 : strip
      return { left, right: left + width, top: 0, bottom: 28, width, height: 28, x: left, y: 0, toJSON: () => ({}) } as DOMRect
    }
    try {
      const { container } = renderStrip({ tabs: ten, activeTabId: 't2' })
      const scroller = container.querySelector<HTMLElement>('[data-dock-tab-scroller]')!
      const narrow = (to: number) => act(() => { strip = to; resized() })
      narrow(150)
      expect(scroller.scrollLeft).toBe(50)
      narrow(130)
      expect(scroller.scrollLeft).toBe(70)
      // Scrolled away by hand, it stays where the user put it.
      scroller.scrollLeft = 500
      narrow(120)
      expect(scroller.scrollLeft).toBe(500)
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect
    }
  })

  it('spells ⌘1–⌘8 by position and ⌘9 on the last tab, as the keys pick them', async () => {
    const { container } = renderStrip({ tabs: ten, activeTabId: 't1', numberKeys: true })
    await userEvent.setup().click(within(cluster(container)).getByRole('button', { name: 'All tabs (10)' }))
    const menu = screen.getByRole('menu', { name: 'All tabs' })
    const keys = within(menu).getAllByRole('menuitemradio').map((row) => row.querySelector('kbd')?.textContent ?? '')

    const key = (name: (typeof DOCK_TAB_SHORTCUTS)[number]) => shortcutLabel(APP_SHORTCUTS[name], 'macos')
    expect(keys).toEqual([
      key('dockTab1'), key('dockTab2'), key('dockTab3'), key('dockTab4'), key('dockTab5'), key('dockTab6'), key('dockTab7'), key('dockTab8'),
      '', // the 9th of ten has no number: ⌘9 is the last tab
      key('dockTab9'),
    ])
    expect(keys[0]).toBe('⌘1')
    expect(keys[9]).toBe('⌘9')
  })

  it('a strip of three spells ⌘1–⌘3', async () => {
    const { container } = renderStrip({ tabs: ten.slice(0, 3), activeTabId: 't1', numberKeys: true })
    // Not overflowing by count: the list button needs more than one tab, which it has.
    await userEvent.setup().click(within(cluster(container)).getByRole('button', { name: 'All tabs (3)' }))
    const keys = within(screen.getByRole('menu', { name: 'All tabs' })).getAllByRole('menuitemradio').map((row) => row.querySelector('kbd')?.textContent)
    expect(keys).toEqual(['⌘1', '⌘2', '⌘3'])
  })

  it('spells none where the keys do not reach: a browser', async () => {
    const { container } = renderStrip({ tabs: ten, activeTabId: 't1' })
    await userEvent.setup().click(within(cluster(container)).getByRole('button', { name: 'All tabs (10)' }))
    expect(screen.getByRole('menu', { name: 'All tabs' }).querySelector('kbd')).toBeNull()
  })
})

describe('the tabs', () => {
  // design/redesign.md → Stage icons and words: tabs are words; the ×, "+"
  // and Maximize stay icons.
  it('are text only: no glyph beside the title', () => {
    const tabs: DockTab[] = [
      tab('a'),
      { id: 'review', type: 'review', title: 'Changes' } as DockTab,
      { id: 'plan', type: 'plan', title: 'Plan' } as DockTab,
    ]
    const { container } = renderStrip({ tabs })
    for (const node of container.querySelectorAll<HTMLElement>('[data-dock-tab]')) {
      const svgs = Array.from(node.querySelectorAll('svg')).filter((svg) => !svg.closest('[data-dock-tab-close]'))
      expect(svgs).toHaveLength(0)
    }
  })
})

describe('the tab ×', () => {
  it('is the shared CloseButton at row size, named for its tab', () => {
    const { container } = renderStrip()
    for (const id of ['a', 'b', 'c']) {
      const close = container.querySelector<HTMLElement>(`[data-dock-tab="${id}"] [data-dock-tab-close]`)!
      expect(close.getAttribute('aria-label')).toBe(`Close ${id}`)
      expect(close.hasAttribute('data-close-button')).toBe(true)
      expect(close.className).toContain('size-6')
      expect(close.className).toContain('pointer-coarse:size-9')
    }
  })

  // The hint opens after the shared hover delay; each tab gets its own render so
  // one hint's exit never has to finish before the next is read.
  it('hints "Close tab (⌘W)" on the open tab, the one ⌘W closes', async () => {
    const { container } = renderStrip()
    const close = container.querySelector<HTMLElement>('[data-dock-tab="a"] [data-dock-tab-close]')!
    expect((await hoverForTooltip(() => userEvent.setup().hover(close))).textContent).toBe(`Close tab (${shortcutLabel(APP_SHORTCUTS.closeTab, getPlatform().os)})`)
  })

  it('hints "Close tab" on a tab that is not open (⌘W does not close it)', async () => {
    const { container } = renderStrip()
    const close = container.querySelector<HTMLElement>('[data-dock-tab="b"] [data-dock-tab-close]')!
    expect((await hoverForTooltip(() => userEvent.setup().hover(close))).textContent).toBe('Close tab')
  })

  it('closes its tab', () => {
    const onClose = mock((..._args: unknown[]) => {})
    const { container } = renderStrip({ onClose })
    fireEvent.click(container.querySelector('[data-dock-tab="b"] [data-dock-tab-close]')!)
    expect(onClose).toHaveBeenCalledWith('b')
  })
})

// The strip is the canvas's header: in the desktop app its free space moves
// the window, as the chat header does. A tab is pressed to pick it or drag it
// along the strip, so it never moves the window.
describe('moving the window by the strip', () => {
  const press = (node: Element, detail = 1) => fireEvent.mouseDown(node, { buttons: 1, detail })

  it('starts a window drag from the free end, the lead and the action cluster', () => {
    const onMouseDown = mock((..._args: unknown[]) => {})
    const { container } = renderStrip({ dragHandlers: { onMouseDown }, lead: <div data-testid="lead" />, covering: true })
    press(container.querySelector('[data-dock-strip-gap]')!)
    press(screen.getByTestId('lead'))
    press(cluster(container))
    expect(onMouseDown).toHaveBeenCalledTimes(3)
  })

  it('leaves a press on a tab, its padding or its × to the tab', () => {
    const onMouseDown = mock((..._args: unknown[]) => {})
    const terminal = { id: 't', type: 'terminal', title: 'zsh', termId: 'term-1' } as unknown as DockTab
    const { container } = renderStrip({ dragHandlers: { onMouseDown }, tabs: [tab('a'), terminal] })
    for (const id of ['a', 't']) {
      const node = container.querySelector(`[data-dock-tab="${id}"]`)!
      press(node)
      press(node.querySelector('button')!)
      press(node.querySelector('[data-dock-tab-close]') ?? node.lastElementChild!)
    }
    expect(onMouseDown).not.toHaveBeenCalled()
  })

  it('hands a double-click on the free end to the window, as the session header does, and opens no menu', () => {
    const onMouseDown = mock((..._args: unknown[]) => {})
    const { container } = renderStrip({ dragHandlers: { onMouseDown } })
    const gap = container.querySelector('[data-dock-strip-gap]')!
    press(gap, 2)
    fireEvent.doubleClick(gap, { clientX: 120, clientY: 18 })
    expect(onMouseDown).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
