/**
 * TerminalView end to end in the DOM: the real view (the app-wide stub is
 * bypassed with ``?real``) over the real store, with a fake xterm and socket.
 * Covers the flows a person uses: right-click with a mouse; on touch a hold
 * that selects (and its bar and ⋯ sheet), the drag that scrolls, the key bar
 * and the command field.
 */
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { fakeMatchMedia } from '@/__tests__/helpers/comp-nz/module-stubs'
import { act, cleanup, within, fireEvent, render, screen, waitFor } from '@testing-library/react'

const fn = (impl: (...args: never[]) => unknown) => mock(impl as unknown as (...args: unknown[]) => unknown)

// ── A fake xterm: a buffer of rows, a selection, paste through onData ───────
const ROWS = ['$ cargo test', 'test a ... ok', 'test b ... FAILED', 'assertion failed: x == 1', '$']
const dataHandlers: Array<(data: string) => void> = []
const typed = (data: string) => dataHandlers.forEach((handler) => handler(data))
let selection = ''
const term = {
  element: undefined as HTMLElement | undefined,
  options: {} as Record<string, unknown>,
  rows: 24,
  cols: 80,
  modes: { mouseTrackingMode: 'none' },
  scrollLines: fn((_lines: number) => {}),
  scrollToBottom: fn(() => {}),
  write: fn(() => {}),
  dispose: fn(() => {}),
  focus: fn(() => {}),
  blur: fn(() => {}),
  clear: fn(() => {}),
  open: fn((el: HTMLElement) => {
    term.element = document.createElement('div')
    el.appendChild(term.element)
  }),
  onData: fn((handler: (data: string) => void) => {
    dataHandlers.push(handler)
    return { dispose: () => { dataHandlers.splice(dataHandlers.indexOf(handler), 1) } }
  }),
  paste: fn((text: string) => typed(text)),
  hasSelection: () => selection !== '',
  getSelection: () => selection,
  selectAll: fn(() => { selection = ROWS.join('\n') }),
  // xterm's select: ``length`` cells from (column, row), across rows.
  select: fn((column: number, row: number, length: number) => {
    const lines: string[] = []
    for (let at = row * term.cols + column, end = at + length; at < end;) {
      const y = Math.floor(at / term.cols)
      const x = at % term.cols
      const take = Math.min(term.cols - x, end - at)
      lines.push((ROWS[y] ?? '').padEnd(term.cols).slice(x, x + take).trimEnd())
      at += take
    }
    selection = lines.join('\n')
  }),
  clearSelection: fn(() => { selection = '' }),
  onSelectionChange: () => ({ dispose: () => {} }),
  buffer: {
    active: {
      type: 'normal' as 'normal' | 'alternate',
      length: ROWS.length,
      viewportY: 0,
      getLine: (y: number) => (ROWS[y] === undefined ? undefined : { isWrapped: false, translateToString: () => ROWS[y]! }),
    },
  },
}

mock.module('@/components/Terminal/xterm-instance', () => ({
  createXterm: (options: { fontSize: number }) => {
    term.options.fontSize = options.fontSize
    return { term, fit: { fit: () => {} }, onFindRequest: () => () => {}, setFileOpener: () => {} }
  },
}))

const sent: string[] = []
mock.module('@/api/terminal', () => ({
  connectTerminal: fn(async () => ({
    sendInput: (data: string) => { sent.push(data) },
    sendResize: () => {},
    close: () => {},
  })),
}))

const { useTerminalStore, _resetTerminalStoreForTests } = await import('@/stores/useTerminalStore')
// The real view: setup.ts stubs '@/components/Terminal/TerminalView' app-wide,
// and a query string is a different module to the registry.
const REAL_VIEW: string = '../../../components/Terminal/TerminalView.tsx?real'
const { TerminalView } = (await import(REAL_VIEW)) as typeof import('@/components/Terminal/TerminalView')
const { onComposerInsert } = await import('@/lib/composer/composer-insert')

const realMatchMedia = window.matchMedia
/** A phone (narrow, touch) or a desktop window (wide, mouse). */
function device(kind: 'phone' | 'desktop') {
  window.matchMedia = fakeMatchMedia(() => kind === 'phone')
}

