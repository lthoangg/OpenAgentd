/**
 * Settings → Appearance's theme pickers: a list with a search field, so a
 * theme is found by typing part of its name or source, then chosen.
 */
import '@testing-library/jest-dom'

import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import * as realThemesQuery from '@/queries/useThemesQuery'

const tokens = { '--color-bg': '#101010' }
const themes = [
  { id: 'user.nord', source: 'user', name: 'Nord', light: tokens, dark: tokens },
  { id: 'plugin.retro.amber', source: 'retro', name: 'Amber', dark: tokens },
  { id: 'plugin.retro.solar', source: 'retro', name: 'Solarized', light: tokens, dark: tokens },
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
})
