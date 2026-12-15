import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, cleanup, render, screen } from '@testing-library/react'

import { KeyHintsLine } from '@/components/NewSession/KeyHintsLine'
import { KEY_HINT_VIEWS, useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { useUIStore } from '@/stores/useUIStore'

const realMatchMedia = window.matchMedia

beforeEach(() => {
  useDisplayPrefsStore.setState({ keyHintViews: 0 })
  useUIStore.getState().closeShortcutsHelp()
})

afterEach(() => {
  cleanup()
  window.matchMedia = realMatchMedia
})

describe('KeyHintsLine', () => {
  it('names the keys for search, commands, files and the shortcuts sheet', () => {
    const { container } = render(<KeyHintsLine />)
    const text = container.textContent ?? ''
    for (const label of ['search', 'commands', 'files', 'all shortcuts']) expect(text).toContain(label)
    expect(container.querySelectorAll('kbd')).toHaveLength(4)
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
  })

  it('counts the screen it was shown on', () => {
    render(<KeyHintsLine />)
    expect(useDisplayPrefsStore.getState().keyHintViews).toBe(1)
  })

  it('is gone once it has been shown five times', () => {
    useDisplayPrefsStore.setState({ keyHintViews: KEY_HINT_VIEWS })
    const { container } = render(<KeyHintsLine />)
    expect(container.textContent).toBe('')
    expect(useDisplayPrefsStore.getState().keyHintViews).toBe(KEY_HINT_VIEWS)
  })

  it('is shown on the fifth screen, then not on the sixth', () => {
    useDisplayPrefsStore.setState({ keyHintViews: KEY_HINT_VIEWS - 1 })
    const fifth = render(<KeyHintsLine />)
    expect(fifth.container.textContent).toContain('search')
    fifth.unmount()
    const sixth = render(<KeyHintsLine />)
    expect(sixth.container.textContent).toBe('')
  })

  it('stops for good once the user opens the shortcuts sheet', () => {
    render(<KeyHintsLine />)
    act(() => useUIStore.getState().toggleShortcutsHelp())
    expect(useDisplayPrefsStore.getState().keyHintViews).toBe(KEY_HINT_VIEWS)
  })

  it('stops for good when the shortcuts sheet or palette opens while the line is not on screen', () => {
    useUIStore.getState().toggleShortcutsHelp()
    expect(useDisplayPrefsStore.getState().keyHintViews).toBe(KEY_HINT_VIEWS)
    useUIStore.getState().closeShortcutsHelp()
    useDisplayPrefsStore.setState({ keyHintViews: 0 })
    useUIStore.getState().togglePalette()
    expect(useDisplayPrefsStore.getState().keyHintViews).toBe(KEY_HINT_VIEWS)
    useUIStore.getState().closePalette()
  })

  it('shows nothing and counts nothing on a touch screen', () => {
    window.matchMedia = ((query: string) => ({ matches: !query.includes('fine'), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
    const { container } = render(<KeyHintsLine />)
    expect(screen.queryByText('search')).toBeNull()
    expect(container.textContent).toBe('')
    expect(useDisplayPrefsStore.getState().keyHintViews).toBe(0)
  })
})
