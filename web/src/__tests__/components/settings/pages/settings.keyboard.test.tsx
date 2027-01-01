/**
 * Settings → Keyboard shortcuts: the recorder focuses itself and says what
 * it waits for, a change is made to the keymap the server holds at that
 * moment, copy and paste keys are refused, and nothing can be changed when
 * the keymap did not load.
 */
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'

import type { UserKeybinding } from '@/api/client'
import { getPlatform } from '@/hooks/use-platform'
import { isPrimaryModifierOS } from '@/lib/keyboard-shortcut'
import { queryKeys } from '@/queries/keys'
import { renderWithQuery, testQueryClient } from '../../../helpers/settings/query'

const { KeyboardSettingsPage } = await import('@/components/settings/pages/settings.keyboard')

const REAL_FETCH = globalThis.fetch
let held: UserKeybinding[] = []
let puts: UserKeybinding[][] = []
let failGet = false

beforeEach(() => {
  held = []
  puts = []
  failGet = false
  globalThis.fetch = mock((...args: unknown[]) => {
    const url = String(args[0])
    const init = args[1] as RequestInit | undefined
    if (url.includes('/health')) return Promise.resolve(Response.json({ status: 'ok', version: '4.1.0', capabilities: ['api.keybindings'] }))
    if (url.includes('/plugins/contributions')) return Promise.resolve(Response.json({ api: 2, plugins: [] }))
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as { bindings: UserKeybinding[] }
      puts.push(body.bindings)
      held = body.bindings
    } else if (failGet) {
      return Promise.resolve(Response.json({ detail: 'keybindings.json is newer than this app' }, { status: 500 }))
    }
    return Promise.resolve(Response.json({ schema_version: 1, bindings: held }))
  }) as unknown as typeof fetch
})

afterEach(() => {
  cleanup()
  globalThis.fetch = REAL_FETCH
})

function renderPage() {
  const client = testQueryClient()
  client.setQueryData(queryKeys.health(), { status: 'ok', version: '4.1.0', capabilities: ['api.keybindings'] })
  return renderWithQuery(<KeyboardSettingsPage />, client)
}

const mod = isPrimaryModifierOS(getPlatform().os) ? { metaKey: true } : { ctrlKey: true }

async function startRecording() {
  const [button] = await screen.findAllByRole('button', { name: /^Change the shortcut for / })
  const name = button!.getAttribute('aria-label')!.replace(/^Change the shortcut for (.*), now .*$/, '$1')
  fireEvent.click(button!)
  return { button: button!, name }
}

describe('KeyboardSettingsPage', () => {
  it('focuses the recorder, and saves the key on top of what the server holds now', async () => {
    renderPage()
    const { button, name } = await startRecording()
    // WebKit does not focus a clicked button: the recorder does it.
    expect(document.activeElement).toBe(button)
    expect(screen.getByRole('status')).toHaveTextContent(`Press the new keys for ${name}. Escape cancels.`)
    // Another device changed a key after this page loaded.
    held = [{ command: 'app.newTab', key: 'Mod+Alt+N' }]
    fireEvent.keyDown(button, { key: 'y', code: 'KeyY', shiftKey: true, ...mod })
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0]![0]).toEqual({ command: 'app.newTab', key: 'Mod+Alt+N' })
    expect(puts[0]![1]).toMatchObject({ key: 'Mod+Shift+Y' })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(`${name}:`))
  })

  it('refuses a copy or paste key, and a key without ⌘/Ctrl, and says why', async () => {
    renderPage()
    const { button } = await startRecording()
    fireEvent.keyDown(button, { key: 'v', code: 'KeyV', ...mod })
    expect(screen.getByRole('status')).toHaveTextContent('That key is kept for copy, paste, undo and quit.')
    fireEvent.keyDown(button, { key: 'g', code: 'KeyG' })
    expect(screen.getByRole('status')).toHaveTextContent('with the key, so the shortcut never fires while you type.')
    fireEvent.keyDown(button, { key: 'Escape', code: 'Escape' })
    expect(button.getAttribute('aria-label')).toMatch(/^Change the shortcut for /)
    expect(puts).toEqual([])
  })

  it('shows the key on its own button, and Remove only while it listens', async () => {
    renderPage()
    const [first] = await screen.findAllByRole('button', { name: /^Change the shortcut for / })
    expect(first!.getAttribute('aria-label')).toBe(`Change the shortcut for Command palette, now ${first!.textContent}`)
    expect(screen.queryByText('Default')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Remove the shortcut/ })).toBeNull()

    const { button, name } = await startRecording()
    const remove = screen.getByRole('button', { name: `Remove the shortcut for ${name}` })
    // Moving to Remove keeps the recorder: it is still that row's.
    fireEvent.blur(button, { relatedTarget: remove })
    fireEvent.click(remove)
    await waitFor(() => expect(puts).toEqual([[{ command: 'app.commandPalette', key: null }]]))
    expect(await screen.findByRole('button', { name: `Reset ${name}` })).toBeTruthy()
    expect(screen.getByRole('button', { name: `Change the shortcut for ${name}, now none` })).toBe(document.activeElement as HTMLElement)
  })

  it('changes nothing when the keymap did not load', async () => {
    failGet = true
    renderPage()
    expect(await screen.findByText("Couldn't load these settings.")).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Change the shortcut for / })).toBeNull()
  })

  it('does not call the server old before it has answered', async () => {
    let answer: (response: Response) => void = () => {}
    const served = globalThis.fetch
    globalThis.fetch = mock((...args: unknown[]) => String(args[0]).includes('/health')
      ? new Promise<Response>((resolve) => { answer = resolve })
      : (served as unknown as (...a: unknown[]) => Promise<Response>)(...args)) as unknown as typeof fetch
    renderWithQuery(<KeyboardSettingsPage />, testQueryClient())
    expect(screen.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeTruthy()
    expect(screen.queryByText(/older than custom shortcuts/)).toBeNull()

    answer(Response.json({ status: 'ok', version: '2.0.0', capabilities: [] }))
    expect(await screen.findByText(/older than custom shortcuts/)).toBeTruthy()
  })
})
