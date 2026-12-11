/**
 * The first-run card after a model connects: its tips, then an optional
 * model for read-only agents (saved at once), and Done.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

const MODELS = [
  { id: 'openai:gpt-5', provider: 'openai', model: 'gpt-5', vision: true, output_image: false, output_video: false, thinking_levels: [], summary_trigger_tokens: 0, fast_mode: false },
  { id: 'openai:gpt-5-mini', provider: 'openai', model: 'gpt-5-mini', vision: true, output_image: false, output_video: false, thinking_levels: [], summary_trigger_tokens: 0, fast_mode: false },
  { id: 'openai:gpt-image', provider: 'openai', model: 'gpt-image', vision: false, output_image: true, output_video: false, thinking_levels: [], summary_trigger_tokens: 0, fast_mode: false },
]
let settings: Record<string, string | null> = { model: 'openai:gpt-5', thinking_level: null, read_only_model: null }
let saved: unknown[] = []
let preset: string | undefined = 'developer'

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

const realMatchMedia = window.matchMedia

beforeEach(() => {
  saved = []
  preset = 'developer'
  settings = { model: 'openai:gpt-5', thinking_level: null, read_only_model: null }
  useGettingStartedStore.setState({ offered: true })
})
afterEach(() => {
  cleanup()
  window.matchMedia = realMatchMedia
})

describe('GettingStartedCard', () => {
  it('says what is worth knowing: search, files, commands and plans, with the keys', () => {
    const { container } = render(<GettingStartedCard />)
    const card = screen.getByRole('region', { name: "You're set" })
    for (const title of ['Search anything', 'Point at a file', 'Commands and skills', 'Ask for a plan first']) expect(within(card).getByText(title)).toBeTruthy()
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

  it('offers a text model for read-only agents, empty meaning the default model, and saves a pick', () => {
    render(<GettingStartedCard />)
    const picker = screen.getByTestId('Read-only agents model')
    expect(picker.dataset.placeholder).toBe('Same as default model')
    expect(within(picker).queryByText('openai:gpt-image')).toBeNull()
    fireEvent.click(within(picker).getByText('openai:gpt-5-mini'))
    expect(saved).toEqual([{ read_only_model: 'openai:gpt-5-mini' }])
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
