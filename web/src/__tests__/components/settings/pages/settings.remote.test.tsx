/** Settings → Remote control: the optional cloud account, guest by default. */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'

mock.module('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
}))

mock.module('@/hooks/use-mobile', () => ({
  useIsMobile: () => false,
}))

import { RemoteControlSection as RemoteSettingsPage } from '@/components/settings/pages/settings.remote'
import { TaskCards } from '@/components/task-cards/TaskCards'
import { useTaskCardStore } from '@/stores/useTaskCardStore'
import { NOTICES } from '@/components/settings/pages/remote-copy'
import type { CloudStatus } from '@/api/cloud'
import type { AppBackendStatus } from '@/lib/app-backend'
import { queryClient as appQueryClient } from '@/lib/query-client'
import { cloudPollInterval } from '@/queries/cloud'
import { queryKeys } from '@/queries/keys'
import { useSettingsServer } from '@/__tests__/helpers/settings/server'

const server = useSettingsServer()

const STATUS_URL = 'http://localhost/api/cloud/status'
const LOGIN_URL = 'http://localhost/api/cloud/login'
const LOGOUT_URL = 'http://localhost/api/cloud/logout'
const CANCEL_URL = 'http://localhost/api/cloud/login/cancel'
const JOIN_URL = 'http://localhost/api/cloud/join'
const RECOVERY_URL = 'http://localhost/api/cloud/recovery'
const DEVICES_URL = 'http://localhost/api/cloud/devices'
const PENDING_URL = 'http://localhost/api/cloud/pending'
const BEGIN_URL = 'http://localhost/api/cloud/approve/begin'
const CONFIRM_URL = 'http://localhost/api/cloud/approve/confirm'
const REJECT_URL = 'http://localhost/api/cloud/approve/reject'
const REMOVE_URL = 'http://localhost/api/cloud/devices/remove'
const NUMBER_URL = 'http://localhost/api/cloud/number'
/** Synthetic: not a real account, slot, or secret. */
const INVITE = 'agentd://invite?a=test-account-0000000000&s=test-slot-000000000&k=test-only'
/** Synthetic: not a real device or secret. */
const ADD_LINK = 'agentd://add?c=BCDFGHJK&d=test-device-000000000&k=test-only'
const RECOVER_URL = 'http://localhost/api/cloud/recover'
const ACK_URL = 'http://localhost/api/cloud/recovered/ack'
const NAME_URL = 'http://localhost/api/cloud/devices/name'
const APPROVER_URL = 'http://localhost/api/cloud/devices/approver'
/** Synthetic: the shape of a recovery code, not a real one. */
const RECOVERY_CODE = Array.from({ length: 13 }, () => 'ABCD').join('-')
/** This computer, unnamed, the only approver. */
const SELF = { device_id: 'me', fingerprint: 'k7f2 91ab', signer: true, server: true, client: true, me: true, kind: 'macos', name: null }
/** A phone that can add devices too: signing out leaves someone who can. */
const PHONE_SIGNER = { device_id: 'phone', fingerprint: '9C02 E1B7', signer: true, server: false, client: true, me: false, kind: 'ios', name: 'Pocket' }
/** A phone that cannot add devices. */
const PHONE_MEMBER = { ...PHONE_SIGNER, signer: false }

beforeEach(() => {
  // A connected page lists this computer and no requests unless a test says so.
  server.use(
    http.get(DEVICES_URL, () => HttpResponse.json([SELF])),
    http.get(PENDING_URL, () => HttpResponse.json([])),
  )
})

afterEach(() => {
  cleanup()
  // The names a list shows come from the app's own client.
  appQueryClient.clear()
})

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={queryClient}><RemoteSettingsPage /><TaskCards /></QueryClientProvider>)
}

function serveStatus(status: CloudStatus) {
  server.use(http.get(STATUS_URL, () => HttpResponse.json(status)))
}

const FORBIDDEN = { detail: 'Only this computer can change its account.' }

