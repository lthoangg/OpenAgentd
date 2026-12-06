/**
 * Settings → Agent (redesign 5.1): today's Tools, Web search, Blocked files,
 * Memory, Sessions and Workspaces pages as rows of one page; each opens its
 * own page, and History lands on its setting.
 */
import '@testing-library/jest-dom'

import { afterEach, describe, expect, it, mock } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { AgentSettingsPage } from '@/components/settings/pages/settings.agent'

afterEach(cleanup)

function renderPage() {
  const onOpen = mock(() => {})
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  render(
    <QueryClientProvider client={client}>
      <AgentSettingsPage onOpen={onOpen} />
    </QueryClientProvider>,
  )
  return onOpen
}

describe('AgentSettingsPage', () => {
  it('groups its rows by what the agent can use and what it remembers', () => {
    renderPage()
    expect(screen.getByRole('heading', { name: 'What it can use' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'What it remembers' })).toBeInTheDocument()
    const names = screen.getAllByRole('button').map((row) => row.querySelector('[data-row-label]')?.textContent)
    expect(names).toEqual(['Tools', 'Web search', 'Blocked files', 'Memory', 'Titles, summaries and goals', 'History', 'Workspaces'])
  })

  it('opens each row as its own page, History on its setting', () => {
    const onOpen = renderPage()
    fireEvent.click(screen.getByRole('button', { name: /^Tools/ }))
    expect(onOpen).toHaveBeenLastCalledWith('tools', undefined)
    fireEvent.click(screen.getByRole('button', { name: /^History/ }))
    expect(onOpen).toHaveBeenLastCalledWith('sessions', 'History')
    fireEvent.click(screen.getByRole('button', { name: /^Titles, summaries and goals/ }))
    expect(onOpen).toHaveBeenLastCalledWith('sessions', undefined)
  })
})
