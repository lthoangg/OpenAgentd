/**
 * The chip names the account the last answer came from once the server
 * moved off a rate-limited one, even when the composer mounts after that
 * answer (a new chat turning into its chat view): the account list it holds
 * is read again rather than trusted while it is fresh.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import type { ProviderInfo, StoredCredential } from '@/api/client'
import { useRunSettings } from '@/components/composer/useRunSettings'
import { queryKeys } from '@/queries'
import { agentRegistryQueryOptions } from '@/queries/agent-registry'
import { useAgentStore } from '@/stores/useAgentStore'
import { createDefaultAgentStream } from '@/stores/useAgentStore/defaults'
import { applyRun, runOf } from '@/stores/useAgentStore/run-state'
import { applyCacheInvalidations } from '@/stores/cache-invalidation-bridge'
import { act } from '@testing-library/react'

const WORKSPACE = '/repo'

function credential(id: string, label: string, over: Partial<StoredCredential>): StoredCredential {
  return { id, label, disabled: false, kind: 'api_key', hint: null, settings: {}, status: 'ready', backup: false, next: false, cooldown_until: null, cooldown_reason: null, ...over } as StoredCredential
}

const router = (accounts: StoredCredential[]) => ({
  providers: [{ id: 'router9', label: 'Router', stored_credentials: accounts, supports_multiple_credentials: true, supports_credential_usage: false } as unknown as ProviderInfo],
})

/** What the list said before the turn: the first key in use and ready. */
const BEFORE = router([credential('c1', 'Limited', { next: true }), credential('c2', 'Spare', {})])
/** What the server says now: the first key cooling, the second in use. */
const NOW = router([
  credential('c1', 'Limited', { status: 'cooling_down', cooldown_until: Math.floor(Date.now() / 1000) + 60 }),
  credential('c2', 'Spare', { next: true }),
])

const realFetch = globalThis.fetch
let providerReads = 0

beforeEach(() => {
  providerReads = 0
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input).includes('/settings/providers')) {
      providerReads += 1
      return new Response(JSON.stringify(NOW), { headers: { 'content-type': 'application/json' } })
    }
    return new Response('{}', { headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  // The answer came from the second key before this composer mounted.
  const lead = createDefaultAgentStream()
  lead.blocks = [{ id: 'b1', type: 'text', content: 'Stub reply', extra: { credential_label: 'Spare' } } as never]
  useAgentStore.setState({ leadName: 'lead', agentStreams: { lead }, sessionModel: 'router9:stub', sessionCredentialId: null })
})

afterEach(() => {
  cleanup()
  globalThis.fetch = realFetch
  useAgentStore.setState({ leadName: null, agentStreams: {}, sessionModel: null, sessionRun: runOf(false) })
})

function mountWith(client: QueryClient) {
  client.setQueryData(queryKeys.settings.providers(), BEFORE)
  client.setQueryData(queryKeys.agentFiles.registry(), { models: [] })
  client.setQueryData(agentRegistryQueryOptions(WORKSPACE).queryKey, { agents: [{ name: 'code', model: 'router9:stub', thinking_level: null }] })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useRunSettings(WORKSPACE), { wrapper })
}

describe('useRunSettings after a failover', () => {
  it('reads the accounts again and names the one the last answer came from', async () => {
    const { result } = mountWith(new QueryClient({ defaultOptions: { queries: { retry: false } } }))

    await waitFor(() => expect(result.current.inUseAccount?.label).toBe('Spare'))
    expect(providerReads).toBe(1)
  })

  it('reads the accounts again when a turn ends (the store says turn_ended), though its answer named no account yet', async () => {
    // The switch happened before this chat's stream was open: no label reached it.
    useAgentStore.setState({ agentStreams: { lead: createDefaultAgentStream() }, sessionRun: runOf(true), cacheInvalidations: [] })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result } = mountWith(client)
    expect(result.current.inUseAccount?.label).toBe('Limited')
    expect(providerReads).toBe(0)

    // The turn ends through the run machine; the app's drain hands its
    // invalidations to the cache bridge (routes/cockpit.tsx).
    act(() => {
      useAgentStore.setState((draft) => { applyRun(draft, { type: 'end' }) })
      applyCacheInvalidations(client, useAgentStore.getState()._drainCacheInvalidations())
    })

    await waitFor(() => expect(result.current.inUseAccount?.label).toBe('Spare'))
    expect(providerReads).toBe(1)
  })
})
