import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ProviderInfo } from '@/api/client'
import { providerInfo, renderCard, storedCredential as credential } from '@/__tests__/helpers/settings/provider-card'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

const mockAdd = mock((...args: unknown[]) => Promise.resolve({ id: 'cred_new', ...(args[1] as object) }))
const mockSave = mock((..._args: unknown[]) => Promise.resolve({ saved: true }))
const mockListModels = mock((..._args: unknown[]) =>
  Promise.resolve({ provider: 'plug', models: ['plug:m1'], model_costs: {}, source: 'provider' }),
)
const mockDisconnectOauth = mock((..._args: unknown[]) => Promise.resolve({ ok: true, provider: 'plug' }))
/** Args: providerId, callbacks, signal, mode, credentialId. */
const mockLoginStream = mock((..._args: unknown[]) => undefined)

mock.module('@/api/client', () => ({
  addProviderCredential: mockAdd,
  saveProvider: mockSave,
  listProviderModels: mockListModels,
  disconnectOauthProvider: mockDisconnectOauth,
  oauthLoginStream: mockLoginStream,
  listProviders: () => Promise.resolve({ providers: [] }),
  getProviderUsage: () => Promise.reject(new Error('no usage')),
  configureDefaultModel: () => Promise.resolve({ provider_model: null, set: false }),
}))

/** Opens a credential's "More actions" menu and returns its menu items' names. */
function openMore(label: string): string[] {
  fireEvent.click(screen.getByRole('button', { name: `More actions for ${label}` }))
  return screen.getAllByRole('menuitem').map((item) => item.textContent ?? '')
}

const base: ProviderInfo = providerInfo({
  id: 'plugkey',
  label: 'PlugKey',
  description: 'A plugin provider.',
  env_var: 'PLUG_API_KEY',
  env_vars: ['PLUG_API_KEY'],
  is_reachable: true,
  env_pinned: false,
  stored_credentials: [credential({ id: 'cred_a', label: 'Personal', next: true })],
})

const pluginKey: ProviderInfo = base
const pluginOauth: ProviderInfo = {
  ...base,
  id: 'plugoauth',
  label: 'PlugOauth',
  kind: 'oauth',
  env_var: '',
  env_vars: [],
  stored_credentials: [
    credential({ id: 'cred_me', label: 'me@example.com', kind: 'oauth', hint: null, next: true }),
    credential({ id: 'cred_team', label: 'team@example.com', kind: 'oauth', hint: null, status: 'needs_reconnect' }),
  ],
}

const originalFetch = globalThis.fetch

