import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { TerminalKeyBar } from '@/components/Terminal/TerminalKeyBar'

afterEach(cleanup)

function renderBar(overrides: Partial<{
  onKey: (data: string) => void
  ctrlArmed: boolean
  onCtrlToggle: () => void
  keyboardUp: boolean
  onToggleKeyboard: () => void
  onMore: () => void
}> = {}) {
  const props = {
    onKey: mock(() => {}),
    onCtrlToggle: mock(() => {}),
    onToggleKeyboard: mock(() => {}),
    onMore: mock(() => {}),
    ...overrides,
  }
  render(<TerminalKeyBar {...props} ctrlArmed={overrides.ctrlArmed ?? false} keyboardUp={overrides.keyboardUp ?? true} />)
  return props
}

/** Each key's visible label, or its name for icon keys, in bar order. */
const keyOrder = () =>
  Array.from(screen.getByRole('toolbar').querySelectorAll('button')).map(
    (button) => button.getAttribute('aria-label') ?? button.textContent,
  )

const KEYS_BEFORE_KEYBOARD = [
  'Esc', 'Tab', 'Ctrl', 'Send Ctrl+C (interrupt)',
  'Arrow left', 'Arrow up', 'Arrow down', 'Arrow right', 'Enter', 'More terminal actions',
]

describe('TerminalKeyBar', () => {
  it('is one row of 11 keys that never scrolls, ⋯ just before the keyboard key', () => {
    renderBar({ keyboardUp: true })
    expect(keyOrder()).toEqual([...KEYS_BEFORE_KEYBOARD, 'Hide keyboard'])
    expect(screen.getByRole('toolbar').className).not.toContain('overflow-x')
  })

  it('keeps every key in its place with the keyboard down; only the keyboard key at the right end turns to Show', () => {
    renderBar({ keyboardUp: false })
    expect(keyOrder()).toEqual([...KEYS_BEFORE_KEYBOARD, 'Show keyboard'])
  })

  it('⋯ opens the actions and sends nothing', () => {
    const { onMore, onKey } = renderBar()
    fireEvent.click(screen.getByRole('button', { name: 'More terminal actions' }))
    expect(onMore).toHaveBeenCalledTimes(1)
    expect(onKey).not.toHaveBeenCalled()
  })

  it('sends each key as its bytes', () => {
    const onKey = mock(() => {})
    renderBar({ onKey })
    fireEvent.click(screen.getByText('Esc'))
    fireEvent.click(screen.getByText('Tab'))
    fireEvent.click(screen.getByLabelText('Send Ctrl+C (interrupt)'))
    fireEvent.click(screen.getByLabelText('Enter'))
    fireEvent.click(screen.getByLabelText('Arrow up'))
    expect(onKey.mock.calls.map(([seq]) => seq)).toEqual(['\x1b', '\t', '\x03', '\r', '\x1b[A'])
  })

  it('an arrow held repeats', async () => {
    const onKey = mock(() => {})
    renderBar({ onKey })
    const left = screen.getByLabelText('Arrow left')
    fireEvent.pointerDown(left, { pointerType: 'touch' })
    // Held: repeats start after 300 ms; wait for one rather than a fixed time a busy runner overshoots.
    await waitFor(() => expect(onKey.mock.calls.length).toBeGreaterThan(1), { timeout: 3000 })
    fireEvent.pointerUp(left, { pointerType: 'touch' })
    fireEvent.click(left)
    expect(onKey.mock.calls.every(([seq]) => seq === '\x1b[D')).toBe(true)
  }, 10_000)

  it('Ctrl reports its armed state with one fill and fires its toggle', () => {
    const onCtrlToggle = mock(() => {})
    renderBar({ ctrlArmed: true, onCtrlToggle })
    const ctrl = screen.getByRole('button', { name: 'Ctrl' })
    expect(ctrl.getAttribute('aria-pressed')).toBe('true')
    expect(ctrl.className).toContain('bg-(--color-fill-selected)')
    expect(ctrl.className).not.toContain('bg-(--color-surface-2)')
    fireEvent.click(ctrl)
    expect(onCtrlToggle).toHaveBeenCalledTimes(1)
  })

  it('the keyboard key toggles the keyboard without sending a key', () => {
    const props = renderBar({ keyboardUp: true })
    fireEvent.click(screen.getByLabelText('Hide keyboard'))
    expect(props.onToggleKeyboard).toHaveBeenCalledTimes(1)
    expect(props.onKey).not.toHaveBeenCalled()
  })

  it('opts out of edge swipe and of the browser panning it', () => {
    renderBar()
    const toolbar = screen.getByRole('toolbar')
    expect(toolbar.getAttribute('data-swipe-ignore')).not.toBeNull()
    expect(toolbar.className).toContain('touch-none')
  })
})
