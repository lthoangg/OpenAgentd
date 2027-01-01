import { afterEach, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { OAuthLoginEvent, ProviderInfo } from '@/api/client'
import { TaskCards } from '@/components/task-cards/TaskCards'
import { setApiBaseUrl } from '@/api/base-url'
import { prefetchSurfaces } from '@/lib/lazy-surface'
import { useTaskCardStore } from '@/stores/useTaskCardStore'
import { useToastStore } from '@/stores/useToastStore'
import { providerInfo } from '@/__tests__/helpers/settings/provider-card'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

type StreamCallbacks = { onOAuthEvent?: (event: OAuthLoginEvent) => void; onError?: (err: Error) => void }
/** Args: providerId, callbacks, signal, mode, credentialId. */
const streams: Array<{ callbacks: StreamCallbacks; signal: AbortSignal; mode: unknown }> = []
const mockLoginStream = mock((...args: unknown[]) => {
  streams.push({ callbacks: args[1] as StreamCallbacks, signal: args[2] as AbortSignal, mode: args[3] })
})
const mockCallback = mock((..._args: unknown[]) => Promise.resolve({ ok: true }))

mock.module('@/api/client', () => ({
  oauthLoginStream: mockLoginStream,
  submitOAuthCallback: mockCallback,
  configureDefaultModel: () => Promise.resolve({ provider_model: null, set: false }),
}))

const provider: ProviderInfo = providerInfo({
  id: 'plug',
  label: 'Plug',
  description: '',
  kind: 'oauth',
  is_configured: false,
  is_saved: false,
})

// One client for the whole file: a new one per render would restart the stream.
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

beforeAll(async () => { await prefetchSurfaces() })

function start(p: ProviderInfo = provider, credentialId?: string) {
  act(() => useTaskCardStore.getState().startSignIn({ provider: p, credentialId }))
}

function signIn(p: ProviderInfo = provider, credentialId?: string) {
  render(<QueryClientProvider client={queryClient}><TaskCards /></QueryClientProvider>)
  start(p, credentialId)
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const card = (name: string | RegExp = /^(Sign in to|Add a)/) => screen.getByRole('region', { name })

function reset() {
  cleanup()
  useTaskCardStore.setState({ notes: null, signIns: [], open: null })
  useToastStore.setState({ toasts: [] })
}

function emit(index: number, event: OAuthLoginEvent) {
  act(() => streams[index].callbacks.onOAuthEvent?.(event))
}

async function submitCode(code: string) {
  fireEvent.change(await screen.findByLabelText(/Paste the address or code/), { target: { value: code } })
  fireEvent.click(screen.getByRole('button', { name: 'Finish signing in' }))
}

describe('OAuthLoginCard — callback account forwarding', () => {
  beforeEach(() => {
    streams.length = 0
    mockLoginStream.mockClear()
    mockCallback.mockClear()
  })
  afterEach(reset)

  it('forwards the credential_id carried by the login events', async () => {
    signIn()
    emit(0, { event: 'started', credential_id: 'cred_new' })
    emit(0, { event: 'code_required', credential_id: 'cred_new' })
    await submitCode('the-code')
    await waitFor(() => expect(mockCallback).toHaveBeenCalledTimes(1))
    expect(mockCallback.mock.calls[0]).toEqual(['plug', 'the-code', 'cred_new'])
  })

  it('falls back to the reconnect target when events carry no credential_id', async () => {
    signIn(provider, 'cred_prop')
    emit(0, { event: 'code_required' })
    await submitCode('c1')
    await waitFor(() => expect(mockCallback).toHaveBeenCalledTimes(1))
    expect(mockCallback.mock.calls[0]).toEqual(['plug', 'c1', 'cred_prop'])
  })

  it('sends no account for a legacy login that never reports one', async () => {
    signIn()
    emit(0, { event: 'code_required' })
    await submitCode('c2')
    await waitFor(() => expect(mockCallback).toHaveBeenCalledTimes(1))
    expect(mockCallback.mock.calls[0]).toEqual(['plug', 'c2', undefined])
  })

  it('does not carry an account over to the next login stream', async () => {
    signIn()
    emit(0, { event: 'started', credential_id: 'cred_old' })
    press('Cancel sign-in')
    start()
    expect(streams).toHaveLength(2)
    expect(streams[0].signal.aborted).toBe(true)
    // A late event of the aborted stream must not leak into the new one.
    emit(0, { event: 'started', credential_id: 'cred_stale' })
    emit(1, { event: 'code_required' })
    await submitCode('c3')
    await waitFor(() => expect(mockCallback).toHaveBeenCalledTimes(1))
    expect(mockCallback.mock.calls[0]).toEqual(['plug', 'c3', undefined])
  })
})

describe('OAuthLoginCard: signing in, in the words of the person signing in', () => {
  beforeEach(() => {
    streams.length = 0
    mockLoginStream.mockClear()
  })
  afterEach(reset)

  const chatgpt: ProviderInfo = { ...provider, id: 'codex', label: 'ChatGPT' }

  it('is titled by the product, and says what to do with the code', () => {
    signIn(chatgpt)
    emit(0, { event: 'started' })
    emit(0, { event: 'device_code', user_code: 'WDJB-MJHT', verification_uri: 'https://auth.example/device' })

    const dialog = card('Sign in to ChatGPT')
    expect(dialog.textContent).toContain('Sign in in your browser and enter this code. You can leave this and keep working.')
    expect(screen.getByText('Code to enter')).toBeTruthy()
    expect(screen.getByText('WDJB-MJHT')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open the sign-in page' })).toBeTruthy()
  })

  it('uses none of the protocol’s words outside Technical details', () => {
    signIn(chatgpt)
    emit(0, { event: 'started' })
    emit(0, { event: 'device_code', user_code: 'WDJB-MJHT', verification_uri: 'https://auth.example/device' })
    emit(0, { event: 'polling', elapsed_s: 5 })

    const dialog = card()
    const details = dialog.querySelector('details')
    expect(details?.querySelector('summary')?.textContent).toContain('Technical details')
    const outside = dialog.cloneNode(true) as HTMLElement
    outside.querySelector('details')?.remove()
    expect(outside.textContent).not.toMatch(/token|device code|authoriz|OAuth|secure login|browser approval|provider/i)
  })

  it('shows one thing to act on while the code waits: no status row above it', () => {
    signIn(chatgpt)
    emit(0, { event: 'started' })
    expect(screen.getByText('Starting…')).toBeTruthy()
    emit(0, { event: 'device_code', user_code: 'WDJB-MJHT', verification_uri: 'https://auth.example/device' })
    expect(screen.queryByText('Starting…')).toBeNull()
    expect(screen.queryByText(/Waiting/)).toBeNull()
    // Once signed in, the row says what happens next.
    emit(0, { event: 'token_acquired' })
    expect(screen.getByText('Signed in. Checking your account…')).toBeTruthy()
  })

  it('says to sign in again for a reconnect, and which account', () => {
    signIn(chatgpt, 'cred_1')
    const dialog = card('Sign in to ChatGPT again')
    expect(dialog.textContent).toContain('Sign in with the same account. You can leave this and keep working.')
  })
})

describe('OAuthLoginCard: each attempt starts clean', () => {
  beforeEach(() => {
    streams.length = 0
    mockLoginStream.mockClear()
    mockCallback.mockClear()
    mockCallback.mockImplementation(() => Promise.resolve({ ok: true }))
  })
  afterEach(reset)

  const chatgpt: ProviderInfo = { ...provider, id: 'codex', label: 'ChatGPT' }

  it('shows nothing of the last attempt when it opens again', () => {
    signIn()
    emit(0, { event: 'started' })
    emit(0, { event: 'failed', message: 'The provider said no.' })
    expect(screen.getByText('The provider said no.')).toBeTruthy()
    press('Cancel sign-in')
    start()
    expect(streams).toHaveLength(2)
    expect(screen.queryByText('The provider said no.')).toBeNull()
    expect(screen.queryByText('Technical details')).toBeNull()
    expect(screen.getByText('Starting…')).toBeTruthy()
  })

  it('clears the device code and its error when switching to browser sign-in', () => {
    signIn(chatgpt)
    emit(0, { event: 'device_code', user_code: 'WDJB-MJHT', verification_uri: 'https://auth.example/device' })
    act(() => streams[0].callbacks.onError?.(new Error('The device sign-in was refused.')))
    fireEvent.click(screen.getByRole('button', { name: 'Use browser sign-in instead' }))
    expect(streams).toHaveLength(2)
    expect(streams[1].mode).toBe('browser')
    expect(screen.queryByText('WDJB-MJHT')).toBeNull()
    expect(screen.queryByText('The device sign-in was refused.')).toBeNull()
  })

  it('does not sign in the next attempt with an earlier attempt’s code answer', async () => {
    let accept: (v: { ok: boolean }) => void = () => undefined
    mockCallback.mockImplementation(() => new Promise((resolve) => { accept = resolve }))
    signIn()
    emit(0, { event: 'code_required' })
    await submitCode('c4')
    press('Cancel sign-in')
    start()
    await act(async () => accept({ ok: true }))
    expect(screen.queryByText('Signed in.')).toBeNull()
    expect(screen.getByText('Starting…')).toBeTruthy()
  })

  it('leaves with a toast once signed in, and a stream that closes badly after it says nothing', () => {
    signIn()
    emit(0, { event: 'success' })
    act(() => streams[0].callbacks.onError?.(new Error('network error')))
    expect(screen.queryByRole('region')).toBeNull()
    expect(useToastStore.getState().toasts.map((t) => t.title)).toEqual(['Signed in to Plug'])
  })

  it('tries again after a failure, with nothing of the attempt that failed', () => {
    signIn(chatgpt)
    emit(0, { event: 'device_code', user_code: 'WDJB-MJHT', verification_uri: 'https://auth.example/device' })
    emit(0, { event: 'failed', message: 'The code expired.' })
    expect(screen.getByRole('alert').textContent).toBe('The code expired.')
    press('Retry')
    expect(streams).toHaveLength(2)
    expect(screen.queryByText('The code expired.')).toBeNull()
    expect(screen.queryByText('WDJB-MJHT')).toBeNull()
  })
})

describe('OAuthLoginCard: folded', () => {
  beforeEach(() => {
    streams.length = 0
    mockLoginStream.mockClear()
  })
  afterEach(reset)

  const codex: ProviderInfo = { ...provider, id: 'codex', label: 'Codex' }

  it('goes on while folded, and opens again as it was, without a new attempt', () => {
    signIn(codex)
    press('Fold')
    expect(screen.queryByRole('region')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('Finish signing in to Codex')
    emit(0, { event: 'device_code', user_code: 'WDJB-MJHT', verification_uri: 'https://auth.example/device' })
    press('Open')
    expect(within(card()).getByText('WDJB-MJHT')).toBeTruthy()
    expect(streams).toHaveLength(1)
    expect(streams[0].signal.aborted).toBe(false)
  })

  it('folds on Escape, and only Cancel sign-in ends the attempt', () => {
    signIn(codex)
    fireEvent.keyDown(card(), { key: 'Escape' })
    expect(screen.queryByRole('region')).toBeNull()
    expect(streams[0].signal.aborted).toBe(false)
    press('Open')
    press('Cancel sign-in')
    expect(streams[0].signal.aborted).toBe(true)
    expect(useTaskCardStore.getState().signIns).toEqual([])
  })

  it('signs in while folded: the line goes and a toast says so', () => {
    signIn(codex)
    press('Fold')
    emit(0, { event: 'success' })
    expect(useTaskCardStore.getState().signIns).toEqual([])
    expect(useToastStore.getState().toasts.map((t) => t.title)).toEqual(['Signed in to Codex'])
  })

  it('says it failed while folded, and Retry opens a new attempt', () => {
    signIn(codex)
    press('Fold')
    emit(0, { event: 'failed', message: 'The code expired.' })
    expect(screen.getByRole('status').textContent).toContain("Couldn't sign in to Codex")
    press('Retry')
    expect(streams).toHaveLength(2)
    expect(card('Sign in to Codex')).toBeTruthy()
  })

  it('opens the attempt that waits when Sign in is pressed again, and folds it for another provider', () => {
    signIn(codex)
    press('Fold')
    start(codex)
    expect(streams).toHaveLength(1)
    expect(card('Sign in to Codex')).toBeTruthy()
    start()
    expect(streams).toHaveLength(2)
    expect(card('Sign in to Plug')).toBeTruthy()
    expect(screen.getByText('Finish signing in to Codex')).toBeTruthy()
    expect(streams[0].signal.aborted).toBe(false)
  })

  it('takes the place of the attempt for another account of the same provider', () => {
    signIn(codex, 'cred_a')
    start(codex, 'cred_b')
    expect(streams).toHaveLength(2)
    expect(streams[0].signal.aborted).toBe(true)
    expect(mockLoginStream.mock.calls[1][4]).toBe('cred_b')
  })

  it('ends when the app moves to another server', () => {
    signIn(codex)
    act(() => setApiBaseUrl('http://other.example/api'))
    expect(streams[0].signal.aborted).toBe(true)
    expect(useTaskCardStore.getState().signIns).toEqual([])
    act(() => setApiBaseUrl('/api'))
  })
})