describe('ProviderCard — multi-credential capability', () => {
  beforeEach(() => {
    for (const m of [mockAdd, mockSave, mockListModels, mockDisconnectOauth, mockLoginStream]) m.mockClear()
    // The account rows ask the daemon how many sessions pin each one.
    globalThis.fetch = mock(async () => new Response(JSON.stringify({ credentials: [] }))) as unknown as typeof fetch
  })
  afterEach(() => {
    cleanup()
    globalThis.fetch = originalFetch
  })

  it('keeps the single-key form for an api-key plugin that did not opt in, and Save checks the key first', async () => {
    renderCard({ ...pluginKey, supports_multiple_credentials: false })
    expect(screen.queryByRole('list', { name: 'PlugKey keys' })).toBeNull()
    expect(screen.queryByPlaceholderText('Name (e.g. Work)')).toBeNull()
    fireEvent.change(screen.getByPlaceholderText('Enter a new key to replace current key'), { target: { value: 'sk-test-only' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1))
    expect(mockListModels).toHaveBeenCalledTimes(1)
    expect(mockSave.mock.calls[0][0]).toBe('plugkey')
    expect(mockAdd).not.toHaveBeenCalled()
  })

  it('lists keys and adds another one for an api-key plugin that opted in, with the same Save', async () => {
    renderCard({ ...pluginKey, supports_multiple_credentials: true })
    expect(screen.getByRole('list', { name: 'PlugKey keys' })).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('Paste another API key'), { target: { value: 'sk-test-more' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(1))
    expect(mockAdd.mock.calls[0][0]).toBe('plugkey')
    expect(mockSave).not.toHaveBeenCalled()
  })

  it('keeps the previous behaviour when an older backend omits the flag', () => {
    renderCard(pluginKey)
    expect(screen.getByRole('list', { name: 'PlugKey keys' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add key' })).toBeNull()
  })

  it('reconnects a non-opted-in oauth plugin as one connection, never with an account', async () => {
    renderCard({ ...pluginOauth, supports_multiple_credentials: false })
    expect(screen.queryByRole('list', { name: 'PlugOauth accounts' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add account' })).toBeNull()
    // Sign out is one provider-wide action behind a confirmation
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out…' }))
    expect(mockDisconnectOauth).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(mockDisconnectOauth).toHaveBeenCalledTimes(1))
    expect(mockDisconnectOauth.mock.calls[0][0]).toBe('plugoauth')
    expect(mockDisconnectOauth.mock.calls[0][1]).toBeUndefined()
    cleanup()

    renderCard({ ...pluginOauth, supports_multiple_credentials: false })
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }))
    expect(await screen.findByRole('region', { name: 'Sign in to PlugOauth' })).toBeTruthy()
    await waitFor(() => expect(mockLoginStream).toHaveBeenCalledTimes(1))
    expect(mockLoginStream.mock.calls[0][4]).toBeUndefined()
  })

  it('offers accounts for an oauth plugin that opted in', async () => {
    renderCard({ ...pluginOauth, supports_multiple_credentials: true })
    expect(screen.getByRole('button', { name: 'Add account' })).toBeTruthy()
    const rows = within(screen.getByRole('list', { name: 'PlugOauth accounts' })).getAllByRole('listitem')
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Reconnect' }))
    await waitFor(() => expect(mockLoginStream.mock.calls[0]?.[4]).toBe('cred_team'))
  })

  it('adds an account without targeting one when opted in', async () => {
    renderCard({ ...pluginOauth, supports_multiple_credentials: true })
    fireEvent.click(screen.getByRole('button', { name: 'Add account' }))
    expect(await screen.findByRole('region', { name: 'Add a PlugOauth account' })).toBeTruthy()
    await waitFor(() => expect(mockLoginStream).toHaveBeenCalledTimes(1))
    expect(mockLoginStream.mock.calls[0][4]).toBeUndefined()
  })

  it('never offers a Show usage toggle on an OAuth account, whatever the capability flags say', () => {
    const { unmount } = renderCard({ ...pluginOauth, id: 'codex', supports_multiple_credentials: true, supports_credential_usage: false })
    expect(openMore('me@example.com')).not.toContain('Show usage')
    unmount()
    renderCard({ ...pluginOauth, supports_multiple_credentials: true, supports_credential_usage: true })
    expect(openMore('me@example.com')).not.toContain('Show usage')
  })

  it('keeps the Show usage toggle on API keys when the backend has per-key usage', () => {
    const two = [credential({ id: 'cred_a', label: 'Personal', next: true }), credential({ id: 'cred_b', label: 'Work' })]
    const { unmount } = renderCard({ ...pluginKey, stored_credentials: two, supports_credential_usage: true })
    expect(openMore('Personal')).toContain('Show usage')
    unmount()
    renderCard({ ...pluginKey, stored_credentials: two, supports_credential_usage: false })
    expect(openMore('Personal')).not.toContain('Show usage')
  })

  it('does not offer usage for a disabled API key', () => {
    const two = [credential({ id: 'cred_a', label: 'Personal', next: true }), credential({ id: 'cred_b', label: 'Work', disabled: true, status: 'disabled' })]
    renderCard({ ...pluginKey, stored_credentials: two, supports_credential_usage: true })
    expect(openMore('Work')).not.toContain('Show usage')
  })
})
