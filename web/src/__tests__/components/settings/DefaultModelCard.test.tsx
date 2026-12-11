/**
 * Settings → Models → Default model: one provider·model picker and the
 * thinking levels of the chosen model, and the same for read-only agents.
 * Each change saves at once.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

const MODELS = [
  { id: 'openai:gpt-5', provider: 'openai', model: 'gpt-5', vision: true, output_image: false, output_video: false, thinking_levels: ['low', 'medium', 'high'], summary_trigger_tokens: 0, fast_mode: false },
  { id: 'openai:gpt-4.1', provider: 'openai', model: 'gpt-4.1', vision: true, output_image: false, output_video: false, thinking_levels: [], summary_trigger_tokens: 0, fast_mode: false },
  { id: 'openai:gpt-image', provider: 'openai', model: 'gpt-image', vision: false, output_image: true, output_video: false, thinking_levels: [], summary_trigger_tokens: 0, fast_mode: false },
]
type Settings = { model: string | null; thinking_level: string | null; read_only_model?: string | null; read_only_thinking_level?: string | null }
let settings: Settings = { model: null, thinking_level: null }
let saved: unknown[] = []
let phone = false
let loadError: Error | null = null

mock.module('@/queries', () => ({
  useAgentSettingsQuery: () => ({ data: loadError ? undefined : settings, isLoading: false, isError: loadError !== null, error: loadError }),
  useRegistryQuery: () => ({ data: { tools: [], skills: [], providers: ['openai'], models: MODELS } }),
  useUpdateAgentSettingsMutation: () => ({ mutate: (patch: unknown) => { saved.push(patch) }, isPending: false }),
}))
mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => phone }))
// The real combobox is a typeahead; a list of buttons stands in for picking.
mock.module('@/components/settings/ModelCombobox', () => ({
  ModelCombobox: ({ value, options, onChange, ariaLabel, placeholder }: { value: string; options: { id: string }[]; onChange: (v: string) => void; ariaLabel?: string; placeholder?: string }) => (
    <div data-value={value} data-placeholder={placeholder} data-testid={ariaLabel ?? 'model-picker'}>
      {options.map((o) => <button key={o.id} type="button" onClick={() => onChange(o.id)}>{o.id}</button>)}
      <button type="button" onClick={() => onChange('')}>clear</button>
    </div>
  ),
}))

const { DefaultModelCard } = await import('@/components/settings/DefaultModelCard')

beforeEach(() => {
  saved = []
  phone = false
  loadError = null
})
afterEach(cleanup)

describe('DefaultModelCard', () => {
  // It once said to reopen Settings; it offers Retry like every other failed load.
  it('says the model did not load, with Retry and the server text behind Details', () => {
    loadError = new Error('GET /api/settings/agent failed: 502 {"detail":"upstream"}')
    render(<DefaultModelCard />)
    expect(screen.getByRole('alert').textContent).toBe("Couldn't load the default model.")
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.queryByText(/upstream/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Details of the error from the default model' }))
    expect(screen.getByText(/upstream/)).toBeTruthy()
  })

  it('says when no model is chosen yet, and offers only text models', () => {
    settings = { model: '__PROVIDER_MODEL__', thinking_level: null }
    render(<DefaultModelCard />)
    expect(screen.getByText(/Not set yet/)).toBeTruthy()
    expect(screen.getByTestId('model-picker').dataset.value).toBe('')
    expect(within(screen.getByTestId('model-picker')).queryByText('openai:gpt-image')).toBeNull()
    expect(screen.queryByRole('radiogroup', { name: 'Thinking level' })).toBeNull()
  })

  it('saves a picked model at once', () => {
    settings = { model: 'openai:gpt-4.1', thinking_level: null }
    render(<DefaultModelCard />)
    fireEvent.click(within(screen.getByTestId('model-picker')).getByText('openai:gpt-5'))
    expect(saved).toEqual([{ model: 'openai:gpt-5' }])
  })

  it("shows the chosen model's thinking levels and saves one", () => {
    settings = { model: 'openai:gpt-5', thinking_level: 'high' }
    render(<DefaultModelCard />)
    const group = screen.getByRole('radiogroup', { name: 'Thinking level' })
    expect([...group.querySelectorAll('[role="radio"]')].map((r) => r.textContent)).toEqual(['Default', 'Low', 'Medium', 'High'])
    expect(screen.getByRole('radio', { name: 'High' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('radio', { name: 'Low' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Default' }))
    expect(saved).toEqual([{ thinking_level: 'low' }, { thinking_level: null }])
  })

  it('hides the thinking level for a model without levels', () => {
    settings = { model: 'openai:gpt-4.1', thinking_level: null }
    render(<DefaultModelCard />)
    expect(screen.queryByRole('radiogroup', { name: 'Thinking level' })).toBeNull()
  })

  it('keeps a saved model its provider no longer lists', () => {
    settings = { model: 'anthropic:claude-old', thinking_level: null }
    render(<DefaultModelCard />)
    expect(screen.getByTestId('model-picker').dataset.value).toBe('anthropic:claude-old')
    expect(screen.getAllByText('anthropic:claude-old').length).toBeGreaterThan(0)
  })

  it('leaves read-only agents on the default model until one is picked', () => {
    settings = { model: 'openai:gpt-5', thinking_level: null, read_only_model: null }
    render(<DefaultModelCard />)
    const picker = screen.getByTestId('Read-only agents model')
    expect(picker.dataset.value).toBe('')
    expect(picker.dataset.placeholder).toBe('Same as default model')
    expect(screen.queryByRole('radiogroup', { name: 'Read-only agents thinking level' })).toBeNull()
    fireEvent.click(within(picker).getByText('openai:gpt-4.1'))
    expect(saved).toEqual([{ read_only_model: 'openai:gpt-4.1' }])
  })

  it("saves the read-only model's thinking level, and clearing the model goes back to the default", () => {
    settings = { model: 'openai:gpt-4.1', thinking_level: null, read_only_model: 'openai:gpt-5', read_only_thinking_level: 'low' }
    render(<DefaultModelCard />)
    const group = screen.getByRole('radiogroup', { name: 'Read-only agents thinking level' })
    expect(within(group).getByRole('radio', { name: 'Low' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(group).getByRole('radio', { name: 'High' }))
    fireEvent.click(within(screen.getByTestId('Read-only agents model')).getByText('clear'))
    expect(saved).toEqual([{ read_only_thinking_level: 'high' }, { read_only_model: null }])
  })
})
