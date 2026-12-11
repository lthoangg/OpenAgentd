/** The usage count's one-time notice (``UsageCountNotice``) and its switch in Settings → About. */
import { describe, expect, it } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'

import { USAGE_COUNT_TEXT, UsageCountNotice } from '@/components/Telemetry/UsageCountNotice'
import { usageCountNoticeDue } from '@/queries/useUsageCountQuery'
import { useSettingsServer } from '@/__tests__/helpers/settings/server'

const server = useSettingsServer()
const URL = 'http://localhost/api/settings/usage-count'
const DUE = { enabled: true, notice_seen: false, counting_build: true, env_off: null, kind: 'desktop', sends: ['install_id', 'version', 'os', 'arch', 'kind'] }

function renderNotice() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={queryClient}><UsageCountNotice /></QueryClientProvider>)
}

describe('usage count notice', () => {
  it('is due only when this build counts, it is on, and it was not shown', () => {
    expect(usageCountNoticeDue(DUE)).toBe(true)
    expect(usageCountNoticeDue({ ...DUE, notice_seen: true })).toBe(false)
    expect(usageCountNoticeDue({ ...DUE, enabled: false })).toBe(false)
    expect(usageCountNoticeDue({ ...DUE, counting_build: false })).toBe(false)
    expect(usageCountNoticeDue({ ...DUE, env_off: 'DO_NOT_TRACK' })).toBe(false)
    expect(usageCountNoticeDue(undefined)).toBe(false)
  })

  it('OK records that it was shown, and the line goes away', async () => {
    const bodies: unknown[] = []
    server.use(
      http.get(URL, () => HttpResponse.json(DUE)),
      http.put(URL, async ({ request }) => {
        const body = await request.json()
        bodies.push(body)
        return HttpResponse.json({ ...DUE, notice_seen: true })
      }),
    )
    renderNotice()
    expect(await screen.findByText(USAGE_COUNT_TEXT)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    await waitFor(() => expect(bodies).toEqual([{ notice_seen: true }]))
    await waitFor(() => expect(screen.queryByText(USAGE_COUNT_TEXT)).toBeNull())
  })

  it('Turn off saves the switch off', async () => {
    const bodies: unknown[] = []
    server.use(
      http.get(URL, () => HttpResponse.json(DUE)),
      http.put(URL, async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({ ...DUE, enabled: false, notice_seen: true })
      }),
    )
    renderNotice()
    fireEvent.click(await screen.findByRole('button', { name: 'Turn off' }))
    await waitFor(() => expect(bodies).toEqual([{ enabled: false }]))
    await waitFor(() => expect(screen.queryByText(USAGE_COUNT_TEXT)).toBeNull())
  })

  it('says nothing once it was shown', async () => {
    let asked = false
    server.use(http.get(URL, () => { asked = true; return HttpResponse.json({ ...DUE, notice_seen: true }) }))
    renderNotice()
    await waitFor(() => expect(asked).toBe(true))
    expect(screen.queryByText(USAGE_COUNT_TEXT)).toBeNull()
  })
})
