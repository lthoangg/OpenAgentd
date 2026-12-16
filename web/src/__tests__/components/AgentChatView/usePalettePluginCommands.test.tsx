import { afterEach, describe, expect, it } from 'bun:test'
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, renderHook } from '@testing-library/react'
import type { PluginContributionsResponse } from '@/api/client'
import { usePalettePluginCommands } from '@/components/AgentChatView/usePalettePluginCommands'
import { queryKeys } from '@/queries/keys'
import { usePluginKeysStore } from '@/stores/usePluginKeysStore'
import { usePluginPanelStore } from '@/stores/usePluginPanelStore'

const DATA: PluginContributionsResponse = {
  api: 1,
  plugins: [{
    plugin: 'release-notes',
    description: null,
    commands: [{ id: 'draft', title: 'Draft release notes', keywords: ['changelog'] }, { id: 'pick', title: 'Pick a repository', keywords: [] }],
    panels: [{ id: 'notes', title: 'Release notes', icon: 'scroll-text' }],
    settings: true,
  }],
}

function render(workspace: string | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } })
  client.setQueryData(queryKeys.pluginContributions(), DATA)
  // What KeymapSync found: a key for one command, none for the other.
  usePluginKeysStore.setState({ labels: new Map([['plugin.release-notes.draft', '⇧⌘R']]) })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => usePalettePluginCommands({ workspace, sessionId: null }), { wrapper })
}

afterEach(cleanup)

describe('usePalettePluginCommands', () => {
  it("lists each plugin's commands with their keys, with a workspace an Open entry per panel, and its settings", () => {
    const { result } = render('/w')
    expect(result.current.map((c) => [c.group, c.label, c.keywords])).toEqual([
      ['Plugins', 'Draft release notes', 'release-notes changelog'],
      ['Plugins', 'Pick a repository', 'release-notes'],
      ['Plugins', 'Open Release notes', 'release-notes panel dock'],
      ['Plugins', 'release-notes settings', 'release-notes plugin settings configure'],
    ])
    expect(result.current[0].shortcut).toBe('⇧⌘R')
    expect(result.current[1].shortcut).toBeUndefined()
    result.current[2].action()
    expect(usePluginPanelStore.getState().request).toMatchObject({ plugin: 'release-notes', panel: 'notes', title: 'Release notes', icon: 'scroll-text' })
  })

  it('leaves panels out without a workspace (there is no Review panel)', () => {
    const { result } = render(null)
    expect(result.current.map((c) => c.label)).toEqual(['Draft release notes', 'Pick a repository', 'release-notes settings'])
  })
})
