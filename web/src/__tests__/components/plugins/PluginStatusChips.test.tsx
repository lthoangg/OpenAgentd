import { describe, expect, it, mock } from 'bun:test'
import { fireEvent, render } from '@testing-library/react'
import type { PluginContributionsResponse } from '@/api/client'

let mockData: PluginContributionsResponse | undefined = undefined
const runPluginCommand = mock(async () => undefined)
const openPluginPanel = mock(() => undefined)

mock.module('@/queries/usePluginContributionsQuery', () => ({
  usePluginContributionsQuery: () => ({ data: mockData }),
}))
mock.module('@/components/plugins/run-plugin-command', () => ({ runPluginCommand }))
mock.module('@/components/plugins/open-plugin-panel', () => ({ openPluginPanel }))

const { PluginStatusChips } = await import('@/components/plugins/PluginStatusChips')

describe('PluginStatusChips', () => {
  it('renders nothing when no plugin contributes status items', () => {
    mockData = { api: 2, plugins: [] }
    const { container } = render(<PluginStatusChips workspace="/repo" sessionId="s1" />)
    expect(container.firstChild).toBeNull()
  })

  it('renders live status chips and dispatches their command on click', () => {
    runPluginCommand.mockClear()
    mockData = {
      api: 2,
      plugins: [{
        plugin: 'studio-kit',
        description: null,
        commands: [{ id: 'refresh', title: 'Refresh', keywords: [] }],
        panels: [],
        settings: false,
        status_items: [{
          id: 'conn',
          title: 'Studio',
          icon: 'plug',
          command: 'refresh',
          panel: null,
          label: 'Studio: Live',
          tone: 'ok',
          tooltip: '3 instances',
        }],
      }],
    }
    const { getByRole } = render(<PluginStatusChips workspace="/repo" sessionId="s1" />)
    const btn = getByRole('button', { name: 'Studio: Live' })
    fireEvent.click(btn)
    expect(runPluginCommand).toHaveBeenCalledTimes(1)
  })
})
