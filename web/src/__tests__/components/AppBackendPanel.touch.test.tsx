/**
 * Touch Servers rows: a tap on the name opens the row, one button per row, Edit and Remove in the row's
 * action sheet, opened by ⋯ or a long press (with one medium haptic).
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom'

const haptics: string[] = []
const calls: string[] = []
/** Holds the shell's status read until a test lets it through. */
let holdStatus: Promise<void> | null = null
const realHaptics = await import('@/lib/haptics')
mock.module('@/lib/haptics', () => ({ ...realHaptics, mediumHapticFeedback: () => { haptics.push('medium') } }))
mock.module('@/hooks/use-touch-first', () => ({ useTouchFirst: () => true }))
let scanned = 'openagentd://connect?url=http%3A%2F%2F10.0.0.2%3A4082&key=k'
mock.module('@/lib/qr-scan', () => ({
  canScanQr: () => true,
  scanQrCode: async () => ({ kind: 'scanned', text: scanned }),
  cancelQrScan: async () => {},
}))

const status = {
  base_url: 'http://127.0.0.1:5999',
  mode: 'external',
  sidecar_running: false,
  external: true,
  supports_bundled: false,
  servers: [{ base_url: 'http://127.0.0.1:4082', name: 'Local CLI' }],
}
mock.module('@tauri-apps/api/core', () => ({
  invoke: async (command: string) => {
    calls.push(command)
    if (command === 'app_backend_status') {
      await holdStatus
      return status
    }
    if (command === 'app_server_watch_states') return {}
    return null
  },
}))

import { AppBackendPanel } from '@/components/AppBackendPanel'

const originalFetch = globalThis.fetch
beforeEach(() => {
  haptics.length = 0
  calls.length = 0
  window.__OAD_API_BASE_URL__ = 'http://127.0.0.1:5999'
  globalThis.fetch = ((input: RequestInfo | URL) => { calls.push(String(input)); return Promise.resolve(new Response(null, { status: 503 })) }) as typeof fetch
})
afterEach(() => {
  cleanup()
  holdStatus = null
  globalThis.fetch = originalFetch
  delete window.__OAD_API_BASE_URL__
})

