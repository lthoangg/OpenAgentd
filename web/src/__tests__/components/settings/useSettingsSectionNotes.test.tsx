import { describe, expect, it } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'

import { useSettingsSectionNotes } from '@/components/settings/useVisibleSections'
import { queryKeys } from '@/queries/keys'
import { useSettingsServer } from '@/__tests__/helpers/settings/server'

const server = useSettingsServer()

function serve(data: { connectors: Array<{ state: string }> }) {
  server.use(
    http.get('http://localhost/api/mcp/servers', () => HttpResponse.json({
      servers: data.connectors.map((c, i) => ({ name: `c${i}`, transport: 'http', enabled: true, state: c.state, error: null, tool_names: [], started_at: null })),
    })),
  )
}

function notes() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useSettingsSectionNotes(), { wrapper })
}

describe('useSettingsSectionNotes', () => {
  it('says how many connectors need sign-in, whatever else is there', async () => {
    serve({ connectors: [{ state: 'auth_required' }, { state: 'ready' }] })
    const { result } = notes()
    await waitFor(() => expect(result.current.connectors).toBe('1 needs sign-in'))
  })

  it('agrees with more than one', async () => {
    serve({ connectors: [{ state: 'auth_required' }, { state: 'auth_required' }] })
    const { result } = notes()
    await waitFor(() => expect(result.current.connectors).toBe('2 need sign-in'))
  })

  it('does not count what works', () => {
    // Seeded, so the answer is there on the first render: null is "nothing", not "loading".
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    client.setQueryData(queryKeys.mcp.list(), { servers: [{ name: 'a', enabled: true, state: 'ready' }] })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result } = renderHook(() => useSettingsSectionNotes(), { wrapper })
    expect(result.current).toEqual({ connectors: null })
  })
})
