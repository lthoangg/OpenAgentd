import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { TerminalKeyBar } from '@/components/Terminal/TerminalKeyBar'
import type { ModifierState } from '@/components/Terminal/terminal-modifiers'

afterEach(() => {
  cleanup()
  localStorage.removeItem('oad:terminal-key-page')
})

function renderBar(overrides: { ctrl?: ModifierState; alt?: ModifierState; keyboardUp?: boolean } = {}) {
  const props = {
    onKey: mock((..._args: unknown[]) => {}),
    onModifier: mock((..._args: unknown[]) => {}),
    onToggleKeyboard: mock(() => {}),
    onMore: mock(() => {}),
  }
  render(
    <TerminalKeyBar
      {...props}
      modifiers={{ ctrl: overrides.ctrl ?? 'off', alt: overrides.alt ?? 'off' }}
      keyboardUp={overrides.keyboardUp ?? true}
    />,
  )
  return props
}

/** Each key's name, in bar order. */
const keyOrder = (root: Element = screen.getByRole('toolbar')) =>
  Array.from(root.querySelectorAll('button')).map((button) => button.getAttribute('aria-label') ?? button.textContent)

const PAGE_1 = ['Esc', 'Tab', 'Ctrl', 'Send Ctrl+C (interrupt)', 'Arrow left', 'Arrow up', 'Arrow down', 'Arrow right', 'Enter']
const PAGE_2 = ['Alt', 'Shift+Tab', '|', '/', '~', '-', 'Home', 'End']

/** A finger on a key: down, then lifted where it was. */
function tap(element: HTMLElement) {
  fireEvent.pointerDown(element, { pointerType: 'touch' })
  fireEvent.pointerUp(element, { pointerType: 'touch' })
  fireEvent.click(element)
}

describe('TerminalKeyBar', () => {
  it('two pages of keys that swipe sideways, then ⋯ and the keyboard key, which never move', () => {
    renderBar({ keyboardUp: true })
    const [first, second] = screen.getAllByRole('group')
    expect(first!.getAttribute('aria-label')).toBe('Keys, page 1 of 2')
    expect(second!.getAttribute('aria-label')).toBe('Keys, page 2 of 2')
    expect(keyOrder(first!)).toEqual(PAGE_1)
    expect(keyOrder(second!)).toEqual(PAGE_2)
    expect(keyOrder()).toEqual([...PAGE_1, ...PAGE_2, 'More terminal actions', 'Hide keyboard'])
    // The pages scroll and snap; the bar itself does not.
    expect(first!.parentElement!.className).toContain('snap-x')
    expect(screen.getByRole('toolbar').className).not.toContain('overflow-x')
  })

  it('keeps every key in its place with the keyboard down; only the keyboard key turns to Show', () => {
    renderBar({ keyboardUp: false })
    expect(keyOrder().at(-1)).toBe('Show keyboard')
  })

  it('keys are 44px tall', () => {
    renderBar()
    expect(screen.getByText('Esc').className).toContain('h-11')
  })

  it('sends each key as its bytes', () => {
    const { onKey } = renderBar()
    for (const name of ['Esc', 'Tab', 'Send Ctrl+C (interrupt)', 'Enter', 'Arrow up', 'Shift+Tab', '|', '/', '~', '-', 'Home', 'End']) {
      tap(screen.getByRole('button', { name }))
    }
    expect(onKey.mock.calls.map(([seq]) => seq)).toEqual(['\x1b', '\t', '\x03', '\r', '\x1b[A', '\x1b[Z', '|', '/', '~', '-', '\x1b[H', '\x1b[F'])
  })

  it('an arrow sends on lift, so a swipe that starts on it sends nothing', () => {
    const { onKey } = renderBar()
    const left = screen.getByLabelText('Arrow left')
    fireEvent.pointerDown(left, { pointerType: 'touch' })
    expect(onKey).not.toHaveBeenCalled()
    // The browser takes the finger for the page swipe.
    fireEvent.pointerCancel(left, { pointerType: 'touch' })
    fireEvent.click(left)
    expect(onKey).not.toHaveBeenCalled()
  })

  it('an arrow held repeats, and its lift adds nothing', async () => {
    const { onKey } = renderBar()
    const left = screen.getByLabelText('Arrow left')
    fireEvent.pointerDown(left, { pointerType: 'touch' })
    await waitFor(() => expect(onKey.mock.calls.length).toBeGreaterThan(1), { timeout: 3000 })
    fireEvent.pointerUp(left, { pointerType: 'touch' })
    const held = onKey.mock.calls.length
    fireEvent.click(left)
    expect(onKey.mock.calls.length).toBe(held)
    expect(onKey.mock.calls.every(([seq]) => seq === '\x1b[D')).toBe(true)
  }, 10_000)

  it('an arrow pressed from the keyboard or a screen reader sends once', () => {
    const { onKey } = renderBar()
    fireEvent.click(screen.getByLabelText('Arrow right'))
    expect(onKey.mock.calls).toEqual([['\x1b[C']])
  })

  it('Ctrl and Alt show armed and locked, and report presses', () => {
    const { onModifier } = renderBar({ ctrl: 'once', alt: 'locked' })
    const ctrl = screen.getByRole('button', { name: 'Ctrl' })
    expect(ctrl.getAttribute('aria-pressed')).toBe('true')
    expect(ctrl.className).toContain('bg-(--color-fill-selected)')
    expect(ctrl.className).not.toContain('bg-(--bg-key)')
    // A press steps off the wash the key rests on, or it gives no answer.
    expect(screen.getByRole('button', { name: 'Esc' }).className).toContain('active:bg-(--color-fill-key-hover)')
    const alt = screen.getByRole('button', { name: 'Alt, locked' })
    expect(alt.getAttribute('aria-pressed')).toBe('true')
    expect(alt.getAttribute('data-locked')).toBe('')
    expect(ctrl.getAttribute('data-locked')).toBeNull()
    fireEvent.click(ctrl)
    fireEvent.click(alt)
    expect(onModifier.mock.calls).toEqual([['ctrl'], ['alt']])
  })

  it('⋯ opens the actions and sends nothing', () => {
    const { onMore, onKey } = renderBar()
    fireEvent.click(screen.getByRole('button', { name: 'More terminal actions' }))
    expect(onMore).toHaveBeenCalledTimes(1)
    expect(onKey).not.toHaveBeenCalled()
  })

  it('the keyboard key toggles the keyboard without sending a key', () => {
    const props = renderBar({ keyboardUp: true })
    fireEvent.click(screen.getByLabelText('Hide keyboard'))
    expect(props.onToggleKeyboard).toHaveBeenCalledTimes(1)
    expect(props.onKey).not.toHaveBeenCalled()
  })

  it('opts out of edge swipe; only the pages pan, sideways', () => {
    renderBar()
    const toolbar = screen.getByRole('toolbar')
    expect(toolbar.getAttribute('data-swipe-ignore')).not.toBeNull()
    expect(toolbar.className).toContain('touch-none')
    expect(screen.getAllByRole('group')[0]!.parentElement!.className).toContain('touch-pan-x')
  })

  it('opens on the page last used on this device', () => {
    localStorage.setItem('oad:terminal-key-page', '2')
    renderBar()
    expect(screen.getAllByRole('group')[0]!.parentElement!.getAttribute('data-page')).toBe('2')
  })
})
