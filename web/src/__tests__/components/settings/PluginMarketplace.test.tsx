/**
 * The plugin marketplace on Settings → Plugins: each plugin with who made it
 * and how many installed it, Add for one not installed (a dialog that
 * installs the commit it shows, or on an older server a new session with
 * the pinned install command typed in) and "Installed" for one that is,
 * and a line for each state the list can be in.
 */
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { setupServer } from '@/__tests__/msw'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))
const draft = mock((_text: unknown) => {})
mock.module('@/hooks/useDraftInNewChat', () => ({ useDraftInNewChat: () => draft }))

import { addsLine, installsLabel, PluginMarketplace, updateLine } from '@/components/settings/PluginMarketplace'
import { queryKeys } from '@/queries/keys'
import { revealSetting } from '@/components/settings/settings-index'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useToastStore } from '@/stores/useToastStore'
import type { MarketplacePlugin } from '@/api/client'

const server = setupServer()
let originalFetch: typeof fetch | undefined

beforeEach(() => {
  draft.mockClear()
  server.listen({ onUnhandledFrame: 'error' })
  originalFetch = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    originalFetch!(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init)) as typeof fetch
})

afterEach(() => {
  cleanup()
  server.resetHandlers()
  server.close()
  if (originalFetch) globalThis.fetch = originalFetch
})

const REV = '8ed688b10c0ed65d3d6126ceeafd77a5fb65b1a7'
const SHA = 'a3f1c2d4e5b6978877665544332211ffeeddccbbaa99887766554433221100ff'

const plugin = (over: Partial<MarketplacePlugin> & { id: string; name: string }): MarketplacePlugin => ({
  description: `${over.name} for your sessions.`, category: 'dev', author: null, homepage: null,
  source: 'https://github.com/openagentd/plugins.git', path: over.id, rev: REV, sha256: SHA, installs: null,
  install_command: `agentd plugin add https://github.com/openagentd/plugins.git --path ${over.id} --rev ${REV} --sha256 ${SHA}`,
  installed: false, ...over,
})

function serve(body: unknown, status = 200) {
  server.use(http.get('http://localhost/api/plugins/marketplace', () => HttpResponse.json(body as object, { status })))
}

function renderCard(capabilities: string[] = []) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(queryKeys.health(), { status: 'ok', version: '4.1.0', capabilities })
  return render(<QueryClientProvider client={client}><PluginMarketplace /></QueryClientProvider>)
}

