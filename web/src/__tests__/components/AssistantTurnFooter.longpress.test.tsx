/**
 * On touch, a long press on an agent's reply opens its actions as a sheet
 * (G2): Copy, Select text, Retry where the turn can be retried, and Details.
 * Select text makes the reply selectable in place and selects it, so the
 * system draws its own handles and callout.
 */
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { useFakeTimers } from '../fake-timers'

mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => true }))
const haptics: string[] = []
mock.module('@/lib/haptics', () => ({
  softHapticFeedback: () => haptics.push('soft'),
  mediumHapticFeedback: () => haptics.push('medium'),
  selectionHapticFeedback: () => haptics.push('selection'),
  outcomeHapticFeedback: () => haptics.push('outcome'),
  haptic: () => haptics.push('haptic'),
}))

const { AssistantTurnFooter } = await import('@/components/AssistantTurnFooter')
const { LONG_PRESS_MS } = await import('@/hooks/use-long-press')
await import('@/components/ChatMenuSheet')

const realMatchMedia = window.matchMedia
let timers: ReturnType<typeof useFakeTimers>
beforeEach(() => {
  haptics.length = 0
  window.matchMedia = ((query: string) => ({
    matches: query === '(pointer: coarse)',
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  timers = useFakeTimers()
})
afterEach(() => {
  cleanup()
  timers.restore()
  window.matchMedia = realMatchMedia
  window.getSelection()?.removeAllRanges()
})

const blocks = [{
  id: 'a1',
  type: 'text',
  content: 'Done: the old route redirects.',
  extra: { model: 'local:stub' },
  timestamp: new Date('2026-01-01T12:16:00Z'),
  responseDurationMs: 332,
  usage: { outputTokens: 40 },
} as never]

function Turn({ onRetry }: { onRetry?: () => void }) {
  return (
    <div data-testid="turn" data-reply-surface="">
      <div className="oa-prose"><p>Done: the old route redirects.</p></div>
      <AssistantTurnFooter turnBlocks={blocks} onRetry={onRetry} />
    </div>
  )
}

const touch = { pointerType: 'touch', pointerId: 1, clientX: 40, clientY: 40 }
const hold = async (target: Element) => {
  fireEvent.pointerDown(target, touch)
  await act(async () => { timers.tick(LONG_PRESS_MS + 60) })
  await act(async () => { await new Promise((resolve) => setImmediate(resolve)) })
}
const rows = (sheet: HTMLElement) => Array.from(sheet.querySelectorAll('button')).map((b) => b.textContent)

describe('a long press on an agent reply', () => {
  it('opens Copy, Select text, Retry and Details with a medium haptic', async () => {
    const retried: string[] = []
    render(<Turn onRetry={() => retried.push('retry')} />)
    await hold(screen.getByText('Done: the old route redirects.'))
    const sheet = screen.getByRole('dialog', { name: 'Actions for reply' })
    expect(haptics).toEqual(['medium'])
    expect(rows(sheet)).toEqual(['Copy', 'Select text', 'Retry', expect.stringMatching(/^Details/)])
    // Details says what it holds before it opens.
    expect(sheet).toHaveTextContent(/local:stub · 332 ms · 40 tok/)
    await act(async () => { screen.getByRole('button', { name: 'Retry' }).click() })
    expect(retried).toEqual(['retry'])
  })

  it('offers no Retry where the turn cannot be retried', async () => {
    render(<Turn />)
    await hold(screen.getByText('Done: the old route redirects.'))
    expect(rows(screen.getByRole('dialog', { name: 'Actions for reply' }))).toEqual(['Copy', 'Select text', expect.stringMatching(/^Details/)])
  })

  it('Details opens the turn details sheet once the menu has gone', async () => {
    render(<Turn />)
    await hold(screen.getByText('Done: the old route redirects.'))
    await act(async () => { screen.getByRole('button', { name: /^Details/ }).click() })
    await act(async () => { timers.tick(1000) })
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)) })
    expect(document.querySelector('[data-turn-details-sheet]')).not.toBeNull()
  })

  it('Select text makes the reply selectable and selects it; a press then leaves it to the system', async () => {
    render(<Turn />)
    const text = screen.getByText('Done: the old route redirects.')
    await hold(text)
    await act(async () => { screen.getByRole('button', { name: 'Select text' }).click() })
    await act(async () => { timers.tick(1000) })
    expect(screen.getByTestId('turn')).toHaveAttribute('data-selecting')
    expect(window.getSelection()?.toString()).toContain('Done: the old route redirects.')

    haptics.length = 0
    await hold(text)
    expect(haptics).toEqual([])

    // Clearing the selection ends it: the reply goes back to the long press.
    await act(async () => {
      window.getSelection()?.removeAllRanges()
      document.dispatchEvent(new Event('selectionchange'))
    })
    expect(screen.getByTestId('turn')).not.toHaveAttribute('data-selecting')
  })

  it('a tap opens nothing', async () => {
    render(<Turn />)
    const text = screen.getByText('Done: the old route redirects.')
    fireEvent.pointerDown(text, touch)
    fireEvent.pointerUp(text, touch)
    await act(async () => { timers.tick(LONG_PRESS_MS + 60) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('index.css', () => {
  const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8')
  it('keeps a reply out of the system selection on touch until Select text', () => {
    expect(css).toMatch(/@media \(pointer: coarse\)\s*\{\s*\[data-reply-surface\]:not\(\[data-selecting\]\) :is\(\.oa-prose, \.oa-prose \*\) \{[^}]*user-select: none;[^}]*-webkit-touch-callout: none;/)
  })
})
