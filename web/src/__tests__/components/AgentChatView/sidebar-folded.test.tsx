/**
 * The sidebar folded with ⌘B (design/redesign.md → Stage layout; plan step
 * 2.2): it hides completely, and its Hide, Search and New chat buttons move
 * to the chat header, the sidebar button carrying the Needs you count.
 */
import type { ComponentProps } from 'react'
import { describe, expect, it, mock } from 'bun:test'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { AgentChatHeader } from '@/components/AgentChatView/AgentChatHeader'
import { APP_SHORTCUTS } from '@/lib/app-shortcuts'

function renderHeader(overrides: Partial<ComponentProps<typeof AgentChatHeader>> = {}) {
  const props: ComponentProps<typeof AgentChatHeader> = {
    dragHandlers: {},
    isMacOverlay: false,
    isMobile: false,
    workspace: '/Users/name/storefront',
    sessionTitle: 'Fix checkout total rounding',
    onSidebarToggle: () => undefined,
    sessionId: 'session-1',
    workspacePanel: null,
    onWorkspaceFiles: () => undefined,
    ...overrides,
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  return render(<QueryClientProvider client={client}><AgentChatHeader {...props} /></QueryClientProvider>)
}

describe('the sidebar folded', () => {
  it('is ⌘B', () => {
    expect(APP_SHORTCUTS.sidebar).toEqual({ key: 'B' })
  })

  it('puts Show sidebar, Search and New chat first in the chat header', () => {
    const onSidebarToggle = mock(() => {})
    const onSearch = mock(() => {})
    const onNewChat = mock(() => {})
    renderHeader({ sidebarShown: false, onSidebarToggle, onSearch, onNewChat })
    const lead = document.querySelector('[data-header-lead]') as HTMLElement
    expect(within(lead).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Show sidebar', 'Search', 'New chat'])
    fireEvent.click(within(lead).getByRole('button', { name: 'Show sidebar' }))
    fireEvent.click(within(lead).getByRole('button', { name: 'Search' }))
    fireEvent.click(within(lead).getByRole('button', { name: 'New chat' }))
    expect([onSidebarToggle, onSearch, onNewChat].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1])
  })

  it('shows the Needs you count on the sidebar button', () => {
    renderHeader({ sidebarShown: false, needsYouCount: 2 })
    const badge = document.querySelector('[data-needs-you-count]') as HTMLElement
    expect(badge.textContent).toBe('2')
    expect(screen.getByRole('button', { name: 'Show sidebar' }).getAttribute('aria-description')).toBe('2 chats need you')
  })

  it('shows no count when nothing waits, and none of the three while the sidebar shows', () => {
    const view = renderHeader({ sidebarShown: false, needsYouCount: 0 })
    expect(document.querySelector('[data-needs-you-count]')).toBeNull()
    view.unmount()
    renderHeader({ sidebarShown: true, needsYouCount: 3 })
    expect(screen.queryByRole('button', { name: 'Show sidebar' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'New chat' })).toBeNull()
  })

  // The buttons fold with the sidebar's slide, so the title glides with the
  // chat panel's edge instead of stepping once the slide is over.
  it('folds the buttons in and out on the sidebar slide, clipped, not squeezed', async () => {
    const view = renderHeader({ sidebarShown: true })
    const fold = document.querySelector('[data-header-fold]') as HTMLElement
    expect(fold.className).toContain('grid-cols-[minmax(0,0fr)]')
    expect(document.querySelector('[data-header-lead]')).toBeNull()

    const client = new QueryClient()
    const header = (shown: boolean) => (
      <QueryClientProvider client={client}>
        <AgentChatHeader dragHandlers={{}} isMacOverlay={false} isMobile={false} workspace="/Users/name/storefront" sessionTitle="t" onSidebarToggle={() => undefined} sessionId="session-1" workspacePanel={null} onWorkspaceFiles={() => undefined} sidebarShown={shown} />
      </QueryClientProvider>
    )
    view.rerender(header(false))
    expect(fold.className).toContain('grid-cols-[minmax(0,1fr)]')
    expect(fold.className).toContain('duration-(--motion-fast)')
    expect(fold.className).toContain('overflow-clip')
    expect(document.querySelector('[data-header-lead]')!.className).toContain('w-max')

    // Shown again: the buttons stay, inert, while the fold closes at base.
    view.rerender(header(true))
    expect(fold.className).toContain('grid-cols-[minmax(0,0fr)]')
    expect(fold.className).toContain('duration-(--motion-base)')
    const lead = document.querySelector('[data-header-lead]') as HTMLElement
    expect(lead.hasAttribute('inert')).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 300))
    view.rerender(header(true))
    expect(document.querySelector('[data-header-lead]')).toBeNull()
  })
})