describe('PluginMarketplace', () => {
  it('shows who made each plugin and how many installed it where no dialog of its own does', async () => {
    serve({ source: 'cloud', plugins: [
      plugin({ id: 'release-notes', name: 'Release notes', author: 'OpenAgentd', installs: 1234 }),
      plugin({ id: 'lint-kit', name: 'Lint kit', source: 'https://gitlab.com/someone/lint-kit.git', installs: 1 }),
      plugin({ id: 'local-kit', name: 'Local kit', source: 'file:///tmp/plugins', installs: 56 }),
    ] })
    renderCard()
    const notes = await screen.findByRole('listitem', { name: 'Release notes' })
    expect(notes).toHaveTextContent('Release notes for your sessions.')
    expect(notes).toHaveTextContent('by OpenAgentd, 1.2k installs')
    // No author: the host it comes from.
    expect(screen.getByRole('listitem', { name: 'Lint kit' })).toHaveTextContent('from gitlab.com, 1 install')
    // A source with no host (a local test repository) names no origin, rather than an empty one.
    expect(within(screen.getByRole('listitem', { name: 'Local kit' })).getByText('56 installs')).toBeInTheDocument()
  })

  it('has the heading the settings search scrolls to', async () => {
    serve({ source: 'cloud', plugins: [] })
    renderCard()
    await screen.findByText('No plugins in the marketplace yet')
    expect(revealSetting(document.body, 'Marketplace')).toBe(true)
  })

  it('on a server that cannot install, Add opens a new session with the pinned install command typed in, not sent', async () => {
    serve({ source: 'cloud', plugins: [plugin({ id: 'release-notes', name: 'Release notes' })] })
    renderCard()
    await userEvent.click(await screen.findByRole('button', { name: 'Add Release notes' }))
    expect(draft).toHaveBeenCalledTimes(1)
    expect(draft.mock.calls[0][0]).toBe(
      `Install the "Release notes" plugin from the marketplace: agentd plugin add https://github.com/openagentd/plugins.git --path release-notes --rev ${REV} --sha256 ${SHA}`,
    )
  })

  it('Add shows what the plugin adds and installs the commit shown', async () => {
    serve({ source: 'cloud', plugins: [plugin({ id: 'release-notes', name: 'Release notes', author: 'OpenAgentd', adds: { commands: 3, permissions: ['net'] } })] })
    const posts: unknown[] = []
    server.use(
      http.post('http://localhost/api/plugins/marketplace/release-notes/install', async ({ request }) => {
        posts.push(await request.json())
        serve({ source: 'cloud', plugins: [plugin({ id: 'release-notes', name: 'Release notes', installed: true })] })
        return HttpResponse.json({ ok: true })
      }),
      http.get('http://localhost/api/plugins', () => HttpResponse.json({ dirs: [], bundles: [] })),
    )
    renderCard(['api.plugin_install'])
    // The row is a name and one sentence; the rest is asked about in the dialog.
    expect(await screen.findByRole('listitem', { name: 'Release notes' })).not.toHaveTextContent('Asks for')
    await userEvent.click(await screen.findByRole('button', { name: 'Add Release notes' }))
    const dialog = await screen.findByRole('dialog', { name: 'Install Release notes?' })
    expect(dialog).toHaveTextContent('by OpenAgentd')
    expect(dialog).toHaveTextContent('Adds 3 commands. Asks for net.')
    expect(dialog).toHaveTextContent('Pinned to commit 8ed688b, files checked by fingerprint')
    expect(dialog).not.toHaveTextContent('runs outside the sandbox')
    expect(draft).not.toHaveBeenCalled()
    expect(within(dialog).getByRole('button', { name: 'Install plugin' })).toHaveFocus()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Install plugin' }))
    await waitFor(() => expect(posts).toEqual([{ rev: REV }]))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const row = screen.getByRole('listitem', { name: 'Release notes' })
    await waitFor(() => expect(within(row).getByText('Installed')).toBeInTheDocument())
  })

  it('says a connector runs outside the sandbox, keeps a refusal in the dialog, and still offers an agent', async () => {
    serve({ source: 'cloud', plugins: [plugin({ id: 'office', name: 'Office', adds: { mcpServers: 1, permissions: [] } })] })
    server.use(
      http.post('http://localhost/api/plugins/marketplace/office/install', () =>
        HttpResponse.json({ detail: 'The marketplace has a newer version of Office. Check what it adds again.' }, { status: 409 })),
      http.get('http://localhost/api/plugins', () => HttpResponse.json({ dirs: [], bundles: [] })),
    )
    renderCard(['api.plugin_install'])
    await userEvent.click(await screen.findByRole('button', { name: 'Add Office' }))
    const dialog = await screen.findByRole('dialog', { name: 'Install Office?' })
    expect(dialog).toHaveTextContent('Adds a connector. A local connector runs outside the sandbox, with your access to this computer.')
    // The marketplace moves on while the dialog is open; the server refuses the commit shown.
    serve({ source: 'cloud', plugins: [plugin({ id: 'office', name: 'Office', rev: 'c'.repeat(40), adds: { mcpServers: 1, permissions: [] } })] })
    expect(dialog).toHaveTextContent('Pinned to commit 8ed688b')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Install plugin' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The marketplace has a newer version of Office. Check what it adds again.')
    await waitFor(() => expect(dialog).toHaveTextContent('Pinned to commit ccccccc'))
    expect(screen.getByRole('dialog', { name: 'Install Office?' })).toBeInTheDocument()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Set up with an agent instead' }))
    expect(draft).toHaveBeenCalledTimes(1)
    expect(String(draft.mock.calls[0][0]).startsWith('Install the "Office" plugin from the marketplace: agentd plugin add ')).toBe(true)
  })

  it('an installed plugin says so instead of Add', async () => {
    serve({ source: 'cloud', plugins: [plugin({ id: 'review-kit', name: 'Review kit', installed: true })] })
    renderCard()
    const row = await screen.findByRole('listitem', { name: 'Review kit' })
    expect(within(row).getByText('Installed')).toBeInTheDocument()
    expect(within(row).queryByRole('button')).toBeNull()
  })

  it('a link opens its plugin\'s dialog once, past the first four too, and installs nothing by itself', async () => {
    const posts: unknown[] = []
    server.use(http.post('http://localhost/api/plugins/marketplace/:id/install', () => { posts.push(1); return HttpResponse.json({ ok: true }) }))
    serve({ source: 'cloud', plugins: ['a', 'b', 'c', 'd', 'e'].map((id) => plugin({ id: `p-${id}`, name: `Plugin ${id}` })) })
    useSettingsStore.setState({ pluginToInstall: 'p-e' })
    renderCard(['api.plugin_install'])
    expect(await screen.findByRole('dialog', { name: 'Install Plugin e?' })).toBeInTheDocument()
    expect(useSettingsStore.getState().pluginToInstall).toBeNull()
    expect(posts).toEqual([])
  })

  it('a link to a plugin that is installed, or not listed, says so and opens nothing', async () => {
    useToastStore.setState({ toasts: [] })
    // The server's cached list is older than the plugin the link names; the fresh one has it.
    server.use(http.get('http://localhost/api/plugins/marketplace', ({ request }) => HttpResponse.json(
      new URL(request.url).searchParams.get('refresh') ? { source: 'cloud', plugins: [plugin({ id: 'new-kit', name: 'New kit' })] } : { source: 'cache', plugins: [] },
    )))
    useSettingsStore.setState({ pluginToInstall: 'new-kit' })
    const first = renderCard(['api.plugin_install'])
    expect(await screen.findByRole('dialog', { name: 'Install New kit?' })).toBeInTheDocument()
    expect(useToastStore.getState().toasts).toEqual([])
    first.unmount()

    useToastStore.setState({ toasts: [] })
    serve({ source: 'cloud', plugins: [plugin({ id: 'review-kit', name: 'Review kit', installed: true })] })
    useSettingsStore.setState({ pluginToInstall: 'review-kit' })
    const { unmount } = renderCard(['api.plugin_install'])
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toEqual(['Review kit is already installed.']))
    unmount()
    useSettingsStore.setState({ pluginToInstall: 'nope-kit' })
    renderCard(['api.plugin_install'])
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('No plugin named nope-kit in the marketplace.'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(useSettingsStore.getState().pluginToInstall).toBeNull()
  })

  it('shows four, then the rest on Show all', async () => {
    serve({ source: 'cloud', plugins: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => plugin({ id: `p-${id}`, name: `Plugin ${id}` })) })
    renderCard()
    await screen.findByRole('listitem', { name: 'Plugin a' })
    expect(screen.queryByRole('listitem', { name: 'Plugin e' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: /^Show all \d+$/ }))
    expect(screen.getByRole('listitem', { name: 'Plugin f' })).toBeInTheDocument()
  })

  it('says when the list is empty, and when it could not be reached', async () => {
    serve({ source: 'cloud', plugins: [] })
    const { unmount } = renderCard()
    expect(await screen.findByText('No plugins in the marketplace yet')).toBeInTheDocument()
    unmount()
    serve({ source: 'none', plugins: [] })
    renderCard()
    expect(await screen.findByText("Couldn't reach the marketplace")).toBeInTheDocument()
    expect(screen.getByText('You can still ask an agent to install a plugin.')).toBeInTheDocument()
  })

  it('a failed load offers Retry, and an older server shows nothing', async () => {
    serve({ detail: 'boom' }, 500)
    const { unmount } = renderCard()
    expect(await screen.findByText("Couldn't load the marketplace.")).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Retry/ })).toBeInTheDocument()
    unmount()
    serve({ detail: 'Not Found' }, 404)
    const { container } = renderCard()
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })
})

