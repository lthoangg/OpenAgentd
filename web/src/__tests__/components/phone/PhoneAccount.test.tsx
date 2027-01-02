/**
 * The phone's account: merged computers on the Servers screen, and the Account page with its recovery and approval flows.
 * The shell's commands are faked at `invoke`; a guest is never blocked.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { recordingInvoke, type TauriCall, type TauriHandler } from '@/__tests__/helpers/comp-nz/module-stubs'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const realPlatform = await import('@/hooks/use-platform')
const phone = { isTauri: true, os: 'ios', isMacOverlay: false, isFullscreen: false }
mock.module('@/hooks/use-platform', () => ({ ...realPlatform, getPlatform: () => phone, usePlatform: () => phone }))

let handlers: Record<string, TauriHandler> = {}
let calls: TauriCall[] = []
mock.module('@tauri-apps/api/core', recordingInvoke(() => handlers, () => calls))

const { ServersScreen } = await import('@/components/phone/ServersScreen')
const { PhoneAccountContent } = await import('@/components/settings/pages/settings.remote.phone')
const { queryClient } = await import('@/lib/query-client')
const { resetPhoneCloudPush, phoneCloudPollInterval } = await import('@/queries/phone-cloud')

import type { DeviceRow, PendingRow, PhoneCloudStatus } from '@/api/phone-cloud'
import type { ApprovalView } from '@/api/cloud'

const CURRENT = 'http://127.0.0.1:5999'
const LAN = 'http://192.168.1.20:4082'
const appStatus = {
  base_url: CURRENT,
  mode: 'external',
  sidecar_running: false,
  external: true,
  supports_bundled: false,
  servers: [
    { base_url: CURRENT, name: 'Home Mac' },
    { base_url: LAN, name: 'Studio Mac' },
  ],
}

const CONNECTED: PhoneCloudStatus = { state: 'connected', fingerprint: 'AA11 BB22', signer: true }
const ME: DeviceRow = { device_id: 'dev-me', fingerprint: 'AA11 BB22', signer: true, me: true, kind: 'ios' }
const MAC: DeviceRow = { device_id: 'dev-mac', fingerprint: '3F9A 21C4', signer: false, me: false, kind: 'macos' }

let status: PhoneCloudStatus

/** The shell, answering with `status`; `extra` adds or replaces commands. */
function shell(initial: PhoneCloudStatus, extra: Record<string, TauriHandler> = {}) {
  status = initial
  handlers = {
    cloud_status: () => status,
    cloud_push_register: () => ({}),
    cloud_devices: () => [ME],
    cloud_pending: () => [],
    app_backend_status: () => appStatus,
    app_server_watch_states: () => ({}),
    secure_get_access_key: () => null,
    ...extra,
  }
}

const originalFetch = globalThis.fetch

beforeEach(() => {
  calls = []
  window.localStorage.clear()
  resetPhoneCloudPush()
  queryClient.setDefaultOptions({ ...queryClient.getDefaultOptions(), queries: { ...queryClient.getDefaultOptions().queries, retry: false } })
  window.__OAD_API_BASE_URL__ = CURRENT
  globalThis.fetch = mock(async () => new Response(null, { status: 204 })) as unknown as typeof fetch
})

afterEach(() => {
  cleanup()
  queryClient.clear()
  globalThis.fetch = originalFetch
  delete window.__OAD_API_BASE_URL__
})

const ran = (command: string) => calls.filter((call) => call.command === command)

// The Account section on the Computers screen: ServersScreen.account.test.tsx.