describe('Servers rows on touch', () => {
  it('holds the list with row-shaped placeholders until the shell answers, then lands it in one go', async () => {
    render(<AppBackendPanel active />)
    expect(document.querySelector('[data-server-row]')).toBeNull()
    expect(screen.queryByText('Built-in server')).toBeNull()
    expect(screen.getByRole('status', { name: 'Loading computers' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'More actions for Local CLI' })).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: 'Loading computers' })).toBeNull()
  })

  it('draws no placeholders while its screen is hidden: they would pulse for as long as a chat is open', () => {
    render(<AppBackendPanel active={false} />)
    expect(screen.queryByRole('status', { name: 'Loading computers' })).toBeNull()
  })

  it('shows the placeholders, and takes no scan, until the first read lands', async () => {
    let release = () => {}
    holdStatus = new Promise<void>((resolve) => { release = resolve })
    render(<AppBackendPanel active />)
    expect(screen.getByRole('status', { name: 'Loading computers' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Scan QR code' })).toBeDisabled()
    expect(document.querySelector('[data-server-row]')).toBeNull()

    release()
    expect(await screen.findByRole('button', { name: 'More actions for Local CLI' })).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: 'Loading computers' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Scan QR code' })).toBeEnabled()
  })

  it('keeps one action on the row, Use: a tap opens it, Details, Edit and Remove are in the sheet', async () => {
    render(<AppBackendPanel active />)
    const more = await screen.findByRole('button', { name: 'More actions for Local CLI' })
    const row = more.closest('[data-server-row]') as HTMLElement
    expect(within(row).getByRole('button', { name: 'Use Local CLI' })).toBeTruthy()
    expect(within(row).queryByRole('button', { name: 'Edit Local CLI' })).toBeNull()
    expect(within(row).queryByRole('button', { name: 'Remove Local CLI…' })).toBeNull()

    fireEvent.click(more)
    const sheet = screen.getByRole('dialog', { name: 'Local CLI' })
    const labels = Array.from(sheet.querySelectorAll('button')).map((b) => b.textContent)
    expect(labels).toEqual(['Details', 'Edit', 'Remove…'])
    expect(within(sheet).getByRole('button', { name: 'Remove…' }).className).toContain('text-(--color-error)')
  })

  it('opens the same sheet on a long press, with one medium haptic', async () => {
    render(<AppBackendPanel active />)
    const more = await screen.findByRole('button', { name: 'More actions for Local CLI' })
    const row = more.closest('[data-server-row]') as HTMLElement
    const realSetTimeout = globalThis.setTimeout
    fireEvent.pointerDown(row, { pointerType: 'touch', clientX: 10, clientY: 10 })
    await act(async () => { await new Promise((resolve) => realSetTimeout(resolve, 600)) })
    expect(screen.getByRole('dialog', { name: 'Local CLI' })).toBeInTheDocument()
    expect(haptics).toEqual(['medium'])
  })

  it('a tap on the name uses the server', async () => {
    render(<AppBackendPanel active />)
    const open = await screen.findByRole('button', { name: 'Open Local CLI' })
    calls.length = 0
    fireEvent.click(open)
    await act(async () => { await Promise.resolve() })
    expect(calls.some((call) => call.includes('4082'))).toBe(true)
  })

  it('adds a computer in a form inside the list, not a sheet, with one large Connect', async () => {
    render(<AppBackendPanel active />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add by address' }))
    const form = document.querySelector<HTMLElement>('[data-server-form="add"]')!
    expect(within(form).getByLabelText('Address')).toBeInTheDocument()
    expect(form.closest('[data-bottom-sheet]')).toBeNull()
    expect(within(form).getAllByRole('button').map((button) => button.textContent)).toEqual(['Connect', 'Cancel'])
    expect(within(form).getByRole('button', { name: 'Connect' }).className).toContain('w-full')
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }))
    expect(document.querySelector('[data-server-form]')).toBeNull()
  })

  it('labels the keyboard’s Return key: Next between the fields, Go on the last', async () => {
    render(<AppBackendPanel active />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add by address' }))
    const form = document.querySelector<HTMLElement>('[data-server-form="add"]')!
    const hint = (label: string) => within(form).getByLabelText(label).getAttribute('enterkeyhint')
    expect([hint('Address'), hint('Access key'), hint('Name')]).toEqual(['next', 'next', 'go'])
  })

  it('moves to the next field on Return instead of connecting half a form', async () => {
    render(<AppBackendPanel active />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add by address' }))
    const form = document.querySelector<HTMLElement>('[data-server-form="add"]')!
    const address = within(form).getByLabelText('Address')
    fireEvent.change(address, { target: { value: 'http://10.0.0.9:4082' } })
    calls.length = 0

    const pressed = fireEvent.keyDown(address, { key: 'Enter' })
    expect(pressed).toBe(false)
    expect(document.activeElement).toBe(within(form).getByLabelText('Access key'))
    expect(calls.some((call) => call.includes('10.0.0.9'))).toBe(false)
  })

  it('fills its own add form from a scanned QR code, with no sheet or dialog', async () => {
    render(<AppBackendPanel active />)
    fireEvent.click(await screen.findByRole('button', { name: 'Scan QR code' }))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    const form = document.querySelector<HTMLElement>('[data-server-form="add"]')!
    expect(form).not.toBeNull()
    expect(within(form).getByLabelText('Address')).toHaveValue('http://10.0.0.2:4082')
    expect(document.querySelector('[data-bottom-sheet]')).toBeNull()
  })

  it('says so when the code is not a connect code', async () => {
    scanned = 'https://example.com'
    render(<AppBackendPanel active />)
    fireEvent.click(await screen.findByRole('button', { name: 'Scan QR code' }))
    expect(await screen.findByText(/not an OpenAgentd connect code/)).toBeInTheDocument()
    expect(document.querySelector('[data-server-form]')).toBeNull()
  })

  it('opens Edit under the row once its action sheet has slid away', async () => {
    render(<AppBackendPanel active />)
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Local CLI' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Local CLI' })).getByRole('button', { name: 'Edit' }))
    expect(document.querySelector('[data-server-form="edit"]')).toBeNull()
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)) })
    expect(document.querySelector('[data-server-form="edit"]')).not.toBeNull()
  })
})
