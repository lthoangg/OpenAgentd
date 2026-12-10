import '@testing-library/jest-dom'

import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { PluginBundle, PluginsResponse, PluginSettingsResponse } from '@/api/client'
// The marketplace card fetches its own list and has its own tests (PluginMarketplace.test.tsx).
mock.module('@/components/settings/PluginMarketplace', () => ({ PluginMarketplace: () => null }))

import { PluginsSettingsPage } from '@/components/settings/pages/settings.plugins'
import { queryKeys } from '@/queries'
import { useToastStore } from '@/stores/useToastStore'

const NOTES: PluginBundle = {
  name: 'release-notes',
  version: '0.1.0',
  description: 'Release notes',
  path: '/p/release-notes',
  enabled: true,
  state: 'running',
  errors: [],
  warnings: [],
  skills: [],
  mcp_servers: [],
  tools: [],
  permissions: null,
  has_code: true,
  api: 1,
  contributes: { commands: 1, panels: 1, settings: true },
}

const DATA: PluginsResponse = {
  dirs: ['/p'],
  plugins: [{ name: 'old', file: 'old.ts', path: '/p/old.ts', status: 'loaded', provider: null, hooks: [], errors: [] }],
  unported: [],
  bundles: [NOTES],
}

const SETTINGS: PluginSettingsResponse = {
  schema: {
    type: 'object',
    properties: {
      repo: { type: 'string', title: 'Repository' },
      token: { type: 'string', title: 'GitHub token', format: 'secret' },
    },
  },
  values: { repo: 'acme/app' },
  secrets: { token: true },
}

const originalFetch = globalThis.fetch
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } })
  client.setQueryData(queryKeys.plugins(), DATA)
  return render(
    <QueryClientProvider client={client}>
      <PluginsSettingsPage />
    </QueryClientProvider>,
  )
}

beforeEach(() => useToastStore.setState({ toasts: [] }))
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

describe('PluginsSettingsPage — what plugins add to the app', () => {
  it('marks single-file plugins as legacy and names the migrate command', () => {
    renderPage()
    const list = screen.getByRole('region', { name: 'Single-file plugins' })
    expect(within(list).getByText('Legacy')).toBeInTheDocument()
    expect(within(list).getByText('agentd plugin migrate <file>')).toBeInTheDocument()
  })

  it("counts a folder plugin's commands, panels and settings", () => {
    renderPage()
    expect(within(screen.getByRole('listitem', { name: 'release-notes' })).getByText('1 command · 1 panel · settings')).toBeInTheDocument()
  })

  it('draws the settings form, never shows a saved secret, and saves only what changed', async () => {
    const puts: unknown[] = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input).endsWith('/plugins/bundles/release-notes/settings')).toBe(true)
      if (init?.method === 'PUT') {
        puts.push(JSON.parse(String(init.body)))
        return json({ ...SETTINGS, values: { repo: 'acme/web' } })
      }
      return json(SETTINGS)
    }) as typeof fetch
    renderPage()
    const row = screen.getByRole('listitem', { name: 'release-notes' })
    fireEvent.click(within(row).getAllByRole('button')[0])

    const form = await screen.findByRole('form', { name: 'Settings of release-notes' })
    const repo = within(form).getByLabelText('Repository') as HTMLInputElement
    expect(repo.value).toBe('acme/app')
    const token = within(form).getByLabelText('GitHub token') as HTMLInputElement
    expect(token.value).toBe('')
    expect(token).toHaveAttribute('type', 'password')
    expect(token).toHaveAttribute('placeholder', 'Saved · type to replace')

    fireEvent.change(repo, { target: { value: 'acme/web' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(puts).toEqual([{ values: { repo: 'acme/web' } }]))
    await waitFor(() => expect(useToastStore.getState().toasts[0]?.title).toBe('Saved the settings of release-notes'))
  })
})
