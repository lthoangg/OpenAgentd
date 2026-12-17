import { useLayoutStore } from '@/stores/useLayoutStore'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { act, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanupSidebarHarness, fx, renderSidebarWithProps, resetSidebarHarness } from './harness'

describe('Sidebar frame width and resize', () => {
  beforeEach(resetSidebarHarness)
  afterEach(cleanupSidebarHarness)

  it('slides its width shut at fast and open at base on desktop, the rows riding the edge', async () => {
    const { Sidebar } = await import('@/components/Sidebar')
    const queryClient = new QueryClient()
    const tree = (collapsed: boolean) => (
      <QueryClientProvider client={queryClient}>
        <Sidebar desktopCollapsed={collapsed} />
      </QueryClientProvider>
    )
    let view: ReturnType<typeof render> | undefined
    await act(async () => { view = render(tree(false)) })
    const sidebar = view!.container.querySelector('aside') as HTMLElement
    const region = sidebar.querySelector('[data-sidebar-panel]') as HTMLElement
    // At rest nothing tweens, so a window resize moves the edge at once.
    expect(sidebar.style.transition).toBe('')
    expect(region.style.width).toBe('')
    const open = sidebar.style.width

    expect(region.getAttribute('data-stage-slide')).toBe('in')

    await act(async () => { view!.rerender(tree(true)) })
    // The column slides its width, and the gap it holds, to 0: the chat
    // follows the edge rather than jumping once the sidebar has gone.
    expect(region.getAttribute('data-stage-slide')).toBe('out')
    expect(sidebar.style.width).toBe('0px')
    expect(sidebar.style.transition).toBe('width var(--motion-fast) var(--ease-in-out), padding var(--motion-fast) var(--ease-in-out)')
    expect(sidebar.className.split(' ')).not.toContain('pr-(--spacing-stage-gap)')
    // The rows keep the open width (the column less the stage gap it held),
    // held to the moving edge, so they slide rather than rewrap.
    expect(region.style.width).toBe(`${parseInt(open, 10) - 8}px`)

    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)) })
    expect(sidebar.style.width).toBe('0px')
    expect(sidebar.style.transition).toBe('')

    // Shown again: the width slides back at base.
    await act(async () => { view!.rerender(tree(false)) })
    expect(sidebar.style.width).toBe(open)
    expect(sidebar.style.transition).toBe('width var(--motion-base) var(--ease-sheet), padding var(--motion-base) var(--ease-sheet)')
    expect(sidebar.className.split(' ')).toContain('pr-(--spacing-stage-gap)')
    expect(region.getAttribute('data-stage-slide')).toBe('in')
  })

  it('re-clamps the resize bounds when the window shrinks, not only on the next unrelated render', async () => {
    const originalWidth = window.innerWidth
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1600 })
      await renderSidebarWithProps({ desktopCollapsed: false, dockOpen: true })
      const separator = screen.getByRole('separator', { name: 'Resize sidebar' })
      // The column's numbers carry the 8px stage gap it holds.
      expect(separator.getAttribute('aria-valuemax')).toBe('368')

      // 1250 less the stage edges (16), the gaps (8 + 8), the chat (520) and
      // the open canvas (360) leaves 338px for the sidebar.
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1250 })
      act(() => {
        window.dispatchEvent(new Event('resize'))
      })
      expect(separator.getAttribute('aria-valuemax')).toBe('346')
      expect(separator.getAttribute('aria-valuenow')).toBe(String(Math.min(useLayoutStore.getState().sidebarWidth, 338) + 8))

      // 1100 leaves less than the minimum: 220px.
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1100 })
      act(() => {
        window.dispatchEvent(new Event('resize'))
      })
      expect(separator.getAttribute('aria-valuemax')).toBe('228')
      expect(separator.getAttribute('aria-valuenow')).toBe('228')
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
    }
  })

  it('keeps the mobile drawer visible after a desktop-collapsed coding sidebar crosses the breakpoint', async () => {
    fx.isMobile = true

    const view = await renderSidebarWithProps({
      desktopCollapsed: true,
      mobileOpen: true,
      workspace: '/repo/project',
    })
    const drawer = view.container.querySelector('aside')

    expect(drawer).toBeTruthy()
    expect(JSON.parse(drawer?.getAttribute('data-animate') ?? '{}')).toEqual({
      width: 'min(272px, calc(100vw - 2rem))',
    })
    // Open: the drawer sits at its place (no translate), the scrim fully shown.
    expect(drawer?.getAttribute('data-edge-drawer')).toBe('sidebar')
    expect(drawer?.style.translate).toBe('')
    expect(view.container.querySelector<HTMLElement>('[data-edge-drawer-scrim="sidebar"]')?.style.opacity).toBe('1')
  })
})
