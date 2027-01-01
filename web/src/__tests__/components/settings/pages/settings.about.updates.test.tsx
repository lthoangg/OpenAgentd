/**
 * Settings → About's Updates row through its machine (about-update-state):
 * a found update downloads on the desktop with no second button, and a
 * failure says which action failed.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { UpdateStatus } from '@/lib/updater'

let check: () => Promise<UpdateStatus> = async () => ({ status: 'up_to_date', current_version: '1.0.0' })
let known: UpdateStatus = { status: 'idle' }
const download = mock(async (): Promise<UpdateStatus> => ({ status: 'downloaded', version: '1.1.0' }))
mock.module('@/lib/updater', () => ({
  checkForUpdates: () => check(),
  downloadUpdate: download,
  readUpdateState: async () => known,
  installUpdate: async () => {},
  hasInAppUpdates: () => true,
  asksForPassword: () => false,
  restartTimeoutMs: () => 60_000,
  fetchReleaseNotes: async () => ({ body: '', url: '' }),
}))
mock.module('@/lib/mobile-app', () => ({ isMobileApp: () => false }))
mock.module('@/queries/useHealthQuery', () => ({ useHealthQuery: () => ({ data: { version: '1.0.0' } }) }))
mock.module('@/queries/useUsageCountQuery', () => ({
  useUsageCountQuery: () => ({ data: undefined }),
  useUpdateUsageCountMutation: () => ({ mutate: () => {}, isPending: false }),
}))

const { AboutSettingsPage } = await import('@/components/settings/pages/settings.about')

afterEach(() => {
  cleanup()
  download.mockClear()
})

describe('About → Updates', () => {
  it('downloads a found update with no second button, then offers the restart', async () => {
    check = async () => ({ status: 'available', version: '1.1.0', current_version: '1.0.0' })
    render(<AboutSettingsPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByRole('button', { name: 'Restart to update…' })).toBeTruthy()
    expect(download).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/is ready\. It installs when the app restarts/)).toBeTruthy()
  })

  it('offers the restart at once when the shell has the update already', async () => {
    known = { status: 'downloaded', version: '1.1.0', current_version: '1.0.0' }
    render(<AboutSettingsPage />)
    expect(await screen.findByRole('button', { name: 'Restart to update…' })).toBeTruthy()
    expect(download).not.toHaveBeenCalled()
    known = { status: 'idle' }
  })

  it('checks once when pressed twice, and names the check when it fails', async () => {
    let fail: (err: Error) => void = () => {}
    let calls = 0
    check = () => {
      calls += 1
      return new Promise<UpdateStatus>((_, reject) => { fail = reject })
    }
    render(<AboutSettingsPage />)
    const button = screen.getByRole('button', { name: 'Check for updates' })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(calls).toBe(1)
    fail(new Error('offline'))
    await waitFor(() => expect(screen.getByText("Couldn't check for updates. Check your connection, then check again.")).toBeTruthy())
  })
})
