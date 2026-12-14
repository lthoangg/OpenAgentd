/**
 * AgentPicker: the "Agent: <name>" chip on the new-session screen and the
 * list it opens (a popover on desktop, a bottom sheet on a phone).
 */
import '@testing-library/jest-dom'

import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { AgentPicker } from '@/components/NewSession/AgentPicker'
import { profile } from '@/__tests__/helpers/agent-profiles/profiles'

afterEach(cleanup)

const PROFILES = [
  profile('openagentd', { is_default: true, description: 'Runs when you pick no other agent.' }),
  profile('reviewer', { description: 'Reviews a diff for bugs before you commit.' }),
  profile('media', { description: 'Makes images and video from a brief.' }),
]

function renderPicker({ current = 'openagentd', phone = false }: { current?: string; phone?: boolean } = {}) {
  const onSelect = mock((..._args: unknown[]) => {})
  render(<AgentPicker profiles={PROFILES} current={current} phone={phone} onSelect={onSelect} />)
  return onSelect
}

const chip = (name = 'openagentd') => screen.getByRole('button', { name: `Agent: ${name}. Change agent` })

describe('AgentPicker', () => {
  it('shows the current agent in the chip, with its label muted', () => {
    renderPicker({ current: 'reviewer' })
    expect(within(chip('reviewer')).getByText('Agent:')).toBeInTheDocument()
    expect(within(chip('reviewer')).getByText('reviewer')).toBeInTheDocument()
  })

  it('lists every agent with its description and checks the current one', () => {
    renderPicker({ current: 'reviewer' })
    fireEvent.click(chip('reviewer'))
    const list = screen.getByRole('listbox', { name: 'Agent' })
    const options = within(list).getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual([
      'openagentdRuns when you pick no other agent.',
      'reviewerReviews a diff for bugs before you commit.',
      'mediaMakes images and video from a brief.',
    ])
    expect(options.map((o) => o.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false'])
  })

  it('picks an agent with a click and closes', () => {
    const onSelect = renderPicker()
    fireEvent.click(chip())
    fireEvent.click(screen.getByRole('option', { name: /media/ }))
    expect(onSelect).toHaveBeenCalledWith('media')
    expect(chip()).toHaveAttribute('aria-expanded', 'false')
  })

  it('walks the list with the arrow keys and picks with Enter', () => {
    const onSelect = renderPicker()
    fireEvent.click(chip())
    const list = screen.getByRole('listbox', { name: 'Agent' })
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    fireEvent.keyDown(list, { key: 'Enter' })
    expect(onSelect).toHaveBeenCalledWith('media')
  })

  it('opens as a bottom sheet on a phone', () => {
    const onSelect = renderPicker({ phone: true })
    fireEvent.click(chip())
    const sheet = screen.getByRole('dialog', { name: 'Agent' })
    fireEvent.click(within(sheet).getByRole('option', { name: /reviewer/ }))
    expect(onSelect).toHaveBeenCalledWith('reviewer')
  })
})
