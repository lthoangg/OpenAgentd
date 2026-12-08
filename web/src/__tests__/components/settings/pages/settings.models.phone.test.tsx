/**
 * Models on a phone: the two status segments pinned over
 * the list, Hidden in the footer, no type picker.
 */
import { describe, expect, it, mock } from 'bun:test'

mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => true }))
import { fireEvent, screen, waitFor } from '@testing-library/react'
import {
  providerRow as provider,
  providersHandler,
  renderModelsPage as renderPage,
  useModelsPageServer,
} from '@/__tests__/helpers/settings/models-page'

const server = useModelsPageServer({ defaultUsage: true, stubBrowser: true })

describe('Providers on a phone', () => {
  it('pins the two segments and keeps Hidden in the footer', async () => {
    server.use(
      providersHandler([
        provider('Alpha'),
        provider('Bravo', { is_disconnected: true }),
        provider('Delta', { is_configured: false, is_saved: false, is_reachable: null }),
      ]),
    )
    renderPage()
    const filter = await screen.findByRole('radiogroup', { name: 'Filter by status' })
    expect(filter.closest('[data-provider-filter]')!.className).toContain('sticky')
    const labels = Array.from(filter.querySelectorAll('[role="radio"]')).map((el) => el.textContent)
    expect(labels).toEqual(['All 3', 'Connected 1'])
    expect(screen.queryByRole('combobox', { name: 'Filter by type' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: '1 hidden' }))
    await waitFor(() => expect(screen.getByText('Bravo')).toBeTruthy())
  })
})
