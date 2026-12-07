/**
 * The plan's two answers take one ``layout`` (where they are drawn), which
 * decides the keep-going button's words and whether its ⌄ changes the
 * turns, instead of three flags whose combinations meant nothing.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { PlanApproveButtons, type PlanAnswersLayout } from '@/components/PlanReview/PlanApproveButtons'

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

function draw(layout: PlanAnswersLayout) {
  render(<PlanApproveButtons decision={decision} blocked={false} layout={layout} />)
  const keepGoing = screen.getByRole('button', { name: 'Approve and keep going (50 turns)' })
  return { text: keepGoing.textContent, turnsMenu: screen.queryByRole('button', { name: 'Change turns' }) !== null }
}

describe('PlanApproveButtons layout', () => {
  it('card: the whole answer, turns behind its ⌄', () => {
    expect(draw('card')).toEqual({ text: 'Approve and keep going (50 turns)', turnsMenu: true })
  })

  it('card-phone: the whole answer, turns changed on the Plan tab', () => {
    expect(draw('card-phone')).toEqual({ text: 'Approve and keep going (50 turns)', turnsMenu: false })
  })

  it('footer: words that fit the footer, turns behind its ⌄', () => {
    expect(draw('footer')).toEqual({ text: 'Keep going (50 turns)Approve and keep going (50 turns)', turnsMenu: true })
  })

  it('deck: "Keep going", turns on a row of their own', () => {
    expect(draw('deck')).toEqual({ text: 'Keep going', turnsMenu: false })
  })
})
