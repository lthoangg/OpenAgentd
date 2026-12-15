import { afterEach, describe, expect, it, mock } from 'bun:test'
import '@testing-library/jest-dom'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { COMPOSER_INSERT_EVENT } from '@/lib/composer/composer-insert'

const issuePluginPanelFrameUrl = mock(async (..._args: unknown[]) => 'about:blank?frame=ticket-9')
const issuePluginSettingsFrameUrl = mock(async (..._args: unknown[]) => 'about:blank?frame=settings-1')
const callPluginPanelTool = mock(async (..._args: unknown[]): Promise<unknown> => ({ content: [{ type: 'text', text: 'acme/app' }] }))

const bridges: MockBridge[] = []
class MockBridge {
  oncalltool?: (params: { name: string; arguments?: unknown }) => Promise<unknown>
  onmessage?: (params: { content: unknown[] }) => Promise<unknown>
  onopenlink?: unknown
  onloggingmessage?: unknown
  setHostContext = mock(() => undefined)
  close = mock(async () => undefined)
  connect = mock(async () => undefined)
  constructor() {
    bridges.push(this)
  }
}

mock.module('@modelcontextprotocol/ext-apps/app-bridge', () => ({ AppBridge: MockBridge }))
mock.module('@/api/client', () => ({ issuePluginPanelFrameUrl, issuePluginSettingsFrameUrl, callPluginPanelTool }))

const { PluginPanelView } = await import('@/components/plugins/PluginPanelView')

afterEach(() => {
  cleanup()
  bridges.length = 0
})

describe('PluginPanelView', () => {
  it("loads the panel's page sandboxed, by a single-use address with the host's scripts", async () => {
    render(<PluginPanelView plugin="release-notes" panel="notes" title="Release notes" />)
    const frame = screen.getByTitle('Release notes')
    await waitFor(() => expect(frame.getAttribute('src')).toBe('about:blank?frame=ticket-9'))
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-forms')
    const [plugin, panel, head] = issuePluginPanelFrameUrl.mock.calls[0] as [string, string, string]
    expect([plugin, panel]).toEqual(['release-notes', 'notes'])
    expect(head).toContain('<script>')
  })

  it("sends the page's tool calls to its own plugin, and its messages to the composer", async () => {
    render(<PluginPanelView plugin="release-notes" panel="notes" title="Release notes" />)
    await waitFor(() => expect(bridges[0]?.oncalltool).toBeDefined())
    const result = await bridges[0].oncalltool!({ name: 'repo', arguments: { x: 1 } })
    expect(callPluginPanelTool).toHaveBeenCalledWith('release-notes', 'repo', { x: 1 })
    expect(result).toEqual({ content: [{ type: 'text', text: 'acme/app' }] })
    expect(await bridges[0].oncalltool!({ name: 'repo', arguments: [1] as unknown })).toMatchObject({ isError: true })

    const composed: string[] = []
    const onInsert = (e: Event) => composed.push((e as CustomEvent<{ text: string }>).detail.text)
    window.addEventListener(COMPOSER_INSERT_EVENT, onInsert)
    await bridges[0].onmessage!({ content: [{ type: 'text', text: 'Write notes' }] })
    window.removeEventListener(COMPOSER_INSERT_EVENT, onInsert)
    expect(composed).toEqual(['Write notes'])
  })

  it('says why when the panel cannot load', async () => {
    issuePluginPanelFrameUrl.mockImplementation(async () => { throw new Error("Plugin 'release-notes' not found or turned off.") })
    render(<PluginPanelView plugin="release-notes" panel="notes" title="Release notes" />)
    expect(await screen.findByRole('alert')).toHaveTextContent("The Release notes panel could not load: Plugin 'release-notes' not found or turned off.")
    issuePluginPanelFrameUrl.mockImplementation(async () => 'about:blank?frame=ticket-9')
  })
})
