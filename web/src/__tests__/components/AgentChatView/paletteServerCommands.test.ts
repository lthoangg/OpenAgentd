/**
 * Palette Switch Computer… — this computer and the ones added by address.
 */
import { describe, expect, it, mock } from 'bun:test'
import type { AppBackendStatus } from '@/lib/app-backend'
import {
  buildServerCommands,
  type ServerCommandHandlers,
  type ServerCommandsInput,
} from '@/components/AgentChatView/paletteServerCommands'

const REMOTE = 'http://192.168.1.30:4082'
const LAB = 'http://192.168.1.20:4082'

function status(overrides: Partial<AppBackendStatus> = {}): AppBackendStatus {
  return {
    base_url: 'http://127.0.0.1:5000',
    mode: 'bundled',
    sidecar_running: true,
    external: false,
    supports_bundled: true,
    servers: [{ base_url: REMOTE, name: 'Work laptop' }, { base_url: LAB }],
    ...overrides,
  }
}

function build(overrides: Partial<ServerCommandsInput> = {}) {
  const handlers: ServerCommandHandlers = {
    useBundled: mock(() => {}),
    useExternal: mock(() => {}),
    manage: mock(() => {}),
    checkHealth: mock(() => {}),
  }
  const commands = buildServerCommands({ status: status(), health: {}, ...overrides }, handlers)
  return { handlers, commands, rows: commands[0]?.page?.commands ?? [] }
}

describe('Switch computer…', () => {
  it('is absent outside the desktop shell', () => {
    expect(build({ status: null }).commands).toEqual([])
  })

  it('has no keyboard shortcut and opens a page of computers', () => {
    const { commands, rows } = build()
    expect(commands).toHaveLength(1)
    expect(commands[0].label).toBe('Switch computer…')
    expect(commands[0].shortcut).toBeUndefined()
    expect(rows.map((r) => r.id)).toEqual(['server:bundled', `server:${REMOTE}`, `server:${LAB}`, 'server:manage'])
  })

  it('marks the builtin as current and connects to a saved server', () => {
    const { rows, handlers } = build({ health: { [REMOTE]: 'online', [LAB]: 'offline' } })
    expect(rows[0].description?.startsWith('Current')).toBe(true)
    expect(rows[1].label).toBe('Work laptop')
    // A name and one status line; the address still finds the row when typed.
    expect(rows[1].description).toBe('Connected')
    expect(rows[1].keywords).toContain(REMOTE)
    expect(rows[2].label).toBe(LAB)
    expect(rows[2].description).toBe("Can't reach")
    rows[1].action()
    expect(handlers.useExternal).toHaveBeenCalledWith({ base_url: REMOTE, name: 'Work laptop' })
    rows[0].action()
    expect(handlers.useBundled).not.toHaveBeenCalled()
  })

  it('names an unnamed saved server by its computer', () => {
    const { rows } = build({ status: status({ computer_names: { [LAB]: 'lab-mini' } }), health: { [LAB]: 'online' } })
    expect(rows[2].label).toBe('lab-mini')
    expect(rows[2].description).toBe('Connected')
  })

  it('marks the connected remote server as current and offers the builtin', () => {
    const { rows, handlers } = build({
      status: status({ base_url: `${REMOTE}/`, mode: 'external', external: true, sidecar_running: false }),
    })
    expect(rows[0].description).toBe('Stopped · starts when selected')
    expect(rows[1].description?.startsWith('Current · ')).toBe(true)
    rows[1].action()
    expect(handlers.useExternal).not.toHaveBeenCalled()
    rows[0].action()
    expect(handlers.useBundled).toHaveBeenCalledTimes(1)
  })

  it('omits the builtin where the shell has none', () => {
    const { rows } = build({ status: status({ supports_bundled: false }) })
    expect(rows.map((r) => r.id)).not.toContain('server:bundled')
  })

  it('checks the servers when the page opens and links to Settings', () => {
    const { commands, rows, handlers } = build()
    commands[0].onOpenPage?.()
    expect(handlers.checkHealth).toHaveBeenCalledTimes(1)
    const manage = rows[rows.length - 1]
    expect(manage.browseOnly).toBe(true)
    manage.action()
    expect(handlers.manage).toHaveBeenCalledTimes(1)
  })
})

describe('Switch Computer…: the account’s computers', () => {
  const computers = [
    { device_id: 'dev-mac', label: 'macOS · 3F9A 21C4', line: 'Current · through your account', current: true },
    { device_id: 'dev-linux', label: 'Linux · 9C02 E1B7', line: 'Connected · through your account', current: false },
    { device_id: 'dev-win', label: 'Windows · 1111 2222', line: "Can't reach", current: false },
  ]

  it('lists them between this computer and the ones added by address, the one in use marked', () => {
    const { rows } = build({ computers })
    expect(rows.map((r) => r.id)).toEqual([
      'server:bundled',
      'server:computer:dev-mac',
      'server:computer:dev-linux',
      'server:computer:dev-win',
      `server:${REMOTE}`,
      `server:${LAB}`,
      'server:manage',
    ])
    expect(rows.slice(1, 4).map((r) => [r.label, r.description])).toEqual([
      ['macOS · 3F9A 21C4', 'Current · through your account'],
      ['Linux · 9C02 E1B7', 'Connected · through your account'],
      ['Windows · 1111 2222', "Can't reach"],
    ])
  })

  it('opens a computer on Enter, an offline one too, and does nothing for the one in use', () => {
    const useComputer = mock(() => {})
    const handlers: ServerCommandHandlers = { useBundled: mock(() => {}), useExternal: mock(() => {}), useComputer, manage: mock(() => {}), checkHealth: mock(() => {}) }
    const rows = buildServerCommands({ status: status(), health: {}, computers }, handlers)[0].page?.commands ?? []
    rows[1].action()
    expect(useComputer).not.toHaveBeenCalled()
    rows[2].action()
    rows[3].action()
    expect(useComputer.mock.calls.map((call) => (call as unknown as [{ device_id: string }])[0].device_id)).toEqual(['dev-linux', 'dev-win'])
  })

  it('keeps every saved server: a saved server and an account computer are two rows, never merged', () => {
    const { rows } = build({ computers })
    expect(rows.map((r) => r.id)).toContain(`server:${LAB}`)
    expect(rows.map((r) => r.id)).toContain(`server:${REMOTE}`)
    expect(rows.map((r) => r.id)).toContain('server:computer:dev-linux')
  })
})
