/**
 * A QueryClient for one test (no retries, so a failed fetch shows at once)
 * and `render` inside its provider. Used by the Settings and Sidebar tests.
 */
import type { ReactElement } from 'react'
import { QueryClient, QueryClientProvider, type DefaultOptions } from '@tanstack/react-query'
import { render } from '@testing-library/react'

export function testQueryClient(queries: DefaultOptions['queries'] = {}, mutations?: DefaultOptions['mutations']): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, ...queries }, ...(mutations ? { mutations } : {}) } })
}

/** Renders `ui` under `client`; returns the client with the render result. */
export function renderWithQuery(ui: ReactElement, client: QueryClient = testQueryClient()) {
  return { client, ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>) }
}
