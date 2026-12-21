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
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { renderWithQuery, testQueryClient } from '../../../helpers/settings/query'

const { KeyboardSettingsPage } = await import('@/components/settings/pages/settings.keyboard')

const REAL_FETCH = globalThis.fetch
const REAL_MATCH_MEDIA = window.matchMedia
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
  window.matchMedia = REAL_MATCH_MEDIA
  useDisplayPrefsStore.setState({ vimMode: false, vimLeader: ' ' })
})

function renderPage() {
  const client = testQueryClient()
  client.setQueryData(queryKeys.health(), { status: 'ok', version: '4.1.0', capabilities: ['api.keybindings'] })
  return renderWithQuery(<KeyboardSettingsPage />, client)
}

const mod = isPrimaryModifierOS(getPlatform().os) ? { metaKey: true } : { ctrlKey: true }

async function startRecording() {
  const [button] = await screen.findAllByRole('button', { name: /^Change the shortcut for / })
  const name = button!.getAttribute('aria-label')!.replace('Change the shortcut for ', '')
  fireEvent.click(button!)
  return { button: button!, name }
}

describe('KeyboardSettingsPage', () => {
  it('focuses the recorder, and saves the key on top of what the server holds now', async () => {
    renderPage()
    const { button, name } = await startRecording()
    // WebKit does not focus a clicked button: the recorder does it.
    expect(document.activeElement).toBe(button)
    expect(screen.getByRole('status')).toHaveTextContent(`Press the new keys for ${name}, or Escape to cancel.`)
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
    expect(button).toHaveTextContent('Change')
    expect(puts).toEqual([])
  })

  it('changes nothing when the keymap did not load', async () => {
    failGet = true
    renderPage()
    expect(await screen.findByText("Couldn't load these settings.")).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Change the shortcut for / })).toBeNull()
  })

  it('offers the Vim mode switch on this device, only with a fine pointer', async () => {
    window.matchMedia = ((query: string) => ({ matches: query === '(pointer: fine)', media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
    renderPage()
    const toggle = await screen.findByRole('switch', { name: 'Vim keybindings' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(toggle)
    expect(useDisplayPrefsStore.getState().vimMode).toBe(true)
    expect(JSON.parse(localStorage.getItem('oa.display.v1') ?? '{}').state.vimMode).toBe(true)
  })

  it('offers the leader key beside the Vim switch and records one key with the recorder', async () => {
    window.matchMedia = ((query: string) => ({ matches: query === '(pointer: fine)', media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
    renderPage()
    const leader = () => screen.queryByRole('button', { name: /leader key/i })
    expect(leader()).toBeNull()
    const toggle = await screen.findByRole('switch', { name: 'Vim keybindings' })
    fireEvent.click(toggle)
    expect(screen.getByText('Leader key')).toBeInTheDocument()
    expect(screen.getByText('Space')).toBeInTheDocument()
    const button = screen.getByRole('button', { name: 'Change the leader key' })
    fireEvent.click(button)
    expect(document.activeElement).toBe(button)
    expect(screen.getByRole('status')).toHaveTextContent('Press the new key for the leader, or Escape to cancel.')
    // A key the mode already uses is refused and the recorder keeps listening.
    fireEvent.keyDown(button, { key: 'j', code: 'KeyJ' })
    expect(useDisplayPrefsStore.getState().vimLeader).toBe(' ')
    expect(screen.getByRole('status')).toHaveTextContent('already used')
    fireEvent.keyDown(button, { key: ',', code: 'Comma' })
    expect(useDisplayPrefsStore.getState().vimLeader).toBe(',')
    expect(JSON.parse(localStorage.getItem('oa.display.v1') ?? '{}').state.vimLeader).toBe(',')
    expect(screen.getByRole('status')).toHaveTextContent('Leader key: ,')
    expect(button).toHaveTextContent('Change')
    // Escape cancels a recording without changing the leader.
    fireEvent.click(button)
    fireEvent.keyDown(button, { key: 'Escape', code: 'Escape' })
    expect(useDisplayPrefsStore.getState().vimLeader).toBe(',')
    expect(button).toHaveTextContent('Change')
  })

  it('shows no Vim mode switch on a touch screen', async () => {
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
    renderPage()
    await screen.findAllByRole('button', { name: /^Change the shortcut for / })
    expect(screen.queryByRole('switch', { name: 'Vim keybindings' })).toBeNull()
    expect(screen.queryByRole('button', { name: /leader key/i })).toBeNull()
  })
})
