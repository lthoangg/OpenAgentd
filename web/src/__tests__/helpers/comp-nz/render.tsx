/** Render helpers shared by the component tests. */
import { act, render, type RenderResult } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

/** A QueryClient whose queries never retry, so a failed request fails at once. */
export function testQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

/** Renders `ui` under a fresh {@link testQueryClient}, inside `act` so its first effects and queries settle. */
export async function renderWithQueryAct(ui: React.ReactElement): Promise<RenderResult> {
  const queryClient = testQueryClient()
  let view: RenderResult | undefined
  await act(async () => {
    view = render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>)
  })
  return view!
}

/** Renders `ui` under a fresh {@link testQueryClient}. */
export function renderWithQuery(ui: React.ReactElement): RenderResult {
  return render(<QueryClientProvider client={testQueryClient()}>{ui}</QueryClientProvider>)
}
