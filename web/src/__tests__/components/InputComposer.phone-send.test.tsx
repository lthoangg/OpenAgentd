/**
 * On a phone, Send mid-turn is one pill: a tap steers, a long press opens an
 * action sheet with every way to send (mockup J5 5.1). Stop gives a medium
 * haptic (J4).
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => true }))
mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => true }))
const medium = mock(() => undefined)
mock.module('@/lib/haptics', () => ({
  selectionHapticFeedback: () => undefined,
  softHapticFeedback: () => undefined,
  mediumHapticFeedback: medium,
  alignmentHapticFeedback: () => undefined,
  outcomeHapticFeedback: () => undefined,
  haptic: () => undefined,
}))

import { InputComposer } from '@/components/InputComposer'
import { DELIVERIES } from '@/components/InputComposer/deliveries'

afterEach(() => {
  cleanup()
  medium.mockClear()
})

async function typeWhileStreaming() {
  const onSubmit = mock((..._args: unknown[]) => {})
  const user = userEvent.setup()
  render(<InputComposer onSubmit={onSubmit} onStop={() => {}} isStreaming />)
  await user.type(screen.getByLabelText('Message input'), 'follow-up')
  return { onSubmit }
}

describe('InputComposer — Send on a phone while a turn runs', () => {
  it('is one pill with no chevron; a tap steers', async () => {
    const { onSubmit } = await typeWhileStreaming()
    expect(screen.queryByRole('button', { name: 'More ways to send' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Steer the running turn/ }))
    expect(onSubmit.mock.calls[0]?.[3]).toBe('steer')
  })

  it('opens the ways to send on a long press, and the release does not also steer', async () => {
    const { onSubmit } = await typeWhileStreaming()
    const send = screen.getByRole('button', { name: /^Steer the running turn/ })
    const realSetTimeout = window.setTimeout
    let fire: (() => void) | null = null
    window.setTimeout = ((fn: () => void) => { fire = fn; return 1 }) as unknown as typeof window.setTimeout
    fireEvent.pointerDown(send, { pointerType: 'touch', clientX: 5, clientY: 5 })
    window.setTimeout = realSetTimeout
    act(() => fire?.())
    fireEvent.pointerUp(send)
    fireEvent.click(send)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(medium).toHaveBeenCalled()

    const sheet = document.querySelector<HTMLElement>('[data-action-sheet]')!
    // The question is the sheet's title, under its handle.
    expect(sheet.closest('[data-bottom-sheet]')?.querySelector('[data-sheet-title]')?.textContent).toBe('Agent is running. How should this message be sent?')
    fireEvent.click(sheet.querySelector('[data-action-sheet-item="after-turn"]')!)
    expect(onSubmit.mock.calls[0]?.[3]).toBe('after-turn')
  })

  it("names the three ways as the desktop menu does, each with its one-line explanation", async () => {
    await typeWhileStreaming()
    const send = screen.getByRole('button', { name: /^Steer the running turn/ })
    const realSetTimeout = window.setTimeout
    let fire: (() => void) | null = null
    window.setTimeout = ((fn: () => void) => { fire = fn; return 1 }) as unknown as typeof window.setTimeout
    fireEvent.pointerDown(send, { pointerType: 'touch', clientX: 5, clientY: 5 })
    window.setTimeout = realSetTimeout
    act(() => fire?.())

    expect(DELIVERIES.map((d) => d.label)).toEqual(['Steer', 'Queue until done', 'Stop and send'])
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-action-sheet-item]'))
    expect(rows.map((row) => row.textContent)).toEqual(DELIVERIES.map((d) => `${d.label}${d.hint}`))
  })

  it('gives a medium haptic on Stop', () => {
    render(<InputComposer onSubmit={() => {}} onStop={() => {}} isStreaming />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop generation' }))
    expect(medium).toHaveBeenCalledTimes(1)
  })
})

describe('InputComposer — the phone run deck', () => {
  it('draws Send at 32px and keeps the context ring with the run controls, away from Send', () => {
    render(<InputComposer onSubmit={() => {}} deck={<span data-testid="deck" />} deckEnd={<span data-testid="ring" />} />)
    const send = screen.getByRole('button', { name: 'Send message' })
    expect(send.className.split(/\s+/)).toContain('size-8!')
    const deck = send.closest('[data-run-deck]')!
    const children = Array.from(deck.children)
    const ring = screen.getByTestId('ring')
    const spacer = children.find((child) => child.className.includes('flex-1'))!
    expect(ring.compareDocumentPosition(spacer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(spacer.nextElementSibling).toBe(send)
  })
})