async function openTerminal() {
  const id = useTerminalStore.getState().open({ workspace: '/repo' }, '/repo')
  render(<TerminalView sessionId={id} />)
  await waitFor(() => expect(useTerminalStore.getState().sessions[id]?.shellState.kind).toBe('connected'))
  return id
}

/** The soft keyboard up or down, as the mobile viewport guards mark it. */
function keyboard(open: boolean) {
  if (open) document.documentElement.setAttribute('data-keyboard-open', '')
  else document.documentElement.removeAttribute('data-keyboard-open')
}

const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)))

/** A finger on the terminal surface. */
function touch(type: 'pointerDown' | 'pointerMove' | 'pointerUp', x: number, y: number, pointerId = 1) {
  fireEvent[type](screen.getByTestId('terminal-surface'), { pointerType: 'touch', pointerId, clientX: x, clientY: y })
}

beforeEach(() => {
  _resetTerminalStoreForTests()
  sent.length = 0
  selection = ''
  term.element = undefined
  term.buffer.active.type = 'normal'
  term.scrollLines.mockClear()
  term.select.mockClear()
  localStorage.removeItem('oad:terminal-font-size')
  term.paste.mockClear()
  keyboard(false)
})
afterEach(() => {
  cleanup()
  window.matchMedia = realMatchMedia
  window.getSelection()?.removeAllRanges()
})

describe('desktop: right-click in the terminal', () => {
  it("opens the terminal's own menu, and its rows act on the terminal", async () => {
    device('desktop')
    await openTerminal()
    const surface = screen.getByTestId('terminal-surface')
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })
    act(() => { surface.dispatchEvent(event) })
    // The webview's own menu is suppressed.
    expect(event.defaultPrevented).toBe(true)
    expect(screen.getAllByRole('menuitem')).toHaveLength(6)
    expect(screen.queryByRole('menuitem', { name: /Select text/ })).toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: /Select all/ }))
    expect(term.selectAll).toHaveBeenCalled()
    expect(screen.queryByRole('menuitem')).toBeNull()

    act(() => { surface.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })) })
    fireEvent.click(screen.getByRole('menuitem', { name: /Clear/ }))
    expect(term.clear).toHaveBeenCalled()
  })

  it('shows no key bar', async () => {
    device('desktop')
    await openTerminal()
    expect(screen.queryByRole('toolbar', { name: 'Terminal keys' })).toBeNull()
  })
})

/** The client point over a cell, at 13px text (7.8 × 15.6px cells, from the screen's top-left). */
const cell = (col: number, row: number) => ({ x: col * 7.8 + 2, y: row * 15.6 + 5 })

/** Hold a finger on a cell past the long-press time, optionally drag it to another, then lift. */
async function hold(from: { x: number; y: number }, to?: { x: number; y: number }) {
  touch('pointerDown', from.x, from.y)
  await wait(600)
  if (to) touch('pointerMove', to.x, to.y)
  touch('pointerUp', (to ?? from).x, (to ?? from).y)
}

/** Whether the browser's touchend after the last lift was stopped (no mouse events, no click, no focus). */
function liftStopped() {
  const event = new TouchEvent('touchend', { bubbles: true, cancelable: true })
  screen.getByTestId('terminal-surface').dispatchEvent(event)
  return event.defaultPrevented
}

/** Press a control as a finger does: the press, then its click. */
function press(element: HTMLElement) {
  fireEvent.pointerDown(element, { pointerType: 'touch' })
  fireEvent.click(element)
}

function clipboard(text = '') {
  const written: string[] = []
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { readText: async () => text, writeText: async (value: string) => { written.push(value) } },
  })
  return written
}

