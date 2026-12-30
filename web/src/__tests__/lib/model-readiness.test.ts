import { describe, expect, it } from 'bun:test'
import type { ProviderInfo } from '@/api/client'
import { detectedProviders, keyProblem, modelReadiness } from '@/lib/model-readiness'

function provider(id: string, overrides: Partial<ProviderInfo> = {}): ProviderInfo {
  return {
    id,
    label: id,
    description: '',
    kind: 'api_key',
    credentials: [],
    saved_credentials: {},
    env_var: `${id.toUpperCase()}_API_KEY`,
    env_vars: [],
    oauth_command: '',
    docs_url: '',
    is_configured: false,
    is_saved: false,
    cached_models: [],
    visible_models: [],
    is_disconnected: false,
    public_access: false,
    stored_credentials: [],
    env_pinned: false,
    ...overrides,
  }
}

const storedKey = { id: 'c1', label: 'Default', disabled: false, kind: 'api_key' as const, hint: '…abcd', settings: {}, status: 'ready' as const, backup: false, next: true, cooldown_until: null, cooldown_reason: null }

describe('modelReadiness', () => {
  it('is unknown while providers or agents are still loading', () => {
    expect(modelReadiness(undefined, 'anthropic:claude')).toEqual({ status: 'unknown' })
    expect(modelReadiness([], undefined)).toEqual({ status: 'unknown' })
  })

  it('needs a model while the agent has none', () => {
    const connected = [provider('anthropic', { is_configured: true })]
    expect(modelReadiness(connected, null).status).toBe('needs-model')
    expect(modelReadiness(connected, '  ').status).toBe('needs-model')
  })

  it('needs the provider when the model is set but its provider is not connected or hidden', () => {
    const result = modelReadiness([provider('anthropic')], 'anthropic:claude-sonnet-5-5')
    expect(result.status).toBe('needs-provider')
    const hidden = modelReadiness([provider('anthropic', { is_configured: true, is_disconnected: true })], 'anthropic:x')
    expect(hidden.status).toBe('needs-provider')
  })

  it('takes the hosted model as ready once signed in, with no other step', () => {
    const free = (overrides: Partial<ProviderInfo>) => [provider('agentd', { kind: 'account', is_configured: true, ...overrides })]
    expect(modelReadiness(free({ is_configured: false }), 'agentd:any-id').status).toBe('needs-provider')
    expect(modelReadiness(free({}), 'agentd:any-id').status).toBe('ready')
  })

  it('is ready when the model provider is connected, including a running local daemon', () => {
    expect(modelReadiness([provider('anthropic', { is_configured: true })], 'anthropic:x')).toEqual({ status: 'ready', model: 'anthropic:x' })
    const local = provider('local', { kind: 'local', is_configured: true })
    expect(modelReadiness([local], 'local:qwen3-coder').status).toBe('ready')
    expect(modelReadiness([{ ...local, is_configured: false }], 'local:qwen3-coder').status).toBe('needs-provider')
  })

  it('does not block a model whose provider the list does not know', () => {
    expect(modelReadiness([], 'someplugin:model').status).toBe('ready')
  })
})

describe('keyProblem', () => {
  const rejected = { ...storedKey, status: 'rejected' as const }
  const problemOf = (overrides: Partial<ProviderInfo>) => {
    const providers = [provider('anthropic', { label: 'Anthropic', is_configured: true, ...overrides })]
    return keyProblem(providers, modelReadiness(providers, 'anthropic:x'))
  }

  it('names a provider that rejected every key in use, without blocking the send', () => {
    expect(problemOf({ stored_credentials: [rejected] })).toEqual({ label: 'Anthropic', model: 'anthropic:x', rejected: true })
    const providers = [provider('anthropic', { is_configured: true, stored_credentials: [rejected] })]
    expect(modelReadiness(providers, 'anthropic:x').status).toBe('ready')
    expect(problemOf({ stored_credentials: [rejected, { ...storedKey, id: 'c2', status: 'disabled' }] })?.rejected).toBe(true)
  })

  it('says nothing while another key, or an exported one, can serve', () => {
    expect(problemOf({ stored_credentials: [rejected, { ...storedKey, id: 'c2' }] })).toBeNull()
    expect(problemOf({ stored_credentials: [rejected], env_pinned: true })).toBeNull()
    expect(problemOf({ stored_credentials: [{ ...storedKey, status: 'cooling_down' }] })).toBeNull()
  })

  it('names a provider that is not connected', () => {
    expect(problemOf({ is_configured: false })).toEqual({ label: 'Anthropic', model: 'anthropic:x', rejected: false })
  })
})

describe('detectedProviders', () => {
  it('leaves out a provider that rejected its saved key', () => {
    const list = [provider('anthropic', { is_configured: true, stored_credentials: [{ ...storedKey, status: 'rejected' }] })]
    expect(detectedProviders(list)).toEqual([])
  })

  it('lists providers that already work, saved first, then exported keys, then local daemons', () => {
    const list = [
      provider('local', { kind: 'local', is_configured: true }),
      provider('openai', { is_configured: true, env_pinned: true }),
      provider('anthropic', { is_configured: true, stored_credentials: [storedKey] }),
      provider('gemini'),
      provider('xai', { is_configured: true, is_disconnected: true, stored_credentials: [storedKey] }),
    ]
    expect(detectedProviders(list).map(({ provider: p, source }) => `${p.id}:${source}`)).toEqual([
      'anthropic:saved',
      'openai:env',
      'local:local',
    ])
  })

  it('leaves the hosted model to its own offer', () => {
    expect(detectedProviders([provider('agentd', { kind: 'account', is_configured: true })])).toEqual([])
  })

  it('finds nothing on a fresh install', () => {
    expect(detectedProviders([provider('anthropic'), provider('local', { kind: 'local' })])).toEqual([])
    expect(detectedProviders(undefined)).toEqual([])
  })
})
