/**
 * The first-run card after a model connects: its tips, then optional models
 * for the agents it starts (saved at once), and Done.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

const MODELS = [
  { id: 'openai:gpt-5', provider: 'openai', model: 'gpt-5', vision: true, output_image: false, output_video: false, thinking_levels: [], summary_trigger_tokens: 0, fast_mode: false },
  { id: 'openai:gpt-5-mini', provider: 'openai', model: 'gpt-5-mini', vision: true, output_image: false, output_video: false, thinking_levels: [], summary_trigger_tokens: 0, fast_mode: false },
  { id: 'openai:gpt-image', provider: 'openai', model: 'gpt-image', vision: false, output_image: true, output_video: false, thinking_levels: [], summary_trigger_tokens: 0, fast_mode: false },
]
let settings: Record<string, string | null> = { model: 'openai:gpt-5', thinking_level: null, agent_model: null, explore_model: null }
let saved: unknown[] = []
let preset: string | undefined = 'developer'
let phone = false

mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => phone }))

mock.module('@/queries', () => ({
  useAgentSettingsQuery: () => ({ data: settings }),
  useRegistryQuery: () => ({ data: { tools: [], skills: [], providers: ['openai'], models: MODELS } }),
  useUpdateAgentSettingsMutation: () => ({ mutate: (patch: unknown) => { saved.push(patch) }, isPending: false }),
}))
mock.module('@/queries/usePermissionSettingsQuery', () => ({
  usePermissionSettingsQuery: () => ({ data: preset ? { preset } : undefined }),
}))
mock.module('@/components/settings/ModelCombobox', () => ({
  ModelCombobox: ({ value, options, onChange, ariaLabel, placeholder }: { value: string; options: { id: string }[]; onChange: (v: string) => void; ariaLabel?: string; placeholder?: string }) => (
    <div data-value={value} data-placeholder={placeholder} data-testid={ariaLabel}>
      {options.map((o) => <button key={o.id} type="button" onClick={() => onChange(o.id)}>{o.id}</button>)}
    </div>
  ),
}))

const { GettingStartedCard } = await import('@/components/NewSession/GettingStartedCard')
const { useGettingStartedStore } = await import('@/stores/useGettingStartedStore')
const { useOnboardStore } = await import('@/stores/useOnboardStore')

const realMatchMedia = window.matchMedia

beforeEach(() => {
  saved = []
  preset = 'developer'
  phone = false
  settings = { model: 'openai:gpt-5', thinking_level: null, agent_model: null, explore_model: null }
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

  it('offers text models for the agents it starts, empty meaning the model above, and saves a pick', () => {
    render(<GettingStartedCard />)
    const agents = screen.getByTestId('Edit and review agents model')
    const explore = screen.getByTestId('Explore agents model')
    expect([agents.dataset.placeholder, explore.dataset.placeholder]).toEqual(['Same as default model', 'Same as default model'])
    expect(within(explore).queryByText('openai:gpt-image')).toBeNull()
    fireEvent.click(within(agents).getByText('openai:gpt-5'))
    fireEvent.click(within(explore).getByText('openai:gpt-5-mini'))
    expect(saved).toEqual([{ agent_model: 'openai:gpt-5' }, { explore_model: 'openai:gpt-5-mini' }])
  })

  it('folds the models for agents behind a link on a phone, so Done stays in reach', () => {
    phone = true
    render(<GettingStartedCard />)
    const card = screen.getByRole('region', { name: "You're set" })
    expect(within(card).getByText('Models for agents · optional')).toBeTruthy()
    expect(screen.queryByTestId('Edit and review agents model')).toBeNull()
    expect(screen.queryByTestId('Explore agents model')).toBeNull()
    expect(within(card).queryByText(/start agents to edit, review or explore/)).toBeNull()
    expect(within(card).getByRole('button', { name: 'Done' })).toBeTruthy()

    fireEvent.click(within(card).getByRole('button', { name: 'Choose models' }))
    expect(screen.getByTestId('Edit and review agents model')).toBeTruthy()
    expect(screen.getByTestId('Explore agents model')).toBeTruthy()
    expect(within(card).queryByRole('button', { name: 'Choose models' })).toBeNull()
  })

  it('shows the two model pickers at once on a wide screen', () => {
    render(<GettingStartedCard />)
    expect(screen.getByTestId('Edit and review agents model')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Choose models' })).toBeNull()
  })

  it('says an empty explore model follows the edit and review model once that is set', () => {
    settings = { model: 'openai:gpt-5', thinking_level: null, agent_model: 'openai:gpt-5-mini', explore_model: null }
    render(<GettingStartedCard />)
    expect(screen.getByTestId('Explore agents model').dataset.placeholder).toBe('Same as edit and review')
  })

  it('closes on Done, whether or not a model was picked, and saves nothing by itself', () => {
    render(<GettingStartedCard />)
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(useGettingStartedStore.getState().offered).toBe(false)
    expect(saved).toEqual([])
  })

  it('draws nothing until something offered it', () => {
    useGettingStartedStore.setState({ offered: false })
    render(<GettingStartedCard />)
    expect(screen.queryByRole('region', { name: "You're set" })).toBeNull()
  })
})
