/**
 * On touch, an agent's reply has no long-press menu: its text keeps the
 * system's own selection and callout (Copy), and the footer holds Copy and
 * the turn's details.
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

describe('a long press on an agent reply', () => {
  it('opens no sheet and leaves the hold to the system', async () => {
    render(
      <div>
        <div className="oa-prose"><p>Done: the old route redirects.</p></div>
        <AssistantTurnFooter turnBlocks={blocks} />
      </div>,
    )
    fireEvent.pointerDown(screen.getByText('Done: the old route redirects.'), { pointerType: 'touch', pointerId: 1, clientX: 40, clientY: 40 })
    await act(async () => { timers.tick(LONG_PRESS_MS + 60) })
    await act(async () => { await new Promise((resolve) => setImmediate(resolve)) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(haptics).toEqual([])
    // Copy and the details stay on the footer.
    expect(screen.getByRole('button', { name: 'Copy response' })).toBeInTheDocument()
  })
})

describe('index.css', () => {
  const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8')
  it('keeps a reply selectable on touch', () => {
    expect(css).not.toMatch(/data-reply-surface/)
  })
})
