import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { NetworkAccessStatus } from '@/lib/app-network-access'

const calls: Array<{ command: string; args: unknown }> = []
let status: NetworkAccessStatus
let failSet: string | null = null
// When set, the next key read waits on it (a slow keychain).
let keyRead: { promise: Promise<string>; resolve: (key: string) => void } | null = null
let storedKey = 'generated-key-0123456789abcdef'
// When set, the next key read fails with it (a locked keychain).
let failKeyRead: string | null = null

function base(overrides: Partial<NetworkAccessStatus> = {}): NetworkAccessStatus {
  return {
    enabled: false,
    requested_port: 4082,
    port: null,
    fallback: false,
    listening: false,
    error: null,
    lan_urls: [],
    has_key: false,
    sidecar_running: true,
    ...overrides,
  }
}

const listening = (overrides: Partial<NetworkAccessStatus> = {}) =>
  base({ enabled: true, port: 4082, listening: true, has_key: true, lan_urls: ['http://192.168.1.20:4082'], ...overrides })

const invokeMock = mock(async (...args: unknown[]) => {
  const command = String(args[0])
  calls.push({ command, args: args[1] })
  if (command === 'app_network_access_status') return status
  if (command === 'app_set_network_access') {
    if (failSet) throw failSet
    const { enabled } = args[1] as { enabled: boolean; port: number }
    status = enabled ? listening() : base()
    return status
  }
  if (command === 'app_network_access_key') {
    if (failKeyRead) {
      const reason = failKeyRead
      failKeyRead = null
      throw reason
    }
    return keyRead ? keyRead.promise : storedKey
  }
  if (command === 'app_set_network_access_key') {
    storedKey = 'replaced-key-fedcba9876543210'
    return status
  }
  throw new Error(`unexpected command: ${command}`)
})

mock.module('@tauri-apps/api/core', () => ({ invoke: invokeMock }))

const encoded: string[] = []
mock.module('uqr', () => ({
  encode: (value: string) => {
    encoded.push(value)
    return { data: [[true, false], [false, true]] }
  },
}))

const { NetworkAccessCard, FirewallHint, firewallHint } = await import('@/components/network-access/NetworkAccessCard')
const { parseConnectLink } = await import('@/lib/links/connect-link')

describe('firewallHint', () => {
  it('points Windows users at the Private network profile', () => {
    expect(firewallHint('windows', 4082)?.text).toContain('Private network')
    expect(firewallHint('windows', 4082)?.commands).toEqual([])
  })

  it('gives Linux users the commands for the listening port, apart from the sentence', () => {
    const hint = firewallHint('linux', 4083)
    expect(hint?.text).toBe('If devices can\u2019t connect, open the port in your firewall (ufw or firewalld):')
    expect(hint?.commands).toEqual(['sudo ufw allow 4083/tcp', 'sudo firewall-cmd --add-port=4083/tcp'])
  })

  it('has nothing for mobile platforms', () => {
    expect(firewallHint('ios', 4082)).toBeNull()
  })

  it('shows each Linux command as a code line with its own Copy', async () => {
    const writeText = mock(async (..._args: unknown[]) => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<FirewallHint os="linux" port={4083} />)

    expect(screen.getByText('sudo ufw allow 4083/tcp').tagName).toBe('CODE')
    await userEvent.click(screen.getByRole('button', { name: 'Copy sudo ufw allow 4083/tcp' }))

    expect(writeText).toHaveBeenCalledWith('sudo ufw allow 4083/tcp')
    cleanup()
  })
})

