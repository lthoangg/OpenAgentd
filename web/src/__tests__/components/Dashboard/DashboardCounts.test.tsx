/** The Dashboard's legend: its working mark turns only while something works. */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render } from '@testing-library/react'
import { DashboardCounts } from '@/components/Dashboard/DashboardCounts'

afterEach(cleanup)

const spins = (working: number) =>
  render(<DashboardCounts counts={{ working, needs_input: 2, waiting: 1 }} />).container.querySelector('.animate-spin') !== null

describe('DashboardCounts', () => {
  it('stands still with nothing working', () => {
    expect(spins(0)).toBe(false)
  })

  it('turns while a session works', () => {
    expect(spins(1)).toBe(true)
  })
})
