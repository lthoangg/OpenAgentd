/**
 * The spend tile: the range's estimate, then the last 24 hours and the cost
 * per turn, each on a line of its own, so the two numbers never read as one.
 */
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

import { SpendTile } from '@/components/Telemetry/OverviewStats'
import type { Headline } from '@/components/Telemetry/model'

afterEach(cleanup)

const headline = (over: Partial<Headline> = {}) => ({ spend: 0, spendPerTurn: 0, turns: 3, failedTurns: 0, ...over }) as Headline

describe('SpendTile', () => {
  it('puts the last 24 hours and the cost per turn on separate lines', () => {
    render(<SpendTile data={headline({ spend: 3, spendPerTurn: 1 })} days={7} spend24h={0} />)
    const day = screen.getByText('$0.00 in the last 24 hours')
    const perTurn = screen.getByText('$1.00 per turn')
    expect(day.tagName).toBe('P')
    expect(perTurn.tagName).toBe('P')
    expect(day).not.toBe(perTurn)
  })

  it('says once that nothing was spent', () => {
    render(<SpendTile data={headline()} days={7} spend24h={0} />)
    expect(screen.getByText('No spend')).toBeInTheDocument()
    expect(screen.queryByText(/\$0/)).toBeNull()
  })

  it('says there were no turns instead of a cost per turn', () => {
    render(<SpendTile data={headline({ turns: 0 })} days={1} />)
    expect(screen.getByText('No turns in this range')).toBeInTheDocument()
    expect(screen.queryByText(/per turn/)).toBeNull()
  })

  it('says what agent sessions spent, and nothing when they spent nothing', () => {
    render(<SpendTile data={headline({ spend: 4, agentSpend: 1.68 })} days={7} />)
    expect(screen.getByText('$1.68 by agents (42%)')).toBeInTheDocument()
    cleanup()
    render(<SpendTile data={headline({ spend: 4, agentSpend: 0 })} days={7} />)
    expect(screen.queryByText(/by agents/)).toBeNull()
  })
})
