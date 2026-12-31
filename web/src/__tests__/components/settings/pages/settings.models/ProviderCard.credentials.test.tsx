import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ProviderInfo } from '@/api/client'
import { useToastStore } from '@/stores/useToastStore'
import { providerInfo, renderCard, storedCredential as credential } from '@/__tests__/helpers/settings/provider-card'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

const mockDelete = mock((..._args: unknown[]) => Promise.resolve({ ok: true }))
const mockUpdate = mock((...args: unknown[]) => Promise.resolve({ id: args[1], ...(args[2] as object) }))
const mockAdd = mock((...args: unknown[]) => Promise.resolve({ id: 'cred_new', ...(args[1] as object) }))
const modelsOk = () => Promise.resolve({ provider: 'openai', models: ['openai:gpt-5.5'], model_costs: {}, source: 'provider' })
const mockListModels = mock((..._args: unknown[]): Promise<unknown> => modelsOk())
const mockDisconnectOauth = mock((..._args: unknown[]) => Promise.resolve({ ok: true, provider: 'codex' }))
/** Args: providerId, callbacks, signal, mode, credentialId. */
const mockLoginStream = mock((..._args: unknown[]) => undefined)
/** Args: providerId, credentialId, force. */
const mockUsage = mock((..._args: unknown[]): Promise<unknown> => Promise.reject(new Error('no usage')))

mock.module('@/api/client', () => ({
  addProviderCredential: mockAdd,
  deleteProviderCredential: mockDelete,
  updateProviderCredential: mockUpdate,
  listProviderModels: mockListModels,
  disconnectOauthProvider: mockDisconnectOauth,
  oauthLoginStream: mockLoginStream,
  listProviders: () => Promise.resolve({ providers: [] }),
  getProviderUsage: mockUsage,
  configureDefaultModel: () => Promise.resolve({ provider_model: null, set: false }),
}))

// Records any request that bypasses the mocked client.
const originalFetch = globalThis.fetch
type FetchCall = { method: string; path: string; body: Record<string, unknown> | null }
let fetchCalls: FetchCall[] = []
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

function openMore(label: string): string[] {
  fireEvent.click(screen.getByRole('button', { name: `More actions for ${label}` }))
  return screen.getAllByRole('menuitem').map((item) => item.textContent ?? '')
}

function rows(listName: string) {
  return within(screen.getByRole('list', { name: listName })).getAllByRole('listitem')
}

const openai: ProviderInfo = providerInfo({
  id: 'openai',
  label: 'OpenAI',
  description: 'GPT models.',
  credentials: [{ name: 'OPENAI_API_KEY', label: 'API key', placeholder: 'sk-…', secret: true, required: true }],
  env_var: 'OPENAI_API_KEY',
  env_vars: ['OPENAI_API_KEY'],
  is_reachable: true,
  env_pinned: false,
  stored_credentials: [
    credential({ id: 'cred_a', label: 'Personal', hint: '…a1b2', next: true }),
    credential({
      id: 'cred_b',
      label: 'Work',
      hint: '…c3d4',
      status: 'cooling_down',
      cooldown_reason: 'quota',
      cooldown_until: Math.floor(Date.now() / 1000) + 2 * 3600 + 30,
    }),
  ],
})

const codex: ProviderInfo = {
  ...openai,
  id: 'codex',
  label: 'Codex',
  kind: 'oauth',
  credentials: [],
  env_var: '',
  env_vars: [],
  stored_credentials: [
    credential({ id: 'cred_me', label: 'me@example.com', kind: 'oauth', hint: null, next: true }),
    credential({ id: 'cred_team', label: 'team@example.com', kind: 'oauth', hint: null, status: 'needs_reconnect' }),
  ],
}

beforeEach(() => {
  for (const m of [mockDelete, mockUpdate, mockAdd, mockListModels, mockDisconnectOauth, mockLoginStream, mockUsage]) m.mockClear()
  mockUsage.mockImplementation(() => Promise.reject(new Error('no usage')))
  mockListModels.mockImplementation(() => modelsOk())
  mockAdd.mockImplementation((...args: unknown[]) => Promise.resolve({ id: 'cred_new', ...(args[1] as object) }))
  useToastStore.setState({ toasts: [] })
  fetchCalls = []
  globalThis.fetch = mock(async (...args: unknown[]) => {
    const init = args[1] as RequestInit | undefined
    const method = init?.method ?? 'GET'
    const path = new URL(String(args[0]), 'http://localhost').pathname
    fetchCalls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null })
    return json({}, 404)
  }) as unknown as typeof fetch
})

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

