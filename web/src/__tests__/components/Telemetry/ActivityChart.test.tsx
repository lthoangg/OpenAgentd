/**
 * The per-day chart says what is missing: turns alone when
 * nothing was spent (a free model), no activity when nothing ran at all.
 */
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { ActivityChart } from '@/components/Telemetry/ActivityChart'

afterEach(cleanup)

const day = (d: string, turns: number, cost: number) => ({ day: d, turns, failed: 0, cost })

describe('ActivityChart', () => {
  it('draws the turns, with no switch and no empty chart, when they cost nothing', () => {
    render(<ActivityChart points={[day('2026-12-01', 4, 0), day('2026-12-02', 2, 0)]} hasCost />)
    expect(screen.getByText('Turns per day')).toBeInTheDocument()
    expect(screen.getByText('4 turns')).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect(screen.queryByText('Select a bar for its numbers.')).toBeNull()
  })

  it('offers spend and turns once something was spent, and a bar says its day', () => {
    render(<ActivityChart points={[day('2026-12-01', 4, 1.5), day('2026-12-02', 2, 0)]} hasCost />)
    expect(screen.getByRole('radio', { name: 'Spend' })).toBeInTheDocument()
    const bar = screen.getByRole('button', { name: 'Dec 1: $1.50, 4 turns' })
    expect(within(screen.getByRole('group', { name: 'Spend per day' })).getAllByRole('button')).toHaveLength(2)
    fireEvent.click(bar)
    expect(bar).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByText('Select a bar for its numbers.')).toBeNull()
  })

  it('says No activity in this range when nothing ran', () => {
    render(<ActivityChart points={[day('2026-12-01', 0, 0)]} hasCost />)
    expect(screen.getByText('No activity in this range')).toBeInTheDocument()
  })
})
