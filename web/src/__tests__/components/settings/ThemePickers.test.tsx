/**
 * Settings → Appearance's theme pickers: a list with a search field, so a
 * theme is found by typing part of its name or source, then chosen.
 */
import '@testing-library/jest-dom'

import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AppOverlay } from '@/components/ui/app-overlay'
import * as realThemesQuery from '@/queries/useThemesQuery'

const tokens = { '--color-bg': '#101010' }
const themes = [
  { id: 'user.nord', source: 'user', name: 'Nord', light: tokens, dark: tokens },
  { id: 'plugin.retro.amber', source: 'retro', name: 'Amber', dark: tokens },
  { id: 'plugin.retro.solar', source: 'retro', name: 'Solarized', light: tokens, dark: tokens, wash: { stops: [[66, 133, 244], [52, 168, 83]] as [number, number, number][], strength: 0.8 } },
]
mock.module('@/queries/useThemesQuery', () => ({
  ...realThemesQuery,
  useThemesQuery: () => ({ themes, supported: true }),
}))

const { ThemePickers } = await import('@/components/settings/ThemePickers')
const { CUSTOM_THEME_KEY, readCustomTheme } = await import('@/lib/custom-theme')

afterEach(() => {
  cleanup()
  localStorage.removeItem(CUSTOM_THEME_KEY)
})

describe('ThemePickers', () => {
  it('filters the themes by what is typed and picks one with Enter', async () => {
    const user = userEvent.setup()
    render(<ThemePickers />)

    await user.click(screen.getByRole('button', { name: 'Dark theme' }))
    const search = screen.getByRole('combobox', { name: 'Search dark themes' })
    expect(screen.getAllByRole('option').map((o) => o.getAttribute('aria-label'))).toEqual(['Paper · built in', 'Nord · user', 'Amber · retro', 'Solarized · retro'])

    await user.type(search, 'retro')
    expect(screen.getAllByRole('option').map((o) => o.getAttribute('aria-label'))).toEqual(['Amber · retro', 'Solarized · retro'])

    await user.keyboard('{ArrowDown}{Enter}')
    expect(readCustomTheme().dark?.id).toBe('plugin.retro.solar')
    expect(readCustomTheme().dark?.wash).toEqual({ stops: [[66, 133, 244], [52, 168, 83]], strength: 0.8 })
    expect(screen.queryByRole('switch', { name: 'Gradient wash' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Dark theme' })).toHaveTextContent('Solarized')
  })

  it('lists only the themes with a set for the mode, and says when none match', async () => {
    const user = userEvent.setup()
    render(<ThemePickers />)

    await user.click(screen.getByRole('button', { name: 'Light theme' }))
    expect(screen.queryByRole('option', { name: /Amber/ })).toBeNull()
    await user.type(screen.getByRole('combobox', { name: 'Search light themes' }), 'zzz')
    expect(screen.getByText('No theme matches')).toBeInTheDocument()
  })

  it('focuses search on keyboard activation and returns focus on Escape', async () => {
    const user = userEvent.setup()
    render(<ThemePickers />)
    const trigger = screen.getByRole('button', { name: 'Dark theme' })
    trigger.focus()

    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveFocus())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('closes on Tab and Shift+Tab without sending focus behind Settings', async () => {
    const user = userEvent.setup()
    render(
      <>
        <button>Behind Settings</button>
        <AppOverlay open label="Settings" onClose={() => {}}>
          <ThemePickers />
        </AppOverlay>
      </>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    const trigger = screen.getByRole('button', { name: 'Dark theme' })
    for (const shift of [false, true]) {
      trigger.focus()
      await user.keyboard('{Enter}')
      await waitFor(() => expect(screen.getByRole('combobox')).toHaveFocus())
      await user.tab({ shift })
      expect(trigger).toHaveAttribute('aria-expanded', 'false')
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
  })

  it('keeps the active option in view as the keyboard moves it', async () => {
    const user = userEvent.setup()
    render(<ThemePickers />)
    await user.click(screen.getByRole('button', { name: 'Dark theme' }))
    const search = screen.getByRole('combobox')
    const nord = screen.getByRole('option', { name: /Nord/ })
    const scroll = mock()
    nord.scrollIntoView = scroll
    search.focus()

    await user.keyboard('{ArrowDown}')
    expect(search).toHaveAttribute('aria-activedescendant', nord.id)
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
  })

  it('does not pick a theme while Enter is committing IME text', async () => {
    const user = userEvent.setup()
    render(<ThemePickers />)
    const trigger = screen.getByRole('button', { name: 'Dark theme' })
    await user.click(trigger)
    const search = screen.getByRole('combobox')
    await user.type(search, 'Nord')

    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    expect(readCustomTheme().dark).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })

  it('picks a theme with a click, and Paper again for the app colours', async () => {
    const user = userEvent.setup()
    render(<ThemePickers />)

    await user.click(screen.getByRole('button', { name: 'Light theme' }))
    await user.click(screen.getByRole('option', { name: /Nord/ }))
    expect(readCustomTheme().light?.id).toBe('user.nord')

    await user.click(screen.getByRole('button', { name: 'Light theme' }))
    await user.click(screen.getByRole('option', { name: /Paper/ }))
    expect(readCustomTheme().light).toBeNull()
  })

  it('toggles Breathing aurora and reveals the Breathing speed slider when enabled', async () => {
    const user = userEvent.setup()
    render(<ThemePickers />)

    expect(screen.queryByRole('switch', { name: 'Breathing aurora' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Dark theme' }))
    await user.click(screen.getByRole('option', { name: /Solarized/ }))

    const toggle = screen.getByRole('switch', { name: 'Breathing aurora' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByRole('slider', { name: 'Breathing speed' })).toBeNull()

    await user.click(toggle)
    expect(readCustomTheme().breathe).toBe(true)

    const speedSlider = screen.getByRole('slider', { name: 'Breathing speed' })
    expect(speedSlider).toHaveValue('100')
    fireEvent.change(speedSlider, { target: { value: '200' } })
    expect(readCustomTheme().breatheSpeed).toBe(2)

    await user.click(toggle)
    expect(readCustomTheme().breathe).toBe(false)
    expect(screen.queryByRole('slider', { name: 'Breathing speed' })).toBeNull()
  })
})
