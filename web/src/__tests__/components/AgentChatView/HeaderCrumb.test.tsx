/**
 * The chat header's line (design/redesign.md → Stage layout; plan step 2.3):
 * project · chat title · repo, the repo being the branch or the worktree's
 * name and left out outside git; a chat started by another reads
 * project · parent › chat · repo, and the parent's name opens it.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ComponentProps } from 'react'

import { HeaderCrumb } from '@/components/AgentChatView/HeaderCrumb'
import { queryKeys } from '@/queries/keys'
import { sessionDetailQueryOptions } from '@/queries/session-detail'

afterEach(cleanup)

const WORKSPACE = '/Users/name/storefront'

function renderCrumb(props: Partial<ComponentProps<typeof HeaderCrumb>> = {}, status: object | null = { is_git_repo: true, branch: 'main' }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, enabled: false } } })
  if (status) client.setQueryData(queryKeys.coding.status(props.workspace ?? WORKSPACE), status)
  client.setQueryData(sessionDetailQueryOptions('parent-1').queryKey, { id: 'parent-1', title: 'Plan the checkout' })
  const view = render(
    <QueryClientProvider client={client}>
      <HeaderCrumb workspace={WORKSPACE} projectName="storefront" sessionId="s1" sessionTitle="Fix checkout total rounding" {...props} />
    </QueryClientProvider>,
  )
  const crumb = view.container.querySelector('[data-header-crumb]') as HTMLElement
  // Each part is its own box, laid out with a gap: read them one by one.
  return { crumb, text: () => Array.from(crumb.children).map((part) => part.textContent?.trim()).join(' ') }
}

describe('HeaderCrumb', () => {
  it('reads project · chat title · branch', () => {
    const { text } = renderCrumb()
    expect(text()).toBe('storefront · Fix checkout total rounding · main')
  })

  it('names the worktree instead of the branch inside a worktree', () => {
    const { text } = renderCrumb({ checkoutName: 'fix-rounding' }, { is_git_repo: true, branch: 'oad/fix-rounding' })
    expect(text()).toBe('storefront · Fix checkout total rounding · fix-rounding')
  })

  it('leaves the repo out in a folder that is not a git repository', () => {
    const { text } = renderCrumb({}, { is_git_repo: false, branch: null })
    expect(text()).toBe('storefront · Fix checkout total rounding')
  })

  it('puts the title in full ink and lets it shorten first', () => {
    const { crumb } = renderCrumb()
    const title = crumb.querySelector('[data-header-crumb-title]') as HTMLElement
    expect(title.className).toContain('text-(--color-text)')
    expect(title.className).toContain('min-w-0')
    for (const part of crumb.querySelectorAll('[data-header-crumb-part]')) {
      expect(part.className).toContain('shrink-0')
    }
  })

  it('reads project · parent › chat for a chat another chat started, and the parent opens it', () => {
    const onOpenParent = mock(() => {})
    const { text } = renderCrumb({ parentSessionId: 'parent-1', onOpenParent })
    expect(text()).toBe('storefront · Plan the checkout › Fix checkout total rounding · main')
    fireEvent.click(screen.getByRole('button', { name: 'Open Plan the checkout, which started this chat' }))
    expect(onOpenParent).toHaveBeenCalledTimes(1)
  })

  it('names a sender in another project by its chat and opens it there', () => {
    const onOpenSession = mock(() => {})
    renderCrumb({ sentFrom: { session_id: 'other-1', workspace: '/Users/name/api', title: 'Rate limits' }, onOpenSession })
    fireEvent.click(screen.getByRole('button', { name: 'Open Rate limits, which started this chat' }))
    expect(onOpenSession).toHaveBeenCalledWith('other-1', '/Users/name/api')
  })

  it('ends on "3 changed" while the work tree has changes, which opens Changes', () => {
    const onOpenChanges = mock(() => {})
    const { text } = renderCrumb({ changeCount: 3, onOpenChanges })
    expect(text()).toBe('storefront · Fix checkout total rounding · main · 3 changed')
    fireEvent.click(screen.getByRole('button', { name: '3 changed files: open Changes' }))
    expect(onOpenChanges).toHaveBeenCalledTimes(1)
  })

  it('says nothing of changes in a clean tree or outside git', () => {
    expect(renderCrumb({ changeCount: 0 }).text()).toBe('storefront · Fix checkout total rounding · main')
    cleanup()
    expect(renderCrumb({ changeCount: 2 }, { is_git_repo: false, branch: null }).text()).toBe('storefront · Fix checkout total rounding')
  })
})
