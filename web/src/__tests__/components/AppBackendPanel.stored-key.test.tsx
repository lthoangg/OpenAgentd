/**
 * The edit form when the shell's credential store refuses the read: a
 * failure to read the saved key is not "no key". The form says plainly that
 * the saved key could not be read, and saving with the empty field never
 * writes or clears the stored key.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom'

import { AppBackendPanel } from '@/components/AppBackendPanel'
import { queryClient } from '@/lib/query-client'
import { queryKeys } from '@/queries/keys'

const originalFetch = globalThis.fetch
const originalWindowFetch = window.fetch
const invokeCalls: Array<{ command: string; args: unknown }> = []
/** When true, the shell's credential store refuses the read. */
let keyReadFails = true

const statusPayload = {
  base_url: 'http://127.0.0.1:5999',
  mode: 'external',
  sidecar_running: false,
  external: true,
  supports_bundled: false,
  servers: [{ base_url: 'http://127.0.0.1:4082', name: 'Local CLI' }],
  computer_names: {},
}

const invokeMock = mock(async (...args: unknown[]) => {
  const command = String(args[0])
  invokeCalls.push({ command, args: args[1] })
  if (command === 'app_backend_status') return statusPayload
  if (command === 'app_save_backend_server') return statusPayload
  if (command === 'app_server_watch_states') return {}
  if (command === 'secure_get_access_key') {
    if (keyReadFails) throw new Error('credential store unavailable')
    return 'stored-key'
  }
  if (command === 'secure_set_access_key' || command === 'secure_delete_access_key') return null
  throw new Error(`unexpected command: ${command}`)
})
mock.module('@tauri-apps/api/core', () => ({ invoke: invokeMock }))

const keyWrites = () => invokeCalls.some((call) => call.command === 'secure_set_access_key' || call.command === 'secure_delete_access_key')

/** Edit, from the row's ⋯ → Details → Edit, the way the panel opens it. */
async function openEditForm(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(await screen.findByRole('button', { name: `More actions for ${label}` }))
  await user.click(await screen.findByRole('menuitem', { name: 'Details' }))
  const details = await screen.findByRole('dialog', { name: label })
  await user.click(within(details).getByRole('button', { name: 'Edit' }))
  return screen.findByRole('group', { name: `Edit ${label}` })
}

beforeEach(() => {
  invokeCalls.length = 0
  invokeMock.mockClear()
  keyReadFails = true
  window.__OAD_API_BASE_URL__ = 'http://127.0.0.1:5999'
  // The shell is present: keys are read from its credential store.
  ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}
  const fetchMock = mock(() => Promise.resolve(new Response(null, { status: 204 })))
  globalThis.fetch = fetchMock as typeof fetch
  window.fetch = fetchMock as typeof window.fetch
})
afterEach(() => {
  cleanup()
  queryClient.removeQueries({ queryKey: queryKeys.backendStatus() })
  queryClient.removeQueries({ queryKey: queryKeys.health() })
  window.localStorage.clear()
  delete window.__OAD_TOKEN__
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
  delete window.__OAD_API_BASE_URL__
  globalThis.fetch = originalFetch
  window.fetch = originalWindowFetch
})

describe('Edit form when the saved key could not be read', () => {
  it('says plainly that the saved key could not be read', async () => {
    const user = userEvent.setup()
    render(<AppBackendPanel active />)
    const form = await openEditForm(user, 'Local CLI')
    expect(await within(form).findByText(/couldn't read the saved access key/i)).toBeInTheDocument()
    expect(within(form).getByLabelText('Access key')).toHaveValue('')
  })

  it('keeps the saved key when Save runs with the unread, empty field', async () => {
    const user = userEvent.setup()
    render(<AppBackendPanel active />)
    const form = await openEditForm(user, 'Local CLI')
    await user.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Edit Local CLI' })).toBeNull())
    expect(invokeCalls.some((call) => call.command === 'app_save_backend_server')).toBe(true)
    expect(keyWrites()).toBe(false)
  })

  it('stops a moved save with a plain message and writes no key', async () => {
    const user = userEvent.setup()
    render(<AppBackendPanel active />)
    const form = await openEditForm(user, 'Local CLI')
    const address = within(form).getByLabelText('Address')
    await user.clear(address)
    await user.type(address, 'http://127.0.0.2:4082')
    await user.click(within(form).getByRole('button', { name: 'Save' }))
    const alert = await within(form).findByRole('alert')
    expect(alert).toHaveTextContent(/couldn't read the saved access key/i)
    expect(screen.getByRole('group', { name: 'Edit Local CLI' })).toBeInTheDocument()
    expect(keyWrites()).toBe(false)
    expect(invokeCalls.some((call) => call.command === 'app_save_backend_server')).toBe(false)
  })
})
