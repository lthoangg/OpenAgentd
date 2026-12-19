/**
 * CustomThemeRefresh — verifies a saved wash still applies on reload even when
 * the server returns the exact same theme definition (no refresh diff).
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, waitFor } from '@testing-library/react'
import * as realThemesQuery from '@/queries/useThemesQuery'

const savedTheme = {
  id: 'plugin.harbor.night',
  source: 'harbor',
  name: 'Harbor night',
  dark: { '--bg-page': '#0D1522' },
  wash: { stops: [[66, 133, 244], [52, 168, 83]] as [number, number, number][], strength: 1 },
}

mock.module('@/queries/useThemesQuery', () => ({
  ...realThemesQuery,
  useThemesQuery: () => ({ data: { themes: [savedTheme] }, themes: [savedTheme], supported: true }),
}))

const { CustomThemeRefresh } = await import('@/components/theme/CustomThemeRefresh')
const { CUSTOM_THEME_KEY, setCustomTheme, washCss } = await import('@/lib/custom-theme')
const { applyTheme } = await import('@/lib/theme')

afterEach(() => {
  cleanup()
  setCustomTheme({ light: null, dark: null })
  applyTheme('light')
})

describe('CustomThemeRefresh', () => {
  it('applies a saved wash on reload when the server theme list is unchanged', async () => {
    applyTheme('dark')
    localStorage.setItem(CUSTOM_THEME_KEY, JSON.stringify({
      light: null,
      dark: {
        id: savedTheme.id,
        name: savedTheme.name,
        tokens: savedTheme.dark,
        wash: savedTheme.wash,
      },
    }))
    delete document.documentElement.dataset.themeWash
    document.documentElement.style.removeProperty('--theme-wash')

    render(<CustomThemeRefresh />)

    await waitFor(() => {
      expect(document.documentElement.dataset.themeWash).toBe('')
      expect(document.documentElement.style.getPropertyValue('--theme-wash')).toBe(washCss(savedTheme.wash))
    })
  })
})
