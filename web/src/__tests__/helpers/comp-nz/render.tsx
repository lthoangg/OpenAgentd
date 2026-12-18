/** Render helpers shared by the component tests. */
import { act, render, type RenderResult } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { renderWithQuery, testQueryClient } from '../settings/query'

export { renderWithQuery }

/** Renders `ui` under a fresh {@link testQueryClient}, inside `act` so its first effects and queries settle. */
export async function renderWithQueryAct(ui: React.ReactElement): Promise<RenderResult> {
  const queryClient = testQueryClient()
  let view: RenderResult | undefined
  await act(async () => {
    view = render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>)
  })
  return view!
}
