/**
 * The per-day chart says what is missing: no spend while turns ran (a free
 * model), no activity when nothing ran at all.
 */
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

import { ActivityChart } from '@/components/Telemetry/ActivityChart'

afterEach(cleanup)

const day = (d: string, turns: number, cost: number) => ({ day: d, turns, failed: 0, cost })

describe('ActivityChart', () => {
  it('says No spend in this range when turns ran but cost nothing', () => {
    render(<ActivityChart points={[day('2026-12-01', 4, 0), day('2026-12-02', 2, 0)]} hasCost />)
    expect(screen.getByText('No spend in this range')).toBeInTheDocument()
    expect(screen.queryByText('No activity in this range')).toBeNull()
  })

  it('says No activity in this range when nothing ran', () => {
    render(<ActivityChart points={[day('2026-12-01', 0, 0)]} hasCost />)
    expect(screen.getByText('No activity in this range')).toBeInTheDocument()
  })
})
