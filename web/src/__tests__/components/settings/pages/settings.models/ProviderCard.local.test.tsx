import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ProviderInfo } from '@/api/client'
import { ProviderCard } from '@/components/settings/pages/settings.models/ProviderCard'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

const mockListModels = mock((..._args: unknown[]) =>
  Promise.resolve({ provider: 'local', models: ['stub'], model_costs: {}, source: 'provider' }),
)
// A fixture value, not a real key.
const TEST_KEY = 'fixture-local-key'

const mockSave = mock((..._args: unknown[]) => Promise.resolve({ saved: true }))

mock.module('@/api/client', () => ({
  listProviderModels: mockListModels,
  saveProvider: mockSave,
  listProviders: () => Promise.resolve({ providers: [] }),
  getProviderUsage: () => Promise.reject(new Error('no usage')),
  configureDefaultModel: () => Promise.resolve({ agents_updated: 0 }),
}))

function localProvider(overrides: Partial<ProviderInfo> = {}): ProviderInfo {
  return {
    id: 'local',
    label: 'Local (OpenAI-compatible)',
    description: 'Ollama, LM Studio, Unsloth Studio, llama.cpp, vLLM.',
    kind: 'local',
    credentials: [
      { name: 'LOCALAI_BASE_URL', label: 'Base URL', secret: false, required: true, placeholder: 'http://localhost:11434/v1' },
      { name: 'LOCALAI_API_KEY', label: 'API key (optional)', secret: true, required: false, placeholder: 'Leave blank if the server needs no key' },
    ],
    saved_credentials: {},
    env_var: 'LOCALAI_API_KEY',
    env_vars: [],
    oauth_command: '',
    docs_url: '',
    is_configured: false,
    is_saved: false,
    is_reachable: null,
    cached_models: [],
    visible_models: [],
    is_disconnected: false,
    supports_fast_mode: false,
    public_access: false,
    env_pinned: false,
    stored_credentials: [],
    ...overrides,
  }
}

function renderCard(provider: ProviderInfo) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <ProviderCard provider={provider} />
    </QueryClientProvider>,
  )
}

describe('Local provider card', () => {
  beforeEach(() => {
    mockListModels.mockClear()
    mockSave.mockClear()
  })
  afterEach(cleanup)

  it('refuses to save without a base URL', () => {
    renderCard(localProvider())
    const connect = screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement
    expect(connect.disabled).toBe(true)
    fireEvent.change(screen.getByPlaceholderText('http://localhost:11434/v1'), { target: { value: '  ' } })
    expect(connect.disabled).toBe(true)
    expect(mockSave).not.toHaveBeenCalled()
  })

  it('saves the base URL and an optional key, and lists models from that address', async () => {
    renderCard(localProvider())
    fireEvent.change(screen.getByPlaceholderText('http://localhost:11434/v1'), { target: { value: 'http://localhost:1234/v1' } })
    fireEvent.change(screen.getByPlaceholderText('Leave blank if the server needs no key'), { target: { value: TEST_KEY } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1))
    expect(mockListModels).toHaveBeenCalledTimes(1)
    expect(mockListModels.mock.calls[0][1]).toEqual({ api_key: TEST_KEY, extra: { LOCALAI_BASE_URL: 'http://localhost:1234/v1' } })
    expect(mockSave.mock.calls[0][1]).toEqual({ api_key: TEST_KEY, extra: { LOCALAI_BASE_URL: 'http://localhost:1234/v1' } })
  })

  it('keeps a stored base URL so Save works without retyping it', async () => {
    renderCard(localProvider({ is_configured: true, is_saved: true, is_reachable: true, saved_credentials: { LOCALAI_BASE_URL: 'http://localhost:8888/v1' }, cached_models: ['stub'] }))
    const baseUrl = screen.getByDisplayValue('http://localhost:8888/v1') as HTMLInputElement
    expect(baseUrl).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1))
    expect(mockListModels.mock.calls[0][1]).toEqual({ api_key: '', extra: { LOCALAI_BASE_URL: 'http://localhost:8888/v1' } })
  })

  it('checks the server without a key when none is set', async () => {
    renderCard(localProvider({ is_configured: true, is_saved: true, is_reachable: true, saved_credentials: { LOCALAI_BASE_URL: 'http://localhost:11434/v1' }, cached_models: ['stub'] }))
    fireEvent.click(screen.getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(mockListModels).toHaveBeenCalledTimes(1))
    expect(mockListModels.mock.calls[0][1]).toEqual({ api_key: '', extra: { LOCALAI_BASE_URL: 'http://localhost:11434/v1' } })
  })

  it('labels its two fields the way every Settings form does', () => {
    renderCard(localProvider())
    expect(screen.getAllByLabelText('Base URL')).toHaveLength(1)
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).required).toBe(true)
    expect(screen.getByLabelText('API key (optional)').getAttribute('type')).toBe('password')
  })
})
