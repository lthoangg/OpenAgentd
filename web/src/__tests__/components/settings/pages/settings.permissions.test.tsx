/**
 * Settings → Permissions: the preset in use, its rules, and each change
 * saved at once with the whole list.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'

import type { PermissionSettings } from '@/api/client'
import { renderWithQuery } from '../../../helpers/settings/query'

let phone = false
mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => phone }))

const { PermissionsSettingsPage } = await import('@/components/settings/pages/settings.permissions')
const { ruleFromForm, ruleText, EMPTY_RULE_FORM } = await import('@/components/settings/pages/permission-rules')

const REAL_FETCH = globalThis.fetch
let current: PermissionSettings
let puts: Record<string, unknown>[] = []

const restrictedDefaults = [
  { tool: 'shell', action: 'deny' },
  { tool: 'patch', deletes: true, action: 'ask' },
  { tool: 'web_fetch', action: 'ask' },
  { tool: 'web_search', action: 'ask' },
  { tool: 'mcp', server: '*', action: 'ask' },
]

const askFirstDefaults = [{ tool: 'shell', action: 'ask' }, ...restrictedDefaults.slice(1)]

function settings(over: Partial<PermissionSettings> = {}): PermissionSettings {
  return {
    preset: 'developer',
    presets: {
      developer: { rules: [], edited: false, problems: [] },
      ask_first: { rules: askFirstDefaults, edited: false, problems: [] },
      restricted: { rules: restrictedDefaults, edited: false, problems: [] },
    },
    tools: ['shell', 'patch', 'read', 'web_fetch', 'web_search', 'mcp'],
    ...over,
  }
}

beforeEach(() => {
  puts = []
  phone = false
  current = settings()
  globalThis.fetch = mock((...args: unknown[]) => {
    const init = args[1] as RequestInit | undefined
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      puts.push(body)
      if (typeof body.preset === 'string') current = { ...current, preset: body.preset as PermissionSettings['preset'] }
      if (Array.isArray(body.rules)) {
        const p = current.preset
        current = { ...current, presets: { ...current.presets, [p]: { rules: body.rules, edited: true, problems: [] } } }
      }
    }
    return Promise.resolve(new Response(JSON.stringify(current)))
  }) as unknown as typeof fetch
})
afterEach(() => {
  cleanup()
  globalThis.fetch = REAL_FETCH
})

describe('PermissionsSettingsPage', () => {
  it('says Developer runs everything and that rules are not a sandbox', async () => {
    renderWithQuery(<PermissionsSettingsPage />)
    await screen.findByText('No rules, so every tool call runs')
    expect(screen.getByText(/Every tool runs without asking/)).toBeTruthy()
    expect(screen.getByText('Not a sandbox.')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Developer' }).getAttribute('aria-checked')).toBe('true')
  })

  it('says when settings.yaml could not be read and shows what still applies', async () => {
    current = settings({ preset: 'restricted', unreadable: 'line 3: did not find expected key' })
    renderWithQuery(<PermissionsSettingsPage />)
    await screen.findByText('settings.yaml could not be read')
    expect(screen.getByText(/still apply.*line 3: did not find expected key/)).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Restricted' }).getAttribute('aria-checked')).toBe('true')
  })

  it('switches to Restricted and shows its rules', async () => {
    renderWithQuery(<PermissionsSettingsPage />)
    await screen.findByText('No rules, so every tool call runs')
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Restricted' })) })
    expect(puts).toEqual([{ preset: 'restricted' }])
    await screen.findByText('Restricted rules')
    expect(screen.getByText('mcp: */*')).toBeTruthy()
    expect(screen.getByText('every MCP and plugin tool call')).toBeTruthy()
    expect(screen.getByText('patch: deletes')).toBeTruthy()
  })

  it('switches to Ask first, which asks about the shell instead of turning it off', async () => {
    renderWithQuery(<PermissionsSettingsPage />)
    await screen.findByText('No rules, so every tool call runs')
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: 'Ask first' })) })
    expect(puts).toEqual([{ preset: 'ask_first' }])
    await screen.findByText('Ask first rules')
    expect(screen.getByText(/Asks before running a command/)).toBeTruthy()
    expect(screen.getByText('patch: deletes')).toBeTruthy()
  })

  // The form takes no room until it is wanted: a row opens it.
  it('keeps the add-rule form folded until Add a rule is tapped', async () => {
    renderWithQuery(<PermissionsSettingsPage />)
    await screen.findByText('No rules, so every tool call runs')
    const open = screen.getByRole('button', { name: 'Add a rule' })
    expect(open.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByLabelText('Command (optional)')).toBeNull()
    fireEvent.click(open)
    expect(open.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByLabelText('Command (optional)')).toBeTruthy()
  })

  it('adds a command rule to the list in use', async () => {
    renderWithQuery(<PermissionsSettingsPage />)
    await screen.findByText('No rules, so every tool call runs')
    fireEvent.click(screen.getByRole('button', { name: 'Add a rule' }))
    fireEvent.change(screen.getByLabelText('Command (optional)'), { target: { value: 'git push *' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add rule' })) })
    expect(puts).toEqual([{ rules: [{ tool: 'shell', command: 'git push *', action: 'ask' }] }])
    await screen.findByText('shell: git push *')
  })

  it('puts a new rule at the top, where it wins ties like Always allow', async () => {
    current = settings({ presets: { ...settings().presets, developer: { rules: [{ tool: 'shell', action: 'ask' }], edited: true, problems: [] } } })
    renderWithQuery(<PermissionsSettingsPage />)
    await screen.findByRole('button', { name: 'Delete shell' })
    fireEvent.click(screen.getByRole('button', { name: 'Add a rule' }))
    fireEvent.change(screen.getByLabelText('Command (optional)'), { target: { value: 'git status *' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Allow' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add rule' })) })
    expect(puts.at(-1)).toEqual({ rules: [{ tool: 'shell', command: 'git status *', action: 'allow' }, { tool: 'shell', action: 'ask' }] })
  })

  it('moves and deletes rules, saving the whole list', async () => {
    current = settings({ presets: { ...settings().presets, developer: { rules: [{ tool: 'read', action: 'ask' }, { tool: 'shell', action: 'deny' }], edited: true, problems: [] } } })
    renderWithQuery(<PermissionsSettingsPage />)
    await screen.findByText('read')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Move shell up' })) })
    expect(puts.at(-1)).toEqual({ rules: [{ tool: 'shell', action: 'deny' }, { tool: 'read', action: 'ask' }] })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Move shell up' }).hasAttribute('disabled')).toBe(true))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete read' })) })
    expect(puts.at(-1)).toEqual({ rules: [{ tool: 'shell', action: 'deny' }] })
  })

  it('keeps a rule on one line on a phone, its actions in a sheet', async () => {
    phone = true
    current = settings({ presets: { ...settings().presets, developer: { rules: [{ tool: 'read', action: 'ask' }, { tool: 'shell', action: 'deny' }], edited: true, problems: [] } } })
    renderWithQuery(<PermissionsSettingsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for shell' }))
    expect(screen.queryByRole('button', { name: 'Move shell up' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Move down' }).hasAttribute('disabled')).toBe(true)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Move up' })) })
    expect(puts.at(-1)).toEqual({ rules: [{ tool: 'shell', action: 'deny' }, { tool: 'read', action: 'ask' }] })
  })

  it('marks a rule for a tool that does not exist, and one that does not parse', async () => {
    current = settings({ presets: { ...settings().presets, developer: { rules: [{ tool: 'deploy', action: 'ask' }, { tool: 'shell', action: 'maybe' }], edited: true, problems: [{ index: 1, message: "'maybe' is not allow, ask or deny" }] } } })
    renderWithQuery(<PermissionsSettingsPage />)
    await screen.findByText('No such tool: this rule matches nothing.')
    expect(screen.getByText("'maybe' is not allow, ask or deny")).toBeTruthy()
  })

  it('offers Reset to defaults only for edited Restricted rules', async () => {
    current = settings({ preset: 'restricted', presets: { ...settings().presets, restricted: { rules: restrictedDefaults.slice(1), edited: true, problems: [] } } })
    renderWithQuery(<PermissionsSettingsPage />)
    await screen.findByText('Restricted rules')
    expect(screen.getByRole('radio', { name: 'Restricted (edited)' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults…' }))
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Reset rules' })) })
    expect(puts.at(-1)).toEqual({ reset: true })
  })

  it('resets edited Ask first rules and names the preset', async () => {
    current = settings({ preset: 'ask_first', presets: { ...settings().presets, ask_first: { rules: askFirstDefaults.slice(1), edited: true, problems: [] } } })
    renderWithQuery(<PermissionsSettingsPage />)
    await screen.findByText('Ask first rules')
    expect(screen.getByRole('radio', { name: 'Ask first (edited)' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults…' }))
    await screen.findByText('Reset Ask first to its defaults?')
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Reset rules' })) })
    expect(puts.at(-1)).toEqual({ reset: true })
  })
})

describe('permission rules', () => {
  it('make the text the server shows', () => {
    expect(ruleText({ tool: 'mcp', server: 'gmail', name: 'send_*', action: 'ask' })).toBe('mcp: gmail/send_*')
    expect(ruleText({ tool: 'mcp', server: 'github', action: 'allow' })).toBe('mcp: github/*')
    expect(ruleText({ tool: 'shell', command: 'rm *', action: 'deny' })).toBe('shell: rm *')
    expect(ruleText({ tool: 'web_fetch', action: 'ask' })).toBe('web_fetch')
  })

  it('come from the form, or say what is missing', () => {
    expect(ruleFromForm({ ...EMPTY_RULE_FORM, tool: ' ' })).toEqual({ error: 'Name a tool.' })
    expect(ruleFromForm({ ...EMPTY_RULE_FORM, tool: 'mcp', name: 'send' })).toEqual({ error: 'Name the server the tool belongs to, or * for any.' })
    expect(ruleFromForm({ ...EMPTY_RULE_FORM, tool: 'mcp', server: 'gmail', name: 'send_*', action: 'deny' })).toEqual({ rule: { tool: 'mcp', server: 'gmail', name: 'send_*', action: 'deny' } })
    expect(ruleFromForm({ ...EMPTY_RULE_FORM, tool: 'patch', deletes: true })).toEqual({ rule: { tool: 'patch', deletes: true, action: 'ask' } })
    // A command typed for shell is dropped when the tool changes.
    expect(ruleFromForm({ ...EMPTY_RULE_FORM, tool: 'read', command: 'x' })).toEqual({ rule: { tool: 'read', action: 'ask' } })
  })
})
