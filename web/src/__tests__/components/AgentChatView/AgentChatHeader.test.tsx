import type { ComponentProps } from 'react'
import { describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { AgentChatHeader } from '@/components/AgentChatView/AgentChatHeader'
import { queryKeys } from '@/queries/keys'
import { headerProps } from '@/__tests__/helpers/chatview/header-props'

function renderHeader(overrides: Partial<ComponentProps<typeof AgentChatHeader>> = {}) {
  const props = headerProps({ isMobile: true, ...overrides })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(queryKeys.coding.status(props.workspace ?? ''), { is_git_repo: true, branch: 'feat/phone-bar' })
  return render(<AgentChatHeader {...props} />, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
}

/**
 * A 36px hit area on touch: the ``Button`` primitive carries it in CSS
 * (``[data-slot="button"]`` in index.css, guarded by touch-targets.test), the
 * header's own icon buttons carry a ``pointer-coarse:`` size class.
 */
function hasTouchFooting(el: HTMLElement): boolean {
  return el.dataset.slot === 'button' || /pointer-coarse:(?:size-9|h-9|min-h-9)/.test(el.className)
}

describe('AgentChatHeader', () => {
  it('shows the session title with its workspace under it on mobile', () => {
    renderHeader()

    const header = document.querySelector('header') as HTMLElement
    expect(header).toHaveTextContent('Fix updater restart')
    expect(screen.getByText('Workspace A')).toBeInTheDocument()
  })

  it('keeps the mobile header to sidebar, title and Review panel (no Tasks: the list stays in the thread), with no More sheet', () => {
    const { container } = renderHeader({ isMobile: true })
    const names = Array.from(container.querySelectorAll<HTMLElement>('header button')).map((el) => el.getAttribute('aria-label'))
    expect(names).toEqual(['Toggle sidebar', 'Canvas'])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('leaves context use to the run deck', () => {
    for (const isMobile of [false, true]) {
      const { unmount } = renderHeader({ isMobile })
      const header = document.querySelector('header') as HTMLElement
      expect(header.querySelector('[aria-label^="Input:"]')).toBeNull()
      unmount()
    }
  })

  it('has no command palette button: the title sits over the chat, the palette is a key away', () => {
    renderHeader({ isMobile: false })
    expect(screen.queryByRole('button', { name: /Command palette/ })).not.toBeInTheDocument()
    const main = document.querySelector('[data-header-main]') as HTMLElement
    expect(main.children[0]).toHaveTextContent('Fix updater restart')
  })

  describe('the agent profile', () => {
    it('shows beside the title on desktop and on the narrow bar', () => {
      const desktop = renderHeader({ isMobile: false, agentProfile: 'reviewer' })
      expect((document.querySelector('[data-header-crumb]') as HTMLElement).querySelector('[data-agent-profile]')).toHaveTextContent('reviewer')
      desktop.unmount()
      renderHeader({ isMobile: true, agentProfile: 'reviewer' })
      expect((document.querySelector('header') as HTMLElement).querySelector('[data-agent-profile]')).toHaveTextContent('reviewer')
    })

    it('shows on the phone stack bar, on the title line, with the workspace under it', () => {
      renderHeader({ onBack: () => undefined, agentProfile: 'reviewer' })
      const bar = document.querySelector('[data-phone-nav-bar]') as HTMLElement
      expect(bar.querySelector('h1 [data-agent-profile]')).toHaveTextContent('reviewer')
      expect(screen.getByText('Workspace A')).toBeInTheDocument()
    })

    it('is not drawn for the default profile', () => {
      renderHeader({ isMobile: false })
      expect(document.querySelector('[data-agent-profile]')).toBeNull()
    })
  })

  describe('inside the session panel on the desktop stage', () => {
    it('leaves the sidebar button to the sidebar while it shows', () => {
      renderHeader({ isMobile: false, sidebarShown: true })
      expect(screen.queryByRole('button', { name: 'Show sidebar' })).toBeNull()
      expect(document.querySelector('[data-header-lead]')).toBeNull()
    })

    it('leads with the sidebar button while the sidebar is hidden', () => {
      renderHeader({ isMobile: false, sidebarShown: false })
      const lead = document.querySelector('[data-header-lead]') as HTMLElement
      expect(lead.contains(screen.getByRole('button', { name: 'Show sidebar' }))).toBe(true)
    })

    it('puts the canvas button at its end, no wider than it is, and no Tasks button', () => {
      renderHeader({ isMobile: false })
      const trail = document.querySelector('[data-header-actions]') as HTMLElement
      expect(screen.queryByRole('button', { name: 'Tasks' })).toBeNull()
      expect(trail.contains(screen.getByRole('button', { name: 'Canvas' }))).toBe(true)
      expect(document.querySelector('[data-header-cap]')).toBeNull()
    })

    it('draws no bottom line or fill of its own: it is the top of the panel', () => {
      const { container } = renderHeader({ isMobile: false })
      const header = container.querySelector('header') as HTMLElement
      expect(header.className.split(' ')).not.toContain('border-b')
      expect(header.className).not.toContain('bg-(')
    })

    it('keeps the traffic lights clear of the sidebar button while the sidebar is hidden', () => {
      // The buttons end 74px into the panel; the toggle's glyph starts about 20px on,
      // as in native Mac apps. One token (--spacing-mac-traffic-inset) plus
      // the 8px gap sets it.
      renderHeader({ isMobile: false, isMacOverlay: true, sidebarShown: false })
      expect(document.querySelector('[data-header-lead]')).toHaveClass('pl-[calc(var(--spacing-mac-traffic-inset)+0.5rem)]')
    })

    it('uses the same traffic-light token on the phone bar, with the cluster padding as the gap', () => {
      const { container } = renderHeader({ isMobile: true, isMacOverlay: true })
      const header = container.querySelector('header') as HTMLElement
      expect(header).toHaveClass('pl-(--spacing-mac-traffic-inset)')
      // No second literal inset anywhere in the header.
      expect(header.className).not.toMatch(/pl-\[\d+px\]/)
      expect((screen.getByRole('button', { name: 'Toggle sidebar' }).closest('header > div') as HTMLElement).className.split(' ')).toContain('pl-2')
    })

    it('keeps one bar on phones', () => {
      const { container } = renderHeader({ isMobile: true })
      expect(document.querySelector('[data-header-cap]')).toBeNull()
      expect(container.querySelector('header')?.className.split(' ')).toContain('border-b')
    })
  })

  it('lets the title take the middle on phones', () => {
    const { container } = renderHeader({ isMobile: true })
    expect(container.querySelector('header')).toHaveClass('grid-cols-[auto_minmax(0,1fr)_auto]')
  })

  it('keeps desktop coding sessions showing workspace and session title', () => {
    renderHeader({ isMobile: false })

    expect(screen.getByText('Workspace A')).toBeInTheDocument()
    expect(screen.getByText('Fix updater restart')).toBeInTheDocument()
  })

  it('lets the desktop title take the free width: no fixed cap, it truncates at the buttons', () => {
    renderHeader({ isMobile: false })
    const title = document.querySelector('[data-header-title]') as HTMLElement
    expect(title.className.split(' ').some((c) => /(^|:)max-w-/.test(c))).toBe(false)
    expect(title.className.split(' ')).toContain('min-w-0')
  })

  it('names a worktree "repo (worktree)" on phones, and as the repo part of the line on desktop', () => {
    const phone = renderHeader({ isMobile: true, workspace: '/wt/openagentd-1a2b/fix-login', workspaceTitle: 'openagentd', checkoutName: 'fix-login' })
    expect(document.querySelector('header')).toHaveTextContent('openagentd (fix-login)')
    phone.unmount()
    renderHeader({ isMobile: false, workspace: '/wt/openagentd-1a2b/fix-login', workspaceTitle: 'openagentd', checkoutName: 'fix-login' })
    expect((document.querySelector('[data-header-workspace]') as HTMLElement).textContent).toBe('openagentd')
    expect(document.querySelector('[data-header-crumb]')).toHaveTextContent('fix-login')
  })

  it('keeps the main checkout to the repository name', () => {
    renderHeader({ isMobile: false, workspace: '/code/openagentd', workspaceTitle: 'openagentd', checkoutName: null })
    expect((document.querySelector('[data-header-workspace]') as HTMLElement).textContent).toBe('openagentd')
  })

  it('keeps every header control in Tab order', () => {
    const { container } = renderHeader({ isMobile: false })
    const buttons = Array.from(container.querySelectorAll<HTMLElement>('header button'))
    expect(buttons.length).toBeGreaterThan(1)
    expect(buttons.every((el) => el.tabIndex === 0)).toBe(true)
    expect(screen.getByRole('button', { name: 'Show sidebar' }).tabIndex).toBe(0)
  })

  describe('the session title is read-only: sessions are renamed from the sidebar', () => {
    it('shows the desktop title as text, with no rename button, and a double-click opens no field', async () => {
      const user = userEvent.setup()
      renderHeader({ isMobile: false })

      expect(screen.queryByRole('button', { name: /rename/i })).not.toBeInTheDocument()
      await user.dblClick(screen.getByText('Fix updater restart'))
      expect(screen.queryByLabelText('Session title')).not.toBeInTheDocument()
    })

    it('leaves a press on the title to the window: it drags, and a double-click maximizes', () => {
      renderHeader({ isMobile: false })

      // useTauriDrag ignores presses that land on one of these (its INTERACTIVE_SELECTOR).
      const interactive = 'button, a, input, select, textarea, [role="button"], [data-no-drag]'
      expect(screen.getByText('Fix updater restart').closest(interactive)).toBeNull()
    })

    it('shows the whole title in its tooltip, without a rename hint', async () => {
      const user = userEvent.setup()
      renderHeader({ isMobile: false })

      await user.hover(screen.getByText('Fix updater restart'))

      const tooltip = await screen.findByRole('tooltip')
      expect(tooltip).toHaveTextContent('Fix updater restart')
      expect(tooltip).not.toHaveTextContent(/rename/i)
    })

    it('has no field on phones either', async () => {
      const user = userEvent.setup()
      renderHeader({ isMobile: true })

      expect(screen.queryByRole('button', { name: /rename/i })).not.toBeInTheDocument()
      await user.dblClick(screen.getByText('Fix updater restart'))
      expect(screen.queryByLabelText('Session title')).not.toBeInTheDocument()
    })
  })

  it('opens the drawer from a menu icon on phones and folds the rail with a panel icon on desktop', () => {
    const phone = renderHeader({ isMobile: true })
    const phoneIcon = screen.getByRole('button', { name: 'Toggle sidebar' }).querySelector('svg')
    expect(phoneIcon?.getAttribute('class')).toContain('lucide-menu')
    expect(phoneIcon?.getAttribute('class')).not.toContain('lucide-panel-left')
    phone.unmount()

    renderHeader({ isMobile: false })
    const desktopIcon = screen.getByRole('button', { name: 'Show sidebar' }).querySelector('svg')
    expect(desktopIcon?.getAttribute('class')).toContain('lucide-panel-left')
    expect(desktopIcon?.getAttribute('class')).not.toContain('lucide-menu')
  })

  it('gives every desktop header control a 36px hit area on touch, not only on phones', () => {
    const { container } = renderHeader({ isMobile: false })
    const buttons = Array.from(container.querySelectorAll<HTMLElement>('header button'))

    expect(buttons.map((el) => el.getAttribute('aria-label'))).toEqual([
      'Show sidebar',
      'Search',
      'New session',
      'Canvas',
    ])
    for (const el of buttons) {
      expect([el.getAttribute('aria-label'), hasTouchFooting(el)]).toEqual([el.getAttribute('aria-label'), true])
      // No ``max-md:`` gate: a touch tablet in the desktop layout needs it too.
      expect(el.className).not.toContain('max-md:pointer-coarse')
    }
  })

  it('builds the header icon buttons from the Button primitive: 32px, quiet, no hand-rolled sizes', () => {
    for (const isMobile of [false, true]) {
      const { unmount } = renderHeader({ isMobile })
      for (const name of [isMobile ? 'Toggle sidebar' : 'Show sidebar']) {
        const button = screen.getByRole('button', { name })
        expect([name, button.dataset.slot, button.dataset.variant]).toEqual([name, 'button', 'quiet'])
        expect(button.className.split(' ')).toContain('size-8')
        expect(button.className).not.toMatch(/(?:^|\s)md:(?:h|w|size)-/)
      }
      unmount()
    }
  })

  it('has two layout buttons on desktop: the sidebar on the left and the Review panel on the right', () => {
    const { container } = renderHeader({ isMobile: false })
    const labels = Array.from(container.querySelectorAll('header button')).map((el) => el.getAttribute('aria-label'))

    expect(labels[0]).toBe('Show sidebar')
    expect(labels.at(-1)).toBe('Canvas')
    expect(labels.filter((label) => /sidebar|review|files|panel|dock|canvas/i.test(label ?? ''))).toEqual(['Show sidebar', 'Canvas'])
  })

  it('words every desktop tooltip with a shortcut as "Name (key)", the platform\'s own key', async () => {
    const user = userEvent.setup()
    renderHeader({ isMobile: false })
    const cases: Array<[string, RegExp]> = [
      ['Show sidebar', /^Show sidebar \((⌘B|Ctrl\+B)\)$/],
      ['Search', /^Search \((⌘K|Ctrl\+K)\)$/],
      ['New session', /^New session \((⌘N|Ctrl\+N)\)$/],
      ['Canvas', /^Show canvas \((⌘D|Ctrl\+D)\)$/],
    ]
    for (const [name, form] of cases) {
      await user.hover(screen.getByRole('button', { name }))
      expect([name, (await screen.findByRole('tooltip')).textContent?.match(form) !== null]).toEqual([name, true])
      await user.unhover(screen.getByRole('button', { name }))
    }
  })

  it('sizes every mobile header action to the full header height on touch', () => {
    renderHeader({ isMobile: true })

    for (const name of ['Toggle sidebar', 'Canvas']) {
      expect([name, hasTouchFooting(screen.getByRole('button', { name }))]).toEqual([name, true])
    }
  })

  it('keeps the phone Review panel button off the right edge, as the sidebar button is off the left', () => {
    renderHeader({ isMobile: true })
    const cluster = (name: string) => screen.getByRole('button', { name }).closest('header > div') as HTMLElement
    expect(cluster('Canvas').className.split(' ')).toContain('pr-2')
    expect(cluster('Toggle sidebar').className.split(' ')).toContain('pl-2')
  })

  it('labels the chat workspace "Chat" instead of its home-directory basename', () => {
    renderHeader({
      isMobile: false,
      workspace: '/Users/name',
      chatWorkspace: { path: '/Users/name', name: 'Chat' },
      sessionTitle: null,
    })

    expect(screen.getByText('Chat')).toBeInTheDocument()
    expect(screen.queryByText('name')).not.toBeInTheDocument()
  })

  it('keeps revealing the real path when hovering a coding workspace', async () => {
    const user = userEvent.setup()
    renderHeader({ isMobile: false, sessionTitle: null })

    await user.hover(screen.getByText('Workspace A'))

    // Tooltips open after the hover delay.
    expect(await screen.findByRole('tooltip')).toHaveTextContent('/Users/name/Workspace A')
  })

  it('never leaks the home path into the chat workspace tooltip', async () => {
    const user = userEvent.setup()
    renderHeader({
      isMobile: false,
      workspace: '/Users/name',
      chatWorkspace: { path: '/Users/name', name: 'Chat' },
      sessionTitle: null,
    })

    await user.hover(screen.getByText('Chat'))

    expect(await screen.findByRole('tooltip')).toHaveTextContent('Chat')
    expect(screen.queryByText('/Users/name')).not.toBeInTheDocument()
  })

  it('reflects the review dock state on its toggle', () => {
    const { rerender } = renderHeader({ isMobile: false, workspacePanel: null })
    expect(screen.getByRole('button', { name: 'Canvas' })).toHaveAttribute('aria-pressed', 'false')

    rerender(
      <AgentChatHeader
        dragHandlers={{}}
        isMacOverlay={false}
        isMobile={false}
        workspace="/Users/name/Workspace A"
        sessionTitle={null}
        onSidebarToggle={() => undefined}
        sessionId="session-1"
        workspacePanel="changed"
        onWorkspaceFiles={() => undefined}
      />,
    )
    expect(screen.getByRole('button', { name: 'Canvas' })).toHaveAttribute('aria-pressed', 'true')
  })







  it('opens the Review panel (terminal, find file, scheduled tasks) from the phone header in one tap', async () => {
    const onWorkspaceFiles = mock(() => {})
    renderHeader({ isMobile: true, onWorkspaceFiles })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Canvas' }))
    expect(onWorkspaceFiles).toHaveBeenCalledTimes(1)
  })

  describe('on a phone stack', () => {
    it('holds the title\'s place while the session is on its way, not "Choose a workspace"', () => {
      renderHeader({ onBack: () => undefined, workspace: null, sessionTitle: null, titlePending: true })
      expect(screen.getByRole('status', { name: "Loading the session's title" })).toBeTruthy()
      expect(screen.queryByText('Choose a workspace')).toBeNull()
      expect(screen.queryByText('Untitled session')).toBeNull()
    })

    it('gives a draft the title alone: its workspace is on the chip below, not repeated in the bar', () => {
      const { container } = renderHeader({ onBack: () => undefined, sessionId: null, sessionTitle: null })
      const title = container.querySelector('[data-phone-nav-title]')!
      expect(title).toHaveTextContent('New session')
      expect(title).not.toHaveTextContent('Workspace A')
      // A saved session keeps its workspace line.
      cleanup()
      const saved = renderHeader({ onBack: () => undefined })
      expect(saved.container.querySelector('[data-phone-nav-title]')).toHaveTextContent('Workspace A')
    })

    it('trades the sidebar toggle for ‹ Sessions, which goes back', async () => {
      const onBack = mock(() => {})
      const onSidebarToggle = mock(() => {})
      renderHeader({ onBack, onSidebarToggle })
      expect(screen.queryByRole('button', { name: 'Toggle sidebar' })).toBeNull()
      const back = screen.getByRole('button', { name: 'Back to Sessions' })
      expect(back.textContent).toBe('')
      await userEvent.setup().click(back)
      expect(onBack).toHaveBeenCalledTimes(1)
      expect(onSidebarToggle).not.toHaveBeenCalled()
    })

    it('left-aligns the title (a tap opens Session info) and its workspace, then Review panel', () => {
      const { container } = renderHeader({ onBack: () => undefined })
      const title = container.querySelector('[data-phone-nav-title]')!
      expect(title).toHaveTextContent('Fix updater restart')
      expect(title).toHaveTextContent('Workspace A')
      expect(title.className).toContain('text-left')
      expect(title.className).not.toContain('text-center')
      const names = Array.from(container.querySelectorAll<HTMLElement>('header button')).map((el) => el.getAttribute('aria-label'))
      expect(names).toEqual(['Back to Sessions', 'Session info', 'Canvas'])
    })

    it('draws the tappable title as the bar title, not as a 40px muted button', () => {
      renderHeader({ onBack: () => undefined })
      const trigger = screen.getByRole('button', { name: 'Session info' })
      // The phone button floor would stand the title over its workspace line.
      expect(trigger.className).toContain('min-h-0!')
      // ``cn`` does not merge: the bar's type has to win over the ghost's.
      expect(trigger.className).toContain('font-semibold!')
      expect(trigger.className).toContain('text-(--color-text)!')
    })

    it('draws every bar button with a shared primitive: ‹ is a phone bar button, the rest Button', () => {
      const { container } = renderHeader({ onBack: () => undefined })
      for (const button of container.querySelectorAll<HTMLElement>('header button')) {
        if (button.hasAttribute('data-phone-back')) expect(button.hasAttribute('data-phone-bar-button')).toBe(true)
        else expect(button.dataset.slot).toBe('button')
      }
    })

    it('opens the Review panel in one tap, and the session info (with the branch) from the title', async () => {
      const onWorkspaceFiles = mock(() => {})
      renderHeader({ onBack: () => undefined, onWorkspaceFiles })
      const user = userEvent.setup()
      await user.click(screen.getByRole('button', { name: 'Canvas' }))
      expect(onWorkspaceFiles).toHaveBeenCalledTimes(1)

      await user.click(screen.getByRole('button', { name: 'Session info' }))
      const info = document.querySelector('[data-session-info]')!
      expect(info).toHaveTextContent('Fix updater restart')
      expect(info).toHaveTextContent('Workspace A')
      expect(info.querySelector('[data-session-branch]')).toHaveTextContent('feat/phone-bar')
    })

  })
})

describe('AgentChatHeader: uncommitted changes', () => {
  const changes = (n: number) => ({
    workspace: '/Users/name/Workspace A',
    is_git_repo: true,
    files: Array.from({ length: n }, (_, i) => ({ path: `f${i}.ts`, status: 'M', additions: 1, deletions: 0 })),
    total: n,
    truncated: false,
  })
  function renderWithChanges(n: number, overrides: Partial<ComponentProps<typeof AgentChatHeader>> = {}) {
    const props = headerProps(overrides)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    client.setQueryData(queryKeys.coding.status(props.workspace ?? ''), { is_git_repo: true, branch: 'main' })
    client.setQueryData(queryKeys.coding.changes(props.workspace ?? ''), changes(n))
    return render(<AgentChatHeader {...props} />, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> })
  }

  it('counts them on the canvas button while the canvas is hidden, and not in the title line', () => {
    const { container } = renderWithChanges(3)
    const canvas = screen.getByRole('button', { name: 'Canvas' })
    expect(canvas).toHaveAttribute('aria-description', '3 changed files')
    expect(container.querySelector('[data-canvas-change-count]')).toHaveTextContent('3')
    expect(container.querySelector('[data-header-crumb]')).not.toHaveTextContent('changed')
  })

  it('drops the count from the button while the canvas shows, and with nothing changed', () => {
    const open = renderWithChanges(3, { workspacePanel: 'changed' })
    expect(open.container.querySelector('[data-canvas-change-count]')).toBeNull()
    open.unmount()
    const clean = renderWithChanges(0)
    expect(clean.container.querySelector('[data-canvas-change-count]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Canvas' })).not.toHaveAttribute('aria-description')
  })

  it('counts them on the phone bar too', () => {
    const { container } = renderWithChanges(2, { isMobile: true })
    expect(container.querySelector('[data-header-cluster="end"] button')).toHaveTextContent('2')
  })
})
