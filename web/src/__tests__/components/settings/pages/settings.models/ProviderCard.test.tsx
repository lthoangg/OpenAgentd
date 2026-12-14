import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ProviderInfo } from '@/api/client'
import { providerInfo, renderCard as renderComponent } from '@/__tests__/helpers/settings/provider-card'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

const mockDisconnectOauthProvider = mock(() => Promise.resolve({ ok: true, provider: 'copilot' }))
mock.module('@/api/client', () => ({
  disconnectOauthProvider: mockDisconnectOauthProvider,
  listProviders: () => Promise.resolve({ providers: [] }),
  getProviderUsage: () => Promise.reject(new Error('no usage')),
  configureDefaultModel: () => Promise.resolve({ provider_model: null, set: false }),
}))

describe('ProviderCard — OAuth disconnect and reconnect', () => {
  afterEach(cleanup)

  const connectedOAuthProvider: ProviderInfo = providerInfo({
    id: 'copilot',
    label: 'GitHub Copilot',
    description: 'Use your Copilot subscription.',
    kind: 'oauth',
    oauth_command: 'agentd auth copilot',
    is_reachable: true,
    cached_models: ['copilot:gpt-4.1'],
    visible_models: ['copilot:gpt-4.1'],
  })

  const unconfiguredOAuthProvider: ProviderInfo = {
    ...connectedOAuthProvider,
    is_configured: false,
    is_saved: false,
    is_reachable: null,
  }

  it('renders Hide from pickers, Reconnect, and Sign out… buttons when OAuth is connected', () => {
    renderComponent(connectedOAuthProvider)
    expect(screen.getByRole('button', { name: 'Hide from pickers' })).toBeDefined()
    expect(screen.getByText('Reconnect')).toBeDefined()
    expect(screen.getByText('Sign out…')).toBeDefined()
    expect(screen.queryByText('Disconnect')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Hide' })).toBeNull()
  })

  it('is a collapsible row: label, sign-in subline and a Connected chip in the header button', () => {
    renderComponent(connectedOAuthProvider)
    const header = screen.getByRole('button', { name: /GitHub Copilot/ })
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(header.textContent).toContain('Sign-in')
    expect(header.textContent).toContain('1 model')
    const chip = within(header).getByText('Connected').closest('[data-slot="chip"]')
    expect(chip?.getAttribute('data-tone')).toBe('success')
  })

  it('shows the body only while the row is expanded, and the header toggles it', async () => {
    renderComponent(connectedOAuthProvider, { defaultExpanded: false })
    const header = screen.getByRole('button', { name: /GitHub Copilot/ })
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Reconnect')).toBeNull()
    expect(screen.queryByText('Use your Copilot subscription.')).toBeNull()

    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Reconnect')).toBeDefined()
    expect(screen.getByText('Use your Copilot subscription.')).toBeDefined()

    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('false')
    // The body folds closed (ui/collapsible), then leaves.
    await waitFor(() => expect(screen.queryByText('Reconnect')).toBeNull())
  })

  it('offers Connect, not a Not connected chip, for an OAuth provider that is not signed in', () => {
    renderComponent(unconfiguredOAuthProvider, { defaultExpanded: false })
    const header = screen.getByRole('button', { name: /GitHub Copilot/ })
    expect(within(header).getByText('Connect').hasAttribute('data-provider-connect')).toBe(true)
    expect(header.querySelector('[data-slot="chip"]')).toBeNull()
  })

  it('drops the row’s Connect once open, where the form has its own', () => {
    renderComponent(unconfiguredOAuthProvider, { defaultExpanded: false })
    const header = screen.getByRole('button', { name: /GitHub Copilot/ })
    expect(header.querySelector('[data-provider-connect]')).not.toBeNull()
    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(header.querySelector('[data-provider-connect]')).toBeNull()
  })

  it('tests the sign-in with a plain Test button, not List models or Test sign-in', () => {
    renderComponent(connectedOAuthProvider)
    expect(screen.getByRole('button', { name: 'Test' })).toBeDefined()
    expect(screen.queryByRole('button', { name: 'Test sign-in' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'List models' })).toBeNull()
  })

  it('gives a new key one button, Connect, and says the key is checked then saved', () => {
    renderComponent({
      ...unconfiguredOAuthProvider,
      id: 'openai', label: 'OpenAI', kind: 'api_key',
      credentials: [{ name: 'OPENAI_API_KEY', label: 'API key', secret: true, placeholder: '' }],
    } as ProviderInfo)

    const connect = screen.getByRole('button', { name: 'Connect' }) as HTMLButtonElement
    expect(connect.disabled).toBe(true)
    // Nothing is stored, so there is nothing to test or save yet.
    expect(screen.queryByRole('button', { name: 'Test' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()

    fireEvent.change(screen.getByPlaceholderText('Paste API key'), { target: { value: 'sk-test-new' } })
    expect(connect.disabled).toBe(false)
    expect(screen.getByText('The key is checked with OpenAI, then saved.')).toBeDefined()
  })

  it('asks for confirmation before signing out, and signs out only on confirm', async () => {
    mockDisconnectOauthProvider.mockClear()
    renderComponent(connectedOAuthProvider)
    fireEvent.click(screen.getByRole('button', { name: 'Sign out…' }))

    expect(await screen.findByText('Sign out of GitHub Copilot?')).toBeDefined()
    expect(mockDisconnectOauthProvider).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(mockDisconnectOauthProvider).toHaveBeenCalledTimes(1))
    expect(mockDisconnectOauthProvider.mock.calls[0]).toContain('copilot')
  })

  it('keeps the sign-in when the sign out confirmation is cancelled', async () => {
    mockDisconnectOauthProvider.mockClear()
    renderComponent(connectedOAuthProvider)
    fireEvent.click(screen.getByRole('button', { name: 'Sign out…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))

    // Give a (wrongly) confirming click time to reach the API before asserting it did not
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(mockDisconnectOauthProvider).not.toHaveBeenCalled()
  })

  it('renders Connect button when OAuth is not connected', () => {
    renderComponent(unconfiguredOAuthProvider)
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDefined()
    expect(screen.queryByText('Reconnect')).toBeNull()
  })
})