describe('ProviderCard — several API keys', () => {
  it('lists stored keys with their status', () => {
    renderCard(openai)
    const list = rows('OpenAI keys')
    expect(list).toHaveLength(2)
    expect(within(list[0]).getByText('Personal')).toBeTruthy()
    expect(within(list[0]).getByText('…a1b2')).toBeTruthy()
    expect(within(list[0]).getByText('Next')).toBeTruthy()
    expect(within(list[1]).getByText(/Usage limit reached · resets in 2h/)).toBeTruthy()
  })

  it('never renders a stored secret value', () => {
    const { container } = renderCard(openai)
    expect(container.textContent).not.toContain('sk-')
  })

  const spare = credential({ id: 'cred_s', label: 'Spare', backup: true })

  it('splits the keys into the rotation and the backups, and says how each is used', () => {
    renderCard({ ...openai, stored_credentials: [spare, ...openai.stored_credentials ?? []] })
    expect(screen.getByRole('heading', { name: 'In rotation' })).toBeTruthy()
    expect(screen.getByText('Each new session starts on the next key and stays on it until it hits its limit.')).toBeTruthy()
    expect(rows('OpenAI keys').map((r) => r.getAttribute('data-credential-id'))).toEqual(['cred_a', 'cred_b'])
    expect(screen.getByRole('heading', { name: 'Backup' })).toBeTruthy()
    expect(screen.getByText('Used only while every key in rotation is at its limit.')).toBeTruthy()
    expect(rows('OpenAI backup keys').map((r) => r.getAttribute('data-credential-id'))).toEqual(['cred_s'])
  })

  it('has no Backup group without a backup, and no rotation to name when every key is one', () => {
    const view = renderCard(openai)
    expect(screen.queryByRole('heading', { name: 'Backup' })).toBeNull()
    view.unmount()
    renderCard({ ...openai, stored_credentials: [spare] })
    expect(screen.queryByRole('heading', { name: 'In rotation' })).toBeNull()
    expect(screen.getByText('With no key in rotation, these are used from the top down.')).toBeTruthy()
    expect(openMore('Spare')).toContain('Move to rotation')
  })

  it('has no groups or Next for a single key, and no groups while an exported key is in force', () => {
    const one = renderCard({ ...openai, stored_credentials: [credential({ next: true })] })
    expect(screen.queryByRole('heading', { name: 'In rotation' })).toBeNull()
    expect(screen.queryByText('Next')).toBeNull()
    expect(openMore('Personal')).not.toContain('Use as backup')
    one.unmount()
    renderCard({ ...openai, env_pinned: true, stored_credentials: [credential({}), spare] })
    expect(screen.queryByRole('heading', { name: 'In rotation' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Backup' })).toBeNull()
    expect(rows('OpenAI keys')).toHaveLength(3)
  })

  it('tags every row with what it is, in words', () => {
    renderCard(openai)
    for (const row of rows('OpenAI keys')) expect(within(row).getByText('API key')).toBeTruthy()
  })

  it('says under each row what its status means, so nothing hides in a tooltip', () => {
    renderCard({
      ...openai,
      stored_credentials: [
        credential({ id: 'cred_a', label: 'Personal', next: true }),
        credential({ id: 'cred_b', label: 'Work' }),
        credential({ id: 'cred_c', label: 'Backup', status: 'cooling_down', cooldown_reason: 'rate_limit', cooldown_until: Math.floor(Date.now() / 1000) + 600 }),
        credential({ id: 'cred_d', label: 'Old', disabled: true, status: 'disabled' }),
      ],
    })
    const list = rows('OpenAI keys')
    expect(within(list[0]).getByText('The next new session starts here.')).toBeTruthy()
    expect(list[1].querySelector('p')).toBeNull()
    expect(within(list[2]).getByText('Skipped until its limit resets.')).toBeTruthy()
    expect(within(list[3]).getByText('Hidden: saved, but not used until you show it.')).toBeTruthy()
    expect(within(list[3]).getByText('Hidden')).toBeTruthy()
    // No native title carries the explanation.
    expect(document.querySelector('[data-credential-id] [title]')).toBeNull()
  })

  it('says a backup that is next is used until the rotation has a key again', () => {
    const limited = credential({ id: 'cred_a', status: 'cooling_down', cooldown_reason: 'quota' })
    renderCard({ ...openai, stored_credentials: [limited, { ...spare, next: true }] })
    const row = rows('OpenAI backup keys')[0]
    expect(within(row).getByText('Next')).toBeTruthy()
    expect(within(row).getByText('Used until a key in rotation resets.')).toBeTruthy()
  })

  it('says when the provider rejected the only key, instead of Connected', () => {
    renderCard({ ...openai, stored_credentials: [credential({ id: 'cred_a', status: 'rejected' })] })
    expect(screen.queryByText('Connected')).toBeNull()
    const row = rows('OpenAI keys')[0]
    expect(within(row).getByText('Key rejected').closest('[data-slot="chip"]')?.getAttribute('data-tone')).toBe('error')
    expect(within(row).getByText('OpenAI rejected this key. Replace it, or test it again.')).toBeTruthy()
  })

  it('shows key statuses as chips', () => {
    renderCard(openai)
    const list = rows('OpenAI keys')
    expect(within(list[0]).getByText('Next').closest('[data-slot="chip"]')?.getAttribute('data-tone')).toBe('neutral')
    expect(within(list[0]).getByText('Ready').closest('[data-slot="chip"]')?.getAttribute('data-tone')).toBe('success')
    expect(within(list[1]).getByText(/Usage limit reached/).closest('[data-slot="chip"]')?.getAttribute('data-tone')).toBe('warning')
  })

  it('shows no pinned-session count and does not fetch one', () => {
    renderCard(openai)
    expect(screen.queryByText(/Pinned by/)).toBeNull()
    expect(fetchCalls.some((c) => c.path.endsWith('/credentials'))).toBe(false)
  })

  it('has one action set for a key, all behind its ⋯ menu', () => {
    renderCard(openai)
    for (const row of rows('OpenAI keys')) {
      for (const name of ['Rename', 'Remove…', 'Remove', 'Hide', 'Test', 'Use as backup', 'Move to rotation']) {
        expect(within(row).queryByRole('button', { name })).toBeNull()
      }
    }
    expect(openMore('Personal')).toEqual(['Rename', 'Use as backup', 'Test', 'Hide', 'Remove…'])
  })

  it('makes a key a backup from its menu, then moves it back, and says so', async () => {
    const view = renderCard(openai)
    openMore('Work')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Use as backup' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('openai', 'cred_b', { backup: true }))
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('Work is now a backup'))
    view.unmount()

    renderCard({ ...openai, stored_credentials: [credential({}), spare] })
    openMore('Spare')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to rotation' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('openai', 'cred_s', { backup: false }))
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('Spare is in rotation'))
  })

  it('hides a key from the menu, then shows it again', async () => {
    const view = renderCard(openai)
    openMore('Work')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('openai', 'cred_b', { disabled: true }))
    view.unmount()

    renderCard({ ...openai, stored_credentials: [credential({ id: 'cred_a', next: true }), credential({ id: 'cred_b', label: 'Work', disabled: true, status: 'disabled' })] })
    const row = rows('OpenAI keys')[1]
    expect(within(row).getByText('Hidden')).toBeTruthy()
    fireEvent.click(within(row).getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('openai', 'cred_b', { disabled: false }))
  })

  it('asks for confirmation before removing a key', async () => {
    renderCard(openai)
    openMore('Work')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove…' }))
    expect(mockDelete).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove key' }))
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('openai', 'cred_b'))
  })

  it('renames a key from the menu', async () => {
    renderCard(openai)
    openMore('Personal')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const row = rows('OpenAI keys')[0]
    fireEvent.change(screen.getByRole('textbox', { name: 'New name for Personal' }), { target: { value: 'Side project' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('openai', 'cred_a', { label: 'Side project' }))
  })

  it('tests one key on its own, and says it is verified', async () => {
    renderCard(openai)
    openMore('Work')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Test' }))
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('Verified'))
    expect(mockListModels).toHaveBeenCalledWith('openai', { credential_id: 'cred_b' })
    expect(useToastStore.getState().toasts.find((t) => t.title === 'Verified')?.description).toContain('Work')
  })

  it('says so when a key does not verify, and shows Checking… while it asks', async () => {
    let finish: (r: unknown) => void = () => {}
    mockListModels.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    renderCard(openai)
    openMore('Work')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Test' }))
    expect(await within(rows('OpenAI keys')[1]).findByText('Checking…')).toBeTruthy()
    finish({ provider: 'openai', models: [], source: 'provider' })
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toContain("Couldn't verify"))
    expect(within(rows('OpenAI keys')[1]).queryByText('Checking…')).toBeNull()
  })

  it('shows an exported key as a read-only row that puts the stored ones on standby', () => {
    renderCard({ ...openai, env_pinned: true })
    const list = rows('OpenAI keys')
    expect(within(list[0]).getByText('From environment')).toBeTruthy()
    expect(within(list[0]).getByText('Read-only')).toBeTruthy()
    expect(within(list[1]).getByText('Standby')).toBeTruthy()
    expect(within(list[1]).getByText('Standby: not used while OPENAI_API_KEY is set.')).toBeTruthy()
    expect(within(list[1]).queryByText('In use')).toBeNull()
  })
})

