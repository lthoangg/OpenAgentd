/**
 * The first-run card after a model connects: its tips, and Done.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

let preset: string | undefined = 'developer'
let phone = false

mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => phone }))

const mutate = mock((_body: unknown) => {})

mock.module('@/queries/usePermissionSettingsQuery', () => ({
  usePermissionSettingsQuery: () => ({ data: preset ? { preset } : undefined }),
  useUpdatePermissionSettingsMutation: () => ({ mutate, isPending: false }),
}))
const { GettingStartedCard } = await import('@/components/NewSession/GettingStartedCard')
const { useGettingStartedStore } = await import('@/stores/useGettingStartedStore')
const { useOnboardStore } = await import('@/stores/useOnboardStore')

beforeEach(() => {
  preset = 'developer'
  phone = false
  useGettingStartedStore.setState({ offered: true })
  useOnboardStore.setState({ open: false, sent: false })
})
afterEach(() => {
  cleanup()
})

describe('GettingStartedCard', () => {
  const rows = () => screen.getAllByRole('listitem').map((row) => row.textContent)

  it('has three rows and no keys: about you, a plan first, and what runs unasked', () => {
    const { container } = render(<GettingStartedCard />)
    expect(rows()).toEqual([
      'Tell it about youYour name, your work and how you like replies.Start',
      'Ask for a plan firstIt writes the steps. You comment, then approve.',
      'It runs everything without askingChange this if you want it to ask first.Change',
    ])
    expect(container.querySelectorAll('kbd')).toHaveLength(0)
  })

  it('changes what runs unasked right there, either way', () => {
    mutate.mockClear()
    const { rerender } = render(<GettingStartedCard />)
    const change = () => fireEvent.click(screen.getByRole('button', { name: /^Change what it may do/ }))
    change()
    preset = 'ask_first'
    rerender(<GettingStartedCard />)
    expect(rows()[2]).toContain('It asks before running a command')
    change()
    expect(mutate.mock.calls.map(([body]) => body)).toEqual([{ preset: 'ask_first' }, { preset: 'developer' }])
  })

  it('leaves the row out until it knows what runs unasked', () => {
    preset = undefined
    render(<GettingStartedCard />)
    expect(rows()).toHaveLength(2)
  })

  it('opens the /onboard form from Start', () => {
    render(<GettingStartedCard />)
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    expect(useOnboardStore.getState().open).toBe(true)
  })

  it('says Saved in place of Start once the form was sent, on a wide screen and a phone', () => {
    useOnboardStore.setState({ sent: true })
    const { unmount } = render(<GettingStartedCard />)
    const row = screen.getByText('Tell it about you').closest('li')!
    expect(within(row).queryByRole('button', { name: 'Start' })).toBeNull()
    const saved = within(row).getByRole('status')
    expect(saved.textContent).toBe('Saved')
    expect(saved.className).toContain('text-(--color-text-muted)')
    expect(saved.querySelector('svg')).toBeTruthy()
    expect(screen.queryAllByRole('button', { name: 'Start' })).toHaveLength(0)
    unmount()

    phone = true
    render(<GettingStartedCard />)
    expect(within(screen.getByText('Tell it about you').closest('li')!).getByRole('status').textContent).toBe('Saved')
  })

  it('closes on Done', () => {
    render(<GettingStartedCard />)
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(useGettingStartedStore.getState().offered).toBe(false)
  })

  it('offers no models for agents: an agent profile sets its own', () => {
    render(<GettingStartedCard />)
    const card = screen.getByRole('region', { name: "You're set" })
    expect(within(card).queryByText(/Models for agents/)).toBeNull()
    expect(within(card).queryByRole('button', { name: 'Choose models' })).toBeNull()
    expect(within(card).queryByRole('combobox')).toBeNull()
  })

  it('draws nothing until something offered it', () => {
    useGettingStartedStore.setState({ offered: false })
    render(<GettingStartedCard />)
    expect(screen.queryByRole('region', { name: "You're set" })).toBeNull()
  })
})
