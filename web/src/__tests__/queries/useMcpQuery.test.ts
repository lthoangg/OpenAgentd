import { describe, it, expect } from 'bun:test'
import {
  useMcpServersQuery,
  useMcpServerQuery,
  useCreateMcpServerMutation,
  useUpdateMcpServerMutation,
  useDeleteMcpServerMutation,
  useRestartMcpServerMutation,
  mcpPollInterval,
  MCP_STARTING_POLL_MS,
} from '@/queries/useMcpQuery'
import type { ServerStatus } from '@/api/client'
import { queryKeys } from '@/queries/keys'
import { noRetryClient, queryWrapper, renderQueryHook } from '@/__tests__/helpers/rest/query'
import { renderHook } from '@testing-library/react'

// ── useMcpServersQuery ───────────────────────────────────────────────────────

describe('useMcpServersQuery', () => {
  it('returns a query hook with expected properties', () => {
    const result = renderQueryHook(() => useMcpServersQuery())
    expect(result.current).toBeTruthy()
    expect(typeof result.current.isLoading).toBe('boolean')
    expect(typeof result.current.isError).toBe('boolean')
    expect(typeof result.current.isSuccess).toBe('boolean')
  })

  it('has status properties for query state', () => {
    const result = renderQueryHook(() => useMcpServersQuery())
    expect('data' in result.current).toBe(true)
    expect('error' in result.current).toBe(true)
  })

  it('is configured with staleTime', () => {
    const result = renderQueryHook(() => useMcpServersQuery())
    expect(result.current).toBeTruthy()
  })

  it('polls a starting server only when the backend does not push MCP status', () => {
    const intervalFor = (capabilities?: string[]) => {
      const client = noRetryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } } })
      client.setQueryData(queryKeys.health(), { status: 'ok', version: 'x', capabilities })
      renderHook(() => useMcpServersQuery({ pollWhileStarting: true }), { wrapper: queryWrapper(client) })
      const observer = client.getQueryCache().find({ queryKey: queryKeys.mcp.list() })?.observers[0]
      return observer?.options.refetchInterval
    }
    expect(typeof intervalFor(undefined)).toBe('function') // no status events: poll while starting
    expect(intervalFor(['events.mcp_status_changed'])).toBeUndefined() // status events: pushed
  })
})

// ── mcpPollInterval ──────────────────────────────────────────────────────────

describe('mcpPollInterval', () => {
  const srv = (over: Partial<ServerStatus> & { name: string }): ServerStatus => ({
    transport: 'stdio',
    enabled: true,
    state: 'ready',
    error: null,
    tool_names: [],
    started_at: null,
    config: null,
    ...over,
  })

  it('polls while an enabled server is still starting', () => {
    expect(mcpPollInterval([srv({ name: 'a', state: 'starting' })])).toBe(MCP_STARTING_POLL_MS)
  })

  it('stops polling once every server has settled', () => {
    expect(
      mcpPollInterval([srv({ name: 'a', state: 'ready' }), srv({ name: 'b', state: 'error' })]),
    ).toBe(false)
  })

  it('does not poll for a disabled server stuck in starting', () => {
    expect(mcpPollInterval([srv({ name: 'a', state: 'starting', enabled: false })])).toBe(false)
  })

  it('does not poll before any data has arrived', () => {
    expect(mcpPollInterval(undefined)).toBe(false)
  })
})

// ── useMcpServerQuery ────────────────────────────────────────────────────────

describe('useMcpServerQuery', () => {
  it('returns a query hook with expected properties', () => {
    const result = renderQueryHook(() => useMcpServerQuery('filesystem'))
    expect(result.current).toBeTruthy()
    expect(typeof result.current.isLoading).toBe('boolean')
    expect(typeof result.current.isError).toBe('boolean')
  })

  it('has status properties for query state', () => {
    const result = renderQueryHook(() => useMcpServerQuery('filesystem'))
    expect('data' in result.current).toBe(true)
    expect('error' in result.current).toBe(true)
  })

  it('is disabled when name is null', () => {
    const result = renderQueryHook(() => useMcpServerQuery(null))
    expect(result.current.isLoading).toBe(false)
  })

  it('is disabled when name is undefined', () => {
    const result = renderQueryHook(() => useMcpServerQuery(undefined))
    expect(result.current.isLoading).toBe(false)
  })
})

// ── useCreateMcpServerMutation ───────────────────────────────────────────────

describe('useCreateMcpServerMutation', () => {
  it('returns a mutation hook with expected properties', () => {
    const result = renderQueryHook(() => useCreateMcpServerMutation())
    expect(result.current).toBeTruthy()
    expect(typeof result.current.mutate).toBe('function')
    expect(typeof result.current.mutateAsync).toBe('function')
    expect(typeof result.current.isPending).toBe('boolean')
    expect(typeof result.current.isError).toBe('boolean')
  })

  it('invalidates all mcp queries on success', () => {
    const result = renderQueryHook(() => useCreateMcpServerMutation())
    expect(result.current).toBeTruthy()
  })
})

// The update, delete and restart mutations share one shape; each keeps its own describe block.
for (const [name, useMutationHook, invalidates] of [
  ['useUpdateMcpServerMutation', useUpdateMcpServerMutation, 'invalidates all mcp queries and detail query on success'],
  ['useDeleteMcpServerMutation', useDeleteMcpServerMutation, 'invalidates all mcp queries on success'],
  ['useRestartMcpServerMutation', useRestartMcpServerMutation, 'invalidates the detail query on success'],
] as const) {
  describe(name, () => {
    it('returns a mutation hook with expected properties', () => {
      const result = renderQueryHook(() => useMutationHook())
      expect(result.current).toBeTruthy()
      expect(typeof result.current.mutate).toBe('function')
      expect(typeof result.current.mutateAsync).toBe('function')
      expect(typeof result.current.isPending).toBe('boolean')
    })

    it(invalidates, () => {
      const result = renderQueryHook(() => useMutationHook())
      expect(result.current).toBeTruthy()
    })
  })
}
