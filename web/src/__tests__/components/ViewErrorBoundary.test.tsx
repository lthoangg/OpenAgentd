/**
 * A crash in the chat column or the Review panel shows a recovery panel in
 * their place; the sidebar beside it keeps working, Try again renders the
 * view afresh, and another session clears it. The router's error page covers
 * a crash anywhere else in a route, in the app's own words and buttons.
 */
import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { QuietErrorBoundary, ViewErrorBoundary } from '@/components/ViewErrorBoundary'
import { RouteErrorPage } from '@/components/RouteErrorPage'

afterEach(cleanup)

let crash = true
function Transcript() {
  if (crash) throw new Error('Cannot read properties of undefined (reading "blocks")')
  return <p>transcript</p>
}

function Shell({ session }: { session: string }) {
  return (
    <>
      <nav>sidebar</nav>
      <ViewErrorBoundary resetKey={session}><Transcript /></ViewErrorBoundary>
    </>
  )
}

describe('ViewErrorBoundary', () => {
  it('shows the error in place of the view and keeps the sidebar', () => {
    const quiet = spyOn(console, 'error').mockImplementation(() => {})
    crash = true
    render(<Shell session="s1" />)

    expect(screen.getByRole('alert').textContent).toContain("Couldn't show this view")
    // The raw message waits under Details, for a report.
    fireEvent.click(screen.getByRole('button', { name: 'Details of the error from this view' }))
    expect(screen.getByText('Cannot read properties of undefined (reading "blocks")')).toBeTruthy()
    expect(screen.getByText('sidebar')).toBeTruthy()
    quiet.mockRestore()
  })

  it('renders the view afresh on Retry', () => {
    const quiet = spyOn(console, 'error').mockImplementation(() => {})
    crash = true
    render(<Shell session="s1" />)
    crash = false

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(screen.getByText('transcript')).toBeTruthy()
    quiet.mockRestore()
  })

  it('clears when another session opens', () => {
    const quiet = spyOn(console, 'error').mockImplementation(() => {})
    crash = true
    const { rerender } = render(<Shell session="s1" />)
    crash = false

    rerender(<Shell session="s2" />)

    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('transcript')).toBeTruthy()
    quiet.mockRestore()
  })

  it('wraps the session column and the Review panel, reset by the session', () => {
    const view = readFileSync(fileURLToPath(new URL('../../components/AgentChatView/index.tsx', import.meta.url)), 'utf8')
    expect(view).toMatch(/<ViewErrorBoundary resetKey=\{sessionIdState\}>/)
    // The sidebar's boundary resets with the session too: a sidebar that
    // failed renders afresh when another session opens.
    expect(view).toMatch(/<ViewErrorBoundary resetKey=\{sessionIdState\}><Sidebar/)
  })

  it('an overlay error names what failed, offers Close beside Retry, and Escape closes it', async () => {
    const quiet = spyOn(console, 'error').mockImplementation(() => {})
    crash = true
    let closed = 0
    render(
      <ViewErrorBoundary
        title="Couldn't show Settings"
        description="Your sessions are still running."
        onClose={() => { closed += 1 }}
      >
        <Transcript />
      </ViewErrorBoundary>,
    )

    // The card loads when the overlay fails, not before.
    await screen.findByText("Couldn't show Settings")
    expect(screen.getByRole('alert').textContent).toContain('Your sessions are still running.')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(closed).toBe(1)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(closed).toBe(2)
    // Retry is there too, and renders the overlay afresh.
    crash = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(closed).toBe(2)
    expect(screen.getByText('transcript')).toBeTruthy()
    quiet.mockRestore()
  })

  it('a quiet boundary renders nothing for a failed background part', () => {
    const quiet = spyOn(console, 'error').mockImplementation(() => {})
    crash = true
    render(<QuietErrorBoundary><Transcript /></QuietErrorBoundary>)

    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.body.textContent).toBe('')
    quiet.mockRestore()
  })

  it('keeps a failure in each root surface, notice and background part out of the whole app', () => {
    const root = readFileSync(fileURLToPath(new URL('../../routes/__root.tsx', import.meta.url)), 'utf8')
    // Overlays: each sits in the contained card (Close, Escape, Retry), and
    // closing it clears the error so reopening tries again.
    expect(root).toMatch(/<ViewErrorBoundary resetKey=\{open\} title=\{title\} description=[^>]*onClose=\{close\}>/)
    for (const [name, title] of [
      ['SettingsModal', "Couldn't show Settings"],
      ['TelemetryOverlay', "Couldn't show Usage"],
      ['KeyboardShortcutsSheet', "Couldn't show shortcuts"],
    ]) {
      expect(root).toMatch(new RegExp(`<OverlaySurface[^>]*title="${title}">[\\s\\S]*?<${name} />`))
    }
    // Background parts and notices: nothing on screen when they fail.
    for (const name of ['KeymapSync', 'ComputerNameSync', 'CustomThemeRefresh', 'FloatingNotices', 'AiDataConsent', 'PluginNotice']) {
      expect(root).toMatch(new RegExp(`<QuietErrorBoundary>(?:(?!</QuietErrorBoundary>)[\\s\\S])*<${name}[ />]`))
    }
    // The watch for new devices draws in the notices column: its own boundary keeps the others.
    const notices = readFileSync(fileURLToPath(new URL('../../components/FloatingNotices.tsx', import.meta.url)), 'utf8')
    expect(notices).toMatch(/<QuietErrorBoundary>\s*<DesktopApprovalWatcher \/>/)
    // The palette's boundary sits at its caller.
    const panels = readFileSync(fileURLToPath(new URL('../../components/AgentChatView/AgentChatPanels.tsx', import.meta.url)), 'utf8')
    expect(panels).toMatch(/<ViewErrorBoundary[^>]*onClose=\{quickOpenOpen \? onCloseQuickOpen : onClosePalette\}/)
  })
})

describe('RouteErrorPage', () => {
  it('names the error and tries the route again', () => {
    const reset = mock(() => {})
    render(<RouteErrorPage error={new Error('boom')} reset={reset} />)

    expect(screen.getByRole('alert').textContent).toContain('Something went wrong')
    fireEvent.click(screen.getByRole('button', { name: 'Details of the error from this screen' }))
    expect(screen.getByText('boom')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(reset).toHaveBeenCalledTimes(1)
  })

  it('says so when the clipboard refuses the error details', async () => {
    for (const clipboard of [{ writeText: () => Promise.reject(new Error('denied')) }, undefined]) {
      Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true })
      const { unmount } = render(<RouteErrorPage error={new Error('boom')} reset={() => {}} />)
      fireEvent.click(screen.getByRole('button', { name: 'Copy details' }))
      await waitFor(() => expect(screen.getByRole('button', { name: "Couldn't copy" })).toBeTruthy())
      unmount()
    }
  })

  it('is the router’s page for an error in any route', async () => {
    const { router } = await import('@/router')
    expect(router.options.defaultErrorComponent).toBe(RouteErrorPage)
  })
})