describe('ProviderCard — Save checks the key first', () => {
  const type = (key: string) => fireEvent.change(screen.getByPlaceholderText('Paste another API key'), { target: { value: key } })

  it('is one Save: it has nothing to do until a key is typed, and is never called Add key', () => {
    renderCard(openai)
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Add key' })).toBeNull()
    type('sk-test-third')
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('checks the key (Checking…), then stores it (Verified) without a separate Test', async () => {
    let release: (value: unknown) => void = () => {}
    mockListModels.mockImplementation(() => new Promise((resolve) => { release = resolve }))
    let storeKey: (value: { id: string }) => void = () => {}
    mockAdd.mockImplementation(() => new Promise<{ id: string }>((resolve) => { storeKey = resolve }))
    renderCard(openai)
    fireEvent.change(screen.getByPlaceholderText('Name (e.g. Work)'), { target: { value: 'Backup' } })
    type('sk-test-third')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('button', { name: 'Checking…' })).toBeTruthy()
    expect(mockAdd).not.toHaveBeenCalled()
    release({ provider: 'openai', models: ['openai:gpt-5.5'], model_costs: {}, source: 'provider' })

    expect(await screen.findByRole('button', { name: 'Verified' })).toBeTruthy()
    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(1))
    expect(mockListModels.mock.calls[0]).toEqual(['openai', { api_key: 'sk-test-third', extra: undefined }])
    expect(mockAdd.mock.calls[0]).toEqual(['openai', { label: 'Backup', api_key: 'sk-test-third', extra: undefined }])
    storeKey({ id: 'cred_new' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy())
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('Key added'))
    expect((screen.getByPlaceholderText('Paste another API key') as HTMLInputElement).value).toBe('')
  })

  it('shows why a key failed inline, stores nothing, and offers Retry and Save anyway', async () => {
    mockListModels.mockImplementation(() => Promise.resolve({ provider: 'openai', models: [], source: 'provider' }))
    renderCard(openai)
    type('sk-test-third')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('OpenAI did not answer. Check the key or the address.')
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(within(alert).getByRole('button', { name: 'Save anyway' })).toBeTruthy()
    expect(mockAdd).not.toHaveBeenCalled()

    // Retry checks again and, now that it passes, stores it.
    mockListModels.mockImplementation(() => modelsOk())
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(1))
    expect(mockListModels).toHaveBeenCalledTimes(2)
  })

  it('shows the provider\'s own reason when it refuses, not the generic message', async () => {
    mockListModels.mockImplementation(() =>
      Promise.resolve({ provider: 'openai', models: [], source: 'provider', reason: 'Incorrect API key provided.' }),
    )
    renderCard(openai)
    type('sk-test-third')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('OpenAI: Incorrect API key provided.')
    expect(alert.textContent).not.toContain('did not answer')
  })

  // Test and Save ask the same check, so they tell the same story: a
  // refused key is not a provider that is down, and a provider that is
  // down says nothing about the stored key.
  it('says the key was rejected, not that the provider is down, when the check says so', async () => {
    mockListModels.mockImplementation(() =>
      Promise.resolve({ provider: 'openai', models: [], source: 'provider', reason: 'the key was rejected', reason_kind: 'key_rejected' }),
    )
    renderCard(openai)
    type('sk-test-third')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('OpenAI did not accept this key')
    expect(alert.textContent).not.toContain('did not answer')
    // The key still may be saved: the check refused it, saving is the user's call.
    expect(within(alert).getByRole('button', { name: 'Save anyway' })).toBeTruthy()
  })

  it('says the provider could not be reached when the check says so', async () => {
    mockListModels.mockImplementation(() =>
      Promise.resolve({ provider: 'openai', models: [], source: 'provider', reason: 'could not be reached', reason_kind: 'unreachable' }),
    )
    renderCard(openai)
    type('sk-test-third')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain("Couldn't reach OpenAI")
    expect(alert.textContent).not.toContain('did not answer')
    // A provider that is down never blocks saving: the stored key may be fine.
    expect(within(alert).getByRole('button', { name: 'Save anyway' })).toBeTruthy()
  })

  it('lets Save anyway store a key the provider could not be asked about', async () => {
    mockListModels.mockImplementation(() => Promise.reject(new Error('socket hang up')))
    renderCard(openai)
    type('sk-test-third')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('socket hang up')
    fireEvent.click(within(alert).getByRole('button', { name: 'Save anyway' }))
    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(1))
    // Only the one check, before the failure; Save anyway does not ask again.
    expect(mockListModels).toHaveBeenCalledTimes(1)
    expect(mockAdd.mock.calls[0]).toEqual(['openai', { label: undefined, api_key: 'sk-test-third', extra: undefined }])
  })

  it('clears the error as soon as the key is edited', async () => {
    mockListModels.mockImplementation(() => Promise.resolve({ provider: 'openai', models: [], source: 'provider' }))
    renderCard(openai)
    type('sk-test-third')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByRole('alert')
    type('sk-test-fourth')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps the card\'s Test for checking without saving', async () => {
    renderCard(openai)
    type('sk-test-third')
    fireEvent.click(screen.getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(mockListModels).toHaveBeenCalledTimes(1))
    expect(mockAdd).not.toHaveBeenCalled()
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('Connection verified'))
  })

  it('stores a key Test verified without asking again, and asks again once it is edited', async () => {
    renderCard(openai)
    type('sk-test-third')
    fireEvent.click(screen.getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('Connection verified'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(1))
    expect(mockListModels).toHaveBeenCalledTimes(1)

    type('sk-test-fourth')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(2))
    expect(mockListModels).toHaveBeenCalledTimes(2)
  })
})