describe('RemoteSettingsPage', () => {
  it('offers the signed-out computer one card: what it is for and Sign in', async () => {
    serveStatus({ state: 'guest', notice: null })
    renderPage()

    expect(await screen.findByRole('heading', { level: 2, name: 'Use this computer from anywhere' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Sign in' })).toHaveLength(1)
  })

  it('never heads a section "Account": the page is Remote control', async () => {
    for (const status of [
      { state: 'guest', notice: null },
      { state: 'closing', fingerprint: 'f', deletes_at: null },
      { state: 'unavailable', fingerprint: 'f' },
    ] as const) {
      serveStatus(status)
      const { unmount } = renderPage()
      await screen.findAllByRole('heading', { level: 2 })
      expect(screen.queryByRole('heading', { name: 'Account' })).toBeNull()
      unmount()
    }
  })

  it("heads the account's devices Remote control once signed in", async () => {
    serveStatus({ state: 'connected', fingerprint: 'k7f2 91ab', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    renderPage()

    await screen.findByRole('button', { name: /^Details of / })
    expect(screen.getAllByRole('heading', { name: 'Remote control' })).toHaveLength(1)
  })

  it('offers one Sign in and one sentence, with the roles, recovery code and link under More options', async () => {
    serveStatus({ state: 'guest', notice: null })
    renderPage()

    expect(await screen.findByText(/Sign in to open your sessions on this computer from your phone or another computer/)).toBeTruthy()
    expect(screen.getByText('Opens your browser')).toBeTruthy()
    // Nothing else on the path: no roles line, no scan code, no links.
    expect(screen.queryByText(/Use as/)).toBeNull()
    expect(screen.queryByRole('img')).toBeNull()
    expect(document.body.textContent).not.toMatch(/relay|fingerprint|user code/i)
    const more = screen.getByRole('button', { name: 'More options' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(more)
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Use as')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Join with a link' }))
    expect(screen.getByLabelText('Invitation link').getAttribute('type')).toBe('password')
    expect(screen.getByRole('button', { name: 'Use a recovery code' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('starts sign-in with both roles, then waits for the browser on step 1 of 3', async () => {
    let sent: unknown = null
    serveStatus({ state: 'guest', notice: null })
    server.use(
      http.post(LOGIN_URL, async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json({
        state: 'signing_in',
        user_code: 'ABCD-EFGH',
        url: 'https://account.openagentd.dev/device?code=ABCD-EFGH',
        fingerprint: 'k7f2 91ab',
        expires_in: 600,
        })
      }),
    )
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }))

    expect(await screen.findByRole('heading', { name: 'Finish in your browser' })).toBeTruthy()
    expect(sent).toEqual({ server: true, client: true })
    expect(screen.getByText('Step 1 of 3')).toBeTruthy()
    expect(screen.getByText('ABCD-EFGH')).toBeTruthy()
    expect(screen.getByText('k7f2 91ab')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
    // A browser tab opens the page from a link, so no pop-up is blocked.
    const link = screen.getByRole('link', { name: 'Open page' })
    expect(link.getAttribute('href')).toBe('https://account.openagentd.dev/device?code=ABCD-EFGH')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('names a failed sign-in and what to do, with the server text behind Details', async () => {
    serveStatus({ state: 'guest', notice: null })
    server.use(http.post(LOGIN_URL, () => HttpResponse.json({ detail: 'relay: connect ECONNREFUSED 10.0.0.9:443' }, { status: 502 })))
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }))

    expect(await screen.findByText("Couldn't sign in")).toBeTruthy()
    expect(screen.getByText('Check your connection, then retry.')).toBeTruthy()
    expect(screen.queryByText(/ECONNREFUSED/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Details of the error from signing in' }))
    expect(screen.getByText(/ECONNREFUSED/)).toBeTruthy()
  })

  it('says Remote control did not load, with Retry and the server text behind Details', async () => {
    let calls = 0
    server.use(http.get(STATUS_URL, () => {
      calls += 1
      return calls === 1
        ? HttpResponse.json({ detail: 'cloud: keychain locked (errSecInteractionNotAllowed)' }, { status: 500 })
        : HttpResponse.json({ state: 'guest', notice: null })
    }))
    renderPage()

    expect(await screen.findByText("Couldn't load Remote control.")).toBeTruthy()
    expect(screen.queryByText(/keychain/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy()
    expect(screen.queryByText("Couldn't load Remote control.")).toBeNull()
  })

  it("says the account's devices did not load, with Retry and the server text behind Details", async () => {
    serveStatus({ state: 'connected', fingerprint: 'k7f2 91ab', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    let calls = 0
    server.use(http.get(DEVICES_URL, () => {
      calls += 1
      return calls === 1
        ? HttpResponse.json({ detail: 'cloud: 503 from devices endpoint' }, { status: 503 })
        : HttpResponse.json([SELF])
    }))
    renderPage()

    expect(await screen.findByText("Couldn't load your devices.")).toBeTruthy()
    expect(screen.queryByText(/503 from devices/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByText("Couldn't load your devices.")).toBeNull())
    expect(calls).toBe(2)
  })

  it('recovers with the recovery code, then finishes in the browser', async () => {
    let sent: unknown = null
    serveStatus({ state: 'guest', notice: null })
    server.use(http.post(RECOVER_URL, async ({ request }) => {
      sent = await request.json()
      return HttpResponse.json({
        state: 'signing_in', user_code: 'ABCD-EFGH', url: 'https://account.openagentd.dev/device', fingerprint: 'k7f2 91ab', expires_in: 600, recovering: true,
      })
    }))
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'More options' }))
    fireEvent.click(screen.getByRole('button', { name: 'Use a recovery code' }))
    const field = screen.getByLabelText('Recovery code')
    expect(field.getAttribute('type')).toBe('text')
    fireEvent.change(field, { target: { value: 'ABCD-EFGH' } })
    expect(screen.getByText('A recovery code is 13 groups of 4 letters and digits.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(field, { target: { value: ` ${RECOVERY_CODE.toLowerCase()} ` } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

    expect(await screen.findByRole('heading', { name: 'Recovering your account' })).toBeTruthy()
    expect(sent).toEqual({ code: RECOVERY_CODE.toLowerCase(), server: true, client: true })
    expect(screen.getByText('ABCD-EFGH')).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('says the account is back after a recovery, and that the code stays the same', async () => {
    let acked = 0
    serveStatus({ state: 'connected', fingerprint: 'k7f2 91ab', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0, recovered: true })
    server.use(http.post(ACK_URL, () => {
      acked += 1
      return HttpResponse.json({ state: 'connected', fingerprint: 'k7f2 91ab', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    }))
    renderPage()

    expect(await screen.findByText("You're back in.")).toBeTruthy()
    expect(screen.getByText(/Your other devices were signed out/)).toBeTruthy()
    expect(screen.getByText('Your recovery code stays the same. Keep it somewhere safe.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    await waitFor(() => expect(acked).toBe(1))
    await waitFor(() => expect(screen.queryByText("You're back in.")).toBeNull())
  })

  it('has no one-approver note beside the recovered note', async () => {
    serveStatus({ state: 'connected', fingerprint: 'k7f2 91ab', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0, recovered: true })
    renderPage()

    expect(await screen.findByText("You're back in.")).toBeTruthy()
    await screen.findByRole('button', { name: /^Details of / })
    expect(screen.queryByText(/can add devices/)).toBeNull()
  })

  it('opens the recovery code again after a wrong one', async () => {
    serveStatus({ state: 'guest', notice: 'wrong_recovery_code' })
    renderPage()

    expect(await screen.findByText("That recovery code doesn't match this account.")).toBeTruthy()
    expect(screen.getByLabelText('Recovery code')).toBeTruthy()
  })

  it('offers the recovery code from the step that waits for an approver', async () => {
    serveStatus({ state: 'joining', fingerprint: 'k7f2 91ab', code: null })
    server.use(http.post(CANCEL_URL, () => HttpResponse.json({ state: 'guest', notice: null })))
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'No device to approve with? Use your recovery code' }))
    expect(await screen.findByLabelText('Recovery code')).toBeTruthy()
  })

  it('cancels a sign-in and returns to guest', async () => {
    serveStatus({
      state: 'signing_in', user_code: 'ABCD-EFGH', url: 'https://account.openagentd.dev/device', fingerprint: 'k7f2 91ab', expires_in: 600,
    })
    server.use(http.post(CANCEL_URL, () => HttpResponse.json({ state: 'guest', notice: null })))
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeTruthy()
  })

  it('joins with a pasted invitation link and shows what to check on the inviting device', async () => {
    let sent: unknown = null
    serveStatus({ state: 'guest', notice: null })
    server.use(http.post(JOIN_URL, async ({ request }) => {
      sent = await request.json()
      return HttpResponse.json({ state: 'invited', fingerprint: '9C02 E1B7', kind: 'linux' })
    }))
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'More options' }))
    fireEvent.click(screen.getByRole('button', { name: 'Join with a link' }))
    const field = await screen.findByLabelText('Invitation link')
    fireEvent.change(field, { target: { value: 'https://example.invalid/x' } })
    expect(screen.getByText('That is not an invitation link. Copy it again from the inviting device.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Join' }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.change(field, { target: { value: `  ${INVITE}  ` } })
    fireEvent.click(screen.getByRole('button', { name: 'Join' }))
    expect(await screen.findByText('Linux · 9C02 E1B7')).toBeTruthy()
    expect(screen.getByText(/Then choose Add there\./)).toBeTruthy()
    expect(sent).toEqual({ link: INVITE, server: true, client: true })
  })

  it('shows a claimed invitation while the phone decides', async () => {
    serveStatus({ state: 'invited', fingerprint: '9C02 E1B7', kind: null })
    renderPage()
    expect(await screen.findByText('9C02 E1B7')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  })

  it('signs in with both roles on, and with one turned off under More options', async () => {
    const sent: unknown[] = []
    serveStatus({ state: 'guest', notice: null })
    server.use(http.post(LOGIN_URL, async ({ request }) => {
      sent.push(await request.json())
      return HttpResponse.json({ state: 'guest', notice: null })
    }))
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(sent).toEqual([{ server: true, client: true }]))

    fireEvent.click(screen.getByRole('button', { name: 'More options' }))
    fireEvent.click(screen.getByRole('checkbox', { name: /can open my other computers/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    await waitFor(() => expect(sent).toEqual([{ server: true, client: true }, { server: true, client: false }]))
  })

  it('shows no code to compare when the browser returns by itself, until it is asked for', async () => {
    serveStatus({
      state: 'signing_in', user_code: 'BCDF-GHJK', url: 'https://account.openagentd.dev/device?code=BCDF-GHJK',
      return_url: 'https://account.openagentd.dev/device?code=BCDF-GHJK&back=50123', fingerprint: '3F9A 21C4', expires_in: 600,
    })
    const opened: unknown[] = []
    const open = window.open
    window.open = ((url: unknown) => { opened.push(url); return null }) as typeof window.open
    try {
      renderPage()
      expect(await screen.findByText(/OpenAgentd comes back when you are done/)).toBeTruthy()
      expect(screen.queryByText('BCDF-GHJK')).toBeNull()

      fireEvent.click(screen.getByRole('button', { name: 'Use a code instead' }))
      expect(await screen.findByText('BCDF-GHJK')).toBeTruthy()
      expect(screen.getByText('3F9A 21C4')).toBeTruthy()
      expect(opened).toEqual(['https://account.openagentd.dev/device?code=BCDF-GHJK'])
      expect(screen.queryByRole('button', { name: 'Use a code instead' })).toBeNull()
    } finally {
      window.open = open
    }
  })

  it('shows no scan code while signing in: the browser is the one way', async () => {
    serveStatus({
      state: 'signing_in', user_code: 'BCDF-GHJK', url: 'https://account.openagentd.dev/device?code=BCDF-GHJK', fingerprint: '3F9A 21C4', expires_in: 600, add_link: ADD_LINK,
    })
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Finish in your browser' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open page' })).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Cancel' })).toHaveLength(1)
  })

  it('asks to tap Add on the phone once it scanned', async () => {
    serveStatus({ state: 'scanned', fingerprint: '3F9A 21C4' })
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Tap Add on your phone' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  })

  it('sends the number the person picks, once', async () => {
    let sent: unknown = null
    serveStatus({ state: 'confirming', fingerprint: '3F9A 21C4', choices: ['12', '47', '83'] })
    server.use(http.post(NUMBER_URL, async ({ request }) => {
      sent = await request.json()
      return HttpResponse.json({ state: 'connected', fingerprint: '3F9A 21C4', signer: false, server: true, client: true, relay: { state: 'connecting' }, sessions: 0 })
    }))
    renderPage()

    expect(await screen.findByText('Which matching number is on your phone?')).toBeTruthy()
    expect(screen.getByText(/No matching number on your phone\?/)).toBeTruthy()
    expect(screen.getAllByRole('button').filter((b) => /^\d\d$/.test(b.textContent ?? '')).map((b) => b.textContent)).toEqual(['12', '47', '83'])
    fireEvent.click(screen.getByRole('button', { name: '47' }))
    await waitFor(() => expect(sent).toEqual({ number: '47' }))
    expect(await screen.findByText('This computer')).toBeTruthy()
  })

  it('shows another device viewing this server that a number is asked, without the numbers', async () => {
    serveStatus({ state: 'confirming', fingerprint: '3F9A 21C4' })
    renderPage()

    expect(await screen.findByText(/Finish on its own screen/)).toBeTruthy()
    expect(screen.queryByText('Which matching number is on your phone?')).toBeNull()
  })

  it('hides Open page for a url that is not https', async () => {
    serveStatus({ state: 'signing_in', user_code: 'ABCD-EFGH', url: 'http://account.example/device', fingerprint: 'f', expires_in: 600 })
    renderPage()

    expect(await screen.findByText('ABCD-EFGH')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Open page' })).toBeNull()
  })

  it('asks to approve on a device in the account, with the matching code large', async () => {
    serveStatus({ state: 'joining', fingerprint: 'k7f2 91ab', code: '418207' })
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Approve on a device in your account' })).toBeTruthy()
    expect(screen.getByText(/Open OpenAgentd on a computer or phone that can add devices\. It asks to add this computer\. Add it there if it shows this code:/)).toBeTruthy()
    expect(screen.getByText('418 207')).toBeTruthy()
    expect(screen.getByText('Step 2 of 3')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy()
  })

  it('omits the code while there is none', async () => {
    serveStatus({ state: 'joining', fingerprint: 'k7f2 91ab', code: null })
    renderPage()

    expect(await screen.findByText(/It asks to add this computer\. Add it there\./)).toBeTruthy()
    expect(document.querySelector('[data-matching-code]')).toBeNull()
  })

  it.each([
    ['online', { state: 'online' }, 'Reachable from your devices'],
    ['connecting', { state: 'connecting' }, 'Connecting…'],
    ['offline', { state: 'offline' }, 'Offline, retrying'],
    ['paused', { state: 'paused', until: null }, "Paused: today's allowance is used up"],
    ['taken over', { state: 'taken_over' }, 'Another copy of this computer is using its account. Retrying every few minutes'],
  ] as const)('shows a connected account that is %s on this computer\'s row, and the rest under Details', async (_name, relay, text) => {
    serveStatus({ state: 'connected', fingerprint: 'k7f2 91ab', signer: true, relay, sessions: 3 })
    renderPage()

    expect(await screen.findByText(text)).toBeTruthy()
    expect(screen.getByText('This computer')).toBeTruthy()
    // No separate Account panel: the key, role and sessions are under Details.
    expect(screen.queryByText('k7f2 91ab')).toBeNull()
    expect(screen.queryByText('Remote sessions')).toBeNull()
    expect(document.body.textContent).not.toMatch(/relay|fingerprint/i)
    fireEvent.click(screen.getByRole('button', { name: 'Details of This computer' }))
    const details = await screen.findByRole('dialog', { name: 'This computer' })
    expect(details.textContent).toContain('Device IDk7f2 91ab')
    expect(details.textContent).toContain('can add devices')
    expect(details.textContent).toContain('Remote sessions3')
    expect(details.textContent).toContain(`Status${text}`)
  })

  it('says only this computer approves, and lets another device approve too with the app\'s proof', async () => {
    inDesktopApp()
    let promoted: { body: unknown; proof: string | null } | null = null
    serveStatus({ state: 'connected', fingerprint: 'k7f2 91ab', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    server.use(
      http.get(DEVICES_URL, () => HttpResponse.json([SELF, { device_id: 'ph', fingerprint: 'D00D 0001', signer: false, server: false, client: true, me: false, kind: 'ios', name: "Hoang's iPhone" }])),
      http.post(APPROVER_URL, async ({ request }) => {
        promoted = { body: await request.json(), proof: request.headers.get('X-Agentd-Approval') }
        return HttpResponse.json({ state: 'connected', fingerprint: 'k7f2 91ab', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
      }),
    )
    renderPage()

    expect(await screen.findByText('Only this computer can add devices.')).toBeTruthy()
    expect(screen.getByText(/Keep your recovery code safe, or let/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: "Let Hoang's iPhone add devices" }))
    await waitFor(() => expect(promoted).toEqual({ body: { device_id: 'ph' }, proof: 'app-proof' }))
    expect(proofCalls).toEqual([{ action: 'promote', id: 'ph', signer: false, server: false, client: false, reason: 'let a device approve others in your account' }])
  })

  it('says a device left the account when it can no longer be made an approver, and lists the devices again', async () => {
    inDesktopApp()
    let listed = [SELF, { device_id: 'ph', fingerprint: 'D00D 0001', signer: false, server: false, client: true, me: false, kind: 'ios', name: "Hoang's iPhone" }]
    serveStatus({ state: 'connected', fingerprint: 'k7f2 91ab', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    server.use(
      http.get(DEVICES_URL, () => HttpResponse.json(listed)),
      http.post(APPROVER_URL, () => {
        listed = [SELF]
        return HttpResponse.json({ detail: { code: 'device_not_in_account', message: 'That device is no longer in your account.' } }, { status: 409 })
      }),
    )
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: "Let Hoang's iPhone add devices" }))
    expect((await screen.findByRole('alert')).textContent).toContain('That device is no longer in your account.')
    await waitFor(() => expect(screen.queryByRole('button', { name: "Details of Hoang's iPhone" })).toBeNull())
  })

  it('warns at sign-out when this computer is the only approver', async () => {
    serveStatus({ state: 'connected', fingerprint: 'k7f2 91ab', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText(/This computer is the only device that can add devices/)).toBeTruthy()
  })

  it('renames any device in the account, this computer included', async () => {
    inDesktopApp()
    const sent: unknown[] = []
    serveStatus({ state: 'connected', fingerprint: 'k7f2 91ab', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    server.use(
      http.get(DEVICES_URL, () => HttpResponse.json([SELF, { device_id: 'ph', fingerprint: 'D00D 0001', signer: true, server: false, client: true, me: false, kind: 'ios', name: null }])),
      http.post(NAME_URL, async ({ request }) => {
        const body = await request.json() as { device_id: string; name: string | null }
        sent.push(body)
        return HttpResponse.json(body)
      }),
    )
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Details of This computer' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Rename' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: ' Studio ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(sent).toEqual([{ device_id: 'me', name: 'Studio' }]))
  })

  it('shows no approver actions to a computer that cannot approve others', async () => {
    serveStatus({ state: 'connected', fingerprint: 'k7f2 91ab', signer: false, relay: { state: 'online' }, sessions: 0 })
    server.use(http.get(DEVICES_URL, () => HttpResponse.json([
      { ...SELF, signer: false },
      { device_id: 'ph', fingerprint: 'D00D 0001', signer: true, server: false, client: true, me: false, kind: 'ios', name: "Hoang's iPhone" },
    ])))
    renderPage()

    expect(await screen.findByText(/can add devices\./)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add a device' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Let / })).toBeNull()
  })

  it('asks before signing out, then returns to guest', async () => {
    let posts = 0
    serveStatus({ state: 'connected', fingerprint: 'f', signer: true, relay: { state: 'online' }, sessions: 0 })
    server.use(http.get(DEVICES_URL, () => HttpResponse.json([SELF, PHONE_SIGNER])))
    server.use(http.post(LOGOUT_URL, () => {
      posts += 1
      return HttpResponse.json({ state: 'guest', notice: 'signed_out' })
    }))
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText('Sign out of your account?')).toBeTruthy()
    expect(screen.getByText('This device stops being reachable through your account. Local sessions and settings stay.')).toBeTruthy()
    expect(posts).toBe(0)

    const confirm = screen.getAllByRole('button', { name: 'Sign out' }).at(-1)
    if (!confirm) throw new Error('no confirm button')
    fireEvent.click(confirm)
    expect(await screen.findByText(/Signed out\. Local sessions and settings are unchanged\./)).toBeTruthy()
    expect(posts).toBe(1)
  })

  it('will not sign out the only device that can add devices until another can, or the recovery code is kept', async () => {
    let posts = 0
    let promoted: unknown = null
    serveStatus({ state: 'connected', fingerprint: 'f', signer: true, relay: { state: 'online' }, sessions: 0 })
    server.use(
      http.get(DEVICES_URL, () => HttpResponse.json([SELF, PHONE_MEMBER])),
      http.post(APPROVER_URL, async ({ request }) => {
        promoted = await request.json()
        return HttpResponse.json({ ok: true })
      }),
      http.post(LOGOUT_URL, () => {
        posts += 1
        return HttpResponse.json({ state: 'guest', notice: 'signed_out' })
      }),
    )
    renderPage()

    await screen.findAllByText('Pocket')
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('This computer is the only device that can add devices.')
    // The next step leads; signing out needs the recovery code ticked.
    expect(within(dialog).getByRole('button', { name: 'Let Pocket add devices' })).toBeTruthy()
    const anyway = within(dialog).getByRole('button', { name: 'Sign out anyway' }) as HTMLButtonElement
    expect(anyway.disabled).toBe(true)
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'I have my recovery code' }))
    expect(anyway.disabled).toBe(false)
    expect(posts).toBe(0)
    expect(promoted).toBeNull()
    fireEvent.click(anyway)
    await waitFor(() => expect(posts).toBe(1))
  })

  it('shows the deletion date, and keeps Sign out', async () => {
    serveStatus({ state: 'closing', fingerprint: 'f', deletes_at: Date.UTC(2031, 5, 15, 12) })
    renderPage()

    expect(await screen.findByText(/Account scheduled for deletion on .*2031/)).toBeTruthy()
    expect(screen.getByText(/choose Keep account/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
  })

  it('omits the date when none is known', async () => {
    serveStatus({ state: 'closing', fingerprint: 'f', deletes_at: null })
    renderPage()
    expect(await screen.findByText('Account scheduled for deletion.')).toBeTruthy()
  })

  it('shows an unavailable account without the word deactivated', async () => {
    serveStatus({ state: 'unavailable', fingerprint: 'f' })
    renderPage()

    expect(await screen.findByText('Account unavailable.')).toBeTruthy()
    expect(screen.getByText(/Remote control is paused\. Contact OpenAgentd if this continues/)).toBeTruthy()
    expect(document.body.textContent?.toLowerCase()).not.toContain('deactivated')
  })

  it.each([
    ['expired', 'This sign-in code timed out. Show a new one.', 'Sign in again'],
    ['empty_account', /This account has no devices yet/, 'Sign in'],
    ['revoked', 'This device was removed from your account.', 'Sign in'],
    ['deleted', 'Account deleted.', 'Sign in'],
    ['denied', 'Sign-in was denied on the account page.', 'Sign in'],
    ['commit_mismatch', 'Not added. Try again.', 'Sign in'],
    ['join_ended', 'Not added: it was cancelled or already used. Try again.', 'Sign in'],
    ['confirm_mismatch', /the answer didn't match/, 'Sign in'],
    ['invite_invalid', 'That is not an invitation link. Copy it again from the inviting device.', 'Sign in'],
    ['signed_out', 'Signed out. Local sessions and settings are unchanged.', 'Sign in'],
    ['rate_limited', 'OpenAgentd is getting too many requests from this network. Try again in a few minutes.', 'Sign in'],
    ['too_many_pending', '3 devices are already waiting to join; wait a few minutes or turn them down on a device that can add devices.', 'Sign in'],
    ['device_limit', 'Your account has 10 devices; remove one first.', 'Sign in'],
    ['device_exists', /already in your account or waiting to join/, 'Sign in'],
    ['account_closing', 'Account scheduled for deletion.', 'Sign in'],
    ['account_unavailable', 'Account unavailable.', 'Sign in'],
    ['unreachable', "Couldn't reach OpenAgentd. Check your network and try again.", 'Sign in'],
    ['failed', /Couldn't sign in on this device/, 'Sign in'],
    ['wrong_recovery_code', "That recovery code doesn't match this account.", 'Sign in'],
    ['wrong_number', "Not added: that wasn't the matching number. Try again.", 'Sign in'],
  ] as const)('shows the %s notice to a guest', async (notice, text, button) => {
    serveStatus({ state: 'guest', notice })
    renderPage()

    expect(await screen.findByText(text)).toBeTruthy()
    expect(screen.getByRole('button', { name: button })).toBeTruthy()
  })

  it('says how long to wait when the cloud asked for a wait', async () => {
    serveStatus({ state: 'guest', notice: 'rate_limited', retry_after: 120 })
    renderPage()

    expect(await screen.findByText('OpenAgentd is getting too many requests from this network. Try again in 2 minutes.')).toBeTruthy()
  })

  it('words every notice without em or en dashes', () => {
    for (const copy of Object.values(NOTICES)) {
      expect(`${copy.title ?? ''} ${copy.body}`).not.toMatch(/[\u2013\u2014]/)
    }
  })

  it('shows the hint and no buttons when this computer cannot change the account', async () => {
    serveStatus({ state: 'guest', notice: null })
    server.use(http.post(LOGIN_URL, () => HttpResponse.json(FORBIDDEN, { status: 403 })))
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }))

    // Where to change it instead: the Account devices page on that computer, the CLI only without the app.
    expect(await screen.findByText(/Change this computer's Remote control in Settings → Account devices on that computer/)).toBeTruthy()
    expect(screen.getByText('agentd remote login')).toBeTruthy()
    // The status stays; only the actions go.
    expect(screen.getByText(/Sign in to open your sessions on this computer/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'More options' })).toBeNull()
    expect(screen.queryByLabelText('Invitation link')).toBeNull()
    expect(screen.queryByText(FORBIDDEN.detail)).toBeNull()
  })

  it('keeps a connected status read-only when sign out is forbidden', async () => {
    serveStatus({ state: 'connected', fingerprint: 'f', signer: true, relay: { state: 'online' }, sessions: 1 })
    server.use(http.get(DEVICES_URL, () => HttpResponse.json([SELF, PHONE_SIGNER])))
    server.use(http.post(LOGOUT_URL, () => HttpResponse.json(FORBIDDEN, { status: 403 })))
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    const confirm = screen.getAllByRole('button', { name: 'Sign out' }).at(-1)
    if (!confirm) throw new Error('no confirm button')
    fireEvent.click(confirm)

    expect(await screen.findByText(/Change this computer's Remote control in Settings → Account devices on that computer/)).toBeTruthy()
    expect(screen.getByText('Signed in')).toBeTruthy()
    expect(screen.getByText('Reachable from your devices')).toBeTruthy()
  })
})

/** Calls to the desktop app's `cloud_approval_proof`, and what it answers. */
let proofCalls: Array<Record<string, unknown>> = []
let proofAnswer: string | null = 'app-proof'
/** What the shell answers `app_backend_status` with; null: a shell that does not say. */
let backendStatus: AppBackendStatus | null = null
let rememberedNames: Array<Record<string, unknown>> = []
const realPlatform = Object.getOwnPropertyDescriptor(window.navigator, 'platform')

/**
 * Runs the page as the desktop app on a Mac would. Its account calls go
 * through the shell (`desktop_cloud_call`), which passes them, with the
 * app's proof, to the built-in server: here, the same fake routes.
 */
function inDesktopApp() {
  ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async (command: string, args: Record<string, unknown>) => {
      if (command === 'desktop_cloud_call') {
        const headers: Record<string, string> = {}
        if (args.body !== null && args.body !== undefined) headers['Content-Type'] = 'application/json'
        if (typeof args.proof === 'string') headers['X-Agentd-Approval'] = args.proof
        const res = await fetch(`http://localhost/api/cloud${String(args.path)}`, {
          method: String(args.method),
          headers,
          body: args.body === null || args.body === undefined ? undefined : JSON.stringify(args.body),
        })
        return { status: res.status, body: await res.text() }
      }
      if (command === 'app_backend_status' && backendStatus) return backendStatus
      if (command === 'app_remember_computer_name' && backendStatus) {
        rememberedNames.push(args)
        backendStatus = { ...backendStatus, computer_names: { ...backendStatus.computer_names, [String(args.key)]: String(args.name) } }
        return backendStatus
      }
      if (command !== 'cloud_approval_proof') throw new Error(`unexpected command: ${command}`)
      proofCalls.push(args)
      return proofAnswer
    },
    transformCallback: () => 0,
  }
  Object.defineProperty(window.navigator, 'platform', { value: 'MacIntel', configurable: true })
}

describe('a computer that creates the account or approves devices', () => {
  beforeEach(() => {
    proofCalls = []
    proofAnswer = 'app-proof'
    backendStatus = null
    rememberedNames = []
  })

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
    if (realPlatform) Object.defineProperty(window.navigator, 'platform', realPlatform)
    else delete (window.navigator as unknown as Record<string, unknown>).platform
  })

  it('shows the recovery code once and sends the two groups typed back', async () => {
    let sent: unknown = null
    serveStatus({ state: 'recovery', code: 'AAAA-BBBB-CCCC', check: [1, 3] })
    server.use(http.post(RECOVERY_URL, async ({ request }) => {
      sent = await request.json()
      return HttpResponse.json({ state: 'connected', fingerprint: 'f', signer: true, server: true, client: true, relay: { state: 'connecting' }, sessions: 0 })
    }))
    renderPage()

    expect(await screen.findByRole('heading', { name: 'Save your recovery code' })).toBeTruthy()
    expect(screen.getByText('Step 2 of 3')).toBeTruthy()
    expect(screen.getByText('AAAA BBBB CCCC')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Copy instead' }))
    fireEvent.click(await screen.findByRole('button', { name: 'I saved it' }))
    fireEvent.change(screen.getByLabelText('Type group 1'), { target: { value: 'AAAA' } })
    fireEvent.change(screen.getByLabelText('Type group 3'), { target: { value: 'CCCC' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    // Done, said once, with the next job: adding a phone.
    expect(await screen.findByText('This computer is in your account.')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Your phone' })).toBeTruthy()
    expect(sent).toEqual({ first: 'AAAA', second: 'CCCC' })
    // The passive card shows no code and asks for no slot before the click.
    expect(screen.queryByRole('img', { name: 'QR code to get the app' })).toBeNull()
    expect(screen.queryByRole('img', { name: 'Invitation QR code' })).toBeNull()
    server.use(
      http.post('http://localhost/api/cloud/invite/start', () => HttpResponse.json({ link: INVITE, slot_id: 'test-slot-000000000', expires_at: Date.now() + 600_000 })),
      http.post('http://localhost/api/cloud/invite/poll', () => HttpResponse.json({ state: 'waiting' })),
      http.post('http://localhost/api/cloud/invite/cancel', () => HttpResponse.json({ state: 'connected', fingerprint: 'f', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Add your phone' }))
    expect(await screen.findByRole('img', { name: 'Invitation QR code' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Get the app' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    await waitFor(() => expect(screen.queryByText('This computer is in your account.')).toBeNull())
    expect(await screen.findByText('Only this computer can add devices.')).toBeTruthy()
  })

  it('shows another device that the account is being set up, without the code', async () => {
    serveStatus({ state: 'recovery' })
    renderPage()
    expect(await screen.findByText(/setting up a new account/)).toBeTruthy()
  })

  it('lists the devices and the requests waiting, with a device’s key and role under Details', async () => {
    inDesktopApp()
    serveStatus({ state: 'connected', fingerprint: 'AA11 BB22', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    server.use(
      http.get(DEVICES_URL, () => HttpResponse.json([
        { device_id: 'me', fingerprint: 'AA11 BB22', signer: true, server: true, client: true, me: true, kind: 'macos' },
        { device_id: 'ci', fingerprint: 'C1C1 0000', signer: false, server: true, client: false, me: false, kind: 'linux' },
      ])),
      http.get(PENDING_URL, () => HttpResponse.json([
        { enrollment_id: 'enr-1', fingerprint: '9C02 E1B7', country: null, created_at: null, expires_at: null, kind: 'ios', server: false, client: true },
      ])),
    )
    renderPage()

    expect(await screen.findByText('Linux · C1C1 0000')).toBeTruthy()
    // A row is a title and one status line.
    expect(screen.getByText('This computer')).toBeTruthy()
    expect(screen.queryByText('Server')).toBeNull()
    expect(screen.queryByText('Approver')).toBeNull()
    expect(await screen.findByText('Wants to join')).toBeTruthy()
    expect(screen.getByText('Asks to open your computers')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove Linux · C1C1 0000' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Details of Linux · C1C1 0000' }))
    const details = await screen.findByRole('dialog', { name: 'Linux · C1C1 0000' })
    expect(details.textContent).toContain('SystemLinux')
    expect(details.textContent).toContain('Device IDC1C1 0000')
    expect(details.textContent).toContain('SharingCan be opened by your devices')
  })

  it('titles each computer by its name, and still asks to remove one by its system and key', async () => {
    inDesktopApp()
    backendStatus = {
      base_url: 'http://127.0.0.1:49545', mode: 'bundled', sidecar_running: true, external: false, supports_bundled: true, servers: [],
      computer_names: { 'built-in': 'studio-mini', ci: 'build-box' },
    }
    serveStatus({ state: 'connected', fingerprint: 'AA11 BB22', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    server.use(http.get(DEVICES_URL, () => HttpResponse.json([
      { device_id: 'me', fingerprint: 'AA11 BB22', signer: true, server: true, client: true, me: true, kind: 'macos' },
      { device_id: 'ci', fingerprint: 'C1C1 0000', signer: false, server: true, client: false, me: false, kind: 'linux', online: true },
      { device_id: 'ph', fingerprint: 'D00D 0001', signer: false, server: false, client: true, me: false, kind: 'ios' },
    ])))
    renderPage()

    expect(await screen.findByText('build-box')).toBeTruthy()
    expect(screen.getByText('studio-mini')).toBeTruthy()
    expect(screen.getByText('Online')).toBeTruthy()
    // A phone has no name to give: its system and key.
    expect(screen.getByText('iOS · D00D 0001')).toBeTruthy()
    expect(screen.queryByText(/C1C1 0000/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Remove build-box' }))
    const confirm = await screen.findByRole('dialog', { name: 'Remove this device?' })
    expect(confirm.textContent).toContain('Linux · C1C1 0000')
    expect(confirm.textContent).toContain('It stops reaching your devices through your account.')
  })

  it('renames this computer from its Details while the app is on its own server', async () => {
    inDesktopApp()
    backendStatus = {
      base_url: 'http://localhost', mode: 'bundled', sidecar_running: true, external: false, supports_bundled: true, servers: [],
      computer_names: { 'built-in': 'studio-mini' },
    }
    appQueryClient.setQueryData(queryKeys.health(), { status: 'ok', version: '3.54.0', capabilities: ['api.server_name'] })
    let sent: unknown = null
    serveStatus({ state: 'connected', fingerprint: 'AA11 BB22', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    server.use(
      http.get(DEVICES_URL, () => HttpResponse.json([
        { device_id: 'me', fingerprint: 'AA11 BB22', signer: true, server: true, client: true, me: true, kind: 'macos' },
      ])),
      http.put('http://localhost/api/server/name', async ({ request }) => {
        sent = await request.json()
        return HttpResponse.json({ name: 'Work', default: 'studio-mini', custom: true })
      }),
    )
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Details of studio-mini' }))
    const details = await screen.findByRole('dialog', { name: 'studio-mini' })
    expect(details.textContent).toContain('Device IDAA11 BB22')
    expect(details.textContent).toContain('SharingCan be opened, and opens other computers · can add devices')
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Work' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(rememberedNames).toEqual([{ key: 'built-in', name: 'Work' }]))
    expect(sent).toEqual({ name: 'Work' })
    expect(await screen.findByRole('button', { name: 'Details of Work' })).toBeTruthy()
  })

  it('says where this computer is renamed while the window is on another server', async () => {
    inDesktopApp()
    backendStatus = {
      base_url: 'http://192.168.1.30:4082', mode: 'external', sidecar_running: true, external: true, supports_bundled: true, servers: [],
      computer_names: { 'built-in': 'studio-mini' },
    }
    appQueryClient.setQueryData(queryKeys.health(), { status: 'ok', version: '3.54.0', capabilities: ['api.server_name'] })
    serveStatus({ state: 'connected', fingerprint: 'AA11 BB22', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    server.use(http.get(DEVICES_URL, () => HttpResponse.json([
      { device_id: 'me', fingerprint: 'AA11 BB22', signer: true, server: true, client: true, me: true, kind: 'macos' },
    ])))
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Details of studio-mini' }))
    const details = await screen.findByRole('dialog', { name: 'studio-mini' })
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull()
    expect(details.textContent).toContain('Open this computer to rename it.')
  })

  it('approves a request with the code, never adding a role it did not ask for', async () => {
    inDesktopApp()
    let confirmed: unknown = null
    let proof: string | null = null
    serveStatus({ state: 'connected', fingerprint: 'f', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    server.use(
      http.get(PENDING_URL, () => HttpResponse.json([
        { enrollment_id: 'enr-1', fingerprint: '9C02 E1B7', country: null, created_at: null, expires_at: null, kind: 'ios', server: false, client: true },
      ])),
      http.post(BEGIN_URL, () => HttpResponse.json({ code: '418207', server: false, client: true })),
      http.post(CONFIRM_URL, async ({ request }) => {
        confirmed = await request.json()
        proof = request.headers.get('X-Agentd-Approval')
        return HttpResponse.json({ state: 'connected', fingerprint: 'f', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
      }),
      http.post(REJECT_URL, () => HttpResponse.json({ state: 'connected', fingerprint: 'f', signer: true, relay: { state: 'online' }, sessions: 0 })),
    )
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }))
    expect(await screen.findByText('418 207')).toBeTruthy()
    const serverBox = screen.getByRole('checkbox', { name: /My other devices can open/ }) as HTMLInputElement
    expect(serverBox.checked).toBe(false)
    expect(serverBox.disabled).toBe(true)
    // A device that opens sessions has someone at it: it approves too by default.
    expect((screen.getByRole('checkbox', { name: 'Can add devices' }) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(confirmed).toEqual({ enrollment_id: 'enr-1', signer: true, server: false, client: true }))
    // The app confirmed with the person, then proved exactly this request.
    expect(proofCalls).toEqual([{ action: 'approve', id: 'enr-1', signer: true, server: false, client: true, reason: 'add a device to your account' }])
    expect(proof).toBe('app-proof')
  })

  it('adds nothing when the person cancels Touch ID', async () => {
    inDesktopApp()
    proofAnswer = null
    let confirmed = false
    serveStatus({ state: 'connected', fingerprint: 'f', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    server.use(
      http.get(PENDING_URL, () => HttpResponse.json([
        { enrollment_id: 'enr-1', fingerprint: '9C02 E1B7', country: null, created_at: null, expires_at: null, kind: 'ios', server: false, client: true },
      ])),
      http.post(BEGIN_URL, () => HttpResponse.json({ code: '418207', server: false, client: true })),
      http.post(CONFIRM_URL, () => {
        confirmed = true
        return HttpResponse.json({})
      }),
      http.post(REJECT_URL, () => HttpResponse.json({ state: 'connected', fingerprint: 'f', signer: true, relay: { state: 'online' }, sessions: 0 })),
    )
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Review' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add' }))
    expect(await screen.findByText('Not confirmed. Nothing was added.')).toBeTruthy()
    expect(confirmed).toBe(false)
  })

  it('removes a device with the app\'s proof for that device', async () => {
    inDesktopApp()
    let removed: { body: unknown; proof: string | null } | null = null
    serveStatus({ state: 'connected', fingerprint: 'f', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    server.use(
      http.get(DEVICES_URL, () => HttpResponse.json([
        { device_id: 'me', fingerprint: 'AA11 BB22', signer: true, server: true, client: true, me: true, kind: 'macos' },
        { device_id: 'ci', fingerprint: 'C1C1 0000', signer: false, server: true, client: false, me: false, kind: 'linux' },
      ])),
      http.post(REMOVE_URL, async ({ request }) => {
        removed = { body: await request.json(), proof: request.headers.get('X-Agentd-Approval') }
        return HttpResponse.json({ state: 'connected', fingerprint: 'f', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
      }),
    )
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Remove Linux · C1C1 0000' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove device' }))
    await waitFor(() => expect(removed).toEqual({ body: { device_id: 'ci' }, proof: 'app-proof' }))
    expect(proofCalls).toEqual([{ action: 'remove', id: 'ci', signer: false, server: false, client: false, reason: 'remove a device from your account' }])
  })

  it('in a plain browser, says where to approve instead of offering buttons that would fail', async () => {
    serveStatus({ state: 'connected', fingerprint: 'AA11 BB22', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    server.use(
      http.get(DEVICES_URL, () => HttpResponse.json([
        { device_id: 'me', fingerprint: 'AA11 BB22', signer: true, server: true, client: true, me: true, kind: 'macos' },
        { device_id: 'ci', fingerprint: 'C1C1 0000', signer: false, server: true, client: false, me: false, kind: 'linux' },
      ])),
      http.get(PENDING_URL, () => HttpResponse.json([
        { enrollment_id: 'enr-1', fingerprint: '9C02 E1B7', country: null, created_at: null, expires_at: null, kind: 'ios', server: false, client: true },
      ])),
    )
    renderPage()

    expect(await screen.findByText('Approve in the OpenAgentd app on this computer, or run agentd remote approve in Terminal.')).toBeTruthy()
    expect(screen.getByText('Remove devices in the OpenAgentd app on this computer.')).toBeTruthy()
    expect(screen.getByText('Asks to open your computers')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull()
  })

  it('shows no device list to another device viewing this server', async () => {
    serveStatus({ state: 'connected', fingerprint: 'f', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 })
    server.use(http.get(DEVICES_URL, () => HttpResponse.json(FORBIDDEN, { status: 403 })))
    renderPage()

    expect(await screen.findByText('Signed in')).toBeTruthy()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByText('Devices')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says when other devices cannot open this computer', async () => {
    serveStatus({ state: 'connected', fingerprint: 'f', signer: false, server: false, client: true, relay: { state: 'off' }, sessions: 0 })
    server.use(http.get(DEVICES_URL, () => HttpResponse.json([{ ...SELF, signer: false, server: false }])))
    renderPage()
    expect(await screen.findByText('Your other devices cannot open it')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Details of This computer' }))
    expect((await screen.findByRole('dialog')).textContent).toContain('Opens your other computers')
  })

  describe('Add a device (an invitation QR code)', () => {
    const START_URL = 'http://localhost/api/cloud/invite/start'
    const POLL_URL = 'http://localhost/api/cloud/invite/poll'
    const ADD_URL = 'http://localhost/api/cloud/invite/add'
    const CANCEL_INVITE_URL = 'http://localhost/api/cloud/invite/cancel'
    const SLOT = 'test-slot-000000000'
    const CONNECTED: CloudStatus = { state: 'connected', fingerprint: 'f', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 }
    let seen: Array<{ url: string; body: unknown; proof: string | null }> = []

    // Leaving the card cancels its invitation a tick later: land it before the server closes.
    afterEach(async () => {
      cleanup()
      useTaskCardStore.setState({ invite: null, open: null })
      await new Promise((resolve) => setTimeout(resolve, 5))
    })

    function serveInvite() {
      seen = []
      const record = async (request: Request) => {
        const text = await request.text()
        seen.push({ url: request.url, body: text ? JSON.parse(text) : null, proof: request.headers.get('X-Agentd-Approval') })
      }
      server.use(
        http.post(START_URL, async ({ request }) => {
          await record(request)
          return HttpResponse.json({ link: INVITE, slot_id: SLOT, expires_at: Date.now() + 600_000 })
        }),
        http.post(POLL_URL, async ({ request }) => {
          await record(request)
          return HttpResponse.json({ state: 'candidate', candidate: { enrollment_id: 'enr-9', fingerprint: '5D1E 0A77', kind: 'ios', server: false, client: true } })
        }),
        http.post(ADD_URL, async ({ request }) => {
          await record(request)
          return HttpResponse.json(CONNECTED)
        }),
        http.post(CANCEL_INVITE_URL, async ({ request }) => {
          await record(request)
          return HttpResponse.json(CONNECTED)
        }),
      )
    }
    const to = (path: string) => seen.filter((s) => s.url.endsWith(path))
    /** Opens the card: an explicit click asks for the invitation right away. */
    const openCode = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Add a device' }))
      await screen.findByRole('region', { name: 'Add a device' })
    }

    it('asks for no invitation until Add a device is chosen, then opens the code to scan at once', async () => {
      inDesktopApp()
      serveStatus(CONNECTED)
      serveInvite()
      server.use(http.post(POLL_URL, () => HttpResponse.json({ state: 'waiting' })))
      renderPage()

      await screen.findByRole('button', { name: 'Add a device' })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(seen).toEqual([])
      expect(screen.queryByRole('img', { name: 'QR code to get the app' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Add a device' }))
      expect(await screen.findByRole('img', { name: 'Invitation QR code' })).toBeTruthy()
      expect(screen.queryByRole('img', { name: 'QR code to get the app' })).toBeNull()
      expect(to('/invite/start')).toHaveLength(1)
      expect(to('/invite/start')[0].proof).toBe('app-proof')
    })

    it('Get the app swaps the code for the download QR and cancels it, and Show a new code asks for a fresh one', async () => {
      inDesktopApp()
      serveStatus(CONNECTED)
      serveInvite()
      server.use(http.post(POLL_URL, () => HttpResponse.json({ state: 'waiting' })))
      renderPage()

      await openCode()
      fireEvent.click(screen.getByRole('button', { name: 'Get the app' }))
      expect(await screen.findByRole('img', { name: 'QR code to get the app' })).toBeTruthy()
      expect(screen.getByText('openagentd.dev/mobile')).toBeTruthy()
      expect(screen.queryByRole('img', { name: 'Invitation QR code' })).toBeNull()
      await waitFor(() => expect(to('/invite/cancel')).toHaveLength(1))
      expect(to('/invite/start')).toHaveLength(1)

      fireEvent.click(screen.getByRole('button', { name: 'Show a new code' }))
      expect(await screen.findByRole('img', { name: 'Invitation QR code' })).toBeTruthy()
      expect(screen.queryByRole('img', { name: 'QR code to get the app' })).toBeNull()
      expect(to('/invite/start')).toHaveLength(2)
    })

    it('waits for the cancellation to land before a fresh code, so it cannot cancel the new invitation', async () => {
      inDesktopApp()
      serveStatus(CONNECTED)
      // What happened, in order: a start asked for while the cancellation is
      // still landing would let the server cancel the fresh slot instead.
      const events: string[] = []
      server.use(
        http.post(START_URL, () => {
          events.push('start')
          return HttpResponse.json({ link: INVITE, slot_id: SLOT, expires_at: Date.now() + 600_000 })
        }),
        http.post(CANCEL_INVITE_URL, async () => {
          events.push('cancel asked')
          await new Promise((resolve) => setTimeout(resolve, 30))
          events.push('cancel settled')
          return HttpResponse.json(CONNECTED)
        }),
        http.post(POLL_URL, () => HttpResponse.json({ state: 'waiting' })),
      )
      renderPage()

      await openCode()
      fireEvent.click(screen.getByRole('button', { name: 'Get the app' }))
      fireEvent.click(screen.getByRole('button', { name: 'Show a new code' }))
      await waitFor(() => expect(events).toContain('cancel settled'))
      await waitFor(() => expect(events.filter((e) => e === 'start')).toHaveLength(2))
      expect(events.indexOf('cancel settled')).toBeLessThan(events.lastIndexOf('start'))
    })

    it('folds to one line without asking for another invitation, and opens the same code again', async () => {
      inDesktopApp()
      serveStatus(CONNECTED)
      serveInvite()
      server.use(http.post(POLL_URL, () => HttpResponse.json({ state: 'waiting' })))
      renderPage()

      await openCode()
      fireEvent.click(screen.getByRole('button', { name: 'Fold' }))
      expect(await screen.findByText('Waiting for your new device')).toBeTruthy()
      expect(screen.queryByRole('img', { name: 'Invitation QR code' })).toBeNull()
      expect(to('/invite/start')).toHaveLength(1)
      expect(to('/invite/cancel')).toHaveLength(0)
      fireEvent.click(screen.getByRole('button', { name: 'Open' }))
      expect(await screen.findByRole('img', { name: 'Invitation QR code' })).toBeTruthy()
      expect(to('/invite/start')).toHaveLength(1)
    })

    it('keeps the code when the window is hidden, and cancels it on Cancel invitation', async () => {
      inDesktopApp()
      serveStatus(CONNECTED)
      serveInvite()
      server.use(http.post(POLL_URL, () => HttpResponse.json({ state: 'waiting' })))
      renderPage()

      await openCode()
      expect(await screen.findByRole('img', { name: 'Invitation QR code' })).toBeTruthy()
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
      try {
        fireEvent(document, new Event('visibilitychange'))
        await new Promise((resolve) => setTimeout(resolve, 20))
      } finally {
        delete (document as { visibilityState?: unknown }).visibilityState
      }
      expect(screen.getByRole('img', { name: 'Invitation QR code' })).toBeTruthy()
      expect(to('/invite/cancel')).toHaveLength(0)

      fireEvent.click(screen.getByRole('button', { name: 'Cancel invitation' }))
      await waitFor(() => expect(to('/invite/cancel')).toHaveLength(1))
    })

    it('shows the QR code with the app\'s proof, then adds the device that scanned it after Touch ID', async () => {
      inDesktopApp()
      serveStatus(CONNECTED)
      serveInvite()
      renderPage()

      await openCode()
      expect(screen.getByRole('region', { name: 'Add a device' })).toBeTruthy()
      fireEvent.click(await screen.findByRole('button', { name: 'Review device' }))
      const question = await screen.findByRole('dialog')
      expect(screen.getByText('This computer checks every device before it joins.')).toBeTruthy()
      expect(await screen.findByText('iOS · 5D1E 0A77')).toBeTruthy()
      // What adding it would let it do: it opens computers, and can add devices.
      expect(screen.getByText('Asks to open your computers.')).toBeTruthy()
      expect(screen.getByText('It can add devices.')).toBeTruthy()
      expect(screen.getByText('Add it only if the new device shows the same Device ID.')).toBeTruthy()
      expect(to('/invite/start')[0].proof).toBe('app-proof')
      expect(to('/invite/poll')[0]).toEqual({ url: POLL_URL, body: { slot_id: SLOT }, proof: 'app-proof' })
      expect(proofCalls.slice(0, 2)).toEqual([
        { action: 'invite', id: 'start', signer: false, server: false, client: false, reason: 'show an invitation' },
        { action: 'invite', id: SLOT, signer: false, server: false, client: false, reason: 'show an invitation' },
      ])
      expect(to('/invite/add')).toHaveLength(0)

      fireEvent.click(screen.getByRole('button', { name: 'Add' }))
      await waitFor(() => expect(to('/invite/add')).toHaveLength(1))
      expect(to('/invite/add')[0]).toEqual({ url: ADD_URL, body: { enrollment_id: 'enr-9', signer: true, server: false, client: true }, proof: 'app-proof' })
      expect(proofCalls.at(-1)).toEqual({ action: 'approve', id: 'enr-9', signer: true, server: false, client: true, reason: 'add a device to your account' })
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(question.isConnected).toBe(false)
      expect(to('/invite/cancel')).toHaveLength(0)
    })

    it('adds nothing when Touch ID is cancelled, and closing the question cancels nothing', async () => {
      inDesktopApp()
      serveStatus(CONNECTED)
      serveInvite()
      renderPage()

      await openCode()
      fireEvent.click(await screen.findByRole('button', { name: 'Review device' }))
      expect(await screen.findByText('iOS · 5D1E 0A77')).toBeTruthy()
      proofAnswer = null
      fireEvent.click(screen.getByRole('button', { name: 'Add' }))
      await waitFor(() => expect(proofCalls.at(-1)?.action).toBe('approve'))
      expect(to('/invite/add')).toHaveLength(0)
      expect(screen.getByRole('dialog')).toBeTruthy()

      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(to('/invite/cancel')).toHaveLength(0)
      expect(screen.getByRole('button', { name: 'Review device' })).toBeTruthy()
    })

    it('keeps the link behind the password warning, groups the join instructions there, and keeps the matching code as the fallback', async () => {
      inDesktopApp()
      serveStatus(CONNECTED)
      serveInvite()
      server.use(http.post(POLL_URL, () => HttpResponse.json({ state: 'waiting' })))
      renderPage()

      await openCode()
      expect(await screen.findByRole('img', { name: 'Invitation QR code' })).toBeTruthy()
      expect(screen.queryByText(INVITE)).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: "Can't scan? Use a link" }))
      expect(screen.getByText('This link works like a password')).toBeTruthy()
      // The grouped instructions sit with the warning; the link stays hidden.
      expect(screen.queryByText(INVITE)).toBeNull()
      expect(screen.getByText('Another computer or server')).toBeTruthy()
      expect(screen.getByText(/More options/)).toBeTruthy()
      expect(screen.getByText('Join with a link')).toBeTruthy()
      expect(screen.getByText(/hidden prompt/)).toBeTruthy()
      // Each command names itself and nothing else: no secret sits in one.
      for (const command of ['agentd remote join', 'agentd server start --cloud', 'agentd remote login']) {
        expect(screen.getByText(command).textContent).toBe(command)
      }
      // Moving through the instructions asks for no new invitation.
      expect(to('/invite/start')).toHaveLength(1)
      fireEvent.click(screen.getByRole('button', { name: 'Back' }))
      expect(await screen.findByRole('img', { name: 'Invitation QR code' })).toBeTruthy()
      expect(to('/invite/start')).toHaveLength(1)

      fireEvent.click(screen.getByRole('button', { name: "Can't scan? Use a link" }))
      fireEvent.click(screen.getByRole('button', { name: 'Show link' }))
      expect(screen.getByText(INVITE)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Show QR code' }))
      fireEvent.click(screen.getByRole('button', { name: 'Use a matching code instead' }))
      expect(screen.getByText(/check the matching code is the same on both screens/)).toBeTruthy()
      expect(to('/invite/start')).toHaveLength(1)
    })

    it('says someone else has the invitation when two devices prove it', async () => {
      inDesktopApp()
      serveStatus(CONNECTED)
      serveInvite()
      server.use(http.post(POLL_URL, () => HttpResponse.json({ state: 'compromised' })))
      renderPage()

      await openCode()
      expect(await screen.findByText(/Someone else has this invitation, so nobody was added/)).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Show a new code' })).toBeTruthy()
    })

    it('asks only to be opened for a candidate that asked for no client role', async () => {
      inDesktopApp()
      serveStatus(CONNECTED)
      serveInvite()
      server.use(http.post(POLL_URL, () => HttpResponse.json({ state: 'candidate', candidate: { enrollment_id: 'enr-8', fingerprint: '3F9A 21C4', kind: 'macos', server: true, client: false } })))
      renderPage()

      await openCode()
      fireEvent.click(await screen.findByRole('button', { name: 'Review device' }))
      const question = await screen.findByRole('dialog')
      expect(within(question).getByText('macOS · 3F9A 21C4')).toBeTruthy()
      expect(within(question).getByText('Asks to be opened by your devices.')).toBeTruthy()
      expect(question.textContent).not.toContain('add devices')
      expect(question.textContent).not.toContain('open your computers')
    })

    it('claims no roles for a candidate whose shell reports none', async () => {
      inDesktopApp()
      serveStatus(CONNECTED)
      serveInvite()
      server.use(http.post(POLL_URL, () => HttpResponse.json({ state: 'candidate', candidate: { enrollment_id: 'enr-7', fingerprint: 'C1C1 0000', kind: 'linux' } })))
      renderPage()

      await openCode()
      fireEvent.click(await screen.findByRole('button', { name: 'Review device' }))
      const question = await screen.findByRole('dialog')
      expect(within(question).getByText('Linux · C1C1 0000')).toBeTruthy()
      expect(question.textContent).not.toContain('Asks to')
      expect(within(question).getByText('Add it only if the new device shows the same Device ID.')).toBeTruthy()
    })

    it('is not offered in a plain browser, which has no proof to give', async () => {
      serveStatus(CONNECTED)
      renderPage()
      expect(await screen.findByText('This computer')).toBeTruthy()
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(screen.queryByRole('button', { name: 'Add a device' })).toBeNull()
    })
  })
})

describe('cloudPollInterval', () => {
  const signingIn: CloudStatus = { state: 'signing_in', user_code: 'X', url: 'https://a.b/c', fingerprint: 'f', expires_in: 1 }

  it('polls every 2000 ms only while signing in or joining', () => {
    expect(cloudPollInterval(signingIn)).toBe(2000)
    expect(cloudPollInterval({ state: 'joining', fingerprint: 'f', code: null })).toBe(2000)
    expect(cloudPollInterval({ state: 'invited', fingerprint: 'f', kind: null })).toBe(2000)
    expect(cloudPollInterval({ state: 'scanned', fingerprint: 'f' })).toBe(2000)
    expect(cloudPollInterval({ state: 'confirming', fingerprint: 'f', choices: ['1', '2', '3'] })).toBe(2000)
  })

  it('polls while connected but the relay is still connecting', () => {
    expect(cloudPollInterval({ state: 'connected', fingerprint: 'f', signer: true, relay: { state: 'connecting' }, sessions: 0 })).toBe(2000)
    expect(cloudPollInterval({ state: 'connected', fingerprint: 'f', signer: false, server: false, client: false, relay: { state: 'connecting' }, sessions: 0 })).toBe(2000)
  })

  it.each<CloudStatus | undefined>([
    undefined,
    { state: 'guest', notice: null },
    { state: 'connected', fingerprint: 'f', signer: true, relay: { state: 'online' }, sessions: 0 },
    { state: 'connected', fingerprint: 'f', signer: true, relay: { state: 'taken_over' }, sessions: 0 },
    { state: 'connected', fingerprint: 'f', signer: true, relay: { state: 'offline' }, sessions: 0 },
    { state: 'closing', fingerprint: 'f', deletes_at: null },
    { state: 'unavailable', fingerprint: 'f' },
  ])('does not poll for %o', (status) => {
    expect(cloudPollInterval(status)).toBe(false)
  })
})