describe('computers on the Computers screen', () => {
  it('lists an account computer in the same list as the ones added by address, and opens it through its link', async () => {
    shell(CONNECTED, {
      cloud_devices: () => [ME, MAC, { device_id: 'dev-phone', fingerprint: 'D00D 0001', signer: false, me: false, kind: 'android' }],
      cloud_open_computer: () => ({ status: appStatus, via: 'account' }),
    })
    render(<ServersScreen active onOpenSessions={() => {}} />)

    expect(await screen.findByText('macOS · 3F9A 21C4')).toBeTruthy()
    expect(screen.getByText('From your account')).toBeTruthy()
    expect(screen.queryByText(/Android/)).toBeNull()
    // This phone is not a computer.
    expect(screen.queryByText(/iOS · AA11 BB22/)).toBeNull()
    // The account's computers have their own group, beside the ones added by address.
    const group = (text: string) => screen.getByText(text).closest('[data-computer-group]')?.getAttribute('data-computer-group')
    expect(group('macOS · 3F9A 21C4')).toBe('account')
    expect(group('Studio Mac')).toBe('local')

    fireEvent.click(screen.getByRole('button', { name: 'Use macOS · 3F9A 21C4' }))
    await waitFor(() => expect(ran('cloud_open_computer')).toHaveLength(1))
    expect(ran('cloud_open_computer')[0].args).toEqual({ deviceId: 'dev-mac', lanBaseUrl: null })
  })

  it('shows what the shell says when a computer cannot be opened', async () => {
    shell(CONNECTED, {
      cloud_devices: () => [ME, MAC],
      cloud_open_computer: () => { throw new Error('That computer is offline.') },
    })
    render(<ServersScreen active onOpenSessions={() => {}} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Use macOS · 3F9A 21C4' }))
    expect((await screen.findByRole('alert')).textContent).toContain('That computer is offline.')
  })

})

describe('Account page', () => {
  it('offers a signed-out phone Sign in, and asks the shell for nothing until it is tapped', async () => {
    shell({ state: 'guest', notice: null, supported: true }, { cloud_sign_in: () => status })
    render(<PhoneAccountContent />)

    expect(await screen.findByRole('heading', { name: 'Use your computers on this phone' })).toBeTruthy()
    expect(screen.getByText(/Sign in with the account your computer uses/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy()
    // No scanner on this surface: Sign in leads, and there is no Scan button.
    expect(screen.queryByRole('button', { name: 'Scan QR code' })).toBeNull()
    // No code of its own for another phone to scan.
    expect(screen.queryByRole('img')).toBeNull()
    expect(ran('cloud_sign_in')).toHaveLength(0)
  })

  it('leads a scanner surface with where the code lives, keeping Sign in for the first device', async () => {
    shell({ state: 'guest', notice: null, supported: true }, { cloud_sign_in: () => status })
    render(<PhoneAccountContent onScan={() => undefined} />)

    expect(await screen.findByRole('heading', { name: 'Use your computers on this phone' })).toBeTruthy()
    expect(screen.getByText('In OpenAgentd on your computer, open Settings → Account devices → Add a device.')).toBeTruthy()
    expect(screen.queryByText(/Sign in with the account your computer uses/)).toBeNull()
    const scanButton = screen.getByRole('button', { name: 'Scan QR code' })
    expect(scanButton.getAttribute('data-variant')).toBe('primary')
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy()
    expect(screen.getByText('Setting up your first device? Sign in.')).toBeTruthy()
    expect(ran('cloud_sign_in')).toHaveLength(0)
  })

  it('explains the notice that made the phone a guest again, above Sign in', async () => {
    shell({ state: 'guest', notice: 'revoked', supported: true }, { cloud_sign_in: () => status })
    render(<PhoneAccountContent />)

    expect(await screen.findByText('It was signed out and keeps working on its own. Your local sessions and settings are unchanged.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says how long to wait when the cloud asked for a wait', async () => {
    shell({ state: 'guest', notice: 'rate_limited', supported: true, retry_after: 45 })
    render(<PhoneAccountContent />)

    expect(await screen.findByText('OpenAgentd is getting too many requests from this network. Try again in 45 seconds.')).toBeTruthy()
    expect(ran('cloud_sign_in')).toHaveLength(0)
  })

  it('signs in in the browser, which opens by itself, and waits there on step 1', async () => {
    shell({ state: 'guest', notice: null, supported: true }, {
      cloud_sign_in: () => {
        status = { state: 'signing_in', user_code: 'ABCD-EFGH', url: 'https://account.openagentd.dev/device?code=ABCD-EFGH', fingerprint: 'AA11 BB22', expires_in: 600 }
        return status
      },
    })
    const opened: string[] = []
    const realOpen = window.open
    window.open = ((url: string) => { opened.push(url); return null }) as typeof window.open
    try {
      render(<PhoneAccountContent />)

      fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }))
      expect(await screen.findByRole('heading', { name: 'Finish in your browser' })).toBeTruthy()
      // The page opens once, with the sign-in code in it: nothing to type.
      await waitFor(() => expect(opened).toEqual(['https://account.openagentd.dev/device?code=ABCD-EFGH']))
    } finally {
      window.open = realOpen
    }
    expect(screen.getByText('Step 1 of 3')).toBeTruthy()
    expect(screen.getByText('AA11 BB22')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open page again' })).toBeTruthy()
  })

  describe("the system's sign-in window", () => {
    const page = 'https://account.openagentd.dev/device?code=ABCD-EFGH'
    const signsIn = (openSignIn: () => unknown) => shell({ state: 'guest', notice: null, supported: true }, {
      cloud_sign_in: () => {
        status = { state: 'signing_in', user_code: 'ABCD-EFGH', url: page, return_url: `${page}&back=app`, fingerprint: 'AA11 BB22', expires_in: 600 }
        return status
      },
      cloud_open_sign_in: openSignIn,
    })
    const opened: string[] = []
    const realOpen = window.open
    beforeEach(() => { opened.length = 0; window.open = ((url: string) => { opened.push(url); return null }) as typeof window.open })
    afterEach(() => { window.open = realOpen })

    it('opens over the app once, with no code to compare, and again when asked', async () => {
      signsIn(() => null)
      render(<PhoneAccountContent />)

      const signIn = await screen.findByRole('button', { name: 'Sign in' })
      expect(screen.queryByText('Opens your browser')).toBeNull()
      fireEvent.click(signIn)
      expect(await screen.findByRole('heading', { name: 'Finish signing in' })).toBeTruthy()
      await waitFor(() => expect(ran('cloud_open_sign_in')).toHaveLength(1))
      expect(screen.queryByText('ABCD-EFGH')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Open page again' }))
      await waitFor(() => expect(ran('cloud_open_sign_in')).toHaveLength(2))
      // The browser never opens.
      expect(opened).toEqual([])
    })

    it('goes to the browser with the code where the window does not open', async () => {
      signsIn(() => { throw new Error('The sign-in page did not open') })
      render(<PhoneAccountContent />)

      fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }))
      expect(await screen.findByText('ABCD-EFGH')).toBeTruthy()
      expect(screen.getByRole('heading', { name: 'Finish in your browser' })).toBeTruthy()
      expect(opened).toEqual([page])
    })
  })

  it('says the account already has 3 devices waiting', async () => {
    shell({ state: 'guest', notice: 'too_many_pending', supported: true })
    render(<PhoneAccountContent />)

    expect(await screen.findByText('3 devices are already waiting to join; wait a few minutes or turn them down on a device that can add devices.')).toBeTruthy()
  })

  it('asks no roles, and keeps the recovery code under More options', async () => {
    shell({ state: 'guest', notice: null, supported: true }, { cloud_sign_in: () => status })
    render(<PhoneAccountContent />)

    fireEvent.click(await screen.findByRole('button', { name: 'More options' }))
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Join with a link' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Use a recovery code' })).toBeTruthy()
  })

  it('recovers the account with the recovery code', async () => {
    const CODE = Array.from({ length: 13 }, () => 'WXYZ').join('-')
    shell({ state: 'guest', notice: null, supported: true }, {
      cloud_recover: () => {
        status = { state: 'signing_in', user_code: 'WXYZ-1234', url: 'https://account.openagentd.dev/device', fingerprint: 'AA11 BB22', expires_in: 600, recovering: true }
        return status
      },
    })
    render(<PhoneAccountContent />)

    fireEvent.click(await screen.findByRole('button', { name: 'More options' }))
    fireEvent.click(screen.getByRole('button', { name: 'Use a recovery code' }))
    fireEvent.change(screen.getByLabelText('Recovery code'), { target: { value: CODE } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByRole('heading', { name: 'Recovering your account' })).toBeTruthy()
    expect(ran('cloud_recover')[0].args).toEqual({ code: CODE })
    expect(screen.getByText('WXYZ-1234')).toBeTruthy()
  })

  it('says the account is back once recovered, until the person reads it', async () => {
    shell({ ...CONNECTED, recovered: true }, {
      cloud_recovered_ack: () => { status = CONNECTED; return status },
    })
    render(<PhoneAccountContent />)

    expect(await screen.findByText("You're back in.")).toBeTruthy()
    expect(screen.getByText('Your recovery code stays the same. Keep it somewhere safe.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    await waitFor(() => expect(ran('cloud_recovered_ack')).toHaveLength(1))
    await waitFor(() => expect(screen.queryByText("You're back in.")).toBeNull())
  })

  it('opens the recovery code again after a wrong one', async () => {
    shell({ state: 'guest', notice: 'wrong_recovery_code', supported: true })
    render(<PhoneAccountContent />)

    expect(await screen.findByText("That recovery code doesn't match this account.")).toBeTruthy()
    expect(screen.getByLabelText('Recovery code')).toBeTruthy()
  })

  it('has no account UI where accounts are not supported', async () => {
    shell({ state: 'guest', notice: null, supported: false })
    render(<PhoneAccountContent />)

    await waitFor(() => expect(ran('cloud_status')).toHaveLength(1))
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByText('Sign in to use your computers from anywhere.')).toBeNull()
  })

  it('says why accounts are not supported, with no account controls', async () => {
    shell({ state: 'guest', notice: null, supported: false, unsupported: "This phone can't keep account keys safely: its key store has no secure hardware." })
    render(<PhoneAccountContent />)

    expect(await screen.findByText("This phone can't keep account keys safely: its key store has no secure hardware.")).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows the recovery sign-in code and Device ID, and cancels back to Sign in', async () => {
    shell({ state: 'signing_in', user_code: 'WXYZ-1234', url: 'https://account.openagentd.dev/device', fingerprint: 'AA11 BB22', expires_in: 600, recovering: true }, {
      cloud_cancel: () => { status = { state: 'guest', notice: null, supported: true }; return status },
      cloud_sign_in: () => status,
    })
    render(<PhoneAccountContent />)

    expect(await screen.findByText('WXYZ-1234')).toBeTruthy()
    expect(screen.getByText('AA11 BB22')).toBeTruthy()
    expect(screen.getByText(/It should match/)).toBeTruthy()
    expect(screen.queryByText(/waitlist/i)).toBeNull()
    expect(screen.getByRole('button', { name: 'Open page again' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy()
  })

  it('has no Open page for a url that is not https', async () => {
    shell({ state: 'signing_in', user_code: 'WXYZ-1234', url: 'http://account.example/device', fingerprint: 'f', expires_in: 600, recovering: true })
    render(<PhoneAccountContent />)
    expect(await screen.findByText('WXYZ-1234')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Open page/ })).toBeNull()
  })

  it('asks to approve this phone on a device in the account, with the matching code', async () => {
    shell({ state: 'joining', fingerprint: 'AA11 BB22', code: '418207' })
    render(<PhoneAccountContent />)

    expect(await screen.findByRole('heading', { name: 'Approve on a device in your account' })).toBeTruthy()
    expect(screen.getByText(/It asks to add this phone/)).toBeTruthy()
    expect(screen.getByText('418 207')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'No device to approve with? Use your recovery code' })).toBeTruthy()
  })

  it('shows closing and unavailable accounts, never saying deactivated', async () => {
    shell({ state: 'closing', fingerprint: 'AA11 BB22', deletes_at: null })
    const first = render(<PhoneAccountContent />)
    expect(await screen.findByText('Account scheduled for deletion.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
    first.unmount()
    queryClient.clear()

    shell({ state: 'unavailable', fingerprint: 'AA11 BB22' })
    render(<PhoneAccountContent />)
    expect(await screen.findByText('Account unavailable.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
    expect(document.body.textContent?.toLowerCase()).not.toContain('deactivated')
  })

  it('polls every 2 s only while something waits on the person', () => {
    const waiting: PhoneCloudStatus[] = [
      { state: 'signing_in', user_code: 'X', url: 'https://a.b', fingerprint: 'f', expires_in: 1 },
      { state: 'scanned', fingerprint: 'f' },
      { state: 'confirming', choices: ['17', '42', '85'] },
      { state: 'joining', fingerprint: 'f', code: null },
      { state: 'recovery', code: 'A-B', check: [1, 2] },
    ]
    for (const s of waiting) expect(phoneCloudPollInterval(s)).toBe(2000)
    for (const s of [undefined, CONNECTED, { state: 'guest', notice: null, supported: true }] as const) {
      expect(phoneCloudPollInterval(s)).toBe(false)
    }
  })
})

describe('recovery code', () => {
  const CODE = 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE-FFFFF-GGGGG'

  it('shows the code once, then asks for two groups and shows a rejection', async () => {
    let attempts = 0
    shell({ state: 'recovery', code: CODE, check: [2, 5] }, {
      cloud_confirm_recovery: () => {
        attempts += 1
        if (attempts === 1) throw new Error('Those are not groups 2 and 5. Check the code you saved.')
        status = CONNECTED
        return status
      },
    })
    render(<PhoneAccountContent />)

    expect(await screen.findByRole('heading', { name: 'Save your recovery code' })).toBeTruthy()
    expect(screen.getByText(/OpenAgentd can't recover it for you/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Download' })).toBeNull()
    expect(screen.getByText('AAAAA BBBBB CCCCC DDDDD EEEEE')).toBeTruthy()
    expect(screen.getByText('FFFFF GGGGG')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'I saved it' }))
    expect(screen.queryByText('AAAAA BBBBB CCCCC DDDDD EEEEE')).toBeNull()
    fireEvent.change(screen.getByLabelText('Type group 2'), { target: { value: 'BBBBB' } })
    fireEvent.change(screen.getByLabelText('Type group 5'), { target: { value: 'nope' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))

    expect((await screen.findByRole('alert')).textContent).toBe('Those are not groups 2 and 5. Check the code you saved.')
    expect(ran('cloud_confirm_recovery')[0].args).toEqual({ first: 'BBBBB', second: 'nope' })

    fireEvent.change(screen.getByLabelText('Type group 5'), { target: { value: 'EEEEE' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByText('Only this phone can add devices.')).toBeTruthy()
    expect(ran('cloud_confirm_recovery')[1].args).toEqual({ first: 'BBBBB', second: 'EEEEE' })
  })

  it('can be cancelled', async () => {
    shell({ state: 'recovery', code: CODE, check: [1, 3] }, {
      cloud_cancel: () => { status = { state: 'guest', notice: null, supported: true }; return status },
      cloud_sign_in: () => status,
    })
    render(<PhoneAccountContent />)
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy()
  })
})

describe('connected account', () => {
  const LINUX: DeviceRow = { device_id: 'dev-linux', fingerprint: '9C02 E1B7', signer: false, me: false, kind: 'linux' }

  it('lists devices and removes another one after asking', async () => {
    shell(CONNECTED, {
      cloud_devices: () => [ME, LINUX],
      cloud_remove_device: () => CONNECTED,
    })
    render(<PhoneAccountContent />)

    expect(await screen.findByText('Linux · 9C02 E1B7')).toBeTruthy()
    expect(screen.getByText('This phone')).toBeTruthy()
    // One list: no separate Account panel, no key in the main view.
    expect(screen.queryByText('This device')).toBeNull()
    expect(screen.queryByText('AA11 BB22')).toBeNull()
    expect(screen.getByText('Only this phone can add devices.')).toBeTruthy()
    // Not this phone itself.
    expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Remove Linux · 9C02 E1B7' }))
    expect(await screen.findByText('Remove this device?')).toBeTruthy()
    expect(screen.getByText('It stops reaching your computers through your account.')).toBeTruthy()
    expect(ran('cloud_remove_device')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Remove device' }))
    await waitFor(() => expect(ran('cloud_remove_device')).toHaveLength(1))
    expect(ran('cloud_remove_device')[0].args).toEqual({ deviceId: 'dev-linux' })
  })

  it('titles a computer by its name, keeps its key and role under Details, and removes it by system and key', async () => {
    shell(CONNECTED, {
      cloud_devices: () => [ME, { ...LINUX, server: true, client: false, online: true }],
      app_backend_status: () => ({ ...appStatus, computer_names: { 'dev-linux': 'build-box' } }),
      cloud_rename_computer: () => ({ name: 'CI box', default: 'build-box', custom: true }),
      app_remember_computer_name: () => ({ ...appStatus, computer_names: { 'dev-linux': 'CI box' } }),
    })
    render(<PhoneAccountContent />)

    const row = (await screen.findByRole('button', { name: 'Details of build-box' })).closest('div[class*="min-h"]') as HTMLElement
    expect(within(row).getByText('Online')).toBeTruthy()
    // The row: a name and one status line.
    expect(row.textContent).not.toContain('9C02')
    expect(screen.queryByText('Approver')).toBeNull()
    expect(screen.queryByText('Server')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Details of build-box' }))
    const details = await screen.findByRole('dialog', { name: 'build-box' })
    expect(details.textContent).toContain('SystemLinux')
    expect(details.textContent).toContain('Device ID9C02 E1B7')
    expect(details.textContent).toContain('SharingCan be opened by your devices')
    // Any computer of the account is renamed here, through its link.
    fireEvent.click(within(details).getByRole('button', { name: 'Rename' }))
    fireEvent.change(within(details).getByRole('textbox', { name: 'Name' }), { target: { value: 'CI box' } })
    fireEvent.click(within(details).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(ran('cloud_rename_computer').map((call) => call.args)).toEqual([{ deviceId: 'dev-linux', name: 'CI box' }]))
    await waitFor(() => expect(ran('app_remember_computer_name').map((call) => call.args)).toEqual([{ key: 'dev-linux', name: 'CI box' }]))
    fireEvent.keyDown(details, { key: 'Escape' })

    fireEvent.click(await screen.findByRole('button', { name: 'Remove CI box' }))
    const confirm = await screen.findByRole('dialog', { name: 'Remove this device?' })
    expect(confirm.textContent).toContain('Linux · 9C02 E1B7')
  })

  it('registers for push quietly once connected', async () => {
    shell(CONNECTED)
    render(<PhoneAccountContent />)
    await screen.findByText('This phone')
    await waitFor(() => expect(ran('cloud_push_register')).toHaveLength(1))
    expect(ran('cloud_push_register')[0].args).toEqual({ prompt: false })
  })

  it('tries push again when the app comes back or notifications get allowed, until it really registers', async () => {
    const { phonePushRegistered } = await import('@/api/phone-cloud')
    let registration: unknown = null
    shell(CONNECTED, { cloud_push_register: () => ({ status: 'denied', registration }) })
    render(<PhoneAccountContent />)
    await screen.findByText('This phone')
    await waitFor(() => expect(ran('cloud_push_register')).toHaveLength(1))
    expect(phonePushRegistered(CONNECTED.state === 'connected' ? CONNECTED.fingerprint : '')).toBe(false)

    // Back in the app, notifications still off: another try.
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => expect(ran('cloud_push_register')).toHaveLength(2))

    // Allowed from the app's own prompt: registers, and stops trying.
    registration = { provider: 'apns', token: 't', environment: 'production' }
    window.dispatchEvent(new Event('openagentd:notifications-allowed'))
    await waitFor(() => expect(ran('cloud_push_register')).toHaveLength(3))
    await waitFor(() => expect(phonePushRegistered('AA11 BB22')).toBe(true))
    document.dispatchEvent(new Event('visibilitychange'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ran('cloud_push_register')).toHaveLength(3)
  })

  it('warns before the only approver signs out', async () => {
    shell(CONNECTED, { cloud_sign_out: () => { status = { state: 'guest', notice: 'signed_out', supported: true }; return status } })
    render(<PhoneAccountContent />)
    await screen.findByText('This phone')
    await waitFor(() => expect(ran('cloud_devices')).toHaveLength(1))

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText('Sign out of your account?')).toBeTruthy()
    expect(screen.getByText(/This phone is the only device that can add devices/)).toBeTruthy()
    // Signing out needs the recovery code kept: no device could add one after.
    const dialog = screen.getByRole('dialog')
    const anyway = within(dialog).getByRole('button', { name: 'Sign out anyway' }) as HTMLButtonElement
    expect(anyway.disabled).toBe(true)
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'I have my recovery code' }))
    fireEvent.click(anyway)
    expect(await screen.findByText('Signed out. Local sessions and settings are unchanged.')).toBeTruthy()
  })

  it('offers to let another device add devices before the only approver signs out', async () => {
    shell(CONNECTED, { cloud_devices: () => [ME, { ...LINUX, client: true }], cloud_make_approver: () => null })
    render(<PhoneAccountContent />)
    await screen.findByText('Linux · 9C02 E1B7')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Let Linux · 9C02 E1B7 add devices' }))
    await waitFor(() => expect(ran('cloud_make_approver')).toHaveLength(1))
  })

  it('does not warn when another device can approve', async () => {
    shell(CONNECTED, { cloud_devices: () => [ME, { ...LINUX, signer: true }] })
    render(<PhoneAccountContent />)
    await screen.findByText('Linux · 9C02 E1B7')

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText('Sign out of your account?')).toBeTruthy()
    expect(screen.queryByText(/only device that can approve others/)).toBeNull()
  })

  it('asks for pending approvals only while the phone can approve', async () => {
    shell({ state: 'connected', fingerprint: 'AA11 BB22', signer: false })
    render(<PhoneAccountContent />)
    await screen.findByText('This phone')
    await waitFor(() => expect(ran('cloud_devices')).toHaveLength(1))
    expect(ran('cloud_pending')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull()
  })
})

describe('names and approvers kept by the account', () => {
  const NAMED_ME: DeviceRow = { ...ME, name: null, client: true, server: false }
  const MAC_NAMED: DeviceRow = { ...MAC, name: 'Work Mac', server: true, client: true }

  it('titles devices by the account\'s names and renames this phone in the account', async () => {
    shell(CONNECTED, {
      cloud_devices: () => [NAMED_ME, MAC_NAMED],
      cloud_rename_device: (args) => ({ device_id: args?.deviceId, name: args?.name }),
    })
    render(<PhoneAccountContent />)

    expect(await screen.findByRole('button', { name: 'Details of Work Mac' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Details of This phone' }))
    const details = await screen.findByRole('dialog', { name: 'This phone' })
    fireEvent.click(within(details).getByRole('button', { name: 'Rename' }))
    fireEvent.change(within(details).getByRole('textbox', { name: 'Name' }), { target: { value: "Hoang's iPhone" } })
    fireEvent.click(within(details).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(ran('cloud_rename_device').map((call) => call.args)).toEqual([{ deviceId: 'dev-me', name: "Hoang's iPhone" }]))
    // A phone has no server name to keep in step.
    expect(ran('cloud_rename_computer')).toHaveLength(0)
  })

  it('renames a computer in the account and on the computer itself', async () => {
    shell(CONNECTED, {
      cloud_devices: () => [NAMED_ME, MAC_NAMED],
      cloud_rename_device: (args) => ({ device_id: args?.deviceId, name: args?.name }),
      cloud_rename_computer: () => ({ name: 'Studio', default: 'mac', custom: true }),
      app_remember_computer_name: () => appStatus,
    })
    render(<PhoneAccountContent />)

    fireEvent.click(await screen.findByRole('button', { name: 'Details of Work Mac' }))
    const details = await screen.findByRole('dialog', { name: 'Work Mac' })
    fireEvent.click(within(details).getByRole('button', { name: 'Rename' }))
    fireEvent.change(within(details).getByRole('textbox', { name: 'Name' }), { target: { value: 'Studio' } })
    fireEvent.click(within(details).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(ran('cloud_rename_device').map((call) => call.args)).toEqual([{ deviceId: 'dev-mac', name: 'Studio' }]))
    await waitFor(() => expect(ran('cloud_rename_computer').map((call) => call.args)).toEqual([{ deviceId: 'dev-mac', name: 'Studio' }]))
  })

  it('lets a member rename only itself', async () => {
    shell({ ...CONNECTED, signer: false }, { cloud_devices: () => [{ ...NAMED_ME, signer: false }, { ...MAC_NAMED, signer: true }] })
    render(<PhoneAccountContent />)

    fireEvent.click(await screen.findByRole('button', { name: 'Details of Work Mac' }))
    const details = await screen.findByRole('dialog', { name: 'Work Mac' })
    expect(within(details).queryByRole('button', { name: 'Rename' })).toBeNull()
    expect(details.textContent).toContain('Only a device that can add devices can rename it.')
  })

  it('uploads the names this app remembered, once, where the account has none', async () => {
    shell(CONNECTED, {
      cloud_devices: () => [NAMED_ME, { ...MAC_NAMED, name: null }],
      app_backend_status: () => ({ ...appStatus, computer_names: { 'dev-mac': 'studio-mini' } }),
      cloud_rename_device: (args) => ({ device_id: args?.deviceId, name: args?.name }),
    })
    const first = render(<PhoneAccountContent />)
    await waitFor(() => expect(ran('cloud_rename_device').map((call) => call.args)).toEqual([{ deviceId: 'dev-mac', name: 'studio-mini' }]))
    first.unmount()
    queryClient.clear()

    render(<PhoneAccountContent />)
    await screen.findByText('This phone')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(ran('cloud_rename_device')).toHaveLength(1)
  })

  it('lets a computer approve too when this phone is the only approver', async () => {
    shell(CONNECTED, {
      cloud_devices: () => [NAMED_ME, MAC_NAMED],
      cloud_make_approver: () => CONNECTED,
    })
    render(<PhoneAccountContent />)

    expect(await screen.findByText('Only this phone can add devices.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Let Work Mac add devices' }))
    await waitFor(() => expect(ran('cloud_make_approver').map((call) => call.args)).toEqual([{ deviceId: 'dev-mac' }]))
  })

  it('says a computer left the account when it can no longer approve, and lists the devices again', async () => {
    let listed = [NAMED_ME, MAC_NAMED]
    shell(CONNECTED, {
      cloud_devices: () => listed,
      cloud_make_approver: () => {
        listed = [NAMED_ME]
        throw new Error('That device is no longer in your account.')
      },
    })
    render(<PhoneAccountContent />)

    fireEvent.click(await screen.findByRole('button', { name: 'Let Work Mac add devices' }))
    expect((await screen.findByRole('alert')).textContent).toContain('That device is no longer in your account.')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Details of Work Mac' })).toBeNull())
  })

  it('needs no note when two devices approve', async () => {
    shell(CONNECTED, { cloud_devices: () => [NAMED_ME, { ...MAC_NAMED, signer: true }] })
    render(<PhoneAccountContent />)
    expect(await screen.findByText('Work Mac')).toBeTruthy()
    expect(screen.queryByText(/can add devices\./)).toBeNull()
  })
})

describe('approval sheet', () => {
  const PENDING: PendingRow = { enrollment_id: 'enr-1', fingerprint: '9C02 E1B7', country: 'VN', created_at: Date.now() - 61_000, expires_at: null, kind: 'linux' }

  /** The Account page with one request waiting; `begin` is the code's arrival. */
  async function review(extra: Record<string, TauriHandler>) {
    shell(CONNECTED, { cloud_pending: () => [PENDING], ...extra })
    render(<PhoneAccountContent />)
    expect(await screen.findByText('Linux · 9C02 E1B7 · VN · 1 min ago')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
    return await screen.findByRole('dialog')
  }

  it('keeps Codes match disabled until the code arrives, then confirms with the approver flag', async () => {
    let release: (code: string) => void = () => {}
    const sheet = await review({
      cloud_approve_begin: () => new Promise<ApprovalView>((resolve) => { release = (code) => resolve({ code, server: true, client: false }) }),
      cloud_approve_confirm: () => CONNECTED,
    })

    expect(within(sheet).getByText('Add this device?')).toBeTruthy()
    expect(within(sheet).getByText('Waiting for the other device…')).toBeTruthy()
    expect((within(sheet).getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true)
    expect(ran('cloud_approve_begin')[0].args).toEqual({ enrollmentId: 'enr-1' })

    release('418207')
    expect(await within(sheet).findByText('418 207')).toBeTruthy()
    const match = within(sheet).getByRole('button', { name: 'Add' }) as HTMLButtonElement
    expect(match.disabled).toBe(false)

    // Asked for server only: client cannot be turned on, and a server-only device does not approve by default.
    expect((within(sheet).getByRole('checkbox', { name: /can open my other computers/ }) as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(within(sheet).getByRole('checkbox', { name: 'Can add devices' }))
    fireEvent.click(match)
    await waitFor(() => expect(ran('cloud_approve_confirm')).toHaveLength(1))
    expect(ran('cloud_approve_confirm')[0].args).toEqual({ enrollmentId: 'enr-1', approver: true, server: true, client: false })
  })

  it('adds a server-only device that cannot approve others by default', async () => {
    const sheet = await review({
      cloud_approve_begin: () => ({ code: '418207', server: true, client: false }),
      cloud_approve_confirm: () => CONNECTED,
    })
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Add' }))
    await waitFor(() => expect(ran('cloud_approve_confirm')).toHaveLength(1))
    expect(ran('cloud_approve_confirm')[0].args).toEqual({ enrollmentId: 'enr-1', approver: false, server: true, client: false })
    // Confirmed: the sheet closes without rejecting anything.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(ran('cloud_approve_reject')).toHaveLength(0)
  })

  it('keeps the sheet open after Face ID is cancelled, and Codes match asks again', async () => {
    let tries = 0
    const sheet = await review({
      cloud_approve_begin: () => ({ code: '418207', server: true, client: false }),
      cloud_approve_confirm: () => {
        tries += 1
        if (tries === 1) throw new Error('Cancelled.')
        return CONNECTED
      },
    })
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Add' }))
    expect(await within(sheet).findByText('Cancelled.')).toBeTruthy()
    expect(ran('cloud_approve_reject')).toHaveLength(0)

    const match = within(sheet).getByRole('button', { name: 'Add' }) as HTMLButtonElement
    await waitFor(() => expect(match.disabled).toBe(false))
    fireEvent.click(match)
    await waitFor(() => expect(ran('cloud_approve_confirm')).toHaveLength(2))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(ran('cloud_approve_reject')).toHaveLength(0)
  })

  it('rejects the request when the sheet is closed without confirming', async () => {
    const sheet = await review({
      cloud_approve_begin: () => ({ code: '418207', server: true, client: false }),
      cloud_approve_reject: () => null,
    })
    await within(sheet).findByText('418 207')
    fireEvent.keyDown(sheet, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(ran('cloud_approve_reject')).toHaveLength(1))
    expect(ran('cloud_approve_reject')[0].args).toEqual({ enrollmentId: 'enr-1' })
    expect(ran('cloud_approve_confirm')).toHaveLength(0)
  })

  it("rejects on Don't match and says someone may be trying to join", async () => {
    const sheet = await review({
      cloud_approve_begin: () => ({ code: '418207', server: true, client: false }),
      cloud_approve_reject: () => null,
    })
    fireEvent.click(await within(sheet).findByRole('button', { name: "Don't match" }))

    expect(await screen.findByText("Not added. Try again on the device you're adding.")).toBeTruthy()
    expect(ran('cloud_approve_reject')[0].args).toEqual({ enrollmentId: 'enr-1' })
    expect(ran('cloud_approve_confirm')).toHaveLength(0)
    // Done after a rejection does not reject again.
    fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(ran('cloud_approve_reject')).toHaveLength(1)
  })

  it('lets the person turn a requested role off, and a device that opens sessions approves by default', async () => {
    const sheet = await review({
      cloud_approve_begin: () => ({ code: '418207', server: true, client: true }),
      cloud_approve_confirm: () => CONNECTED,
    })
    await within(sheet).findByText('418 207')
    const approver = within(sheet).getByRole('checkbox', { name: 'Can add devices' })
    expect((approver as HTMLInputElement).checked).toBe(true)
    fireEvent.click(within(sheet).getByRole('checkbox', { name: /My other devices can open/ }))
    fireEvent.click(within(sheet).getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(ran('cloud_approve_confirm')).toHaveLength(1))
    expect(ran('cloud_approve_confirm')[0].args).toEqual({ enrollmentId: 'enr-1', approver: true, server: false, client: true })
  })

  it('cannot confirm with no role left', async () => {
    const sheet = await review({
      cloud_approve_begin: () => ({ code: '418207', server: false, client: true }),
    })
    await within(sheet).findByText('418 207')
    fireEvent.click(within(sheet).getByRole('checkbox', { name: /can open my other computers/ }))
    expect(within(sheet).getByText('Choose at least one.')).toBeTruthy()
    expect((within(sheet).getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows why an approval could not start', async () => {
    const sheet = await review({
      cloud_approve_begin: () => { throw new Error('The other device stopped waiting.') },
    })
    expect((await within(sheet).findByRole('alert')).textContent).toContain('The other device stopped waiting.')
    expect((within(sheet).getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('approval push', () => {
  const OLD: PendingRow = { enrollment_id: 'enr-old', fingerprint: '1111 2222', country: null, created_at: Date.now() - 120_000, expires_at: null, kind: 'linux' }
  const NEW: PendingRow = { enrollment_id: 'enr-new', fingerprint: '9C02 E1B7', country: 'VN', created_at: Date.now() - 5_000, expires_at: null, kind: 'macos' }

  it('opens the sheet for the newest request when the push was tapped', async () => {
    const { PhoneCloudSync } = await import('@/hooks/use-phone-cloud-sync')
    shell(CONNECTED, {
      notification_take_taps: () => [{ kind: 'approval' }],
      cloud_pending: () => [OLD, NEW],
      cloud_approve_begin: () => new Promise(() => {}),
    })
    render(<PhoneCloudSync />)
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).getByText('Add this device?')).toBeTruthy()
    expect(within(sheet).getByText(/9C02 E1B7/)).toBeTruthy()
    await waitFor(() => expect(ran('cloud_approve_begin')).toHaveLength(1))
    expect(ran('cloud_approve_begin')[0].args).toEqual({ enrollmentId: 'enr-new' })
  })

  it('opens nothing when the app opened without a tap, or the phone does not approve', async () => {
    const { PhoneCloudSync } = await import('@/hooks/use-phone-cloud-sync')
    shell(CONNECTED, { notification_take_taps: () => [], cloud_pending: () => [NEW] })
    const first = render(<PhoneCloudSync />)
    await waitFor(() => expect(ran('notification_take_taps')).toHaveLength(1))
    expect(ran('cloud_pending')).toHaveLength(0)
    expect(screen.queryByRole('dialog')).toBeNull()
    first.unmount()
    queryClient.clear()
    calls = []

    shell({ ...CONNECTED, signer: false }, { notification_take_taps: () => [{ kind: 'approval' }] })
    render(<PhoneCloudSync />)
    await waitFor(() => expect(ran('cloud_status')).not.toHaveLength(0))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ran('cloud_pending')).toHaveLength(0)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