describe('ProviderCard — several OAuth accounts', () => {
  it('offers Add account instead of a provider-wide Disconnect', () => {
    renderCard(codex)
    expect(screen.getByRole('button', { name: 'Add account' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull()
    expect(screen.getByText('Reconnect required')).toBeTruthy()
  })

  it('uses the same row as a key: name, "Signed in", status words, a caption', () => {
    renderCard(codex)
    const list = rows('Codex accounts')
    expect(within(list[0]).getByText('me@example.com')).toBeTruthy()
    expect(within(list[0]).getByText('Signed in')).toBeTruthy()
    expect(within(list[0]).getByText('Next')).toBeTruthy()
    expect(within(list[0]).getByText('The next new session starts here.')).toBeTruthy()
    expect(within(list[1]).getByText('Codex ended this sign-in. It is skipped until you reconnect.')).toBeTruthy()
  })

  it('heads the accounts as a rotation too', () => {
    renderCard(codex)
    expect(screen.getByRole('heading', { name: 'In rotation' })).toBeTruthy()
    expect(screen.getByText('Each new session starts on the next account and stays on it until it hits its limit.')).toBeTruthy()
  })

  it('reconnects one account without touching the other', async () => {
    renderCard(codex)
    fireEvent.click(within(rows('Codex accounts')[1]).getByRole('button', { name: 'Reconnect' }))
    expect(await screen.findByRole('region', { name: 'Sign in to Codex again' })).toBeTruthy()
    expect(screen.getByText('Sign in with the same account (team@example.com). You can fold this and keep working.')).toBeTruthy()
    await waitFor(() => expect(mockLoginStream).toHaveBeenCalledTimes(1))
    expect(mockLoginStream.mock.calls[0][0]).toBe('codex')
    expect(mockLoginStream.mock.calls[0][4]).toBe('cred_team')
  })

  it('adds a new account when no account is targeted', async () => {
    renderCard(codex)
    fireEvent.click(screen.getByRole('button', { name: 'Add account' }))
    expect(await screen.findByRole('region', { name: 'Add a Codex account' })).toBeTruthy()
    await waitFor(() => expect(mockLoginStream).toHaveBeenCalledTimes(1))
    expect(mockLoginStream.mock.calls[0][4]).toBeUndefined()
  })

  it('signs out only the chosen account, after asking', async () => {
    renderCard(codex)
    expect(within(rows('Codex accounts')[0]).queryByRole('button', { name: /sign out|remove/i })).toBeNull()
    openMore('me@example.com')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out…' }))
    expect(mockDisconnectOauth).not.toHaveBeenCalled()
    expect(await screen.findByText('Sign out of "me@example.com"?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(mockDisconnectOauth).toHaveBeenCalledWith('codex', 'cred_me'))
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('Signed out'))
  })

  it('has the same action set as a key (Sign out in place of Remove), keeping Reconnect visible when needed', async () => {
    renderCard(codex)
    const list = rows('Codex accounts')
    for (const row of list) {
      for (const name of ['Rename', 'Hide', 'Test', 'Use as backup', 'Move to rotation']) {
        expect(within(row).queryByRole('button', { name })).toBeNull()
      }
    }
    expect(within(list[0]).queryByRole('button', { name: 'Reconnect' })).toBeNull()
    expect(within(list[1]).getByRole('button', { name: 'Reconnect' })).toBeTruthy()

    expect(openMore('me@example.com')).toEqual(['Rename', 'Use as backup', 'Test', 'Reconnect', 'Hide', 'Sign out…'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Use as backup' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('codex', 'cred_me', { backup: true }))
  })

  it('does not offer to test an account that needs a new sign-in', () => {
    renderCard(codex)
    openMore('team@example.com')
    expect((screen.getByRole('menuitem', { name: 'Test' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('renames from the menu', async () => {
    renderCard(codex)
    openMore('me@example.com')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'New name for me@example.com' }), { target: { value: 'Home' } })
    fireEvent.click(within(rows('Codex accounts')[0]).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('codex', 'cred_me', { label: 'Home' }))
  })

  it('hides an account from the menu', async () => {
    renderCard(codex)
    openMore('team@example.com')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide' }))
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith('codex', 'cred_team', { disabled: true }))
  })
})

describe('ProviderCard — an account whose usage is used up', () => {
  const nowS = () => Math.floor(Date.now() / 1000)
  /** A plan with a 5-hour and a weekly window; `used` is the weekly window's percent. */
  const usage = (used: number, weeklyResetsAt: number, extra: Record<string, unknown> = {}) => ({
    provider: 'codex',
    updated_at: nowS(),
    limits: [
      {
        limit_id: 'plan',
        primary: { used_percent: 12, window_minutes: 300, resets_at: nowS() + 3600 },
        secondary: { used_percent: used, window_minutes: 10_080, resets_at: weeklyResetsAt },
        ...extra,
      },
    ],
  })
  /** Usage is read when Refresh is pressed, not when the card opens. */
  const readUsage = async () => fireEvent.click(await screen.findByRole('button', { name: /^Refresh usage for / }))
  const oneAccount = (over: Partial<Parameters<typeof credential>[0]> = {}): ProviderInfo => ({
    ...codex,
    stored_credentials: [credential({ id: 'cred_me', label: 'me@example.com', kind: 'oauth', hint: null, next: true, ...over })],
  })

  it('says the usage limit is reached instead of Ready, with its reset, while the pool still reads ready', async () => {
    mockUsage.mockImplementation(() => Promise.resolve(usage(100, nowS() + 2 * 86_400 + 3 * 3600 + 30)))
    renderCard(oneAccount())
    await readUsage()
    const row = rows('Codex accounts')[0]
    const chip = await within(row).findByText(/Usage limit reached · resets in 51h/)
    expect(chip.closest('[data-slot="chip"]')?.getAttribute('data-tone')).toBe('warning')
    expect(within(row).queryByText('Ready')).toBeNull()
    expect(within(row).getByText('Skipped until its limit resets.')).toBeTruthy()
    expect(mockUsage.mock.calls[0][1]).toBe('cred_me')
  })

  it('never shows Next next to Skipped: the account the usage says is used up is not next', async () => {
    mockUsage.mockImplementation(() => Promise.resolve(usage(100, nowS() + 2 * 86_400 + 30)))
    renderCard({
      ...codex,
      stored_credentials: [
        credential({ id: 'cred_me', label: 'me@example.com', kind: 'oauth', hint: null, next: true }),
        credential({ id: 'cred_team', label: 'team@example.com', kind: 'oauth', hint: null }),
      ],
    })
    await fireEvent.click(await screen.findByRole('button', { name: 'Refresh usage for me@example.com' }))
    const row = rows('Codex accounts')[0]
    expect(await within(row).findByText(/Usage limit reached · resets in 48h/)).toBeTruthy()
    expect(within(row).queryByText('Next')).toBeNull()
    expect(within(row).getByText('Skipped until its limit resets.')).toBeTruthy()
  })

  it('names a cooldown a usage reading set the same way the numbers do', () => {
    renderCard({
      ...codex,
      stored_credentials: [credential({ id: 'cred_me', label: 'me@example.com', kind: 'oauth', hint: null, status: 'cooling_down', cooldown_reason: 'usage_limit', cooldown_until: nowS() + 2 * 3600 + 30 })],
    })
    const row = rows('Codex accounts')[0]
    expect(within(row).getByText(/Usage limit reached · resets in 2h/)).toBeTruthy()
    expect(within(row).getByText('Skipped until its limit resets.')).toBeTruthy()
  })

  it('stays Ready while every window has room, or once a used-up window has reset', async () => {
    mockUsage.mockImplementation(() => Promise.resolve(usage(64, nowS() + 86_400)))
    const view = renderCard(oneAccount())
    await readUsage()
    expect(await screen.findByText(/64%/)).toBeTruthy()
    expect(within(rows('Codex accounts')[0]).getByText('Ready')).toBeTruthy()
    view.unmount()

    mockUsage.mockImplementation(() => Promise.resolve(usage(100, nowS() - 60)))
    renderCard(oneAccount())
    await readUsage()
    expect(await screen.findByText(/100%/)).toBeTruthy()
    expect(within(rows('Codex accounts')[0]).getByText('Ready')).toBeTruthy()
    expect(screen.queryByText(/Usage limit reached/)).toBeNull()
  })

  it('says a reached spend cap the same way', async () => {
    mockUsage.mockImplementation(() => Promise.resolve(usage(20, nowS() + 86_400, { spend: { reached: true, resets_at: nowS() + 630 } })))
    renderCard(oneAccount())
    await readUsage()
    expect(await screen.findByText(/Spend limit reached · resets in 10m/)).toBeTruthy()
    expect(screen.queryByText('Ready')).toBeNull()
  })

  it('lets the used-up weekly window outrank a short rate-limit cooldown', async () => {
    mockUsage.mockImplementation(() => Promise.resolve(usage(100, nowS() + 86_400 + 30)))
    renderCard(oneAccount({ status: 'cooling_down', cooldown_reason: 'rate_limit', cooldown_until: nowS() + 45 }))
    await readUsage()
    expect(await screen.findByText(/Usage limit reached · resets in 24h/)).toBeTruthy()
    expect(screen.queryByText(/Rate-limited/)).toBeNull()
  })
})

describe('ProviderCard — one frame', () => {
  // DESIGN.md → Long lists are rows: the provider list is the one frame; an
  // open provider adds rows and hairlines, not a box of its own.
  it('draws no frame inside an open provider: keys and models are rows', () => {
    const { container } = renderCard({ ...openai, cached_models: ['openai:gpt-5.5'] })
    const row = container.querySelector('[data-provider="openai"]') as HTMLElement
    expect(within(row).getByRole('list', { name: 'OpenAI keys' })).toBeDefined()
    expect(within(row).getByRole('button', { name: /^Models/ })).toBeDefined()

    fireEvent.click(within(row).getByRole('button', { name: /^Models/ }))
    // One model needs no filter.
    expect(within(row).queryByPlaceholderText('Filter models…')).toBeNull()

    // A text field keeps its own border (the element, or the box right
    // around it); nothing else draws all four sides.
    const framed = [...row.querySelectorAll('*')].filter(
      (el) => el.classList.contains('border') && !el.matches('input, textarea, select') && !el.querySelector(':scope > input, :scope > textarea'),
    )
    expect(framed.map((el) => `${el.tagName.toLowerCase()}.${el.getAttribute('class')}`)).toEqual([])
  })
})
