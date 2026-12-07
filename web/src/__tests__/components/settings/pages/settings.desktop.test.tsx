/**
 * Settings → Desktop: Startup on every system, then the macOS notch status
 * settings (moved off General).
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { DEFAULT_ISLAND_SETTINGS, type IslandSettings } from '@/island/status'

let supported = true
let stored: IslandSettings = DEFAULT_ISLAND_SETTINGS
let patches: Partial<IslandSettings>[] = []
let failWrite = false
/** What the shell's settings event calls, while the page listens. */
let onExternalChange: ((settings: IslandSettings) => void) | undefined

mock.module('@/lib/autostart-setting', () => ({
  readAutostart: async () => false,
  setAutostart: async (want: boolean) => want,
}))
mock.module('@/lib/island-setting', () => ({
  ISLAND_SETTINGS_EVENT: 'island-settings-changed',
  supportsIsland: () => supported,
  readIslandSettings: async () => (supported ? stored : null),
  updateIslandSettings: async (patch: Partial<IslandSettings>) => {
    patches.push(patch)
    if (failWrite) throw new Error("Couldn't save the setting.")
    stored = { ...stored, ...patch }
    return stored
  },
  listenIslandSettings: async (onChange: (settings: IslandSettings) => void) => {
    onExternalChange = onChange
    return () => {
      onExternalChange = undefined
    }
  },
}))

const { DesktopSettingsSections } = await import('@/components/settings/pages/settings.desktop')
const { GeneralSettingsPage } = await import('@/components/settings/pages/settings.general')

const toggle = (name: string) => screen.findByRole('switch', { name })

beforeEach(() => {
  supported = true
  stored = DEFAULT_ISLAND_SETTINGS
  patches = []
  failWrite = false
})
afterEach(cleanup)

describe('DesktopSettingsSections notch status', () => {
  it('shows the saved settings, with showing in front off by default', async () => {
    render(<DesktopSettingsSections />)
    expect(await toggle('Agent status in the notch')).toHaveAttribute('aria-checked', 'true')
    expect(await toggle('Show while OpenAgentd is in front')).toHaveAttribute('aria-checked', 'false')
    expect(await toggle('Keep finished chats until opened')).toHaveAttribute('aria-checked', 'true')
    // Whatever the default is: it follows the island's own defaults, which the notch work changes.
    expect(await toggle('Expand on hover')).toHaveAttribute('aria-checked', String(DEFAULT_ISLAND_SETTINGS.expandOnHover))
    expect(screen.queryByRole('switch', { name: /nothing is running/ })).toBeNull()
  })

  it('saves only the option that changed', async () => {
    render(<DesktopSettingsSections />)
    fireEvent.click(await toggle('Show while OpenAgentd is in front'))
    await waitFor(() => expect(patches).toEqual([{ showWhenFrontmost: true }]))
    expect(await toggle('Show while OpenAgentd is in front')).toHaveAttribute('aria-checked', 'true')
  })

  it('shows one row while the notch status is off, and its options once it is on', async () => {
    stored = { ...DEFAULT_ISLAND_SETTINGS, enabled: false }
    render(<DesktopSettingsSections />)
    const main = await toggle('Agent status in the notch')
    expect(screen.queryByRole('switch', { name: 'Expand on hover' })).toBeNull()
    expect(screen.queryByText(/to change this/)).toBeNull()

    fireEvent.click(main)
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Expand on hover' })).not.toBeDisabled())
    expect(screen.getByRole('switch', { name: 'Show while OpenAgentd is in front' })).toBeTruthy()
  })

  it('puts the switch back and says why when saving fails', async () => {
    failWrite = true
    render(<DesktopSettingsSections />)
    const main = await toggle('Agent status in the notch')

    fireEvent.click(main)
    await waitFor(() => expect(main).toHaveAttribute('aria-checked', 'true'))
    expect(screen.getByText("Couldn't save the setting.")).toBeInTheDocument()
  })

  it('has no notch section outside the macOS app', async () => {
    supported = false
    render(<DesktopSettingsSections />)
    await toggle('Open at login')
    expect(screen.queryByText('Agent status in the notch')).toBeNull()
  })

  it('groups the desktop sections under "This Mac" for assistive tech, every title an h2', async () => {
    render(<DesktopSettingsSections />)
    await toggle('Open at login')
    expect(screen.getByRole('region', { name: /^This (Mac|PC|computer)$/ })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: /^This (Mac|PC|computer)$/ })).toBeNull()
    for (const heading of screen.getAllByRole('heading')) expect(heading.tagName).toBe('H2')
  })

  it('offers Open at login with or without a notch, above it', async () => {
    render(<DesktopSettingsSections />)
    const login = await toggle('Open at login')
    const notch = await toggle('Agent status in the notch')
    expect(login.compareDocumentPosition(notch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    cleanup()

    supported = false
    render(<DesktopSettingsSections />)
    expect(await toggle('Open at login')).toHaveAttribute('aria-checked', 'false')
  })

  it('keeps General to theme and transcript', async () => {
    render(<GeneralSettingsPage />)
    await screen.findByText('Theme')
    expect(screen.queryByText('Agent status in the notch')).toBeNull()
  })

  // The notch's own menu, or Settings in another window, changes them too.
  it('follows a change made elsewhere, and stops listening when it closes', async () => {
    const { unmount } = render(<DesktopSettingsSections />)
    expect(await toggle('Agent status in the notch')).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => expect(onExternalChange).toBeDefined())

    act(() => onExternalChange?.({ ...DEFAULT_ISLAND_SETTINGS, enabled: false }))
    expect(await toggle('Agent status in the notch')).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByRole('switch', { name: 'Expand on hover' })).toBeNull()

    unmount()
    expect(onExternalChange).toBeUndefined()
  })
})
