/**
 * Settings → General's pages: Appearance (theme and text size) and Chat
 * (transcript detail and where the agent's previews open).
 */
import '@testing-library/jest-dom'

import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen, within } from '@testing-library/react'
import { renderWithQuery } from '@/__tests__/helpers/comp-nz/render'
import userEvent from '@testing-library/user-event'

import { THEME_STORAGE_KEY } from '@/lib/theme'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
let phone = false
mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => phone }))

import { AppearanceSettingsPage, ChatSettingsPage } from '@/components/settings/pages/settings.general'

afterEach(() => {
  cleanup()
  localStorage.removeItem(THEME_STORAGE_KEY)
  useDisplayPrefsStore.setState({ transcriptStyle: 'detailed', textSize: 'default' })
  useDisplayPrefsStore.setState({ previewOpen: 'panel', chatWidth: 'standard' })
  phone = false
  delete document.documentElement.dataset.textSize
})

describe('General: Appearance and Session view', () => {
  it('gives Appearance its own page: theme and text size, in one card under its title', () => {
    renderWithQuery(<AppearanceSettingsPage />)
    expect(screen.getByRole('heading', { level: 1, name: 'Appearance' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull()
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: 'Text size' })).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'Detail' })).toBeNull()
  })

  it('gives Session view its own page: detail and the Preview tab', () => {
    render(<ChatSettingsPage />)
    expect(screen.getByRole('heading', { level: 1, name: 'Session view' })).toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: 'Detail' })).toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: 'Open the Preview tab' })).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'Theme' })).toBeNull()
  })

  it('sets the text size at once, for the whole app', async () => {
    const user = userEvent.setup()
    renderWithQuery(<AppearanceSettingsPage />)

    const size = screen.getByRole('radiogroup', { name: 'Text size' })
    expect(screen.getByRole('radio', { name: 'Default' })).toHaveAttribute('aria-checked', 'true')

    await user.click(screen.getByRole('radio', { name: 'Large' }))

    expect(size.contains(screen.getByRole('radio', { name: 'Large' }))).toBe(true)
    expect(useDisplayPrefsStore.getState().textSize).toBe('large')
    expect(document.documentElement.dataset.textSize).toBe('large')
  })

  it('picks the theme', async () => {
    const user = userEvent.setup()
    renderWithQuery(<AppearanceSettingsPage />)

    const theme = screen.getByRole('radiogroup', { name: 'Theme' })
    expect(screen.getByRole('radio', { name: 'System' })).toHaveAttribute('aria-checked', 'true')
    // Words only: a segment has a label, so it carries no icon.
    expect(theme.querySelector('svg')).toBeNull()

    await user.click(screen.getByRole('radio', { name: 'Dark' }))

    expect(theme.contains(screen.getByRole('radio', { name: 'Dark' }))).toBe(true)
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('has one Detail setting, Simple or Full, and says what each shows', async () => {
    const user = userEvent.setup()
    render(<ChatSettingsPage />)

    const detail = screen.getByRole('radiogroup', { name: 'Detail' })
    const simple = screen.getByRole('radio', { name: 'Simple' })
    expect(detail.contains(simple)).toBe(true)
    expect(within(detail).getByRole('radio', { name: 'Full' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('Simple shows answers and folds the work. Full shows every step and number.')).toBeTruthy()
    expect(screen.queryByText(/Reader/)).toBeNull()

    await user.click(simple)

    expect(simple).toHaveAttribute('aria-checked', 'true')
    expect(useDisplayPrefsStore.getState().transcriptStyle).toBe('reader')
  })

  it('has no new-session composer setting: the composer is always centered on desktop', () => {
    render(<ChatSettingsPage />)
    expect(screen.getByRole('radiogroup', { name: 'Detail' })).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'New session composer' })).toBeNull()
  })

  it('lets the agent’s previews wait for a click instead of opening the Review panel', async () => {
    const user = userEvent.setup()
    render(<ChatSettingsPage />)

    const previews = screen.getByRole('radiogroup', { name: 'Open the Preview tab' })
    expect(screen.getByText('When the agent shows a page.')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Automatically' })).toHaveAttribute('aria-checked', 'true')

    await user.click(screen.getByRole('radio', { name: 'When I choose' }))

    expect(previews.contains(screen.getByRole('radio', { name: 'When I choose' }))).toBe(true)
    expect(useDisplayPrefsStore.getState().previewOpen).toBe('click')
  })

  it('sets the chat width, except on a phone, where the chat already fills the screen', async () => {
    const user = userEvent.setup()
    render(<ChatSettingsPage />)
    const width = screen.getByRole('radiogroup', { name: 'Session width' })
    expect(within(width).getByRole('radio', { name: 'Standard' })).toHaveAttribute('aria-checked', 'true')
    await user.click(within(width).getByRole('radio', { name: 'Full' }))
    expect(useDisplayPrefsStore.getState().chatWidth).toBe('full')

    cleanup()
    phone = true
    render(<ChatSettingsPage />)
    expect(screen.queryByRole('radiogroup', { name: 'Session width' })).toBeNull()
  })
})
