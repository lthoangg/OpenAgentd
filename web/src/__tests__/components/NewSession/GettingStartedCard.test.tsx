/**
 * The first-run card after a model connects: its tips, and Done.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

let preset: string | undefined = 'developer'
let phone = false

mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => phone }))

mock.module('@/queries/usePermissionSettingsQuery', () => ({
  usePermissionSettingsQuery: () => ({ data: preset ? { preset } : undefined }),
}))
const { GettingStartedCard } = await import('@/components/NewSession/GettingStartedCard')
const { useGettingStartedStore } = await import('@/stores/useGettingStartedStore')
const { useOnboardStore } = await import('@/stores/useOnboardStore')

const realMatchMedia = window.matchMedia

beforeEach(() => {
  preset = 'developer'
  phone = false
  useGettingStartedStore.setState({ offered: true })
  useOnboardStore.setState({ open: false, sent: false })
})
afterEach(() => {
  cleanup()
  window.matchMedia = realMatchMedia
})

describe('GettingStartedCard', () => {
  it('says what is worth knowing: search, files, commands and plans, with the keys', () => {
    const { container } = render(<GettingStartedCard />)
    const card = screen.getByRole('region', { name: "You're set" })
    for (const title of ['Search anything', 'Point at a file', 'Tell it about you', 'Ask for a plan first']) expect(within(card).getByText(title)).toBeTruthy()
    expect(container.querySelectorAll('kbd').length).toBeGreaterThanOrEqual(3)
    expect(card.textContent).not.toMatch(/subagent|provider/i)
  })

  it('says to pick a folder and what runs unasked, reading the preset in use', () => {
    const { rerender } = render(<GettingStartedCard />)
    const card = screen.getByRole('region', { name: "You're set" })
    expect(within(card).getByText('Choose a workspace')).toBeTruthy()
    expect(within(card).getByText(/Currently runs everything without asking\. Change it in Settings → Permissions\./)).toBeTruthy()
    preset = 'ask_first'
    rerender(<GettingStartedCard />)
    expect(within(card).getByText(/Currently asks before running a command\./)).toBeTruthy()
    preset = undefined
    rerender(<GettingStartedCard />)
    expect(within(card).getByText('Change it in Settings → Permissions.')).toBeTruthy()
  })

  it('names no keys on a touch screen, and points at the + menu instead', () => {
    window.matchMedia = ((query: string) => ({ matches: !query.includes('fine'), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
    const { container } = render(<GettingStartedCard />)
    expect(container.querySelectorAll('kbd')).toHaveLength(0)
    expect(screen.getAllByText(/\+ menu/).length).toBeGreaterThan(0)
  })

  it('has one row for /onboard, in place of Commands and skills: its key, what to type, and Start', () => {
    const { container } = render(<GettingStartedCard />)
    const card = screen.getByRole('region', { name: "You're set" })
    expect(within(card).queryByText('Commands and skills')).toBeNull()
    const row = within(card).getByText('Tell it about you').closest('li')!
    expect(row.querySelector('kbd')?.textContent).toBe('/')
    expect(row.textContent).toContain('Type /onboard: your name, your work, how you like replies. / lists every command and skill.')
    expect(container.querySelectorAll('li')).toHaveLength(6)
    expect(useOnboardStore.getState().open).toBe(false)
    fireEvent.click(within(row).getByRole('button', { name: 'Start' }))
    expect(useOnboardStore.getState().open).toBe(true)
  })

  it('has the same row on a touch screen, with no key, and Start opens the form', () => {
    window.matchMedia = ((query: string) => ({ matches: !query.includes('fine'), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
    render(<GettingStartedCard />)
    const row = screen.getByText('Tell it about you').closest('li')!
    expect(row.querySelector('kbd')).toBeNull()
    expect(row.textContent).toContain('Name, work, reply style. Commands are in the + menu.')
    expect(screen.queryByText('Commands and skills')).toBeNull()
    fireEvent.click(within(row).getByRole('button', { name: 'Start' }))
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