describe('NetworkAccessCard', () => {
  beforeEach(() => {
    calls.length = 0
    encoded.length = 0
    status = base()
    failSet = null
    keyRead = null
    failKeyRead = null
    storedKey = 'generated-key-0123456789abcdef'
  })
  afterEach(() => cleanup())

  it('turns network access on with the preferred port and shows the address', async () => {
    render(<NetworkAccessCard />)
    const toggle = await screen.findByRole('switch', { name: /allow devices on your network/i })
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false))
    await userEvent.click(toggle)

    await waitFor(() => expect(calls.some((c) => c.command === 'app_set_network_access')).toBe(true))
    expect(calls.find((c) => c.command === 'app_set_network_access')?.args).toEqual({ enabled: true, port: 4082 })
    expect(await screen.findByText('http://192.168.1.20:4082')).toBeTruthy()
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true')
  })

  it('keeps the key masked until shown', async () => {
    status = listening()
    render(<NetworkAccessCard />)
    const key = await screen.findByTestId('network-access-key')
    expect(key.textContent).not.toContain('generated-key')
    expect(calls.some((c) => c.command === 'app_network_access_key')).toBe(false)

    await userEvent.click(screen.getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(screen.getByTestId('network-access-key').textContent).toBe('generated-key-0123456789abcdef'))
  })

  it('regenerates the key', async () => {
    status = listening()
    render(<NetworkAccessCard />)
    await userEvent.click(await screen.findByRole('button', { name: 'Regenerate…' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Regenerate key' }))
    await waitFor(() => expect(calls.find((c) => c.command === 'app_set_network_access_key')?.args).toEqual({ key: null }))
  })

  it('explains a port fallback', async () => {
    status = listening({ port: 4083, fallback: true, lan_urls: ['http://192.168.1.20:4083'] })
    render(<NetworkAccessCard />)
    expect(await screen.findByText('Port 4082 was in use; listening on 4083.')).toBeTruthy()
  })

  it('shows a failure inline and leaves the switch off', async () => {
    failSet = 'credential store unavailable'
    render(<NetworkAccessCard />)
    const toggle = await screen.findByRole('switch')
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false))
    await userEvent.click(toggle)
    expect((await screen.findByRole('alert')).textContent).toContain('credential store unavailable')
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false')
  })

  it('is disabled while OpenAgentd is stopped on this computer', async () => {
    status = base({ sidecar_running: false })
    render(<NetworkAccessCard />)
    expect(await screen.findByText('Start OpenAgentd on this computer first.')).toBeTruthy()
    expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows a QR with every address and the key only on request', async () => {
    status = listening({ lan_urls: ['http://192.168.1.20:4082', 'http://10.0.0.5:4082'] })
    render(<NetworkAccessCard />)
    await userEvent.click(await screen.findByRole('button', { name: 'Show QR' }))

    expect(await screen.findByRole('img', { name: 'Connection QR code' })).toBeTruthy()
    expect(calls.some((c) => c.command === 'app_network_access_key')).toBe(true)
    expect(parseConnectLink(encoded.at(-1) ?? '')).toEqual({
      urls: ['http://192.168.1.20:4082', 'http://10.0.0.5:4082'],
      key: 'generated-key-0123456789abcdef', // gitleaks:allow (synthetic)
    })

    await userEvent.click(screen.getByRole('button', { name: 'Hide QR' }))
    expect(screen.queryByRole('img', { name: 'Connection QR code' })).toBeNull()
  })

  it('does not fetch the key or show a QR by default', async () => {
    status = listening()
    render(<NetworkAccessCard />)
    await screen.findByRole('button', { name: 'Show QR' })
    expect(screen.queryByRole('img', { name: 'Connection QR code' })).toBeNull()
    expect(calls.some((c) => c.command === 'app_network_access_key')).toBe(false)
  })

  it('hides the QR when the key is regenerated', async () => {
    status = listening()
    render(<NetworkAccessCard />)
    await userEvent.click(await screen.findByRole('button', { name: 'Show QR' }))
    await screen.findByRole('img', { name: 'Connection QR code' })
    await userEvent.click(screen.getByRole('button', { name: 'Regenerate…' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Regenerate key' }))
    await waitFor(() => expect(screen.queryByRole('img', { name: 'Connection QR code' })).toBeNull())
  })

  it('disables the QR without a LAN address', async () => {
    status = listening({ lan_urls: [] })
    render(<NetworkAccessCard />)
    expect((await screen.findByRole('button', { name: 'Show QR' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('never shows or keeps a key read that answers after the key was replaced', async () => {
    status = listening()
    render(<NetworkAccessCard />)
    let resolve!: (key: string) => void
    keyRead = { promise: new Promise<string>((r) => { resolve = r }), resolve: (k) => resolve(k) }
    await userEvent.click(await screen.findByRole('button', { name: 'Show' }))
    await userEvent.click(screen.getByRole('button', { name: 'Regenerate…' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Regenerate key' }))
    await waitFor(() => expect(calls.some((c) => c.command === 'app_set_network_access_key')).toBe(true))

    // The read from before the replace answers with the old key.
    keyRead.resolve('generated-key-0123456789abcdef')
    keyRead = null
    await waitFor(() => expect((screen.getByRole('button', { name: 'Show' }) as HTMLButtonElement).disabled).toBe(false))
    expect(screen.getByTestId('network-access-key').textContent).not.toContain('generated-key')

    await userEvent.click(screen.getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(screen.getByTestId('network-access-key').textContent).toBe('replaced-key-fedcba9876543210'))
  })

  it('says a failed key read beside the key, and drops it once the key reads', async () => {
    status = listening()
    render(<NetworkAccessCard />)
    failKeyRead = 'keychain locked'
    await userEvent.click(await screen.findByRole('button', { name: 'Show' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('keychain locked')
    // In the key's section, not under the network switch.
    expect(alert.compareDocumentPosition(screen.getByTestId('network-access-key')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(screen.getByTestId('network-access-key').textContent).toBe('generated-key-0123456789abcdef'))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a port error goes once a valid port is typed', async () => {
    render(<NetworkAccessCard />)
    const toggle = await screen.findByRole('switch')
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false))
    const port = screen.getByRole('textbox', { name: 'Port' })
    await userEvent.clear(port)
    await userEvent.type(port, '80')
    await userEvent.click(toggle)
    expect((await screen.findByRole('alert')).textContent).toContain('between 1024 and 65535')
    await userEvent.type(port, '80')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