describe('installsLabel', () => {
  it('writes counts the short way', () => {
    expect([1, 7, 999, 1000, 1234, 12_345, 1_250_000].map(installsLabel)).toEqual(
      ['1 install', '7 installs', '999 installs', '1k installs', '1.2k installs', '12.3k installs', '1.3m installs'],
    )
  })
})

describe('Plugin updates', () => {
  it('says what a plugin adds, from the list', () => {
    expect(addsLine(undefined)).toBeNull()
    expect(addsLine({ commands: 3, themes: 1, tools: 0, settings: true, permissions: ['net', 'workspace'] }))
      .toBe('Adds 3 commands, 1 theme, settings. Asks for net, workspace.')
    expect(addsLine({ permissions: [] })).toBe('Asks for no permissions.')
  })

  it('says when an installed plugin updated, and when one was put back', () => {
    const now = Date.UTC(2026, 11, 16, 12)
    expect(updateLine(undefined, now)).toBeNull()
    expect(updateLine({ rev: REV, marketplace: true }, now)).toBeNull()
    expect(updateLine({ rev: REV, marketplace: true, updated_at: now / 1000 - 7200, auto_updated: true }, now)).toBe('Updated automatically to 8ed688b, 2h ago')
    expect(updateLine({ rev: REV, marketplace: true, updated_at: now / 1000 - 60 }, now)).toBe('Updated to 8ed688b, 1m ago')
    expect(updateLine({ rev: REV, marketplace: true, rolled_back: 'c'.repeat(40) }, now)).toBe("The update to ccccccc didn't load, so the previous version was put back.")
  })

  it('shows an update that asks for more and installs it on Update; the switch turns updates off', async () => {
    serve({ source: 'cloud', plugins: [plugin({ id: 'office', name: 'Office', installed: true, adds: { tools: 11, permissions: ['workspace'] } })] })
    let records = { auto: true, marketplace: true, plugins: { office: { rev: REV, marketplace: true, pending: { rev: 'c'.repeat(40), asks: ['network access to api.example.com'] } } } }
    const posts: unknown[] = []
    const puts: unknown[] = []
    server.use(
      http.get('http://localhost/api/plugins/updates', () => HttpResponse.json(records)),
      http.put('http://localhost/api/plugins/updates', async ({ request }) => {
        const body = (await request.json()) as { auto: boolean }
        puts.push(body)
        records = { ...records, auto: body.auto }
        return HttpResponse.json(records)
      }),
      http.post('http://localhost/api/plugins/bundles/office/update', async ({ request }) => {
        posts.push(await request.json())
        records = { ...records, plugins: { office: { rev: 'c'.repeat(40), marketplace: true, pending: undefined as never } } }
        return HttpResponse.json({ ok: true, output: '' })
      }),
      http.get('http://localhost/api/plugins', () => HttpResponse.json({ dirs: [], bundles: [] })),
    )
    renderCard(['api.plugin_updates'])
    const row = await screen.findByRole('listitem', { name: 'Office' })
    expect(row).toHaveTextContent('Adds 11 tools. Asks for workspace.')
    await waitFor(() => expect(row).toHaveTextContent('Update needs your OK. It asks for: network access to api.example.com.'))
    await userEvent.click(within(row).getByRole('button', { name: 'Update Office' }))
    // The OK is for the version the user saw, not whatever is newest by now.
    await waitFor(() => expect(posts).toEqual([{ rev: 'c'.repeat(40) }]))
    await waitFor(() => expect(within(row).getByText('Installed')).toBeInTheDocument())

    const toggle = screen.getByRole('switch', { name: 'Update plugins automatically' })
    expect(toggle).toBeChecked()
    await userEvent.click(toggle)
    await waitFor(() => expect(puts).toEqual([{ auto: false }]))
    await waitFor(() => expect(toggle).not.toBeChecked())
  })

  it('shows no switch and no update state on a server without updates', async () => {
    serve({ source: 'cloud', plugins: [plugin({ id: 'office', name: 'Office', installed: true })] })
    renderCard()
    await screen.findByRole('listitem', { name: 'Office' })
    expect(screen.queryByRole('switch')).toBeNull()
  })
})
