/**
 * The first-run step after a model connects: an optional model for
 * read-only agents, saved at once, with Skip; gone once one is set.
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

mock.module('@/queries', () => ({
  useAgentSettingsQuery: () => ({ data: settings }),
  useRegistryQuery: () => ({ data: { tools: [], skills: [], providers: ['openai'], models: MODELS } }),
  useUpdateAgentSettingsMutation: () => ({ mutate: (patch: unknown) => { saved.push(patch) }, isPending: false }),
}))
mock.module('@/components/settings/ModelCombobox', () => ({
  ModelCombobox: ({ value, options, onChange, ariaLabel, placeholder }: { value: string; options: { id: string }[]; onChange: (v: string) => void; ariaLabel?: string; placeholder?: string }) => (
    <div data-value={value} data-placeholder={placeholder} data-testid={ariaLabel}>
      {options.map((o) => <button key={o.id} type="button" onClick={() => onChange(o.id)}>{o.id}</button>)}
    </div>
  ),
}))

const { ReadOnlyModelStep } = await import('@/components/NewSession/ReadOnlyModelStep')
const { useReadOnlyStepStore } = await import('@/components/NewSession/read-only-step')

beforeEach(() => {
  saved = []
  settings = { model: 'openai:gpt-5', thinking_level: null, read_only_model: null }
  useReadOnlyStepStore.setState({ offered: true })
})
afterEach(cleanup)

describe('ReadOnlyModelStep', () => {
  it('offers a text model for read-only agents, empty meaning the default model, and saves a pick', () => {
    render(<ReadOnlyModelStep />)
    const card = screen.getByRole('region', { name: 'Model for read-only agents' })
    expect(card.textContent).not.toMatch(/subagent|provider/i)
    const picker = screen.getByTestId('Read-only agents model')
    expect(picker.dataset.placeholder).toBe('Same as default model')
    expect(within(picker).queryByText('openai:gpt-image')).toBeNull()
    fireEvent.click(within(picker).getByText('openai:gpt-5-mini'))
    expect(saved).toEqual([{ read_only_model: 'openai:gpt-5-mini' }])
  })

  it('closes on Skip without saving', () => {
    render(<ReadOnlyModelStep />)
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    expect(useReadOnlyStepStore.getState().offered).toBe(false)
    expect(saved).toEqual([])
  })

  it('says Done once a model is set, and Done closes it', () => {
    settings = { ...settings, read_only_model: 'openai:gpt-5-mini' }
    render(<ReadOnlyModelStep />)
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(useReadOnlyStepStore.getState().offered).toBe(false)
  })

  it('draws nothing until a model setup offered it', () => {
    useReadOnlyStepStore.setState({ offered: false })
    render(<ReadOnlyModelStep />)
    expect(screen.queryByRole('region', { name: 'Model for read-only agents' })).toBeNull()
  })
})
