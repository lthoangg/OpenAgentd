/**
 * The Plan tab footer's answers off a phone: Approve, then Approve and keep
 * going, whose words fit the footer and whose ⌄ changes the turns. A phone
 * draws ``PlanPhoneAnswers`` instead (PlanTabView.mobile.test).
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { PlanApproveButtons } from '@/components/PlanReview/PlanApproveButtons'

afterEach(cleanup)

const decision = {
  canKeepGoing: true,
  keepGoing: false,
  keepGoingLabel: 'Approve and keep going (50 turns)',
  keepGoingHint: 'Keeps working until the plan is done',
  keepGoingTurnsProblem: null,
  submitting: false,
  turnsText: '50',
  approveAs: () => {},
} as never

describe('PlanApproveButtons', () => {
  it('words that fit the footer, turns behind its ⌄', () => {
    render(<PlanApproveButtons decision={decision} blocked={false} />)
    const keepGoing = screen.getByRole('button', { name: 'Approve and keep going (50 turns)' })
    expect(keepGoing.textContent).toBe('Keep going (50 turns)Approve and keep going (50 turns)')
    expect(screen.getByRole('button', { name: 'Change turns' })).toBeTruthy()
  })
})
