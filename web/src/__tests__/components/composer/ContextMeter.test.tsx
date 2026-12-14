/**
 * The run deck's context ring and the numbers behind it.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { ContextMeter } from '@/components/composer/ContextMeter'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'

afterEach(() => {
  cleanup()
  useDisplayPrefsStore.setState({ transcriptStyle: 'detailed' })
})

describe('ContextMeter', () => {
  it('sets its labels in the UI font and only the numbers in mono, as the turn details do', () => {
    render(<ContextMeter input={1000} output={1600} cachedPercent={40} trigger={50000} canSummarize />)
    fireEvent.click(screen.getByRole('button', { name: /^Context 2% full/ }))

    for (const name of ['Context', 'Output', 'Cached']) {
      const label = screen.getByText(name)
      expect(label.tagName).toBe('DT')
      expect(label.closest('.font-mono')).toBeNull()
      expect((label.nextElementSibling as HTMLElement).className).toContain('font-mono')
    }
  })

  it("shows the session's cost, the label in the UI font and the amount in mono", () => {
    render(<ContextMeter input={1000} output={1600} trigger={50000} sessionCostUsd={0.4237} canSummarize />)
    fireEvent.click(screen.getByRole('button', { name: /^Context 2% full/ }))

    const label = screen.getByText('Cost')
    expect(label.tagName).toBe('DT')
    expect(label.nextElementSibling?.textContent).toBe('$0.42')
    expect((label.nextElementSibling as HTMLElement).className).toContain('font-mono')
  })

  it('leaves the cost out when nothing was priced: an unpriced model reads $0, which would mislead', () => {
    for (const cost of [undefined, 0]) {
      render(<ContextMeter input={1000} output={1600} trigger={50000} sessionCostUsd={cost} canSummarize />)
      fireEvent.click(screen.getByRole('button', { name: /^Context 2% full/ }))
      expect(screen.queryByText('Cost')).toBeNull()
      expect(screen.queryByText(/\$\d/)).toBeNull()
      cleanup()
    }
  })

  it('in Full shows the ring and its percentage from the first message', () => {
    render(<ContextMeter input={1000} output={10} trigger={50000} canSummarize />)
    const ring = screen.getByRole('button', { name: /^Context 2% full/ })
    expect(ring.querySelector('svg')).toBeTruthy()
    expect(ring.textContent).toBe('2%')
  })

  it('always writes the percentage beside the ring, empty or full', () => {
    const { rerender } = render(<ContextMeter input={0} output={0} trigger={50000} canSummarize={false} />)
    expect(screen.getByRole('button', { name: /^Context 0% full/ }).textContent).toBe('0%')

    rerender(<ContextMeter input={50_000} output={0} trigger={50000} canSummarize />)
    expect(screen.getByRole('button', { name: /^Context 100% full/ }).textContent).toBe('100%')
  })

  it('gives the numbers and where it summarizes in its popover, in one short row each', () => {
    render(<ContextMeter input={1000} output={10} trigger={50000} canSummarize />)
    fireEvent.click(screen.getByRole('button', { name: /^Context 2% full/ }))
    expect(screen.getByText('1K / 50K · 2%')).toBeTruthy()
    const at = screen.getByText('Summarizes at')
    expect(at.tagName).toBe('DT')
    expect(at.nextElementSibling?.textContent).toBe('50K')
    expect(screen.queryByText(/Older messages/)).toBeNull()
  })

  it('in Simple shows the ring and its percentage from the first message, as in Full', () => {
    useDisplayPrefsStore.setState({ transcriptStyle: 'reader' })

    render(<ContextMeter input={1000} output={10} trigger={50000} canSummarize />)
    const ring = screen.getByRole('button', { name: /^Context 2% full/ })
    expect(ring.textContent).toBe('2%')

    // The numbers and Summarize now are behind it, as in Full.
    fireEvent.click(ring)
    expect(screen.getByRole('button', { name: 'Summarize now' })).toBeTruthy()
  })

  it('draws only its track while empty, so 0% never shows a dot like a spinner', () => {
    const { rerender } = render(<ContextMeter input={0} output={0} trigger={50000} canSummarize={false} />)
    const ring = screen.getByRole('button', { name: /^Context 0% full/ })
    expect(ring.querySelectorAll('circle')).toHaveLength(1)

    rerender(<ContextMeter input={1000} output={0} trigger={50000} canSummarize={false} />)
    expect(ring.querySelectorAll('circle')).toHaveLength(2)
  })
})
