/**
 * Models on a phone: the same three groups as on a desktop (connected, hidden,
 * to add), with the filter across the width.
 */
import { describe, expect, it, mock } from 'bun:test'

mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => true }))
import { screen, within } from '@testing-library/react'
import {
  providerRow as provider,
  providersHandler,
  renderModelsPage as renderPage,
  useModelsPageServer,
} from '@/__tests__/helpers/settings/models-page'

const server = useModelsPageServer({ defaultUsage: true, stubBrowser: true })

describe('Providers on a phone', () => {
  it('splits Connected, Hidden from pickers and Add a provider, with no status segments', async () => {
    server.use(
      providersHandler([
        provider('Alpha'),
        provider('Bravo', { is_disconnected: true }),
        provider('Delta', { is_configured: false, is_saved: false, is_reachable: null }),
      ]),
    )
    renderPage()
    const connected = await screen.findByRole('region', { name: 'Connected 1' })
    expect(within(connected).getByText('Alpha')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Hidden from pickers 1' })).getByText('Bravo')).toBeTruthy()
    expect(screen.getByPlaceholderText('Filter 3 providers')).toBeTruthy()
    const add = screen.getByRole('region', { name: 'Add a provider 1' })
    expect(within(add).getByText('Connect')).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'Filter by status' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Filter by type' })).toBeNull()
  })
})
