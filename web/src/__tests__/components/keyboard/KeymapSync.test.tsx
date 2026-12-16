/**
 * KeymapSync puts the server's keymap in use only once it has loaded: while
 * it loads, and when the server cannot be reached, the keys stored on this
 * device stay in use. An app shortcut wins over a plugin key on its chord.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, waitFor } from '@testing-library/react'

import { APP_SHORTCUTS, STORED_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'
import { applyUserShortcuts } from '@/lib/keyboard/keymap'
import { queryKeys } from '@/queries/keys'
import { usePluginKeysStore } from '@/stores/usePluginKeysStore'
import { renderWithQuery, testQueryClient } from '../../helpers/settings/query'

const { KeymapSync } = await import('@/components/keyboard/KeymapSync')

const REAL_FETCH = globalThis.fetch
let answer: () => Promise<Response>

beforeEach(() => {
  globalThis.fetch = mock((...args: unknown[]) => {
    if (String(args[0]).includes('/health')) return Promise.resolve(Response.json({ status: 'ok', version: '4.1.0', capabilities: ['api.keybindings', 'api.plugin_ui'] }))
    if (String(args[0]).includes('/plugins/contributions')) {
      return Promise.resolve(Response.json({ api: 2, plugins: [{
        plugin: 'harbor', description: null, panels: [], settings: false,
        commands: [{ id: 'mine', title: 'Mine', keywords: [] }, { id: 'clash', title: 'Clash', keywords: [] }],
        keybindings: [{ command: 'mine', key: 'Mod+Alt+H' }, { command: 'clash', key: 'Mod+Shift+Y' }],
      }] }))
    }
    return answer()
  }) as unknown as typeof fetch
})

afterEach(() => {
  cleanup()
  applyUserShortcuts([])
  localStorage.removeItem(STORED_SHORTCUTS)
  usePluginKeysStore.setState({ labels: new Map() })
  globalThis.fetch = REAL_FETCH
})

function renderSync() {
  const client = testQueryClient()
  client.setQueryData(queryKeys.health(), { status: 'ok', version: '4.1.0', capabilities: ['api.keybindings', 'api.plugin_ui'] })
  return renderWithQuery(<KeymapSync />, client)
}

describe('KeymapSync', () => {
  it('keeps the stored keys while the keymap loads and when it fails', async () => {
    applyUserShortcuts([{ command: 'app.dashboardToggle', key: 'Mod+Shift+Y' }])
    let fail!: () => void
    answer = () => new Promise((resolve) => { fail = () => resolve(Response.json({ detail: 'down' }, { status: 503 })) })
    renderSync()
    await waitFor(() => expect(fail).toBeDefined())
    expect(shortcutLabel(APP_SHORTCUTS.dashboardToggle, 'macos')).toBe('⌘⇧Y')
    fail()
    await new Promise((r) => setTimeout(r, 20))
    expect(shortcutLabel(APP_SHORTCUTS.dashboardToggle, 'macos')).toBe('⌘⇧Y')
    expect(JSON.parse(localStorage.getItem(STORED_SHORTCUTS) ?? '{}')).toHaveProperty('dashboardToggle')
  })

  it('applies the keymap once it loads; a plugin key on an app chord gives way', async () => {
    answer = () => Promise.resolve(Response.json({ schema_version: 1, bindings: [{ command: 'app.dashboardToggle', key: 'Mod+Shift+Y' }] }))
    renderSync()
    await waitFor(() => expect(shortcutLabel(APP_SHORTCUTS.dashboardToggle, 'macos')).toBe('⌘⇧Y'))
    await waitFor(() => expect([...usePluginKeysStore.getState().labels.keys()]).toEqual(['plugin.harbor.mine']))
  })
})
