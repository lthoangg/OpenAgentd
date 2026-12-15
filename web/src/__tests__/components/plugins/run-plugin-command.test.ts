import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import type { PluginContribution } from '@/api/client'
import { runPluginCommand } from '@/components/plugins/run-plugin-command'
import { COMPOSER_INSERT_EVENT } from '@/lib/composer/composer-insert'
import { usePluginPanelStore } from '@/stores/usePluginPanelStore'
import { useToastStore } from '@/stores/useToastStore'

const NOTES: PluginContribution = {
  plugin: 'release-notes',
  description: null,
  commands: [{ id: 'draft', title: 'Draft release notes', keywords: [] }],
  panels: [{ id: 'notes', title: 'Release notes', icon: null }],
  settings: false,
}

const originalFetch = globalThis.fetch
let sent: { url: string; body: unknown }[] = []
function answer(status: number, body: unknown) {
  sent = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body)) })
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
}

beforeEach(() => {
  useToastStore.setState({ toasts: [] })
  usePluginPanelStore.setState({ request: null })
})
afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('runPluginCommand', () => {
  it('runs the command with the workspace and session, then does what it asked, in order', async () => {
    answer(200, { result: null, actions: [
      { type: 'toast', message: 'Drafted', kind: 'success' },
      { type: 'open_panel', panel: 'notes' },
      { type: 'open_panel', panel: 'not-mine' },
      { type: 'compose_message', text: 'Write the notes' },
    ] })
    const composed: string[] = []
    const onInsert = (e: Event) => composed.push((e as CustomEvent<{ text: string }>).detail.text)
    window.addEventListener(COMPOSER_INSERT_EVENT, onInsert)
    await runPluginCommand(NOTES, 'draft', { workspace: '/w', sessionId: 's1' })
    window.removeEventListener(COMPOSER_INSERT_EVENT, onInsert)

    expect(sent).toHaveLength(1)
    expect(sent[0].url.endsWith('/plugins/bundles/release-notes/commands/draft')).toBe(true)
    expect(sent[0].body).toEqual({ workspace: '/w', session_id: 's1' })
    expect(useToastStore.getState().toasts.map((t) => [t.tone, t.title])).toEqual([['success', 'Drafted']])
    // Only its own panel opens.
    expect(usePluginPanelStore.getState().request).toEqual({ plugin: 'release-notes', panel: 'notes', title: 'Release notes', icon: null, key: 1 })
    expect(composed).toEqual(['Write the notes'])
  })

  it('says a panel needs a workspace instead of opening it', async () => {
    answer(200, { result: null, actions: [{ type: 'open_panel', panel: 'notes' }] })
    await runPluginCommand(NOTES, 'draft', { workspace: null, sessionId: null })
    expect(usePluginPanelStore.getState().request).toBeNull()
    expect(useToastStore.getState().toasts[0]?.title).toBe('Open a workspace to see Release notes')
  })

  it('shows what the plugin threw as an error toast', async () => {
    answer(502, { detail: 'no repo is set' })
    await runPluginCommand(NOTES, 'draft', { workspace: '/w', sessionId: null })
    const toast = useToastStore.getState().toasts[0]
    expect(toast?.tone).toBe('error')
    expect(toast?.title).toBe('Draft release notes failed')
  })
})
