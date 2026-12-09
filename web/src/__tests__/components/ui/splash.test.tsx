import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'

import { Splash } from '@/components/ui/splash'

afterEach(cleanup)

describe('Splash', () => {
  // App.tsx's start screen was a status region with another status region
  // inside it, and its Retry and Copy buttons were read as part of it.
  it('announces its words once, in one live region, and never its buttons', () => {
    render(<Splash label="Loading OpenAgentd" message="Starting OpenAgentd…" actions={<button type="button">Retry</button>} />)
    const status = screen.getByRole('status', { name: 'Loading OpenAgentd' })
    expect(status.textContent).toBe('Starting OpenAgentd…')
    expect(status.querySelectorAll('[role="status"], [role="alert"], [aria-live]').length).toBe(0)
    expect(status.contains(screen.getByRole('button', { name: 'Retry' }))).toBe(false)
  })

  it('is an alert with a heading for a failure', () => {
    render(<Splash tone="alert" title="Something went wrong" message="The app hit an unexpected error." />)
    const alert = screen.getByRole('alert')
    expect(alert.querySelector('h1')?.textContent).toBe('Something went wrong')
  })
})

describe('NotFound', () => {
  it('says the page is not found and goes to the chats, in words', async () => {
    const { NotFound } = await import('@/routes/__root')
    const router = createRouter({ routeTree: createRootRoute({ component: NotFound }), history: createMemoryHistory({ initialEntries: ['/nope'] }) })
    render(<RouterProvider router={router} />)
    expect((await screen.findByRole('alert')).textContent).toContain('Page not found')
    const link = screen.getByRole('link', { name: 'Go to sessions' })
    expect(link.querySelector('svg')).toBeNull()
    expect(screen.queryByText('404')).toBeNull()
  })
})
