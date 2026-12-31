import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { useComputerName } from '@/hooks/use-computer-name'
import type { AppBackendStatus } from '@/lib/app-backend'
import { queryKeys } from '@/queries/keys'

afterEach(cleanup)

const LAN = 'http://192.168.1.20:4082'

function nameOf(status: Partial<AppBackendStatus> | null) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } })
  client.setQueryData(queryKeys.backendStatus(), status)
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useComputerName(), { wrapper }).result.current
}

describe('useComputerName', () => {
  it('goes by the name the person saved, not the one the computer gives itself', () => {
    const saved = { mode: 'external', external: true, base_url: LAN, servers: [{ base_url: LAN, name: 'MacBook Pro' }], computer_names: { [LAN]: 'Studio-Mini' } } as unknown as AppBackendStatus
    expect(nameOf(saved).name).toBe('MacBook Pro')
    expect(nameOf({ ...saved, servers: [{ base_url: LAN, name: '' }] } as unknown as AppBackendStatus).name).toBe('Studio-Mini')
  })

  it("goes by the desktop's own name for its built-in server, and keeps saying which one that is", () => {
    const builtIn = { mode: 'bundled', external: false, base_url: 'http://127.0.0.1:4082', servers: [], computer_names: { 'built-in': 'Studio' } } as unknown as AppBackendStatus
    expect(nameOf(builtIn)).toMatchObject({ name: 'Studio', where: 'This computer', builtIn: true })
  })
})
