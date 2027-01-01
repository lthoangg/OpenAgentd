import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

let health: { isSuccess: boolean; isError: boolean; isPending: boolean } = { isSuccess: true, isError: false, isPending: false }
let external = false
mock.module('@/queries/useHealthQuery', () => ({
  useHealthQuery: () => health,
  useBackendStatusQuery: () => ({
    data: {
      mode: external ? 'external' : 'bundled',
      base_url: external ? 'http://192.168.1.20:8000' : 'http://127.0.0.1:4082',
      sidecar_running: true,
      external,
      supports_bundled: true,
      servers: [],
    },
  }),
}))
mock.module('@/components/AppBackendDialog', () => ({
  AppBackendDialog: ({ open }: { open: boolean }) => (open ? <div role="dialog" aria-label="Backend connection" /> : null),
}))

import { ConnectionBanner } from '@/components/ConnectionBanner'
import { useServerUpdateStore } from '@/stores/useServerUpdateStore'
import { useProblemStripStore } from '@/stores/useProblemStripStore'

beforeEach(() => {
  health = { isSuccess: true, isError: false, isPending: false }
  external = false
  useServerUpdateStore.setState({ updatePhase: { kind: 'idle' } })
})
afterEach(() => {
  cleanup()
  useProblemStripStore.setState({ problems: {} })
})

describe('ConnectionBanner', () => {
  it('says the server is updating, with no alarm or actions, while this app updates it', () => {
    health = { isSuccess: false, isError: true, isPending: false }
    useServerUpdateStore.setState({ updatePhase: { kind: 'updating', from: '3.50.0', target: '3.51.0' } })
    render(<ConnectionBanner />)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('Updating to v3.51.0')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('stays hidden while the backend answers', () => {
    render(<ConnectionBanner />)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('stays hidden during the first check and while retries are still running', () => {
    // A refetch that is still retrying keeps the last status, so a short
    // drop never reaches isError.
    health = { isSuccess: false, isError: false, isPending: true }
    render(<ConnectionBanner />)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it("says it can't reach OpenAgentd once the health check has failed, not that it stopped", () => {
    health = { isSuccess: false, isError: true, isPending: false }
    render(<ConnectionBanner />)
    expect(screen.getByRole('alert').textContent).toContain("Can't reach OpenAgentd. Trying again…")
  })

  // A phone is 390pt wide: the banner stays one line and never pushes the
  // transcript down by two (DESIGN.md → Phone system, Notices).
  it('keeps the message on one line', () => {
    health = { isSuccess: false, isError: true, isPending: false }
    render(<ConnectionBanner />)
    const message = screen.getByRole('alert').querySelector('p')
    expect(message?.className.split(' ')).toContain('truncate')
  })

  it("says it can't reach a remote computer that does not answer, in red", () => {
    health = { isSuccess: false, isError: true, isPending: false }
    external = true
    render(<ConnectionBanner />)
    expect(screen.getByRole('alert').textContent).toContain("Can't reach 192.168.1.20. Trying again…")
    expect(screen.getByRole('alert').getAttribute('data-problem-strip')).toBe('error')
  })

  it('opens the backend connection dialog from Switch computer', async () => {
    health = { isSuccess: false, isError: true, isPending: false }
    render(<ConnectionBanner />)
    fireEvent.click(screen.getByRole('button', { name: 'Switch computer' }))
    expect(await screen.findByRole('dialog', { name: 'Backend connection' })).toBeTruthy()
  })

  it('goes away when the backend answers again, keeping an open dialog', async () => {
    health = { isSuccess: false, isError: true, isPending: false }
    const { rerender } = render(<ConnectionBanner />)
    fireEvent.click(screen.getByRole('button', { name: 'Switch computer' }))
    await screen.findByRole('dialog', { name: 'Backend connection' })

    health = { isSuccess: true, isError: false, isPending: false }
    rerender(<ConnectionBanner />)

    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Backend connection' })).toBeTruthy()
  })

  // Step 6.6: the strip slides down at base and back up when fixed, on
  // transform and opacity only (index.css → data-stage-drop): it takes its
  // height in one step, so the chat moves once, never per frame.
  it('slides the strip down, and back up once the problem is fixed', () => {
    const { rerender, container } = render(<ConnectionBanner />)
    const drop = () => container.querySelector('[data-stage-drop]')
    expect(drop()).toBeNull()
    expect(container.querySelector('[data-slot="collapsible"]')).toBeNull()

    health = { isSuccess: false, isError: true, isPending: false }
    rerender(<ConnectionBanner />)
    expect(drop()?.getAttribute('data-stage-drop')).toBe('in')
    expect(drop()?.contains(screen.getByRole('alert'))).toBe(true)

    health = { isSuccess: true, isError: false, isPending: false }
    rerender(<ConnectionBanner />)
    // It keeps its words while it slides away, then leaves.
    expect(drop()?.getAttribute('data-stage-drop')).toBe('out')
    expect(drop()?.textContent).toContain("Can't reach OpenAgentd")
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows two problems as one strip, the worse first', () => {
    health = { isSuccess: false, isError: true, isPending: false }
    external = true
    useProblemStripStore.getState().publish('update', { severity: 'info', text: 'OpenAgentd 4.0 is ready', actions: [{ label: 'Restart to update', run: () => {} }] })
    render(<ConnectionBanner />)
    const strips = document.querySelectorAll('[data-problem-strip]')
    expect(strips).toHaveLength(1)
    expect(strips[0].getAttribute('data-problem-strip')).toBe('error')
    expect(strips[0].textContent).toContain("Can't reach 192.168.1.20. Trying again… OpenAgentd 4.0 is ready")
    expect(screen.queryByRole('button', { name: 'Restart to update' })).toBeNull()
  })

  it('shows a published problem alone while the connection is fine', () => {
    useProblemStripStore.getState().publish('update', { severity: 'info', text: 'OpenAgentd 4.0 is ready', actions: [{ label: 'Restart to update', run: () => {} }] })
    render(<ConnectionBanner />)
    expect(screen.getByRole('status').textContent).toContain('OpenAgentd 4.0 is ready')
    expect(screen.getByRole('button', { name: 'Restart to update' })).toBeTruthy()
  })

  it('shows no strip when all is well', () => {
    render(<ConnectionBanner />)
    expect(document.querySelector('[data-problem-strip]')).toBeNull()
  })
})