describe('phone: hold to select', () => {
  it('a hold selects the word under the finger, with handles and a bar; Copy copies it', async () => {
    device('phone')
    const written = clipboard()
    await openTerminal()
    await hold(cell(2, 1))
    // "test" of "test a ... ok": xterm draws it, the bar sits over it.
    expect(term.select).toHaveBeenLastCalledWith(0, 1, 4)
    expect(screen.getByTestId('selection-handle-start')).toBeInTheDocument()
    expect(screen.getByTestId('selection-handle-end')).toBeInTheDocument()
    await act(async () => press(screen.getByRole('button', { name: 'Copy' })))
    expect(written).toEqual(['test'])
    // Copied: the selection and its bar go.
    expect(screen.queryByRole('toolbar', { name: 'Selection' })).toBeNull()
  })

  it('a hold then a drag steers the cursor: arrow keys per cell, the pad shows the way, nothing stays selected', async () => {
    device('phone')
    await openTerminal()
    touch('pointerDown', cell(5, 1).x, cell(5, 1).y)
    await wait(600)
    touch('pointerMove', cell(8, 1).x, cell(8, 1).y)
    expect(sent.filter((data) => data === '\x1b[C')).toHaveLength(3)
    expect(screen.getByTestId('terminal-steer-pad').getAttribute('data-direction')).toBe('right')
    // Back to a cell and a bit right of the start: the arrows it owes, the other way.
    touch('pointerMove', cell(6, 1).x + 3, cell(6, 1).y)
    expect(sent.filter((data) => data === '\x1b[D')).toHaveLength(2)
    expect(screen.getByTestId('terminal-steer-pad').getAttribute('data-direction')).toBe('left')
    touch('pointerUp', cell(6, 1).x + 3, cell(6, 1).y)
    expect(screen.queryByTestId('terminal-steer-pad')).toBeNull()
    expect(selection).toBe('')
    expect(screen.queryByRole('toolbar', { name: 'Selection' })).toBeNull()
  })

  it('a selection widened by its handle across lines goes to the chat exactly', async () => {
    device('phone')
    await openTerminal()
    await hold(cell(0, 2))
    const end = screen.getByTestId('selection-handle-end')
    const target = cell(23, 3)
    fireEvent.pointerDown(end, { pointerType: 'touch', pointerId: 7, clientX: target.x, clientY: target.y + 10 })
    fireEvent.pointerMove(end, { pointerType: 'touch', pointerId: 7, clientX: target.x, clientY: target.y + 10 })
    fireEvent.pointerUp(end, { pointerType: 'touch', pointerId: 7 })
    expect(selection).toBe('test b ... FAILED\nassertion failed: x == 1')
    const inserted: string[] = []
    const off = onComposerInsert((block) => inserted.push(block))
    try {
      press(screen.getByRole('button', { name: 'Add to chat' }))
    } finally {
      off()
    }
    expect(inserted).toHaveLength(1)
    expect(inserted[0]).toContain('test b ... FAILED\nassertion failed: x == 1')
    expect(inserted[0]).not.toContain('test a ... ok')
  })

  it('a handle drag moves that end of the selection', async () => {
    device('phone')
    await openTerminal()
    await hold(cell(2, 1))
    const end = screen.getByTestId('selection-handle-end')
    // The finger sits on the knob below the row it moves.
    const target = cell(5, 2)
    fireEvent.pointerDown(end, { pointerType: 'touch', pointerId: 7, clientX: target.x, clientY: target.y + 10 })
    expect(screen.queryByRole('toolbar', { name: 'Selection' })).toBeNull()
    fireEvent.pointerMove(end, { pointerType: 'touch', pointerId: 7, clientX: target.x, clientY: target.y + 10 })
    fireEvent.pointerUp(end, { pointerType: 'touch', pointerId: 7 })
    expect(selection).toBe('test a ... ok\ntest b')
    expect(screen.getByRole('toolbar', { name: 'Selection' })).toBeInTheDocument()
  })

  it("a hold on a blank cell offers Paste, which goes through xterm's paste (bracketed)", async () => {
    device('phone')
    clipboard('one\ntwo\nthree')
    await openTerminal()
    await hold(cell(10, 4))
    expect(term.select).not.toHaveBeenCalled()
    const bar = screen.getByRole('toolbar', { name: 'Selection' })
    expect(Array.from(bar.querySelectorAll('button')).map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Paste', 'Select all', 'More actions'])
    await act(async () => press(screen.getByRole('button', { name: 'Paste' })))
    expect(term.paste).toHaveBeenCalledWith('one\ntwo\nthree')
  })

  it('⋯ on the selection bar and ⋯ in the key bar open the same actions: Paste, Find, Select all, Clear', async () => {
    device('phone')
    clipboard('from the clipboard')
    await openTerminal()
    await hold(cell(10, 4))
    press(screen.getByRole('button', { name: 'More actions' }))
    const names = async () => Array.from((await screen.findByRole('dialog', { name: 'Terminal' })).querySelectorAll('button')).map((b) => b.textContent)
    expect(await names()).toEqual(['Paste', 'Find', 'Select all', 'Larger text', 'Smaller text', 'Clear'])
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Terminal' })).toBeNull())
    press(screen.getByRole('button', { name: 'More terminal actions' }))
    expect(await names()).toEqual(['Paste', 'Find', 'Select all', 'Larger text', 'Smaller text', 'Clear'])
    await act(async () => press(screen.getByRole('button', { name: 'Paste' })))
    expect(term.paste).toHaveBeenCalledWith('from the clipboard')
  })

  it('a tap after a selection clears it', async () => {
    device('phone')
    await openTerminal()
    await hold(cell(2, 1))
    expect(selection).toBe('test')
    touch('pointerDown', 200, 200)
    touch('pointerUp', 200, 200)
    expect(selection).toBe('')
    expect(screen.queryByRole('toolbar', { name: 'Selection' })).toBeNull()
    // Only that: the release is stopped, so xterm takes no click and the keyboard stays down.
    expect(liftStopped()).toBe(true)
  })

  it('a tap with nothing selected is left to xterm, which brings the keyboard up', async () => {
    device('phone')
    await openTerminal()
    touch('pointerDown', 200, 200)
    touch('pointerUp', 200, 200)
    expect(liftStopped()).toBe(false)
  })
})

describe('phone: key bar', () => {
  it('sends Ctrl+← as a word jump and releases Ctrl', async () => {
    device('phone')
    keyboard(true)
    await openTerminal()
    fireEvent.click(screen.getByRole('button', { name: 'Ctrl' }))
    expect(screen.getByRole('button', { name: 'Ctrl' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Arrow left' }))
    expect(sent).toEqual(['\x1b[1;5D'])
    expect(screen.getByRole('button', { name: 'Ctrl' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('a quick second tap locks Ctrl for every key until it is tapped again', async () => {
    device('phone')
    keyboard(true)
    await openTerminal()
    const ctrl = () => screen.getByRole('button', { name: /^Ctrl/ })
    fireEvent.click(ctrl())
    fireEvent.click(ctrl())
    expect(ctrl().getAttribute('aria-label')).toBe('Ctrl, locked')
    act(() => typed('c'))
    act(() => typed('d'))
    expect(sent).toEqual(['\x03', '\x04'])
    expect(ctrl()).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(ctrl())
    expect(ctrl()).toHaveAttribute('aria-pressed', 'false')
    act(() => typed('c'))
    expect(sent.at(-1)).toBe('c')
  })

  it("with the keyboard down, answers a prompt (↓ then Enter), and no key brings the keyboard up", async () => {
    device('phone')
    await openTerminal()
    term.focus.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Arrow down' }))
    fireEvent.click(screen.getByRole('button', { name: 'Enter' }))
    expect(sent).toEqual(['\x1b[B', '\r'])
    expect(term.focus).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Show keyboard' }))
    expect(term.focus).toHaveBeenCalled()
  })
})

describe('phone: the keyboard coming up', () => {
  it('scrolls the terminal to its prompt, even when the output was scrolled back', async () => {
    device('phone')
    await openTerminal()
    term.scrollToBottom.mockClear()
    fireEvent.focus(term.element!)
    act(() => keyboard(true))
    await waitFor(() => expect(term.scrollToBottom).toHaveBeenCalled())
  })

  it('a key keeps the keyboard on the terminal while it is up', async () => {
    device('phone')
    keyboard(true)
    await openTerminal()
    term.focus.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Esc' }))
    expect(term.focus).toHaveBeenCalled()
  })
})

describe('phone: touch gestures on the terminal', () => {
  it('a drag scrolls the scrollback: down shows older output', async () => {
    device('phone')
    await openTerminal()
    touch('pointerDown', 50, 100)
    touch('pointerMove', 50, 112)
    touch('pointerMove', 50, 200)
    // 88px at 13px text (15.6px rows): five lines back.
    expect(term.scrollLines.mock.calls[0]).toEqual([-5])
    touch('pointerUp', 50, 200)
    expect(sent).toEqual([])
  })

  it('in a full-screen program a drag is wheel events, which xterm turns into arrows', async () => {
    device('phone')
    await openTerminal()
    term.buffer.active.type = 'alternate'
    const wheels: number[] = []
    term.element!.addEventListener('wheel', (event) => wheels.push((event as WheelEvent).deltaY))
    touch('pointerDown', 50, 200)
    touch('pointerMove', 50, 188)
    touch('pointerMove', 50, 150)
    touch('pointerUp', 50, 150)
    expect(wheels.slice(0, 2)).toEqual([1, 1])
    expect(term.scrollLines).not.toHaveBeenCalled()
  })

  it('typing ends a fling, so the screen stays at the prompt the keys scrolled to', async () => {
    device('phone')
    await openTerminal()
    touch('pointerDown', 50, 100)
    for (let y = 120; y <= 400; y += 40) touch('pointerMove', 50, y)
    touch('pointerUp', 50, 400)
    await wait(50)
    const flung = term.scrollLines.mock.calls.length
    act(() => typed('a'))
    const typedAt = term.scrollLines.mock.calls.length
    await wait(100)
    expect(typedAt).toBeGreaterThanOrEqual(flung)
    expect(term.scrollLines.mock.calls.length).toBe(typedAt)
  })

  it('a pinch sets the terminal text size on this device, 10–20px, with a label while it changes; nothing else', async () => {
    device('phone')
    await openTerminal()
    touch('pointerDown', 100, 100, 1)
    touch('pointerDown', 200, 100, 2)
    // 100px apart, then 130: 13px × 1.3 ≈ 17.
    touch('pointerMove', 230, 100, 2)
    expect(term.options.fontSize).toBe(17)
    expect(screen.getByText('Text size 17')).toBeInTheDocument()
    // Far apart: held at 20.
    touch('pointerMove', 400, 100, 2)
    expect(term.options.fontSize).toBe(20)
    touch('pointerUp', 400, 100, 2)
    touch('pointerUp', 100, 100, 1)
    expect(localStorage.getItem('oad:terminal-font-size')).toBe('20')
    expect(term.scrollLines).not.toHaveBeenCalled()
    expect(sent).toEqual([])
    // A pinch in from there, past the floor: 10.
    touch('pointerDown', 100, 100, 1)
    touch('pointerDown', 300, 100, 2)
    touch('pointerMove', 110, 100, 2)
    touch('pointerUp', 110, 100, 2)
    touch('pointerUp', 100, 100, 1)
    expect(term.options.fontSize).toBe(10)
  })

  it('⋯ has Larger and Smaller text, which stay open, and Text size from Settings once one was picked', async () => {
    device('phone')
    await openTerminal()
    press(screen.getByRole('button', { name: 'More terminal actions' }))
    const sheet = await screen.findByRole('dialog', { name: 'Terminal' })
    expect(within(sheet).queryByRole('button', { name: 'Text size from Settings' })).toBeNull()
    press(within(sheet).getByRole('button', { name: /^Larger text/ }))
    press(within(sheet).getByRole('button', { name: /^Larger text/ }))
    expect(term.options.fontSize).toBe(15)
    press(within(sheet).getByRole('button', { name: /^Smaller text/ }))
    expect(term.options.fontSize).toBe(14)
    expect(localStorage.getItem('oad:terminal-font-size')).toBe('14')
    press(within(sheet).getByRole('button', { name: 'Text size from Settings' }))
    await waitFor(() => expect(term.options.fontSize).toBe(13))
    expect(localStorage.getItem('oad:terminal-font-size')).toBeNull()
  })

  it('a double tap sends nothing', async () => {
    device('phone')
    await openTerminal()
    for (let i = 0; i < 2; i++) {
      touch('pointerDown', 40, 40)
      touch('pointerUp', 40, 40)
    }
    expect(sent).toEqual([])
  })
})
